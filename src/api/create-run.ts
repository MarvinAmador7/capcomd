// runs.create (POST /v1/runs): start a run exactly as `capcomd run --detach <goal>` does when typed in the project's
// directory. The daemon runs that command itself, so the CLI stays the one place that resolves profiles, the planner,
// the engine and the background process; this file only decides the directory and environment it runs in.
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { defaultAgentsFile, hasProjectProfiles } from "../utils/home";
import { applyConfig, projectConfigPath, readConfig } from "../config/store";
import { REPO_ENV_KEYS, loadMergeConfig } from "../merge/config";
import { env as envVar } from "../utils/env";
import { selfArgv } from "../utils/self";
import { CreateRunError, type CreateRunInput } from "./source";
import { withSandbox } from "../providers/run-sandbox";
import { sandboxAvailable } from "./run-options";

type Env = Record<string, string | undefined>;

/**
 * Where a run starts and with which settings.
 * - `repo` given: an absolute path to a project checkout (the nearest .capcomd/config.json from it, written by
 *   `capcomd setup project`). The daemon's own repository settings are dropped, so the project's apply in full (then
 *   the user's ~/.capcomd/config.json fills gaps, as for any CLI command); a project that names a sandbox
 *   (CAPCOMD_SANDBOX in its config) gets it over the daemon's; the run starts in that directory, so the
 *   project's agent profiles and run defaults (checks, reviewer, target) apply too.
 * - `repo` omitted: the daemon's own settings and directory, when they name a repository (CAPCOMD_REPO).
 * Either way, no repository is a CreateRunError: a run without one would only record dry-run merges.
 * `sandbox` (POST /v1/runs `sandbox`): the run's own CAPCOMD_SANDBOX, in this one command's environment (the CLI also
 * gets `--sandbox`, which records it with the run for the engine); the daemon's own setting is never changed.
 */
export function launchContext(repo: string | undefined, base: Env = process.env, cwd = process.cwd(), o: { sandbox?: string } = {}): { cwd: string; env: Env; repo: string } {
	const ctx = contextFor(repo, base, cwd);
	return o.sandbox ? { ...ctx, env: withSandbox(ctx.env, o.sandbox) } : ctx;
}
function contextFor(repo: string | undefined, base: Env, cwd: string): { cwd: string; env: Env; repo: string } {
	if (repo === undefined) {
		const r = envVar("REPO", base);
		if (!r) throw new CreateRunError("repo is required: this daemon has no default repository (CAPCOMD_REPO, e.g. in ~/.capcomd/config.json). Pass repo, the absolute path of a project checkout set up with `capcomd setup project`.");
		return { cwd, env: { ...base }, repo: r };
	}
	if (!isAbsolute(repo)) throw new CreateRunError(`repo must be an absolute path, got ${JSON.stringify(repo)}`);
	const dir = resolve(repo);
	if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new CreateRunError(`repo ${dir} is not a directory on this machine`);
	const project = projectConfigPath(dir, base);   // never capcomd's own ~/.capcomd/config.json
	if (!project) throw new CreateRunError(`${dir} is not a capcomd project (no .capcomd/config.json in it or above it). Run \`capcomd setup project\` in it first.`);
	const env: Env = { ...base };
	for (const k of REPO_ENV_KEYS) { delete env[`CAPCOMD_${k}`]; delete env[`RELAY_${k}`]; }
	// So does the project's sandbox: a run of a project that names one runs there, not on the daemon's CAPCOMD_SANDBOX.
	const projEnv = readConfig(project).env ?? {};
	if (projEnv.CAPCOMD_SANDBOX || projEnv.RELAY_SANDBOX) { delete env.CAPCOMD_SANDBOX; delete env.RELAY_SANDBOX; }
	// The project's own profiles (.capcomd/agents.json or .capcomd/profiles/, which the CLI finds from its directory) win
	// over the daemon's file.
	if (hasProjectProfiles(dir)) { delete env.CAPCOMD_AGENTS_FILE; delete env.RELAY_AGENTS_FILE; }
	// CAPCOMD_NO_CONFIG (tests) skips the user's settings, never the project the request named.
	if (base.CAPCOMD_NO_CONFIG) { for (const [k, v] of Object.entries(readConfig(project).env ?? {})) if (env[k] === undefined && typeof v === "string") env[k] = v; }
	else applyConfig(env, dir);
	// Where capcomd keeps its clones is this machine's, not the project's: the daemon's (CAPCOMD_WORKDIR) stays unless the
	// project names its own (else a scratch setup's clones land in ~/.capcomd/work).
	for (const k of ["CAPCOMD_WORKDIR", "RELAY_WORKDIR"]) if (env.CAPCOMD_WORKDIR === undefined && env.RELAY_WORKDIR === undefined && base[k] !== undefined) env[k] = base[k];
	const r = envVar("REPO", env);
	if (!r) throw new CreateRunError(`${project} names no repository (CAPCOMD_REPO). Run \`capcomd setup project\` in ${dir}.`);
	return { cwd: dir, env, repo: r };
}

/**
 * The env the daemon itself evaluates a run of `repo` in (GET /v1/run-options?repo=): the launch env, with the agents
 * file the CLI finds from the project's directory named explicitly (this process's directory is not the project's).
 */
export function projectSource(repo: string, base: Env = process.env): Env {
	const ctx = launchContext(repo, base);
	return { ...ctx.env, CAPCOMD_AGENTS_FILE: envVar("AGENTS_FILE", ctx.env) ?? defaultAgentsFile(ctx.env, ctx.cwd) };
}

/** The forge a run's settings name (`merge.forge`), or null; a config the CLI would refuse anyway names none here. */
function forgeNamed(env: Env): string | null {
	try { return loadMergeConfig(env)?.forge ?? null; } catch { return null; }
}

/** The CLI errors that mean "not like this" (422), as opposed to a daemon fault. */
const REFUSALS = new Set(["usage", "config", "not_found", "conflict"]);

/**
 * Run `capcomd run --detach --json` for `input` and wait for it to hand the run to its background process (a second or
 * two: it checks the profile and the engine, then forks). Resolves with the run's repository.
 */
export async function startDetachedRun(input: CreateRunInput & { runId: string }, o: { env?: Env; cwd?: string; timeoutMs?: number; sandboxCheck?: typeof sandboxAvailable; spawn?: typeof spawn } = {}): Promise<{ repo: string; log: string | null }> {
	if (input.profile && input.driver) throw new CreateRunError("profile and driver can't be combined: driver runs the project's planner agent, which picks its own workers; send one of them");
	if (input.profile && input.effort) throw new CreateRunError("profile and effort can't be combined: effort is the planner agent's (the driver's), and profile runs one agent of that profile, with no planner");
	if (input.profile && input.model) throw new CreateRunError("profile and model can't be combined: model is the planner agent's (the driver's), and profile runs one agent of that profile, with no planner");
	if (input.profile && input.planner) throw new CreateRunError("profile and planner can't be combined: planner runs a planner agent, which picks its own workers; send one of them", "planner");
	if (input.profile && input.tag?.length) throw new CreateRunError("profile and tag can't be combined: profile runs that one agent, with no planner", "tag");
	if (input.profile && input.fork) throw new CreateRunError("profile and fork can't be combined: a fork starts a planner with the other conversation, and profile runs one agent with no planner", "fork");
	const ctx = launchContext(input.repo, o.env ?? process.env, o.cwd ?? process.cwd(), { ...(input.sandbox ? { sandbox: input.sandbox } : {}) });
	if (input.sandbox) {
		const s = await (o.sandboxCheck ?? sandboxAvailable)(input.sandbox, ctx.env);
		if (!s.available) throw new CreateRunError(`sandbox ${input.sandbox} isn't available: ${s.reason}`);
	}
	// The forge the project names (CAPCOMD_MERGE_FORGE) must be one of this daemon's active forges (plugin API §7.1): a
	// 422 now, not a failed merge later.
	const off = await (await import("../plugins/forges")).inactiveForge(forgeNamed(ctx.env));
	if (off) throw new CreateRunError(`${off.message}. ${off.hint}`);
	const [cmd, ...args] = selfArgv("run", "--detach", "--json", "--run-id", input.runId,
		...(input.targetBranch ? [`--target-branch=${input.targetBranch}`] : []), ...(input.profile ? [`--profile=${input.profile}`] : []), ...(input.planner ? [`--planner=${input.planner}`] : []),
		...(input.driver ? [`--planner-provider=${input.driver}`] : []), ...(input.effort ? [`--planner-effort=${input.effort}`] : []), ...(input.model ? [`--planner-model=${input.model}`] : []), ...(input.tag ?? []).map((x) => `--tag=${x}`), ...(input.files ?? []).map((f) => `--file=${f.id}`), ...(input.skills ?? []).map((s) => `--skill=${s}`), ...(input.fork ? [`--fork=${input.fork.runId}${input.fork.agentId ? `/${input.fork.agentId}` : ""}`] : []), ...(input.sandbox ? [`--sandbox=${input.sandbox}`] : []),
		...(input.base !== undefined ? [`--base=${input.base}`] : []), ...(input.goalBranch === false ? ["--no-goal-branch"] : input.goalBranch !== undefined ? [`--goal-branch=${input.goalBranch}`] : []),
		...(input.plugins ? (await import("../plugins/run-config")).pluginConfigFlags(input.plugins) : []), "--", input.goal);
	const G = await import("../merge/goal");
	const known = G.recentBranches(ctx.repo);
	const child = (o.spawn ?? spawn)(cmd!, args, { cwd: ctx.cwd, env: { ...ctx.env, ...(known ? { CAPCOMD_RUN_BRANCHES: JSON.stringify(known) } : {}) } as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
	let stdout = "", stderr = "";
	child.stdout!.on("data", (b) => { stdout += b; });
	child.stderr!.on("data", (b) => { stderr += b; });
	const timeoutMs = o.timeoutMs ?? 60_000;
	const code = await new Promise<number | null>((done, fail) => {
		const t = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`capcomd run did not start the run within ${timeoutMs / 1000}s`)); }, timeoutMs);
		child.on("error", (e) => { clearTimeout(t); fail(e); });
		child.on("exit", (c) => { clearTimeout(t); done(c); });
	});
	let j: any = null;
	try { j = JSON.parse(stdout.trim().split("\n").pop() ?? ""); } catch { /* not JSON: reported below */ }
	if (known) {
		// The next run of this project mustn't pick the branch this one is about to make; then the list as it is.
		if (typeof j?.goalBranch === "string") G.rememberBranches(ctx.repo, { ...known, branches: [...known.branches, j.goalBranch] });
		void (async () => {
			const merge = loadMergeConfig(ctx.env);
			const l = await G.listBranches({ remote: ctx.repo, merge, cwd: ctx.cwd });
			G.rememberBranches(ctx.repo, { ...l, branches: [...new Set([...l.branches, ...(typeof j?.goalBranch === "string" ? [j.goalBranch] : [])])] });
		})().catch(() => {});
	}
	if (code === 0 && j?.ok && j.runId === input.runId) return { repo: ctx.repo, log: typeof j.log === "string" ? j.log : null };
	const e = j?.error as { code?: string; message?: string; hint?: string; reason?: string } | undefined;
	// A refusal about the base or the goal branch names the body field it's about (the setup screen shows it there).
	// A refusal of the chosen planner (it can't plan, its login, its trust) names it (capability runs.planner).
	const field = e?.reason === "base" || e?.reason === "goalBranch" || e?.reason === "fork" ? e.reason : input.planner && e?.message?.includes(`profile ${input.planner} `) ? "planner" : undefined;
	if (e?.code && REFUSALS.has(e.code)) throw new CreateRunError(`${e.message ?? "capcomd run refused the run"}${e.hint && !e.hint.includes("--help") ? ` ${e.hint}` : ""}`, field);
	throw new Error(`capcomd run failed to start the run (exit ${code}): ${(e?.message ?? (stderr.trim() || stdout.trim())).slice(-500)}`);
}
