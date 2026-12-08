// The red run's tree (docs/specs/verification-layer/verifier-interface.md §4.3 step 2): the base with the change's test
// files on it, "the new tests on the old code". Stub: WP-11 implements it.
import type { Recipe } from "../../packages/plugin/src/shapes";

/** What the overlay needs of git (src/merge/git.ts Git). */
export interface OverlayGit {
	cwd: string;
	ok(args: string[], o?: { input?: string; env?: Record<string, string> }): Promise<string>;
	run(args: string[], o?: { input?: string; env?: Record<string, string> }): Promise<{ code: number; stdout: string; stderr: string }>;
}

export async function overlayCommit(_git: OverlayGit, _base: string, _overlay: NonNullable<Recipe["overlay"]>): Promise<{ commit: string; tree: string }> {
	throw new Error("not implemented");
}

export async function withOverlay<T>(_git: OverlayGit, _o: { base: string; overlay: NonNullable<Recipe["overlay"]>; back: string }, _fn: () => Promise<T>): Promise<T> {
	throw new Error("not implemented");
}
