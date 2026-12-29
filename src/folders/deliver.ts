// What a run made, put into the user's folder (a folder project, ./store.ts), and taken back. The user may have gone on
// working in it, so nothing of theirs is written over: a file only the run changed is written, one both changed is
// merged, and where that can't be done both versions stay ("notes (new).md" beside "notes.md") once the user says so.
// What was there before is kept, so the last addition can be undone.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { RelayError } from "../core/errors";
import { FOLDER_BRANCH, folderGit, folderOfRepo, snapshotNow, withFolder, type Folder } from "./store";

type Env = Record<string, string | undefined>;
/** `path` as it is now: the hash of its bytes, or null when there is no such file. */
interface Wrote { path: string; before: string | null; after: string | null; /** Put beside the user's own file of this name. */ beside?: string }
interface Addition { at: number; by: string; head: string; from: string; files: Wrote[]; undone?: number }
interface Ledger { additions: Addition[] }
export type FolderState = "waiting" | "added" | "undone" | "none";
export interface FolderView {
	path: string; name: string; results: Folder["results"]; state: FolderState;
	/** Files the user changed too, in a way that can't be merged: adding keeps both. */
	both: string[];
	/** Added beside the user's own: the file, and the name the new one got. */
	kept: Array<{ path: string; as: string }>;
	/** Paths capcomd won't write: a link, or git's and capcomd's own files. */
	left: string[];
	at: number | null; missing: boolean;
}

const RUN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const SAFE_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/;
const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const ledgerPath = (f: Folder, run: string) => join(f.home, "results", `${run}.json`);
const beforeDir = (f: Folder, run: string, at: number) => join(f.home, "results", `${run}.before`, String(at));
function ledger(f: Folder, run: string): Ledger {
	try { const l = JSON.parse(readFileSync(ledgerPath(f, run), "utf8")); if (Array.isArray(l.additions)) return l; } catch { /* none yet */ }
	return { additions: [] };
}
function keep(f: Folder, run: string, l: Ledger) {
	const p = ledgerPath(f, run);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(`${p}.tmp`, JSON.stringify(l), { mode: 0o600 });
	renameSync(`${p}.tmp`, p);
}

/** What a run may never write, however its branch spells it: git's own files and capcomd's settings. */
export function offLimits(path: string): boolean {
	return path.startsWith("/") || path.split("/").some((part) => {
		const p = part.normalize("NFKC").replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "").toLowerCase().replace(/[ .]+$/, "");
		return part === "" || part === "." || part === ".." || p === ".git" || p === "git~1" || p === ".capcomd";
	});
}
/** The file at `path` in the folder. "blocked": a link or a file stands where a folder of the path should be. */
function stands(dir: string, path: string): "none" | "file" | "blocked" {
	const parts = path.split("/");
	let at = dir;
	for (const [i, part] of parts.entries()) {
		at = join(at, part);
		const st = lstatSync(at, { throwIfNoEntry: false });
		if (!st) return "none";
		if (i === parts.length - 1) return st.isFile() ? "file" : "blocked";
		if (!st.isDirectory()) return "blocked";
	}
	return "none";
}
/** "notes.md" → "notes (new).md", or the first name like it that is free. */
function beside(dir: string, path: string): string {
	const ext = extname(path), stem = path.slice(0, path.length - ext.length);
	for (let i = 1; ; i++) {
		const p = `${stem} (new${i > 1 ? ` ${i}` : ""})${ext}`;
		if (!existsSync(join(dir, p))) return p;
	}
}

interface Step { path: string; how: "write" | "merge" | "both" | "delete"; from: string | null; exec: boolean }
interface Plan { head: string; from: string; steps: Step[]; left: string[]; tmp: string }

/** What adding `branch` would do to the folder as it is now. Files are laid out under `tmp`; nothing in the folder changes. */
async function plan(f: Folder, branch: string, done: Addition | undefined, tmp: string): Promise<Plan | null> {
	const git = folderGit(f, "index.deliver");
	const ref = `refs/heads/${branch}`;
	const head = SAFE_REF.test(branch) ? await git.revParse(ref) : null;
	if (!head) return null;
	const from = done?.head ?? ((await git.run(["merge-base", `refs/heads/${FOLDER_BRANCH}`, head])).stdout.trim() || null);
	if (!from) return null;
	const raw = (await git.ok(["diff-tree", "-r", "-z", "--no-renames", "--raw", from, head])).split("\0").filter(Boolean);
	const changes: Array<{ path: string; mode: string; was: boolean }> = [];
	for (let i = 0; i + 1 < raw.length; i += 2) {
		const [old, mode] = raw[i]!.slice(1).split(" ");
		changes.push({ path: raw[i + 1]!, mode: mode!, was: old !== "000000" });
	}
	// Both versions as files, with the attributes and line endings git would check them out with.
	const lay = async (rev: string, sub: string, paths: string[]) => {
		mkdirSync(join(tmp, sub), { recursive: true });
		await git.ok(["read-tree", rev]);
		if (paths.length) await git.ok(["checkout-index", "-q", "-f", "-z", "--stdin", `--prefix=${join(tmp, sub)}/`], { input: paths.join("\0") + "\0" });
	};
	const plain = (m: string) => m === "100644" || m === "100755";
	const ours = changes.filter((c) => !offLimits(c.path) && (plain(c.mode) || c.mode === "000000"));
	// capcomd's own settings are never the run's to change: nothing to tell the user about.
	const left = changes.filter((c) => !ours.includes(c) && !c.path.startsWith(".capcomd/")).map((c) => c.path);
	await lay(from, "was", ours.filter((c) => c.was).map((c) => c.path));
	await lay(head, "new", ours.filter((c) => c.mode !== "000000").map((c) => c.path));
	const steps: Step[] = [];
	for (const c of ours) {
		const now = stands(f.dir, c.path);
		if (now === "blocked") { left.push(c.path); continue; }
		const here = now === "file" ? hash(join(f.dir, c.path)) : null;
		const at = (sub: string) => { const p = join(tmp, sub, c.path); return existsSync(p) && lstatSync(p).isFile() ? p : null; };
		const was = at("was"), made = at("new");
		if (c.mode !== "000000" && !made) { left.push(c.path); continue; }
		const wasHash = was && hash(was), newHash = made && hash(made);
		if (here === newHash) continue;
		const step = { path: c.path, from: made, exec: c.mode === "100755" };
		if (here === wasHash) steps.push({ ...step, how: made ? "write" : "delete" });
		// Deleted there, changed here: the user's stays, and nothing is lost by it.
		else if (!made) continue;
		// Changed there, deleted here: it comes back beside nothing, so it is only written.
		else if (here === null) steps.push({ ...step, how: "write" });
		else {
			const mine = join(tmp, "merged", c.path), empty = join(tmp, "empty");
			mkdirSync(dirname(mine), { recursive: true });
			copyFileSync(join(f.dir, c.path), mine);
			writeFileSync(empty, "");
			const m = was ? await git.run(["merge-file", "-q", mine, was, made]) : { code: 1 };
			steps.push(m.code === 0 ? { ...step, how: "merge", from: mine } : { ...step, how: "both" });
		}
	}
	return { head, from, steps, left, tmp };
}

const latest = (l: Ledger) => l.additions.filter((a) => !a.undone).at(-1);
const scratch = (f: Folder) => mkdtempSync(join(f.home, "plan-"));

/** Additions being made now, so a client that asks meanwhile is told how they ended. */
const settling = new Map<string, Promise<unknown>>();

export async function folderView(remote: string | null | undefined, run: string, branch: string, env: Env = process.env): Promise<FolderView | null> {
	const f = folderOfRepo(remote, env);
	if (!f || !RUN.test(run)) return null;
	await settling.get(run);
	const base = { path: f.dir, name: basename(f.dir), results: f.results, both: [], kept: [], left: [], at: null, missing: f.missing };
	if (f.missing) return { ...base, state: "none" };
	return withFolder(f, async () => {
		const l = ledger(f, run), done = latest(l), tmp = scratch(f);
		try {
			const p = await plan(f, branch, done, tmp);
			if (!p) return { ...base, state: "none" as const };
			const news = p.head !== done?.head && p.head !== p.from;
			if (!news) return { ...base, state: done ? "added" as const : "none" as const, at: done?.at ?? null, kept: (done?.files ?? []).flatMap((w) => w.beside && stands(f.dir, w.path) === "file" ? [{ path: w.beside, as: w.path }] : []) };
			return { ...base, state: l.additions.at(-1)?.undone ? "undone" as const : "waiting" as const, both: p.steps.filter((s) => s.how === "both").map((s) => s.path), left: p.left, at: done?.at ?? null };
		} finally { rmSync(tmp, { recursive: true, force: true }); }
	});
}

/** Put the run's work in the folder. With files both changed and no `keepBoth`, nothing is written and they are named. */
export async function addToFolder(remote: string, run: string, branch: string, o: { by: string; keepBoth?: boolean }, env: Env = process.env): Promise<{ added: number; both: string[]; left: string[] }> {
	const f = folderOfRepo(remote, env);
	if (!f || !RUN.test(run)) throw new RelayError("conflict", "this project isn't a folder", "Open a pull request, or merge the branch with your own tools.");
	if (f.missing) throw new RelayError("not_found", `${basename(f.dir)} isn't in ${dirname(f.dir)} any more`, "Open the folder where it is now, then add the work to it.");
	return withFolder(f, async () => {
		const l = ledger(f, run), tmp = scratch(f);
		try {
			const p = await plan(f, branch, latest(l), tmp);
			if (!p) throw new RelayError("conflict", "there is nothing to add yet", "Wait for the work to finish.");
			const both = p.steps.filter((s) => s.how === "both").map((s) => s.path);
			if (both.length && !o.keepBoth) return { added: 0, both, left: p.left };
			if (p.head === latest(l)?.head) return { added: 0, both: [], left: p.left };
			const at = Date.now(), saved = beforeDir(f, run, at), files: Wrote[] = [];
			const add: Addition = { at, by: o.by, head: p.head, from: p.from, files };
			// Known before the first write: an addition cut short can still be undone.
			l.additions.push(add);
			for (const s of p.steps) {
				const path = s.how === "both" ? beside(f.dir, s.path) : s.path, to = join(f.dir, path);
				const now = stands(f.dir, path);
				if (now === "blocked") { p.left.push(path); continue; }
				const before = now === "file" ? hash(to) : null;
				if (before) { mkdirSync(dirname(join(saved, path)), { recursive: true }); copyFileSync(to, join(saved, path)); }
				files.push({ path, before, after: s.how === "delete" ? null : hash(s.from!), ...(s.how === "both" ? { beside: s.path } : {}) });
				keep(f, run, l);
				if (s.how === "delete") { rmSync(to, { force: true }); prune(f.dir, path); continue; }
				put(s.from!, to, s.exec);
			}
			keep(f, run, l);
			await snapshotNow(f);
			return { added: files.length, both, left: p.left };
		} finally { rmSync(tmp, { recursive: true, force: true }); }
	});
}
/** Write a file whole or not at all, keeping the mode of the one it replaces. */
function put(from: string, to: string, exec: boolean) {
	mkdirSync(dirname(to), { recursive: true });
	const mode = lstatSync(to, { throwIfNoEntry: false })?.mode;
	const tmp = `${to}.capcomd-${process.pid}`;
	copyFileSync(from, tmp);
	chmodSync(tmp, exec ? 0o755 : mode !== undefined ? mode & 0o777 : 0o644);
	renameSync(tmp, to);
}
/** Folders left empty by a file that went. */
function prune(dir: string, path: string) {
	for (let d = dirname(path); d !== "."; d = dirname(d)) { try { rmdirSync(join(dir, d)); } catch { return; } }
}

/** Take back the last addition. A file the user changed since stays as it is, and is named. */
export async function undoInFolder(remote: string, run: string, env: Env = process.env): Promise<{ undone: number; changed: string[] }> {
	const f = folderOfRepo(remote, env);
	if (!f || f.missing || !RUN.test(run)) throw new RelayError("conflict", "there is nothing to undo here", "The folder may have moved.");
	return withFolder(f, async () => {
		const l = ledger(f, run), a = latest(l);
		if (!a) throw new RelayError("conflict", "there is nothing to undo", "This work isn't in the folder.");
		const saved = beforeDir(f, run, a.at), changed: string[] = [];
		let undone = 0;
		for (const w of [...a.files].reverse()) {
			const to = join(f.dir, w.path), now = stands(f.dir, w.path);
			const here = now === "file" ? hash(to) : null;
			if (here === w.before && now !== "blocked") continue;
			if (now === "blocked" || here !== w.after) { changed.push(w.path); continue; }
			if (w.before) put(join(saved, w.path), to, false);
			else { rmSync(to, { force: true }); prune(f.dir, w.path); }
			undone++;
		}
		a.undone = Date.now();
		keep(f, run, l);
		await snapshotNow(f);
		return { undone, changed };
	});
}

/** Is there work of `run` on `branch` that could still go into its folder by itself? Reads files only: no run is asked. */
export function unsettled(remote: string, run: string, branch: string, env: Env = process.env): boolean {
	const f = folderOfRepo(remote, env);
	if (!f || f.missing || f.results !== "straight" || !RUN.test(run) || !SAFE_REF.test(branch)) return false;
	const st = lstatSync(join(f.repo, "refs", "heads", branch), { throwIfNoEntry: false });
	// A branch nobody touched for a day is one its run left unfinished.
	if (!st?.isFile() || Date.now() - st.mtimeMs > 24 * 60 * 60_000) return false;
	const last = ledger(f, run).additions.at(-1);
	return !last?.undone && last?.head !== readFileSync(join(f.repo, "refs", "heads", branch), "utf8").trim();
}

/** A run's goal is ready: in a folder capcomd made, its work goes straight in. Anything in the way waits for the user. */
export function settle(remote: string | null | undefined, run: string, branch: string, env: Env = process.env): Promise<void> {
	const f = folderOfRepo(remote, env);
	if (!f || f.missing || f.results !== "straight" || !RUN.test(run)) return Promise.resolve();
	// Taken back once: the user decides from then on.
	if (ledger(f, run).additions.at(-1)?.undone) return Promise.resolve();
	const p = addToFolder(remote!, run, branch, { by: "capcomd" }, env).then(() => {}, (e) => console.error(`[folder] ${run}: ${(e as Error)?.message ?? e}`));
	settling.set(run, p);
	return p.finally(() => { if (settling.get(run) === p) settling.delete(run); });
}
