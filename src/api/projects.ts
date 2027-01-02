// GET /v1/projects/inspect and POST /v1/projects (capability projects.setup): set up a folder the app's user picked as a
// capcomd project, without Terminal. Inspect says what the form needs (the checkout, its origin, branches, a check, the
// agents and how each logs in) and what blocks setup, each in a daemon-written sentence with a stable code; the POST
// checks every answer again and writes what `capcomd setup project` writes, through the same code
// (src/config/project-setup.ts), then adds the folder to capcomd's projects. Only GitHub checkouts: the repository is
// always the checkout's origin, never a URL the client sends.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
	githubRepoOf, gitRoot, httpsRemote, isUserConfigDir, originHead, originUrl, planProject, budgetCap, projectValues, ProjectWriteError,
	remoteBranches, suggestCheck, writeProject, type ProjectValues,
} from "../config/project-setup";
import { isAppleProject } from "../config/apple-project";
import { accountHome } from "../config/account-home";
import { addProject, nameFor, readProjects, samePath } from "../config/projects";
import { projectConfigPath, readConfig } from "../config/store";
import { env as envVar } from "../utils/env";
import { FOLDER_BRANCH } from "../folders/store";
import { folderAround, folderFacts, folderListing, holdsHome, type FolderFacts } from "./folder-projects";
import * as G from "../merge/goal";
import { listBranches, type BranchListing } from "../merge/goal";

type Env = Record<string, string | undefined>;
/** contract.ts BranchName's pattern (importing contract.ts from here makes an import cycle through source.ts). */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*[./]$)[A-Za-z0-9._/-]{1,200}$/;
/** A row of GET /v1/logins (src/api/settings.ts LoginState). */
type LoginState = { provider: "claude" | "codex" | "fx"; sandbox: string; loggedIn: boolean; how: "plan" | "api_key" | null };
/** The AIs a project can have workers for. fx (capability projects.setup lists it): a Vercel or Grok plan login, or AI_GATEWAY_API_KEY, as GET /v1/logins?provider=fx says. */
export const SETUP_AGENTS = ["claude", "codex", "fx"] as const;
export type SetupAgent = (typeof SETUP_AGENTS)[number];
const AGENT_LABEL: Record<SetupAgent, string> = { claude: "Claude Code", codex: "Codex", fx: "fx" };
export type ProblemCode = "not_found" | "not_git" | "home" | "no_origin" | "not_github";
export interface ProjectProblem { code: ProblemCode; message: string }
export interface ProjectAgent {
	provider: SetupAgent; label: string; loggedIn: boolean; auth: "subscription" | "apikey";
	places: Array<{ sandbox: string; loggedIn: boolean; how: "plan" | "api_key" | null }>;
}
export interface ProjectInspection {
	path: string; root: string | null; name: string | null; configured: boolean; values: ProjectValues | null;
	repo: string | null; github: string | null; ghReady: boolean; defaultBranch: string | null; branches: string[]; suggestedCheck: string;
	suggestedMode: "pr" | "direct"; suggestedAgents: SetupAgent[]; agents: ProjectAgent[]; budgetAsked: boolean; problems: ProjectProblem[];
	/** Capability projects.folder: it can be opened (or is open) as only a folder. null when it can't, or needn't. */
	folder: FolderFacts | null;
}
export interface ProjectSetupInput {
	path: string; mode: "pr" | "direct"; target: string;
	/** Omitted: the project's current check when it's set up, else inspect's suggestedCheck ("" for none). */
	check?: string;
	agents: SetupAgent[]; budgetUsd?: number; expect?: { repo?: string | null };
	/** Make sure the checkout's .gitignore ignores .capcomd/ (appended once; nothing when git already ignores it). */
	gitignore?: boolean;
}
export type SetupOutcome =
	| { ok: true; project: { path: string; root: string; name: string; configured: true; values: ProjectValues }; changed: boolean; event: { text: string; data: { mode: string; target: string; check: string; agents: SetupAgent[]; budgetUsd: number | null; gitignored: boolean } } }
	| { ok: false; status: 409 | 422; code: "conflict" | "invalid"; message: string; field?: string; problem?: ProblemCode; repo?: string | null };

export interface ProjectDeps {
	/** The daemon's environment (CAPCOMD_HOME: where capcomd's user config and project list are). */
	env: Env;
	/** GET /v1/logins: who each agent logs in as, per place. */
	logins: () => Promise<LoginState[]>;
	/** The user's own login at the forge that publishes is on the daemon's machine (the daemon: `publishLogin`, for GitHub
	 *  `gh auth status`): inspect's `ghReady` (PR mode needs it), and publishing. */
	ghReady: () => Promise<boolean>;
}

export interface KnownProject { name: string; path: string; default: boolean; repo: string | null; apple: boolean; folder: boolean; missing: boolean; earlier: string[] }
/** GET /v1/projects/known: capcomd's project list (capcomd's user config), as it is. */
export function knownProjects(deps: Pick<ProjectDeps, "env">): KnownProject[] {
	const p = readProjects(deps.env);
	return p.list.map((x) => {
		const repo = configuredRepo(x.path, deps.env);
		return { name: x.name, path: x.path, default: x.name === p.default, repo, apple: isAppleProject(x.path), ...folderListing(x.path, repo, deps.env) };
	});
}

/** The repository a checkout's runs use, from its own config; null when it names none (or can't be read). */
function configuredRepo(path: string, env: Env): string | null {
	try {
		const config = projectConfigPath(path, env);
		return (config && envVar("REPO", readConfig(config).env ?? {})) || null;
	} catch { return null; }
}

export const tilde = (p: string, env: Env) => { const h = resolve(env.HOME ?? homedir()); return p === h ? "~" : p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p; };
/** The home directory: capcomd's own settings live there, so it's never a project. */
/** The home directory (HOME's or the account's own, from the account database: Bun's userInfo follows HOME): capcomd's
 *  own settings live there, so it's never a project. When the account's home can't be found, any folder might be it,
 *  so every folder counts as one (fail closed). */
export const isHome = (p: string, env: Env, account: () => string | null = accountHome) => {
	if (samePath(p, env.HOME ?? homedir()) || isUserConfigDir(p, env)) return true;
	const a = account();
	return a === null || samePath(p, a);
};

/** How each agent would log in (a plan login anywhere wins, as GET /v1/logins says), and where it has a login. */
function agentsFrom(logins: LoginState[]): ProjectAgent[] {
	return SETUP_AGENTS.map((provider) => {
		const mine = logins.filter((l) => l.provider === provider);
		const plan = mine.some((l) => l.loggedIn && l.how === "plan"), key = mine.some((l) => l.loggedIn && l.how === "api_key");
		return { provider, label: AGENT_LABEL[provider], loggedIn: plan || key, auth: plan || !key ? "subscription" : "apikey",
			places: mine.map((l) => ({ sandbox: l.sandbox, loggedIn: l.loggedIn, how: l.how })) };
	});
}
const asks = (agents: ProjectAgent[], chosen: readonly string[]) => agents.some((a) => chosen.includes(a.provider) && a.auth === "apikey");

/** GET /v1/projects/inspect: the facts about `path` and what blocks setting it up. Writes nothing. */
export async function inspectProject(path: string, deps: ProjectDeps): Promise<ProjectInspection> {
	const env = deps.env;
	const agents = agentsFrom(await deps.logins().catch(() => []));
	const suggestedAgents = agents.filter((a) => a.loggedIn).map((a) => a.provider);
	const base: ProjectInspection = {
		path, root: null, name: null, configured: false, values: null, repo: null, github: null, ghReady: false, defaultBranch: null, branches: [],
		suggestedCheck: "", suggestedMode: "direct", suggestedAgents: suggestedAgents.length ? suggestedAgents : ["claude"], agents, budgetAsked: false, problems: [], folder: null,
	};
	base.budgetAsked = asks(agents, base.suggestedAgents);
	const dir = resolve(path);
	const shown = tilde(dir, env);
	const isDir = (() => { try { return existsSync(dir) && statSync(dir).isDirectory(); } catch { return false; } })();
	if (!isDir) return { ...base, problems: [{ code: "not_found", message: `${shown} isn't a folder on this Mac. Choose your repository's folder.` }] };
	if (isHome(dir, env)) return { ...base, problems: [{ code: "home", message: `${shown} is your home folder, where capcomd keeps its own settings. Choose your repository's folder.` }] };
	const opened = folderAround(dir, env);
	// Put on GitHub since: a checkout like any other, ready to be set up as one.
	const hosted = opened && gitRoot(opened.dir) === opened.dir && githubRepoOf(httpsRemote(originUrl(opened.dir)));
	if (opened && !hosted) {
		const folder = await folderFacts(opened.dir, env), known = readProjects(env).list;
		return { ...base, root: opened.dir, name: known.find((x) => samePath(x.path, opened.dir))?.name ?? nameFor(opened.dir, known), configured: folder.opened, values: projectValues(opened.dir, env),
			repo: null, defaultBranch: FOLDER_BRANCH, branches: [FOLDER_BRANCH], suggestedCheck: suggestCheck(opened.dir) ?? "", folder };
	}
	const root = gitRoot(dir);
	const plain = async (at: string) => (holdsHome(at, env) ? null : await folderFacts(at, env).catch(() => null));
	if (!root) {
		const folder = await plain(dir);
		if (holdsHome(dir, env)) return { ...base, problems: [{ code: "home", message: `${shown} holds your home folder or capcomd's own settings. Choose one folder inside it.` }] };
		return { ...base, folder, problems: [{ code: "not_git", message: `${shown} isn't a git checkout. Choose your repository's folder, or clone it first.` }] };
	}
	const at = tilde(root, env);
	const list = readProjects(env).list;
	const out: ProjectInspection = { ...base, root, name: list.find((x) => samePath(x.path, root))?.name ?? nameFor(root, list) };
	if (isHome(root, env)) return { ...out, problems: [{ code: "home", message: `${at} is your home folder, where capcomd keeps its own settings. Choose your repository's folder.` }] };
	const values = projectValues(root, deps.env);
	const origin = originUrl(root);
	const repo = origin ? httpsRemote(origin) : null;
	const github = repo ? githubRepoOf(repo) : null;
	const branches = remoteBranches(root);
	const head = originHead(root);
	const ghReady = github ? await deps.ghReady().catch(() => false) : false;
	const problems: ProjectProblem[] = [];
	if (!repo) problems.push({ code: "no_origin", message: `${at} has no origin remote, so agents have no repository to push to. Add one (\`git remote add origin <url>\`), or choose another checkout.` });
	else if (!github) problems.push({ code: "not_github", message: `${at}'s origin (${repo}) isn't on GitHub. The app sets up GitHub checkouts; set this one up with \`capcomd setup project\` in Terminal.` });
	return {
		// The default branch only when git knows it (origin/HEAD): never a guessed "main". The app asks GET /v1/projects/branches.
		...out, configured: values !== null, values, repo, github, ghReady, defaultBranch: head || null,
		branches: head && !branches.includes(head) ? [head, ...branches] : branches, suggestedCheck: suggestCheck(root) ?? "",
		suggestedMode: ghReady ? "pr" : "direct", problems, folder: problems.length ? await plain(root) : null,
	};
}

/** GET /v1/projects/branches (capability runs.goal_branch): the run setup screen's base menu and goal branch. */
export interface ProjectBranchesQuery { path: string; goal?: string; goalBranch?: string; base?: string }
export interface ProjectBranchesResult {
	/** source: the name of the forge whose service answered (github, or another forge plugin's own), git, or local. */
	path: string; root: string | null; github: string | null; source: string; note: string | null;
	defaultBranch: string | null; branches: string[]; projectTarget: string | null; suggestedBase: string | null;
	suggestedGoalBranch: string | null; goalBranchProblem: string | null; baseProblem: string | null;
}
/** What the branches route reads the remote with (tests pass a stand-in; the daemon: the project's forge, its service
 *  then the remote itself, else the checkout's local refs). */
export type BranchLister = (o: Parameters<typeof listBranches>[0]) => Promise<BranchListing>;

export async function projectBranches(q: ProjectBranchesQuery, deps: ProjectDeps & { listBranches?: BranchLister }): Promise<ProjectBranchesResult> {
	const dir = resolve(q.path);
	const isDir = (() => { try { return existsSync(dir) && statSync(dir).isDirectory(); } catch { return false; } })();
	// Only a folder: capcomd's copy of it has one branch, and nobody picks another.
	if (isDir && folderAround(dir, deps.env)) return {
		path: q.path, root: folderAround(dir, deps.env)!.dir, github: null, source: "local", note: null, defaultBranch: FOLDER_BRANCH, branches: [FOLDER_BRANCH], projectTarget: FOLDER_BRANCH,
		suggestedBase: FOLDER_BRANCH, suggestedGoalBranch: null, goalBranchProblem: null, baseProblem: null,
	};
	const root = isDir ? gitRoot(dir) : null;
	const origin = root ? originUrl(root) : "";
	const github = origin ? githubRepoOf(httpsRemote(origin)) : null;
	// The project's own settings (its .capcomd/config.json env) count, as they do for its runs: its protected branches,
	// and the forge it names (CAPCOMD_MERGE_FORGE), which reads origin's branches (plugin API §7.4).
	const cfgPath = root ? projectConfigPath(root, deps.env) : null;
	const env: Env = { ...deps.env, ...((cfgPath ? readConfig(cfgPath).env : undefined) ?? {}) };
	const listing: BranchListing = root
		? await (deps.listBranches ?? listBranches)({ remote: origin || null, forge: env.CAPCOMD_MERGE_FORGE ?? env.RELAY_MERGE_FORGE ?? null, cwd: root, local: () => ({ defaultBranch: originHead(root) || null, branches: remoteBranches(root, 500) }) })
		: { defaultBranch: null, branches: [], source: "local", note: `${tilde(dir, deps.env)} isn't a git checkout.` };
	if (origin) G.rememberBranches(origin, listing);
	const projectTarget = root ? projectValues(root, deps.env)?.target ?? null : null;
	const suggestedBase = q.base ?? projectTarget ?? listing.defaultBranch;
	const listed = listing.source !== "local" && listing.branches.length > 0;
	const baseProblem = q.base === undefined ? null : (G.baseProblem(q.base) ?? (listed && !listing.branches.includes(q.base) ? `${q.base} isn't a branch of ${github ?? "the repository"}. Pick one of its branches.` : null));
	const goalBranchProblem = q.goalBranch === undefined ? null : (G.goalBranchProblem(q.goalBranch, { base: suggestedBase, env })
		?? (G.collides(q.goalBranch, listing.branches) ? `${q.goalBranch} already exists on the remote (or clashes with a branch there): each run's work lands on a branch of its own. Pick another name.` : null));
	return {
		// The forge's name when its service answered (github, or a forge plugin's own), else git or local.
		path: q.path, root, github, source: listing.source, note: listing.note, defaultBranch: listing.defaultBranch, branches: listing.branches, projectTarget, suggestedBase,
		suggestedGoalBranch: q.goal !== undefined && q.goal.trim() ? G.suggestGoalBranch(q.goal, listing.branches, { defaultBranch: listing.defaultBranch, base: suggestedBase, project: G.projectNames(origin, root) }) : null, goalBranchProblem, baseProblem,
	};
}

const bad = (message: string, field: string, extra: Partial<Extract<SetupOutcome, { ok: false }>> = {}): SetupOutcome => ({ ok: false, status: 422, code: "invalid", message, field, ...extra });

/**
 * POST /v1/projects, after the body's shape was checked: every answer again against the folder as it is now, then the
 * two files, then capcomd's project list.
 */
export async function setUpProject(input: ProjectSetupInput, deps: ProjectDeps): Promise<SetupOutcome> {
	const i = await inspectProject(input.path, deps);
	const p = i.problems[0];
	if (p) return bad(p.message, "path", { problem: p.code });
	const root = i.root!;
	// The folder changed since the client looked: its origin isn't the one the form showed.
	if (input.expect && "repo" in input.expect && (input.expect.repo ?? null) !== i.repo)
		return { ok: false, status: 409, code: "conflict", message: `${tilde(root, deps.env)}'s origin changed since you looked: it's ${i.repo ?? "gone"} now. Look at the folder again before setting it up.`, repo: i.repo };
	if (input.mode === "pr" && !i.ghReady)
		return bad("Pull requests need the GitHub CLI logged in on this Mac (run `gh auth login` in Terminal), so choose direct merges or log in first.", "mode");
	if (!BRANCH.test(input.target)) return bad(`"${input.target.slice(0, 80)}" isn't a branch name capcomd can merge into (letters, digits, ".", "_", "-" and "/").`, "target");
	const agents = SETUP_AGENTS.filter((a) => input.agents.includes(a));
	if (!agents.length || agents.length !== input.agents.length) return bad("Choose Claude Code, Codex and/or fx, once each.", "agents");
	const asked = asks(i.agents, agents);
	if (input.budgetUsd !== undefined && !asked) return bad("None of these agents bills an API key, so there's no spend to cap: leave the budget out.", "budgetUsd");
	if (input.budgetUsd !== undefined && !(Number.isFinite(input.budgetUsd) && input.budgetUsd > 0)) return bad("The spend cap is an amount in USD over 0, or none for no limit.", "budgetUsd");
	const authOf = (a: string) => i.agents.find((x) => x.provider === a)?.auth ?? "subscription";
	// No check sent: keep the one the project has, else the one inspect suggests (possibly none).
	const check = input.check ?? (i.values ? i.values.check : i.suggestedCheck);
	const plan = planProject({ dir: root, repo: i.repo!, mode: input.mode, target: input.target, check, agents, authOf, cap: input.budgetUsd !== undefined ? budgetCap(input.budgetUsd) : null });
	let w, ignored = false;
	try {
		if (input.gitignore) checkGitignore(root);
		w = writeProject(plan, { strict: true, env: deps.env });
		if (input.gitignore) ignored = ignoreCapcomd(root);
	} catch (e) {
		if (e instanceof ProjectWriteError) return bad(e.message, "path");
		throw e;
	}
	const listed = addProject(root, deps.env);
	return {
		ok: true, project: { path: input.path, root, name: listed.project.name, configured: true, values: projectValues(root, deps.env)! },
		changed: w.configChanged || w.made.length > 0 || listed.added || ignored,
		event: {
			text: configuredText({ name: listed.project.name, root, mode: input.mode, target: input.target, agents }, deps.env),
			data: { mode: input.mode, target: input.target, check, agents, budgetUsd: input.budgetUsd ?? null, gitignored: ignored },
		},
	};
}

// ---- .capcomd/ in the checkout's .gitignore (POST /v1/projects `gitignore`) ----
const CAPCOMD_IGNORE = ".capcomd/";
/** The checkout's .gitignore, if it exists, must be a file inside the checkout (no symlink out of it). */
function checkGitignore(root: string) {
	const f = join(root, ".gitignore");
	let st;
	try { st = lstatSync(f); } catch { return; }
	let real: string;
	try { real = realpathSync(f); } catch { real = ""; }
	const top = realpathSync(root);
	if (!real || (real !== join(top, ".gitignore") && !real.startsWith(`${top}/`)))
		throw new ProjectWriteError(`${f} leads outside the checkout (a symlink), so capcomd won't add .capcomd/ to it. Remove the link, or leave .gitignore as it is.`);
	if (!st.isSymbolicLink() && !st.isFile()) throw new ProjectWriteError(`${f} isn't a file, so capcomd can't add .capcomd/ to it.`);
}
/** git already ignores `.capcomd/` in `root` (any .gitignore, info/exclude or the global excludes file). */
export const capcomdIgnored = (root: string) => spawnSync("git", ["check-ignore", "-q", ".capcomd/config.json"], { cwd: root, timeout: 10_000 }).status === 0;
/** Append `.capcomd/` to the checkout's .gitignore (created when missing) unless git ignores it already. True when written. */
export function ignoreCapcomd(root: string): boolean {
	if (capcomdIgnored(root)) return false;
	const f = join(root, ".gitignore");
	const cur = existsSync(f) ? readFileSync(f, "utf8") : "";
	writeFileSync(f, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${CAPCOMD_IGNORE}\n`);
	return true;
}

/** The audit line on the daemon stream (project.configured): trusted fields only (a project name, a branch name, labels). */
export function configuredText(o: { name: string; root: string; mode: string; target: string; agents: SetupAgent[] }, env: Env): string {
	return `Set up ${o.name} (${tilde(o.root, env)}): ${o.mode === "pr" ? "pull requests" : "direct pushes"} into ${o.target}, with ${o.agents.map((a) => AGENT_LABEL[a]).join(" and ")}.`;
}

/**
 * The user's own login for publishing on this machine (the daemon's ProjectDeps.ghReady): the forge that creates
 * repositories (plugin API §7.4 `publishForge`) says whether its login is here (`login` for `publish`; for GitHub,
 * `gh auth status`). False when no active forge publishes. In `env` (CAPCOMD_GH_CLI names the gh binary).
 */
export async function publishLogin(env: Env = process.env): Promise<boolean> {
	const F = await import("../plugins/forges");
	const forge = await F.publishForge();
	return !!forge && (await F.forgeLogin(forge, { use: "publish" }, { env })).ok;
}
