// POST /v1/projects/folder (capability projects.folder): open any folder as a project, or make a new one by name. No
// git and no GitHub are asked for: agents work on capcomd's own copy (src/folders/store.ts). Also what inspect says
// about such a folder, and where a project's earlier threads are.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { budgetCap, planProject, ProjectWriteError, suggestCheck, writeProject, type ProjectValues } from "../config/project-setup";
import { addProject, readProjects, samePath } from "../config/projects";
import { projectConfigPath, readConfig, userConfigPath, writeConfig } from "../config/store";
import { folderAt, folderOfRepo, lookAtFolder, makeFolder, type Folder } from "../folders/store";
import { homeFile, withProcessHome } from "../utils/home";
import type { ProblemCode, ProjectDeps, ProjectInspection, SetupAgent } from "./projects";

type Env = Record<string, string | undefined>;
export interface FolderFacts { opened: boolean; files: number; secrets: string[]; tooBig: boolean; results: "straight" | "ask" }
export type FolderOutcome =
	| { ok: true; project: { root: string; name: string; values: ProjectValues }; created: boolean; changed: boolean; secrets: string[]; agents: SetupAgent[] }
	| { ok: false; status: 409 | 422; code: "conflict" | "invalid"; message: string; field?: string; problem?: ProblemCode };

const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const within = (child: string, parent: string) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !r.startsWith("/")); };

/** A folder that holds the home folder, or is capcomd's own: never a project. */
export const holdsHome = (dir: string, env: Env): boolean => {
	const d = real(dir);
	return within(real(env.HOME ?? homedir()), d) || within(d, real(dirname(userConfigPath(env))));
};

/** The folder project `dir` is, or is inside of. */
export function folderAround(dir: string, env: Env): Folder | null {
	const cfg = projectConfigPath(dir, env);
	return cfg ? folderAt(dirname(dirname(cfg)), env) : null;
}

export async function folderFacts(dir: string, env: Env): Promise<FolderFacts> {
	const f = folderAt(dir, env);
	const l = await lookAtFolder(dir, env);
	// Moved here, or copied from another: it has to be opened again before a run finds it.
	return { opened: !!f && folderOfRepo(f.repo, env)?.dir === f.dir, ...l, results: f?.results ?? "ask" };
}

/** Where new projects go. */
export const projectsDir = (env: Env) => resolve(env.CAPCOMD_PROJECTS_DIR || join(env.HOME ?? homedir(), "Projects"));
/** A folder name from what the user typed: what Finder and a terminal both take. */
export const folderName = (s: string) => s.normalize("NFC").replace(/[\u0000-\u001f/\\:*?"<>|]+/g, "-").replace(/\s+/g, " ").replace(/^[\s.-]+|[\s.-]+$/g, "").slice(0, 60);

export async function openFolder(input: { path?: string; name?: string; parent?: string; budgetUsd?: number; allow?: string[] }, deps: ProjectDeps, inspect: (path: string) => Promise<ProjectInspection>): Promise<FolderOutcome> {
	const env = deps.env;
	let dir: string, created = false;
	if (input.name !== undefined) {
		const name = folderName(input.name);
		if (!name) return { ok: false, status: 422, code: "invalid", field: "name", message: "Give the project a name." };
		const parent = input.parent ? resolve(input.parent) : projectsDir(env);
		try { mkdirSync(parent, { recursive: true }); } catch {
			return { ok: false, status: 422, code: "invalid", field: "parent", message: `capcomd can't make a folder in ${parent}.` };
		}
		// mkdir says who got the name: two projects asked for at once never share a folder.
		for (let i = 1; ; i++) {
			dir = join(parent, i > 1 ? `${name}-${i}` : name);
			try { mkdirSync(dir); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST" || i > 500) throw e; }
		}
		created = true;
	} else dir = input.path!;
	const i = await inspect(dir);
	const root = i.root ?? real(dir);
	if (!i.folder) {
		const p = i.problems[0];
		if (p) return { ok: false, status: 422, code: "invalid", field: "path", message: p.message, problem: p.code };
		return { ok: false, status: 409, code: "conflict", field: "path", message: `${basename(root)} is on GitHub: set it up as it is.` };
	}
	if (i.folder.tooBig) return { ok: false, status: 422, code: "invalid", field: "path", message: `${basename(root)} has too many files to hand to agents. Choose one folder inside it.` };
	const had = folderAt(root, env);
	const { folder, repo } = await makeFolder(root, { results: created ? "straight" : had?.results ?? "ask", ...(input.allow ? { allow: [...new Set(input.allow)] } : {}) }, env);
	const agents = i.suggestedAgents;
	const plan = planProject({ dir: root, repo, mode: "direct", target: "main", check: i.values?.check ?? suggestCheck(root) ?? "", agents, authOf: (a) => i.agents.find((x) => x.provider === a)?.auth ?? "subscription", cap: created && input.budgetUsd && agents.some((a) => i.agents.find((x) => x.provider === a)?.auth === "apikey") ? budgetCap(input.budgetUsd) : null });
	plan.patch.folder = folder;
	let w;
	try { w = writeProject(plan, { strict: true, env }); } catch (e) {
		if (e instanceof ProjectWriteError) return { ok: false, status: 422, code: "invalid", field: "path", message: e.message };
		throw e;
	}
	// The entry of the place it moved from would only point at nothing.
	const cur = readProjects(env);
	const stale = cur.list.filter((x) => !existsSync(x.path) && folderHomes(env).some((h) => h.dir === root && h.was.some((d) => samePath(d, x.path))));
	if (stale.length) {
		const list = cur.list.map((x) => (x === stale[0] ? { ...x, path: root } : x)).filter((x) => !stale.slice(1).includes(x));
		writeConfig(userConfigPath(env), { projects: { list, ...(cur.default && list.some((x) => x.name === cur.default) ? { default: cur.default } : {}) } });
	}
	const listed = addProject(root, env);
	const after = await inspect(root);
	return {
		ok: true, project: { root, name: listed.project.name, values: after.values! }, created, agents,
		changed: created || w.configChanged || w.made.length > 0 || listed.added || stale.length > 0, secrets: after.folder?.secrets ?? [],
	};
}

/** Every folder copy capcomd keeps: where its folder is, and where it was. */
function folderHomes(env: Env): Array<{ dir: string; repo: string; was: string[] }> {
	const at = homeFile("folders", withProcessHome(env));
	let names: string[] = [];
	try { names = readdirSync(at); } catch { return []; }
	return names.flatMap((n) => {
		try {
			const r = JSON.parse(readFileSync(join(at, n, "folder.json"), "utf8"));
			return typeof r.dir === "string" && typeof r.repo === "string" ? [{ dir: r.dir, repo: join(at, n, basename(r.repo)), was: Array.isArray(r.was) ? r.was.filter((x: unknown) => typeof x === "string") : [] }] : [];
		} catch { return []; }
	});
}

/** What a listed project is, for the app: only a folder, gone from where it was, and the copies its earlier threads used. */
export function folderListing(path: string, repo: string | null, env: Env): { folder: boolean; missing: boolean; earlier: string[] } {
	const homes = folderHomes(env).filter((h) => h.dir === path || h.dir === real(path));
	return { folder: !!folderAt(path, env) || (!existsSync(path) && homes.length > 0), missing: !existsSync(path), earlier: homes.map((h) => h.repo).filter((r) => r !== repo) };
}
