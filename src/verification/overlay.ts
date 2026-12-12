// The red run's tree (docs/specs/verification-layer/verifier-interface.md §4.3 step 2): the base with the change's test
// files on it, "the new tests on the old code". It is made as a commit in the verification's own clone, without
// touching a checkout (a temporary index), and the verification's worktree is switched to it for the run and back
// afterwards: the red run is then in the same place as the green one, with what that place was prepared with, and the
// worktree's HEAD names the tree that ran (what a kept pass and a checks VM's archive are keyed by, src/merge/verify.ts).
import { rmSync } from "fs";
import { join } from "path";
import type { Recipe } from "../../packages/plugin/src/shapes";

/** What the overlay needs of git (src/merge/git.ts Git). */
export interface OverlayGit {
	cwd: string;
	ok(args: string[], o?: { input?: string; env?: Record<string, string> }): Promise<string>;
	run(args: string[], o?: { input?: string; env?: Record<string, string> }): Promise<{ code: number; stdout: string; stderr: string }>;
}

let made = 0;

/**
 * `base` (a commit or a tree) with `overlay.paths` as they are in `overlay.fromTree`: each path's files replace the
 * base's, and a path that tree does not have is removed. Every other file is the base's. Answers the tree and a commit
 * of it (no parent: it is only ever checked out). The checkout and its index are not touched.
 */
export async function overlayCommit(git: OverlayGit, base: string, overlay: NonNullable<Recipe["overlay"]>): Promise<{ commit: string; tree: string }> {
	const gitDir = (await git.ok(["rev-parse", "--absolute-git-dir"])).trim();
	const index = join(gitDir, `capcomd-overlay-${process.pid}-${Date.now().toString(36)}-${++made}.index`);
	const env = { GIT_INDEX_FILE: index };
	try {
		await git.ok(["read-tree", `${base}^{tree}`], { env });
		// Literal paths, whatever characters they have: a test file is named, never matched.
		const literal = { ...env, GIT_LITERAL_PATHSPECS: "1" };
		for (const path of overlay.paths) {
			await git.ok(["rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", path], { env: literal });
			const entries = await git.ok(["ls-tree", "-r", "-z", overlay.fromTree, "--", path], { env: literal });
			if (entries) await git.ok(["update-index", "-z", "--index-info"], { env, input: entries });
		}
		const tree = (await git.ok(["write-tree"], { env })).trim();
		const commit = (await git.ok(["commit-tree", tree, "-m", "capcomd: the base with the change's tests (a red run)"])).trim();
		return { commit, tree };
	} finally {
		rmSync(index, { force: true });
		rmSync(`${index}.lock`, { force: true });
	}
}

/**
 * `fn` with `git`'s checkout at `o.base` + `o.overlay` (overlayCommit), detached; whatever `fn` does, the checkout is
 * put back at `o.back` (the commit it was at) before this answers. A checkout that can't be put back is an error: what
 * runs there next would run on the wrong tree.
 */
export async function withOverlay<T>(git: OverlayGit, o: { base: string; overlay: NonNullable<Recipe["overlay"]>; back: string }, fn: () => Promise<T>): Promise<T> {
	const { commit } = await overlayCommit(git, o.base, o.overlay);
	try {
		await git.ok(["checkout", "-q", "--detach", "-f", commit]);
		return await fn();
	} finally {
		await git.ok(["checkout", "-q", "--detach", "-f", o.back]);
	}
}
