// A project that is only a folder: no GitHub, maybe no git at all. Agents never work in it. capcomd keeps a repository
// of its own beside its other state (<home>/folders/<id>/<name>.git) whose `main` is the folder as it was when a run
// started, and that repository is the project's CAPCOMD_REPO, so runs, reviews and merges work as with any other. What a
// run made goes back with ./deliver.ts. The user's folder gets a .capcomd/ and nothing else; a .git in it is never read
// or written.
//
// Files that look like secrets (src/api/project-git.ts secretReason) never enter the repository, not even as a loose
// object, unless the user allowed that file by name (.capcomd/config.json `folder.allow`).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { secretReason } from "../api/secrets";
import { readConfig } from "../config/store";
import { Git } from "../merge/git";
import { hostGit, initHostRepo } from "../merge/host-git";
import { homeFile, withProcessHome } from "../utils/home";

type Env = Record<string, string | undefined>;
/** `straight`: finished work is put in the folder at once (a folder capcomd made). `ask`: it waits for the user. */
export type FolderResults = "straight" | "ask";
export interface FolderConfig { id: string; results: FolderResults; allow?: string[] }
export interface Folder { dir: string; id: string; results: FolderResults; allow: string[]; home: string; repo: string }

export const FOLDER_BRANCH = "main";
/** Past this many files a folder is somebody's whole disk, not a project. */
export const FOLDER_FILES_MAX = 20_000;
const FOLDER_BYTES_MAX = 2 * 1024 ** 3;
const ID = /^[a-z0-9][a-z0-9-]{5,80}$/;

const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const foldersDir = (env: Env) => homeFile("folders", withProcessHome(env));
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|-+$/g, "").slice(0, 60) || "project";
const recordOf = (home: string): { dir?: string; repo?: string; was?: string[] } | null => {
	try { return JSON.parse(readFileSync(join(home, "folder.json"), "utf8")); } catch { return null; }
};
const record = (home: string, dir: string, repo: string) => {
	const r = recordOf(home), was = [...new Set([...(r?.was ?? []), ...(r?.dir ? [r.dir] : [])])].filter((d) => d !== dir).slice(-10);
	writeFileSync(join(home, "folder.json"), JSON.stringify({ dir, repo: basename(repo), was }), { mode: 0o600 });
};

/** The folder project at `dir`, or null. The config is the user's file: only a repository capcomd made for that id counts. */
export function folderAt(dir: string, env: Env = process.env): Folder | null {
	const cfg = readConfig(join(dir, ".capcomd", "config.json"));
	const f = cfg.folder;
	if (!f || typeof f.id !== "string" || !ID.test(f.id)) return null;
	const home = join(foldersDir(env), f.id), r = recordOf(home);
	if (typeof r?.repo !== "string" || basename(r.repo) !== r.repo) return null;
	const repo = join(home, r.repo);
	if (cfg.env?.CAPCOMD_REPO !== repo || !existsSync(join(repo, "HEAD"))) return null;
	return { dir: real(dir), id: f.id, results: f.results === "straight" ? "straight" : "ask", allow: Array.isArray(f.allow) ? f.allow.filter((x) => typeof x === "string") : [], home, repo };
}

/** The folder project whose repository `remote` is (a run's), or null. `dir` may be gone: it moved, or was deleted. */
export function folderOfRepo(remote: string | null | undefined, env: Env = process.env): (Folder & { missing: boolean }) | null {
	if (!remote?.startsWith("/")) return null;
	const home = dirname(remote);
	if (dirname(home) !== resolve(foldersDir(env)) || !ID.test(basename(home))) return null;
	const r = recordOf(home);
	if (typeof r?.dir !== "string" || r.repo !== basename(remote)) return null;
	const f = folderAt(r.dir, env);
	return f && f.id === basename(home) ? { ...f, missing: false }
		: { dir: r.dir, id: basename(home), results: "ask", allow: [], home, repo: remote, missing: true };
}

/** What an agent that leads is told about a project that is only a folder: nobody there knows of branches. */
export interface FolderNote { name: string; results: FolderResults }
export function folderNote(remote: string | null | undefined, env: Env = process.env): FolderNote | undefined {
	const f = folderOfRepo(remote, env);
	return f ? { name: basename(f.dir), results: f.results } : undefined;
}
/** How to speak of finished work in such a project. */
export const folderWords = (f: FolderNote): string =>
	`This project is only a folder on the user's Mac ("${f.name}"), not a repository they know of. Never mention a branch, a commit, a merge, a pull request or GitHub to them: say what was made and which file to open. ${f.results === "straight"
		? "When you finish, the files are put in that folder by themselves."
		: `When you finish, their folder is still as it was: they press "Add to ${f.name}" under your last message to put the files in it. Say that you left their folder alone until they add it; never say the files are already there.`}`;

/** One change of a folder project at a time, across the daemon and the CLI. */
const tails = new Map<string, Promise<unknown>>();
export async function withFolder<T>(f: Pick<Folder, "home">, fn: () => Promise<T>): Promise<T> {
	const go = async () => {
		const lock = join(f.home, "lock"), until = Date.now() + 60_000;
		for (;;) {
			try { mkdirSync(lock); writeFileSync(join(lock, "pid"), String(process.pid)); break; } catch (e) {
				if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
				// Whoever held it is gone: its lock goes too.
				let gone = false;
				try { const pid = Number(readFileSync(join(lock, "pid"), "utf8")); process.kill(pid, 0); } catch (x) {
					const code = (x as NodeJS.ErrnoException).code;
					gone = code === "ESRCH" || (code === "ENOENT" && Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 5_000);
				}
				if (gone) { rmSync(lock, { recursive: true, force: true }); continue; }
				if (Date.now() > until) throw new Error("the folder is busy: something else is still writing to it");
				await Bun.sleep(40);
			}
		}
		try { return await fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
	};
	const p = (tails.get(f.home) ?? Promise.resolve()).then(go, go);
	tails.set(f.home, p.catch(() => {}));
	return p;
}

/** git over the folder's files with capcomd's repository. `index`: an index of its own beside the snapshot's. */
export const folderGit = (f: Pick<Folder, "dir" | "home" | "repo">, index = "index"): Git =>
	hostGit(f.dir, { GIT_DIR: f.repo, GIT_WORK_TREE: f.dir, GIT_INDEX_FILE: join(f.home, index) });

/** What never goes to agents whatever the folder's own .gitignore says: capcomd's settings and what tools put back. */
const EXCLUDE = [".capcomd/", "node_modules/", ".venv/", "__pycache__/", ".DS_Store"].join("\n") + "\n";
const zList = (s: string) => s.split("\0").filter(Boolean);

export interface FolderLook { files: string[]; secrets: string[]; tooBig: boolean }
/** The files agents would get, and those kept back. A repository inside the folder is left out: it is its own project. */
async function look(git: Git, dir: string, allow: string[]): Promise<FolderLook> {
	const r = await git.run(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { timeoutMs: 20_000 });
	if (r.timedOut) return { files: [], secrets: [], tooBig: true };
	if (r.code !== 0) throw new Error(`couldn't read the files in ${dir}: ${r.stderr.trim().split("\n")[0]}`);
	const all = [...new Set(zList(r.stdout))].filter((p) => !p.endsWith("/"));
	if (all.length > FOLDER_FILES_MAX) return { files: [], secrets: [], tooBig: true };
	const files: string[] = [], secrets: string[] = [];
	let bytes = 0;
	for (const p of all) {
		if (!allow.includes(p) && secretReason(p, dir)) { if (existsSync(join(dir, p))) secrets.push(p); continue; }
		files.push(p);
		bytes += statSync(join(dir, p), { throwIfNoEntry: false })?.size ?? 0;
	}
	return { files, secrets: secrets.sort(), tooBig: bytes > FOLDER_BYTES_MAX };
}

/** What opening `dir` as a folder project would give agents. Nothing is written in it. */
export async function lookAtFolder(dir: string, env: Env = process.env): Promise<{ files: number; secrets: string[]; tooBig: boolean }> {
	const f = folderAt(dir, env);
	if (f) { const l = await look(folderGit(f), f.dir, f.allow); return { files: l.files.length, secrets: l.secrets, tooBig: l.tooBig }; }
	const home = join(foldersDir(env), `.look-${randomBytes(6).toString("hex")}`);
	try {
		const t = { dir: real(dir), home, repo: join(home, "look.git") };
		await initHostRepo(t.repo, { bare: true });
		writeFileSync(join(t.repo, "info", "exclude"), EXCLUDE);
		const l = await look(folderGit(t), t.dir, []);
		return { files: l.files.length, secrets: l.secrets, tooBig: l.tooBig };
	} finally { rmSync(home, { recursive: true, force: true }); }
}

/** Bring `main` of capcomd's copy to the folder as it is now. Null when nothing changed since the last time. */
export async function snapshot(f: Folder): Promise<string | null> {
	return withFolder(f, () => snapshotNow(f));
}
export async function snapshotNow(f: Folder): Promise<string | null> {
	const git = folderGit(f);
	const l = await look(git, f.dir, f.allow);
	if (l.tooBig) throw new Error(`${basename(f.dir)} has too many files to hand to agents: choose one folder inside it`);
	const keep = new Set(l.files);
	const gone = zList((await git.run(["ls-files", "-z", "--cached"])).stdout).filter((p) => !keep.has(p));
	if (gone.length) await git.ok(["update-index", "-z", "--force-remove", "--stdin"], { input: gone.join("\0") + "\0" });
	if (l.files.length) await git.ok(["update-index", "-z", "--add", "--remove", "--replace", "--stdin"], { input: l.files.join("\0") + "\0" });
	const tree = await git.ok(["write-tree"]);
	const ref = `refs/heads/${FOLDER_BRANCH}`, head = await git.revParse(ref);
	if (head && (await git.ok(["rev-parse", `${head}^{tree}`])) === tree) return null;
	const sha = await git.ok(["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", head ? "The folder as it is now" : "The folder as it was"]);
	await git.ok(["update-ref", ref, sha, ...(head ? [head] : [])]);
	return sha;
}

/** A run is about to start from `remote`: when that is a folder's copy, it is brought up to date first. */
export async function refreshFolder(remote: string | null | undefined, env: Env = process.env): Promise<void> {
	const f = folderOfRepo(remote, env);
	if (!f) return;
	if (f.missing) throw new Error(`${basename(f.dir)} isn't in ${dirname(f.dir)} any more`);
	await snapshot(f);
}

/**
 * capcomd's side of a folder project: its repository, with the folder's files as `main`. Returns what goes into the
 * project's config. A folder that moved keeps its repository; a copy of one gets its own.
 */
export async function makeFolder(dir: string, o: { results: FolderResults; allow?: string[] }, env: Env = process.env): Promise<{ folder: FolderConfig; repo: string }> {
	const at = real(dir);
	const cfg = readConfig(join(at, ".capcomd", "config.json")).folder;
	const have = folderAt(at, env);
	const was = have && recordOf(have.home)?.dir;
	const copied = !!have && !!was && real(was) !== at && folderAt(was, env)?.id === have.id;
	let f: Folder;
	if (have && !copied) {
		f = { ...have, allow: o.allow ?? have.allow };
		record(f.home, at, f.repo);
	} else {
		const id = `${safe(basename(at)).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "") || "project"}-${randomBytes(4).toString("hex")}`;
		const home = join(foldersDir(env), id), repo = join(home, `${safe(basename(at))}.git`);
		mkdirSync(home, { recursive: true, mode: 0o700 });
		await (await initHostRepo(repo, { bare: true })).ok(["symbolic-ref", "HEAD", `refs/heads/${FOLDER_BRANCH}`]);
		writeFileSync(join(repo, "info", "exclude"), EXCLUDE);
		record(home, at, repo);
		f = { dir: at, id, results: o.results, allow: o.allow ?? (Array.isArray(cfg?.allow) ? cfg.allow : []), home, repo };
	}
	await snapshot(f);
	return { folder: { id: f.id, results: f.results, ...(f.allow.length ? { allow: f.allow } : {}) }, repo: f.repo };
}
