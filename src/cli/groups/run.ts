// front-run's commands (src/plugins/front/groups.ts): a run, start to end, and what it recorded. Moved as they were
// from src/cli/index.ts's `switch`, one function per command (plugin API §17.2 step 8).
import { spawn } from "child_process";
import { closeSync, existsSync, readFileSync, mkdirSync, openSync, statSync } from "fs";
import { dirname, join } from "path";
import { RelayError, SCHEMA, EXIT } from "../../core/errors";
import { approveTask, assertEngine, generateRunId, getStatus, listEvents, paginate } from "../../core/relay";
import { initDependencies } from "../../dependencies";
import { loadTrace, renderTrace } from "../commands/trace";

/** Which `capcomd run <goal>` path runs by default (ADR-016 step 4). */
export const DEFAULT_RUN_PATH: "recipe" | "legacy" = "recipe";
import { type Cmd, type KernelCommand, usage, out, deepMerge, runTraceAt, saySkipped, RUNS_HERE, RUNS_HERE_HINT } from "./common";

/** `capcomd run` */
async function runCommand({ positionals, values, json }: Cmd): Promise<number> {
  const literal = values["literal-goal"];
  if (values.brief && (!json || literal || positionals[1] !== "review")) usage("Use --brief with capcomd run review <runId> --json.");
  if (values["goal-file"] !== undefined && positionals.length > 1) usage("Pass either a goal or --goal-file PATH.");
  if (!literal && ["list", "inbox", "review"].includes(positionals[1] ?? "")) {
    return (await import("../commands/run-review")).readRuns({ command: "run", positionals, values, json });
  }
  if (values["inspect-only"] || values["require-verified"] || values["require-cases"] || values.vfy !== undefined) usage("Use --vfy, --inspect-only, --require-verified and --require-cases with capcomd run review <runId>.");
  if (values.report && (!(values.profile || values.agent) || (!literal && positionals[1] === "new"))) usage("Use --report with --profile NAME and a goal.");
  // Capability runs.archive: `capcomd run archive|restore <runId>`: an archived run is read-only (its agents take no
  // messages) until it is restored.
  if (!literal && (positionals[1] === "archive" || positionals[1] === "restore") && positionals.length === 3) {
    const P = await import("../../primitives/ops");
    const runId = positionals[2]!;
    const by = (values.by as string | undefined) ?? "operator";
    const r = positionals[1] === "archive" ? await P.archiveRun(runId, by) : await P.restoreRun(runId, by);
    if (json) out(r);
    else console.log(positionals[1] === "archive" ? (r.changed ? `Archived ${runId}: read-only until \`capcomd run restore ${runId}\`.` : `${runId} was already archived.`)
      : (r.changed ? `Restored ${runId}: its agents take messages again.` : `${runId} wasn't archived.`));
    return EXIT.ok;
  }
  if (!literal && positionals[1] === "new" && positionals.length === 2) {
    const { parseBudget } = await import("../../primitives/policy");
    let budget: Record<string, number> = {}; // no budget: the run is unlimited
    try { if (values.budget !== undefined) budget = parseBudget(values.budget); } catch (e) { usage(`--budget: ${(e as Error).message} (e.g. 5 or usd=5,turns=200,wallSeconds=3600)`); }
    const P = await import("../../primitives/ops");
    // Flags win; else the project's `capcomd setup` defaults (.capcomd/config.json "run").
    const d = process.env.CAPCOMD_NO_CONFIG ? {} : (await import("../../config/store")).runDefaults();
    const checks = values["checks-set"] ? P.parseCheckSet(values["checks-set"] as string[]) : (d.checks ?? {});
    const reviewer = (values.reviewer as string | undefined) ?? d.reviewer;
    const target = (values.target as string | undefined) ?? d.target;
    // --goal-branch G --base B: the run's target is G, cut from B (no default base: the operator names both).
    const goalBranch = values["goal-branch"] as string | undefined, base = values.base as string | undefined;
    if ((goalBranch !== undefined || base !== undefined) && (values.target !== undefined || values["target-from"] !== undefined)) usage("--goal-branch/--base replace --target/--target-from: pass one pair");
    // --sandbox NAME: where this run's agents and checks run (recorded with the run); default: the project's.
    const sandbox = values.sandbox !== undefined ? await (await import("../../config/sandbox")).askedSandbox(String(values.sandbox)) : undefined;
    const pluginConfig = await runPluginConfig(values);
    // Its run.creating fires here, where the daemon's plugins aren't (plugin API §6.1).
    saySkipped("capcomd run new", await (await import("../../plugins/unconsulted")).unconsulted("capcomd run new", ["run.creating"], RUNS_HERE, { hint: RUNS_HERE_HINT }), RUNS_HERE);
    const r = await P.runNew({ ...(pluginConfig ? { pluginConfig } : {}), budget, label: values.label as string | undefined, ...(values.goal ? { goal: values.goal as string } : {}), key: values.key as string | undefined, runId: values["run-id"] as string | undefined, checks, ...(reviewer ? { reviewer } : {}), ...(sandbox ? { sandbox } : {}),
      ...(goalBranch !== undefined || base !== undefined ? { ...(goalBranch !== undefined ? { goalBranch } : {}), ...(base !== undefined ? { base } : {}) } : { ...(target ? { target } : {}), ...(values["target-from"] ? { targetFrom: values["target-from"] as string } : {}) }) });
    if (json) out(r); else console.log(r.runId);
    return EXIT.ok;
  }
  let rawGoal = positionals[1];
  if (values["goal-file"] !== undefined) {
    try { rawGoal = readFileSync(values["goal-file"], "utf8").trim(); }
    catch (e) { usage(`Cannot read --goal-file: ${(e as Error).message}`); }
    if (rawGoal.includes("\0")) usage("The goal file must contain plain text.");
  }
  if (!rawGoal) usage("goal required: capcomd run <goal>");
  // --plugin-config name.key=value: the run's per-run plugin settings, checked now (refused before anything starts).
  const pluginConfig = await runPluginConfig(values);
  if (pluginConfig && values.legacy) usage("--plugin-config needs a planner or recipe run (not --legacy)");
  // A planner agent plans real work: --planner P, or on real VMs the profile named "planner" (capcomd setup writes
  // it). The built-in recipe's planner is a placeholder model, so real VMs need --recipe/--legacy to use it.
  const PA = await import("../../recipes/planner-agent");
  // --sandbox NAME: where this run's agents and checks run (recorded with the run), instead of CAPCOMD_SANDBOX.
  // This process (the planner's choice, preflight, the run's driver) sees it as its own CAPCOMD_SANDBOX.
  let runSandbox: string | undefined;
  if (values.sandbox !== undefined) {
    const RS = await import("../../providers/run-sandbox");
    const n = String(values.sandbox).toLowerCase();
    if (!RS.isProviderName(n)) usage(`--sandbox names where the run's agents run: docker or boxd (got ${values.sandbox})`);
    if (values.legacy || (!values.recipe && !values.planner && !values["planner-provider"] && !values["planner-effort"] && !values["planner-model"] && (process.env.CAPCOMD_RUN_PATH ?? DEFAULT_RUN_PATH) === "legacy")) usage("--sandbox needs a planner or recipe run (not --legacy)");
    process.env.CAPCOMD_SANDBOX = n;
    delete process.env.RELAY_SANDBOX;
    runSandbox = n;
  } else if (!values.legacy) {
    // No place named by --sandbox, the environment or the project's or the user's config: Local, as the `localMode`
    // setting has it (This Mac's worktrees, or Docker; src/config/sandbox.ts defaultPlace). Set like --sandbox sets
    // it so this process and the run see it, but not recorded as asked for: a profile's own sandbox.provider still applies.
    const d = await (await import("../../config/sandbox")).defaultPlace({ cwd: process.cwd() });
    if (d) { process.env.CAPCOMD_SANDBOX = d.name; delete process.env.RELAY_SANDBOX; }
  }
  // --planner-provider claude|codex|fx: who drives the run, i.e. the planner agent's provider (src/agents/run-driver.ts).
  const driver = values["planner-provider"] as string | undefined;
  if (driver !== undefined) {
    if (values.recipe || values.legacy) usage("--planner-provider runs a planner agent; don't combine it with --recipe/--legacy");
    if (driver !== "claude" && driver !== "codex" && driver !== "fx") usage(`--planner-provider must be claude, codex or fx (got ${driver})`);
  }
  // --planner-effort LEVEL: the planner's reasoning effort (one of its provider's levels; checked with the profile).
  const effort = values["planner-effort"] as string | undefined;
  if (effort !== undefined && (values.recipe || values.legacy)) usage("--planner-effort sets a planner agent's effort; don't combine it with --recipe/--legacy");
  // --planner-model ID: the planner's model (one its provider offers, src/config/models.ts; checked with the profile).
  const plannerModel = values["planner-model"] as string | undefined;
  if (plannerModel !== undefined && (values.recipe || values.legacy)) usage("--planner-model sets a planner agent's model; don't combine it with --recipe/--legacy");
  if (plannerModel !== undefined && !plannerModel.trim()) usage("--planner-model needs a model id");
  // --fork RUN[/AGENT]: the planner starts with that conversation (src/primitives/fork.ts).
  const forkFrom = values.fork !== undefined ? (await import("../../primitives/fork")).parseFork(String(values.fork)) : null;
  if (forkFrom && (values.recipe || values.legacy || values.profile || values.agent)) usage("--fork starts a planner agent; don't combine it with --recipe/--legacy/--profile");
  const realVms = (await import("../../providers/registry")).realSandbox();
  // --profile NAME without a planner and without --recipe/--legacy (or CAPCOMD_RUN_PATH): a run of one agent of that
  // profile (src/recipes/single-agent.ts), which is what POST /v1/runs `profile` (the desktop's Team launcher) asks for.
  const agentFlag = (values.profile ?? values.agent) as string | undefined;
  const single = !!agentFlag && values.planner === undefined && driver === undefined && effort === undefined && plannerModel === undefined && !values.recipe && !values.legacy && !process.env.CAPCOMD_RUN_PATH;
  if (values.report && (!single || values["goal-branch"] || values.base)) usage("--report requires one --profile and no goal branch or base");

  let planner: string | null = null;
  if (values.planner !== undefined) {
    if (values.recipe || values.legacy) usage("--planner runs a planner agent; don't combine it with --recipe/--legacy");
    planner = PA.plannerProfile(values.planner as string);
    if (!planner) throw PA.noPlannerError(values.planner as string);
  } else if (forkFrom || driver !== undefined || effort !== undefined || plannerModel !== undefined || (!single && !values.recipe && !values.legacy && !process.env.CAPCOMD_RUN_PATH && realVms)) {
    planner = PA.plannerProfile();
    if (!planner) throw PA.noPlannerError();
  }
  // On This Mac the checks run with their own PATH, not the shell's: a project check whose program isn't on it could
  // never start, and the run would only say so at its first verify, after its agents' work. Refused here, in one line,
  // before the run is created or detached. Only This Mac: another sandbox's checks run in its own machines.
  if ((planner || single) && !process.env.CAPCOMD_NO_CONFIG) {
    let place: string | null = null;
    try { place = (await import("../../providers/registry")).sandboxName(process.env); } catch { /* an unknown sandbox is refused below */ }
    const checks = place === "host" ? ((await import("../../config/store")).runDefaults().checks ?? {}) : {};
    const [m, ...more] = Object.keys(checks).length ? await (await import("../../merge/verify")).hostChecksMissing(checks, process.env) : [];
    if (m) {
      const cmd = m.command.length > 200 ? `${m.command.slice(0, 200)}…` : m.command;
      throw new RelayError("config", `the project's check "${m.check}" can't start on This Mac: ${m.program} isn't on the PATH its checks run with (\`${cmd.replace(/\s+/g, " ")}\`)${more.length ? `; nor can ${more.map((x) => `"${x.check}" (${x.program})`).join(", ")}` : ""}`,
        `Install ${m.program} where the checks find it (e.g. /usr/local/bin), name another command for the check (run.checks in .capcomd/config.json), or run elsewhere (--sandbox docker).`);
    }
  }
  // --file PATH (or the id POST /v1/files gave): files that go to the agent with the goal, kept outside the repository.
  const files = await (await import("../files-arg")).filesArg(values.file as string[] | undefined);
  if (files.length && !planner && !single) usage("--file needs a planner or --profile run");
  // --skill NAME: skills that go to the agent with the goal, as `capcomd send --skill` sends them with a message.
  const skillNames = (values.skill as string[] | undefined) ?? [];
  if (skillNames.length && !planner && !single) usage("--skill needs a planner or --profile run");
  const S = await import("../../agents/skills"), { projectDirOf } = await import("../../config/projects");
  const picked = await S.resolveSkills(skillNames, { read: (n) => S.readSkill(n, projectDirOf(process.cwd()) ?? process.cwd()), listedBy: "`capcomd skills`" });
  if ("error" in picked) usage(picked.error);
  // --tag NAME: the goal is written to these of the project's team, who answer it; the planner stays free.
  const tag = [...new Set((values.tag as string[] | undefined) ?? [])];
  if (tag.length) {
    if (!planner) usage("--tag needs a planner run: --profile NAME alone runs that one agent");
    const P = await import("../../profiles");
    for (const name of tag) {
      if (name === planner) usage(`${name} leads this run: leave out --tag to write to them`);
      try { if (!P.resolveAgent(name).spec) throw new Error(`no profile ${name}`); } catch (e) { throw new RelayError("config", (e as Error).message, "Tag a profile of this project (capcomd profiles)."); }
    }
  }
  // The planner agent's ref: its profile, with the provider swapped when --planner-provider names another.
  let plannerRef = planner;
  if (planner && (driver || effort || plannerModel)) {
    const RD = await import("../../agents/run-driver");
    const p = (driver as "claude" | "codex" | "fx" | undefined) ?? RD.profileProvider(planner);
    const d = RD.plannerDriver(p, planner, process.env, effort, undefined, plannerModel);
    if (!d.ok && (d.code === "effort" || d.code === "model")) usage(d.reason);
    if (!d.ok) throw new RelayError("config", `${p} can't drive this run: ${d.reason}`, `Log in with \`capcomd auth login ${p}\` (or set its API key), or leave out --planner-provider to use the planner profile's own provider.`);
    plannerRef = d.ref;
  }
  if (planner && (values.profile || values.agent || (values.set as string[] | undefined)?.length || values.overrides)) usage("--profile/--set pick the run's one agent (or the worker of the built-in recipe); a planner agent picks its own workers (from its profile's children.allowedChildProfiles)");
  // The checks the planner's spawn makes (its profile, the env snapshot its CLI needs on this run's sandbox, egress),
  // made before the run is created or detached: a run whose planner can't start is refused with the reason here,
  // instead of starting and then sitting with no agent.
  // A --sandbox beats the planner profile's sandbox.provider, as it does at the spawn.
  if (plannerRef) (await import("../../primitives/ops")).spawnChecks(plannerRef, process.env, { runChose: !!runSandbox });
  // --profile/--agent NAME [--set k=v …] [--overrides JSON] [--operator]: the run's one agent, or (--recipe/--legacy)
  // the goal directive the planner/worker/preflight read. Overrides may only narrow the profile unless --operator.
  const sets = (values.set as string[] | undefined) ?? [];
  if ((sets.length || values.overrides || values.operator) && !agentFlag) usage("--set/--overrides/--operator need --profile NAME");
  let goal = rawGoal;
  let agentRef: string | null = null;
  if (agentFlag) {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(agentFlag)) usage(`invalid --profile ${agentFlag}`);
    const P = await import("../../profiles");
    let set: Record<string, unknown> = {};
    try {
      if (values.overrides) set = JSON.parse(values.overrides as string);
      set = deepMerge(set, P.parseSetPairs(sets));
    } catch (e) { usage(`bad override: ${(e as Error).message}`); }
    const ref = P.encodeAgentRef(agentFlag, { set, operator: !!values.operator });
    try { P.resolveAgent(ref); } catch (e) { throw new RelayError("config", (e as Error).message, "Overrides may only narrow the profile (fewer turns/budget/tools/egress, stricter sandbox, smaller children limits); pass --operator to widen deliberately."); }
    agentRef = ref;
    if (!single && !/^\s*\[agent:/i.test(rawGoal)) goal = `[agent:${ref}] ${rawGoal}`;
  }
  // A run of one agent gets the same checks as a planner's before it is created or detached (its profile, the env
  // snapshot its CLI needs on this run's sandbox, egress): one that can't start is refused here.
  if (single && agentRef) {
    (await import("../../primitives/ops")).spawnChecks(agentRef, process.env, { runChose: !!runSandbox });
    // Its login in this run's sandbox (plan logins are per sandbox), as GET /v1/run-options checks a planner's.
    const spec = (await import("../../profiles")).resolveAgent(agentRef).spec;
    if (spec && realVms) {
      const { credentialReady } = await import("../../agents/run-driver");
      const R = await import("../../providers/registry");
      const name = R.sandboxName(process.env);
      const where = R.isListedProvider(name) ? { name, label: R.PROVIDER_LABEL[name] } : undefined;
      const c = credentialReady(spec.provider, spec.auth, process.env, where);
      if (!c.ready) throw new RelayError("config", `profile ${agentFlag} can't start: ${(c.reason ?? "no login").replace(/\.?$/, ".")}`, "Log its agent in for this sandbox (or set its API key), or pick another profile.");
    }
  }
  // Without a planner agent the run is recipe-hierarchical's (--recipe, --legacy, CAPCOMD_RUN_PATH): once its flags are
  // checked, refused while that plugin is off, before the run is created or detached.
  const recipe = planner || single ? null : await (await import("../../plugins/recipe-hierarchical")).hierarchicalRecipe();
  // Humans only (scripts and --json callers read stdout; stderr isn't a terminal for them).
  if (!planner && !single && process.stderr.isTTY) console.error(`capcomd run ${realVms ? "--recipe" : "without a planner agent"} plans with a placeholder model (the same generic tasks for any goal) and judges nothing. For real work: --planner <profile> (capcomd setup writes one named "planner"), or the primitives (run new, spawn, verify, merge).`);
  const runId = (values["run-id"] as string | undefined) ?? generateRunId();
  if (values.detach && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) usage("Invalid detached run ID.");
  let targetBranch = values["target-branch"] as string | undefined;
  await assertEngine();
  const fork = forkFrom ? await (await import("../../primitives/fork")).readFork(forkFrom) : null;
  if (fork?.repo) {
    const remote = (await import("../../merge/config")).loadMergeConfig()?.remote;
    if (remote && !(await import("../../agents/workspace")).sameRepo(fork.repo, remote)) throw new RelayError("usage", `run ${forkFrom!.runId} is of another repository (${fork.repo})`, "Fork it from its own project.", { code: "fork" });
  }
  // A project that is only a folder: agents get it as it is now (src/folders/store.ts). The background process of a
  // detached run starts from what its launcher just took.
  if (process.env.CAPCOMD_RUN_BRANCH_CHECKED !== runId) {
    try { await (await import("../../folders/store")).refreshFolder((await import("../../merge/config")).loadMergeConfig()?.remote); }
    catch (e) { throw new RelayError("config", (e as Error).message, "Open the project's folder again."); }
  }
  // A planner run gets a goal branch (unless --no-goal-branch): cut from the base the user picked (--base; with a goal
  // branch, --target-branch names the base too), else the project's target, else origin's default branch. Decided
  // here, before the run detaches, so a base nobody can determine is refused now (never a made-up "main").
  let goalBranch: { branch: string; base: string } | null = null;
  if (values["no-goal-branch"] && (values["goal-branch"] !== undefined || values.base !== undefined)) usage("--no-goal-branch can't be combined with --goal-branch or --base");
  if (values["goal-branch"] !== undefined && !planner && !single) usage("--goal-branch needs a planner run or a run of one --profile (the built-in recipe merges into its target)");
  // The built-in recipe has no goal branch: its work merges into the base it was given.
  if (!planner && !single && values.base !== undefined) {
    if (targetBranch !== undefined && targetBranch !== values.base) usage("--base and --target-branch name different branches");
    targetBranch = values.base as string;
  }
  if ((planner || single) && !values.report && !values["no-goal-branch"]) {
    if (values.base !== undefined && targetBranch !== undefined && values.base !== targetBranch) usage("--base and --target-branch name different branches: with a goal branch, pass only --base");
    const G = await import("../../merge/goal");
    const { env: envVar } = await import("../../utils/env");
    const cfg = (await import("../../merge/config")).loadMergeConfig();
    const d = process.env.CAPCOMD_NO_CONFIG ? {} : (await import("../../config/store")).runDefaults();
    // A run resumed with its id keeps the goal branch it has (read without creating the run's scope).
    const { GOAL_KV } = await import("../../primitives/ops");
    const pv: any = (await (await import("../../core/relay")).existingActor("scope", [runId]).then((x) => x?.kvGet({ k: GOAL_KV }) ?? null).catch(() => null))?.value;
    const prior = typeof pv?.branch === "string" && typeof pv?.base === "string" ? { branch: pv.branch as string, base: pv.base as string } : undefined;
    // The project's forge says which branches exist (its service, else the remote itself: plugin API §7.4).
    // The background process of a detached run: its launcher just asked the remote, and creating the branch checks again.
    const asked = process.env.CAPCOMD_RUN_BRANCH_CHECKED === runId && values["goal-branch"] !== undefined && values.base !== undefined;
    delete process.env.CAPCOMD_RUN_BRANCH_CHECKED;
    // From the daemon: the branches it listed for the composer a moment ago (src/api/create-run.ts).
    const listing = (() => { try { return JSON.parse(process.env.CAPCOMD_RUN_BRANCHES ?? "null"); } catch { return null; } })();
    delete process.env.CAPCOMD_RUN_BRANCHES;
    // A fork starts where the other conversation's work is: the first of its branches the remote still has.
    let forkBase: string | null = null;
    if (fork && !asked && values.base === undefined && targetBranch === undefined && cfg?.remote) {
      const has = async (l: { branches: string[] } | null) => fork.bases.find((b) => l?.branches.includes(b)) ?? null;
      forkBase = await has(listing);
      if (forkBase !== (fork.bases[0] ?? null)) forkBase = await has(await G.listBranches({ remote: cfg.remote, merge: cfg, cwd: process.cwd() }));
    }
    const r = asked ? { goalBranch: values["goal-branch"] as string, base: values.base as string } : await G.resolveGoalBranch({ listing, runId,
      goal: rawGoal, base: (values.base as string | undefined) ?? targetBranch ?? prior?.base ?? forkBase, goalBranch: (values["goal-branch"] as string | undefined) ?? prior?.branch ?? null,
      projectTarget: d.target ?? envVar("MERGE_TARGET") ?? null, remote: cfg?.remote ?? null, merge: cfg, cwd: process.cwd(), reuse: prior?.branch ?? (values["goal-branch"] as string | undefined) ?? null,
    });
    goalBranch = { branch: r.goalBranch, base: r.base };
    targetBranch = undefined;
  }

  // Its driver (this process, or the one it starts in the background, which asks again) creates the run and spawns its
  // planner: their run.creating, profile.resolved and agent.spawning fire there, where the daemon's plugins aren't
  // (plugin API §6.1).
  saySkipped("capcomd run", await (await import("../../plugins/unconsulted")).unconsulted("capcomd run", ["run.creating", "profile.resolved", "agent.spawning"], RUNS_HERE, { hint: RUNS_HERE_HINT }), RUNS_HERE);
  if (values.detach) {
    const dir = join((await import("../../utils/home")).stateDir(), "runs");
    mkdirSync(dir, { recursive: true });
    const log = join(dir, `${runId}.ndjson`);
    const goalInput = values["goal-file"] !== undefined
      ? ["--goal-file", (await import("../commands/goal-input")).pinGoal(dir, runId, goal)]
      : ["--", goal];
    const goalArgs = goalBranch ? ["--goal-branch", goalBranch.branch, "--base", goalBranch.base] : values["no-goal-branch"] ? ["--no-goal-branch"] : [];
    const [cmd, ...args] = (await import("../../utils/self")).selfArgv("run", "--json", "--literal-goal", "--run-id", runId, ...files.map((f) => `--file=${f.id}`), ...skillNames.map((x) => `--skill=${x}`), ...(targetBranch ? ["--target-branch", targetBranch] : []), ...goalArgs, ...(planner ? ["--planner", planner] : values.recipe ? ["--recipe"] : values.legacy ? ["--legacy"] : []), ...(single ? singleArgs(values) : []), ...(driver ? ["--planner-provider", driver] : []), ...(effort ? ["--planner-effort", effort] : []), ...(plannerModel ? ["--planner-model", plannerModel] : []), ...(forkFrom ? ["--fork", String(values.fork)] : []), ...tag.flatMap((x) => ["--tag", x]), ...(runSandbox ? ["--sandbox", runSandbox] : []), ...(pluginConfig ? (await import("../../plugins/run-config")).pluginConfigFlags(pluginConfig) : []), ...goalInput);
    const fd = openSync(log, "a", 0o600);
    const child = (() => {
      try { return spawn(cmd!, args, { detached: true, stdio: ["ignore", fd, fd], env: { ...process.env, ...(goalBranch ? { CAPCOMD_RUN_BRANCH_CHECKED: runId } : {}) } }); }
      finally { closeSync(fd); }
    })();
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", resolve);
    });
    child.unref();
    if (json) out({ runId, detached: true, log, pid: child.pid, ...(goalBranch ? { goalBranch: goalBranch.branch, base: goalBranch.base } : {}) });
    else console.log(`Started run ${runId} in the background (log: ${log})`);
    return EXIT.ok;
  }

  initDependencies();
  // ADR-016 step 4: the planner→worker→judge flow as a recipe over the primitives, or the
  // legacy hard-wired loop. --recipe/--legacy, else CAPCOMD_RUN_PATH, else the default.
  if (values.recipe && values.legacy) usage("pass at most one of --recipe / --legacy");
  const runPath = values.recipe ? "recipe" : values.legacy ? "legacy" : (process.env.CAPCOMD_RUN_PATH ?? DEFAULT_RUN_PATH);
  if (runPath !== "recipe" && runPath !== "legacy") usage(`CAPCOMD_RUN_PATH must be recipe or legacy, got ${runPath}`);
  if (pluginConfig && !planner && runPath === "legacy") usage("--plugin-config needs a planner or recipe run (not the legacy path)");
  let lineSeq = 0;
  const emit = (type: string, data: Record<string, unknown>, human: string) => {
    const now = Date.now();
    if (json) console.log(JSON.stringify({ schema: SCHEMA, type, runId, seq: ++lineSeq, ts: new Date(now).toISOString(), epochMs: now, agentId: (data.agentId as string | undefined) ?? null, ...data }));
    else console.log(human);
  };
  const result = planner
    ? await PA.runWithPlanner({ goal, runId, targetBranch, emit, ...(files.length ? { files } : {}), ...(picked.skills.length ? { skills: picked.skills } : {}), profile: plannerRef!, ...(fork ? { fork: fork.text } : {}), ...(tag.length ? { tag } : {}), ...(driver ? { driver } : {}), ...(runSandbox ? { sandbox: runSandbox } : {}), ...(goalBranch ? { goalBranch } : {}), ...(pluginConfig ? { pluginConfig } : {}) })
    : single
    ? await (await import("../../recipes/single-agent")).runWithAgent({ goal, runId, targetBranch, emit, ...(files.length ? { files } : {}), ...(picked.skills.length ? { skills: picked.skills } : {}), profile: agentRef!, report: !!values.report, ...(runSandbox ? { sandbox: runSandbox } : {}), ...(goalBranch ? { goalBranch } : {}), ...(pluginConfig ? { pluginConfig } : {}) })
    : runPath === "recipe"
    ? await recipe!.recipe({ goal, runId, targetBranch, emit, ...(runSandbox ? { sandbox: runSandbox } : {}), ...(pluginConfig ? { pluginConfig } : {}) })
    : await recipe!.legacy({ goal, runId, targetBranch, emit });
  if (json) { const now = Date.now(); console.log(JSON.stringify({ schema: SCHEMA, type: "run.result", runId, seq: ++lineSeq, ts: new Date(now).toISOString(), epochMs: now, agentId: null, ok: result.ok, state: result.state })); }
  return result.ok ? EXIT.ok : EXIT.run_failed;
}

/** A run of one agent, detached: its profile flags as given (the background process checks them again). */
function singleArgs(values: Cmd["values"]): string[] {
  const sets = (values.set as string[] | undefined) ?? [];
  return [...(values.report ? ["--report"] : []), "--profile", String(values.profile ?? values.agent), ...sets.flatMap((s) => ["--set", s]), ...(values.overrides ? ["--overrides", String(values.overrides)] : []), ...(values.operator ? ["--operator"] : [])];
}

/** `--plugin-config <plugin>.<key>=<value>` (repeatable), checked against the plugins' per-run settings; null: none. */
async function runPluginConfig(values: Cmd["values"]): Promise<Record<string, Record<string, unknown>> | null> {
  const flags = (values["plugin-config"] as string[] | undefined) ?? [];
  if (!flags.length) return null;
  const RC = await import("../../plugins/run-config");
  return RC.checkRunPluginConfig(RC.parsePluginConfigFlags(flags));
}

/** `capcomd goal` */
async function goalCommand({ positionals, values, json }: Cmd): Promise<number> {
  // capcomd goal <runId> | capcomd goal keep <runId>
  const G = await import("../../primitives/goal");
  if (positionals[1] === "done") {
    const runId = positionals[2] ?? usage("runId required: capcomd goal done <runId> [--summary S]");
    const v = await G.markGoalDone(runId, { by: (values.by as string | undefined) ?? "operator", summary: (values.summary as string | undefined) ?? null });
    if (json) out({ goal: v }); else console.log(`${v.branch} is ready (${v.landed.length} landed). Open a pull request with \`capcomd pr open ${runId}\`.`);
    return EXIT.ok;
  }
  if (positionals[1] === "keep") {
    const runId = positionals[2] ?? usage("runId required: capcomd goal keep <runId>");
    const r = await G.keepGoalBranch(runId, { by: (values.by as string | undefined) ?? "operator" });
    if (json) out(r); else console.log(`Kept ${r.branch} (no pull request).`);
    return EXIT.ok;
  }
  const runId = positionals[1] ?? usage("runId required: capcomd goal <runId>");
  const v = await G.goalView(runId);
  if (json) { out({ goal: v }); return EXIT.ok; }
  const c = v.compare;
  console.log(`Goal branch: ${v.branch} (from ${v.base})  ${v.state}`);
  console.log(c.error ? `Compare: ${c.error}` : `${c.ahead} commit(s) ahead of ${v.base}, ${c.filesTotal} file(s), +${c.added} -${c.removed}`);
  const label = (w: { title?: string | null; task: string; continues?: string[] }) =>
    `${w.title || w.task}${w.continues?.length ? ` (carries on ${w.continues.join(", ")})` : ""}`;
  if (v.landed.length) { console.log("\nLanded:"); for (const l of v.landed) console.log(`  ${l.agentId} ${label(l)}  (${l.review ? (l.review.passed ? "reviewed" : "review failed") : "no reviewer"})`); }
  if (v.notLanded.length) { console.log("\nNot landed:"); for (const n of v.notLanded) console.log(`  ${n.agentId} ${label(n)}: ${n.reason}${n.detail ? ` (${n.detail.split("\n")[0]})` : ""}`); }
  if (v.summary) console.log(`\nPlanner's summary:\n${v.summary}`);
  console.log(v.pullRequest ? `\nPull request: #${v.pullRequest.number}${v.pullRequest.url ? ` ${v.pullRequest.url}` : ""}`
    : v.openPullRequest.available ? `\n${v.openPullRequest.confirm ? `${v.openPullRequest.confirm}\n` : ""}Open a pull request: capcomd pr open ${runId}` : `\n${v.openPullRequest.reason}`);
  return EXIT.ok;
}

/** `capcomd pr` */
async function prCommand({ positionals, values, json }: Cmd): Promise<number> {
  if (positionals[1] !== "open") usage("usage: capcomd pr open <runId>");
  const runId = positionals[2] ?? usage("runId required: capcomd pr open <runId>");
  const G = await import("../../primitives/goal");
  const by = (values.by as string | undefined) ?? "operator";
  // A run whose planner stopped before it finished: ask first on a terminal; --yes otherwise.
  const r = await G.openGoalPullRequest(runId, { by, stopped: values.yes === true }).catch(async (e) => {
    if (!(e instanceof RelayError) || e.reason !== "stopped" || json) throw e;
    const p = (await import("../prompt")).prompter();
    if (!p.interactive || !(await p.confirm(e.message, false))) throw e;
    return G.openGoalPullRequest(runId, { by, stopped: true });
  });
  if (json) out(r);
  else console.log(`${r.created ? "Opened" : "Already open:"} pull request #${r.pullRequest.number} from ${r.branch} into ${r.base}${r.pullRequest.url ? `: ${r.pullRequest.url}` : ""}`);
  return EXIT.ok;
}

/** `capcomd status` */
async function statusCommand({ positionals, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("runId required: capcomd status <runId>");
  // What the daemon is recovering from (after the machine slept), null when nothing is or no daemon can be asked.
  // Asked before and after, as `doctor` does: the answer may have waited the recovery out.
  const { daemonRecovery } = await import("../daemon");
  const before = await daemonRecovery();
  const s = await getStatus(runId);
  const recovery = (await daemonRecovery()) ?? before;
  if (json) out({ run: s, recovery });
  else {
    console.log((await import("../status-text")).statusText(s, recovery).join("\n"));
    const asked = (await import("../status-text")).openQuestionsText(s.runId, s.openQuestions);
    if (asked.length) console.log(`\n${asked.join("\n")}`);
    if (s.tasks.length) {
      console.log(`\nTasks:`);
      for (const t of s.tasks) console.log(`  ${t.taskId}: ${t.state}${t.targetBranch ? ` → ${t.targetBranch}` : ""}`);
    }
    if (s.awaitingApproval.length) console.log(`\nAwaiting approval: ${s.awaitingApproval.join(", ")}  (capcomd approve ${s.runId} <taskId>)`);
    console.log(`\nEvents: ${s.events} total`);
  }
  return EXIT.ok;
}

/** `capcomd inspect` */
async function inspectCommand({ positionals, values, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("capcomd inspect <runId> [agt] [--json] [--follow]");
  if (!positionals[2]) {
    // TUI contract: one bundle (status + tree + trace + events); --follow then streams event lines.
    const bundle = async () => {
      const P = await import("../../primitives/ops");
      const [status, tree, events] = await Promise.all([
        getStatus(runId), P.treeOf(runId).catch(() => ({ runId, root: null, tree: [], totals: null })), listEvents(runId),
      ]);
      const trace = loadTrace(runId) ?? (await runTraceAt(runId));
      const now = Date.now();
      return { type: "inspect.snapshot", runId, ts: new Date(now).toISOString(), epochMs: now, seq: events.length, status, tree: tree.tree, totals: tree.totals, trace, events };
    };
    const snap = await bundle();
    if (!values.follow) {
      if (json) out(snap);
      else {
        console.log(`Run ${runId}  ${snap.status.state}${snap.status.scope ? ` (agents ${snap.status.scope.state})` : ""}  started ${snap.status.startedAt ?? "-"}`);
        console.log(`Goal: ${snap.status.goal}`);
        if (snap.status.pendingApprovals.length) console.log(`Pending approvals: ${snap.status.pendingApprovals.map((p) => p.taskId).join(", ")}`);
        console.log(`Agents: ${JSON.stringify(snap.totals)}  events ${snap.events.length}  spans ${snap.trace?.spanCount ?? 0}`);
      }
      return EXIT.ok;
    }
    const emit = (o: Record<string, unknown>) => json ? out(o) : console.log(JSON.stringify(o));
    const sinceSeq = values["since-seq"] !== undefined ? Number(values["since-seq"]) : snap.seq;
    emit({ ...snap, events: snap.events.filter((e) => e.seq > (values["since-seq"] !== undefined ? sinceSeq : -1)) });
    const S = await import("../../primitives/state");
    const P = await import("../../primitives/ops");
    // Spans are appended as they end, so a TUI attached early would never see them: push the trace
    // again whenever its file grows (checked every CAPCOMD_INSPECT_TRACE_MS, default 2s).
    const traceFile = async () => { const { tracePath } = await import("../../utils/tracing-simple"); const own = tracePath(runId); if (existsSync(own)) return own; const d = await P.runTraceDir(runId); return d ? tracePath(runId, d) : own; };
    let traceSize = await traceFile().then((f) => (existsSync(f) ? statSync(f).size : 0)).catch(() => -1); // the snapshot already has this much
    const tracePoll = setInterval(async () => {
      try {
        const f = await traceFile();
        const size = existsSync(f) ? statSync(f).size : 0;
        if (size === traceSize) return;
        traceSize = size;
        const t = loadTrace(runId, dirname(f));
        if (t) emit({ type: "inspect.trace", runId, ts: new Date().toISOString(), trace: t });
      } catch { /* next tick */ }
    }, Number(process.env.CAPCOMD_INSPECT_TRACE_MS ?? 2000));
    const r = await S.followEvents(runId, {
      sinceSeq, until: values.until as string | undefined,
      timeoutMs: values["timeout-ms"] !== undefined ? Number(values["timeout-ms"]) : undefined,
      emit: (ev) => {
        emit({ type: "event", runId, seq: ev.seq, ts: ev.ts, epochMs: ev.epochMs, agentId: ev.agentId, event: ev });
        // Agent lifecycle changes the tree: push a fresh one so a TUI never has to re-poll.
        if (/^AGENT_/.test(ev.type)) void P.treeOf(runId).then((t) => emit({ type: "inspect.tree", runId, seq: ev.seq, ts: new Date().toISOString(), tree: t.tree, totals: t.totals })).catch(() => {});
      },
    });
    clearInterval(tracePoll);
    emit({ type: "inspect.end", runId, ts: new Date().toISOString(), end: r });
    return EXIT.ok;
  }
  const id = positionals[2];
  const r: any = await (await import("../../primitives/ops")).inspectAgent(runId, id, { logTail: values.tail ? Number(values.tail) : 50 });
  if (json) out(r);
  else {
    // The profile as it was at spawn (ADR-024 §2.4): `worker v3, project`.
    const profile = `${r.profile ?? "-"}${r.profileVersion ? ` v${r.profileVersion}, ${r.profileSource}` : ""}`;
    console.log(`${r.agentId} [${profile}] ${r.status}${r.notice ? ` ${String(r.notice.kind).toUpperCase()}: ${r.notice.detail}` : ""}  parent ${r.parent ?? "(operator)"}  depth ${r.depth}`);
    console.log(`  budget ${JSON.stringify(r.budget)} spent ${JSON.stringify(r.spent)}  subtree ${JSON.stringify(r.rollup)}`);
    console.log(`  limits ${JSON.stringify(r.limits)}`);
    console.log(`  vm ${JSON.stringify(r.vm)}  driver ${r.driver ?? "-"}  heartbeat ${r.heartbeatAt ? new Date(r.heartbeatAt).toISOString() : "-"} ${r.heartbeatNote ?? ""}`);
    if (r.children.length) console.log(`  children: ${r.children.map((c: any) => `${c.agentId}(${c.status})`).join(", ")}`);
    if (r.awaits.length) console.log(`  awaits: ${r.awaits.map((w: any) => `${w.waiter}→${w.target}`).join(", ")}`);
    if (r.result) console.log(`  result ${JSON.stringify(r.result).slice(0, 800)}`);
    for (const l of r.logs) console.log(`  | ${l.line}`);
  }
  return EXIT.ok;
}

/** `capcomd logs` */
async function logsCommand({ positionals, values, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("capcomd logs <runId> <agt> [--tail N] [--follow]");
  const id = positionals[2] ?? usage("capcomd logs <runId> <agt> [--tail N] [--follow]");
  const O = await import("../../primitives/ops");
  const show = (l: { at: number; stream: string; line: string }) => (json ? console.log(JSON.stringify(l)) : console.log(`${new Date(l.at).toISOString()} ${l.stream.padEnd(6)} ${l.line}`));
  const r = await O.agentLogs(runId, id, values.tail ? Number(values.tail) : 200);
  if (!values.follow) { if (json) out(r); else r.lines.forEach(show); return EXIT.ok; }
  // --follow: new lines as they come (one JSON object per line with --json), until the agent is finished.
  r.lines.forEach(show);
  let after = r.lines.at(-1)?.seq ?? 0;
  for (let status = r.status; ; ) {
    const finished = (await import("../../primitives/policy")).TERMINAL_AGENT.has(status as any);
    const more = await O.agentLogs(runId, id, 500, after);
    more.lines.forEach(show);
    after = more.lines.at(-1)?.seq ?? after;
    if (finished && !more.lines.length) return EXIT.ok;
    status = more.status;
    if (!more.lines.length) await new Promise((res) => setTimeout(res, 1000));
  }
}

/** `capcomd agent-drive` */
async function agentDriveCommand({ positionals, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("capcomd agent-drive <runId> <agentId>");
  const agentId = positionals[2] ?? usage("capcomd agent-drive <runId> <agentId>");
  const a = await (await import("../../primitives/ops")).driveAgent(runId, agentId);
  if (json) out({ agent: a }); else console.log(`${agentId}: ${a.status}`);
  return a.status === "done" ? EXIT.ok : EXIT.run_failed;
}

/** `capcomd cancel` */
async function cancelCommand({ positionals, values, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("runId required: capcomd cancel <runId> [agentId]");
  // A recipe run (planner flow over the primitives) keeps the run-level cancel contract
  // ({runId, state, changed}); its scope agents are cancelled alongside.
  const c = await (await import("../../primitives/ops")).cancelAny(runId, positionals[2], values.reason as string | undefined, "operator");
  if (c.kind === "agents") {
    const r = c.agents;
    if (json) out(r);
    else console.log(r.cancelled.length ? `✓ cancelled ${r.cancelled.join(", ")}` : r.runEnded ? `✓ Run ${runId} cancelled` : `nothing to cancel (${r.affected.map((a: { agentId: string; status: string }) => `${a.agentId}=${a.status}`).join(", ") || "no agents"})`);
    return EXIT.ok;
  }
  const r = c.run;
  if (json) out(r);
  else console.log(r.changed ? `✓ Run ${runId} cancelled` : `Run ${runId} is ${r.state}; nothing to cancel`);
  return EXIT.ok;
}

/** `capcomd pause` */
async function pauseCommand({ positionals, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("runId required: capcomd pause <runId> [agentId]");
  const r = await (await import("../../primitives/ops")).pauseAgents(runId, positionals[2]);
  if (json) out(r);
  else console.log(r.paused.length || r.pausing.length
    ? [r.paused.length ? `✓ paused ${r.paused.join(", ")}` : "", r.pausing.length ? `pausing ${r.pausing.join(", ")} (each stops at its next check, keeping its work)` : ""].filter(Boolean).join("; ")
    : "no pending or running agents to pause");
  return EXIT.ok;
}

/** `capcomd resume` */
async function resumeCommand({ positionals, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("runId required: capcomd resume <runId> [agentId]");
  const r = await (await import("../../primitives/ops")).resumeAgents(runId, positionals[2]);
  if (json) out(r);
  else console.log(r.resumed.length ? `✓ resumed ${r.resumed.join(", ")}` : "no paused agents to resume");
  return EXIT.ok;
}

/** `capcomd events | replay` */
async function eventsCommand({ command, positionals, values, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage(`runId required: capcomd ${command} <runId>`);
  let sinceSeq: number | undefined;
  if (values["since-seq"] !== undefined) { sinceSeq = Number(values["since-seq"]); if (!Number.isInteger(sinceSeq) || sinceSeq < 0) usage("--since-seq must be an integer >= 0 (the seq of the last line you saw)"); }
  if (values.follow) {
    const S = await import("../../primitives/state");
    const r = await S.followEvents(runId, {
      until: values.until as string | undefined, fromStart: !!values["from-start"], sinceSeq,
      timeoutMs: values["timeout-ms"] !== undefined ? Number(values["timeout-ms"]) : undefined,
      emit: (ev) => json ? out({ runId, seq: ev.seq, ts: ev.ts, epochMs: ev.epochMs, agentId: ev.agentId, type: ev.type, event: ev }) : console.log(`[${ev.entity.padEnd(20)}] ${new Date(ev.at).toISOString()} ${JSON.stringify(ev.event)}`),
    });
    if (json) out({ runId, end: r, ts: new Date().toISOString() });
    return EXIT.ok;
  }
  const limit = values.limit ? Number.parseInt(values.limit as string, 10) : 1000;
  if (!Number.isFinite(limit) || limit < 1) usage("--limit must be a positive integer");
  const all = (await listEvents(runId)).filter((e) => sinceSeq === undefined || e.seq > sinceSeq);
  const page = paginate(all, values.cursor as string | undefined, limit);
  if (json) out({ runId, events: page.items, nextCursor: page.nextCursor, total: page.total, truncated: page.nextCursor !== null });
  else {
    console.log(`Events for ${runId}: ${page.total} total\n`);
    for (const ev of page.items) console.log(`[${ev.entity.padEnd(20)}] ${new Date(ev.at).toISOString()} ${JSON.stringify(ev.event)}`);
    if (page.nextCursor) console.log(`\n… more: --cursor ${page.nextCursor}`);
  }
  return EXIT.ok;
}

/** `capcomd trace` */
async function traceCommand({ positionals, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("runId required: capcomd trace <runId>");
  const tree = loadTrace(runId) ?? (await runTraceAt(runId));
  if (!tree) throw new RelayError("not_found", `No trace found for run ${runId}`, "Traces are written to .traces/<runId>.ndjson while a run executes; start one with `capcomd run`.");
  if (json) out({ trace: tree });
  else console.log(renderTrace(tree));
  return EXIT.ok;
}

/** `capcomd triggers log|subscriptions` (plugin API §16.3): what the daemon's intake decided about each trigger, and the
 *  threads runs follow, read from its records on this machine (the daemon need not run). */
async function triggersCommand({ positionals, values, json }: Cmd): Promise<number> {
  const sub = positionals[1] ?? "log";
  const T = await import("../../triggers/intake");
  if (sub === "subscriptions") {
    const subs = T.listSubscriptionRecords().filter((s) => (!values.source || s.source === values.source) && (!positionals[2] || s.runId === positionals[2]));
    if (json) { out({ subscriptions: subs }); return EXIT.ok; }
    if (!subs.length) console.log("No run follows a thread.");
    for (const s of subs) console.log(`${visible(s.runId)}  ${visible(s.source)}  ${visible(s.thread)}  ${s.until ? `until ${visible(s.until)}` : "while the run works, and 14 days after"}`);
    return EXIT.ok;
  }
  if (sub !== "log") usage("usage: capcomd triggers log [--source S] [--limit N] | capcomd triggers subscriptions [runId] [--source S]");
  const limit = values.limit !== undefined ? Number(values.limit) : 50;
  if (!Number.isInteger(limit) || limit < 1) usage("--limit is a whole number of entries, at least 1");
  const entries = T.readTriggerLog({ ...(values.source ? { source: String(values.source) } : {}), limit });
  if (json) { out({ triggers: entries }); return EXIT.ok; }
  if (!entries.length) console.log(values.source ? `No trigger from ${values.source} yet.` : "No trigger yet. Sources (a schedule, GitHub comments) send them once configured; see docs/spec/plugin-api.md §16.3.");
  for (const e of entries) console.log(visible(`${e.at}  ${e.source}  ${e.actor.id}${e.actor.bot ? " (bot)" : ""}  ${e.thread}  ${triggerOutcome(e.decision)}${e.unrecorded?.length ? ` (not recorded: ${e.unrecorded.join("; ")})` : ""}`));
  return EXIT.ok;
}
/** A record's text as `capcomd triggers` prints it: control and format characters (a terminal's escapes, line breaks, bidi
 *  overrides) shown as `\u{…}`. The intake refuses them in what a source names, but the log on disk is printed as it
 *  is, whatever wrote it (a line from before that check, a reason quoting a source's words). */
const visible = (s: string) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
function triggerOutcome(d: import("../../triggers/intake").LoggedDecision): string {
  switch (d.kind) {
    case "deduped": return `deduped (first seen ${d.first})`;
    case "denied": return `denied by ${d.by}: ${d.reason}`;
    case "recorded": return `recorded: would have ${d.wouldHave === "start" ? "started a run" : `continued ${d.runId ?? "a run"}`} (observe mode)`;
    case "started": return `started ${d.runId}`;
    case "continued": return `continued ${d.runId} (message ${d.seq}${d.restarted ? `; its planner started again: ${d.restarted}` : ""})`;
    case "failed": return `failed: ${d.reason}`;
  }
}

/** `capcomd approve` */
async function approveCommand({ positionals, values, json }: Cmd): Promise<number> {
  const runId = positionals[1] ?? usage("usage: capcomd approve <runId> <taskId|mrgId> [--deny] [--reason R]");
  const taskId = positionals[2] ?? usage("usage: capcomd approve <runId> <taskId|mrgId> [--deny] [--reason R]");
  // An agent's merge into a protected target (mrg-…): approve runs it, --deny fails it.
  if (taskId.startsWith("mrg-")) {
    // In the daemon that hosts the engine, so approval.deciding and merge.landing ask every plugin (plugin API §6.1).
    const a = await (await import("../../primitives/front-door")).frontDecide(runId, taskId, { approve: !values.deny, by: (values.by as string | undefined) ?? "cli", ...(values.reason ? { reason: String(values.reason) } : {}) }, { what: "capcomd approve", skipping: (s, why) => saySkipped("capcomd approve", s, why) });
    const m: any = a.done ? a.value : null;
    if (json) out(m); else console.log(`${taskId}: ${m.state}${m.result?.sha ? ` (${String(m.result.sha).slice(0, 12)})` : ""}${m.result?.reason ? ` ${m.result.reason}` : ""}`);
    // Approved, then held by a plugin (merge.landing): it waits for a second approval, of that plugin's hold.
    if (!json && m.state === "awaiting_approval" && m.heldBy) console.log((await import("../status-text")).heldMergeText(runId, taskId, m, { again: true }).join("\n"));
    if (a.done && a.where === "here") await (await import("../../primitives/ops")).settleCleanups();
    return m.state === "merged" || (values.deny && m.state === "failed") ? EXIT.ok : EXIT.run_failed;
  }
  if (values.deny) usage("--deny applies to an agent's parked merge (mrg-…)");
  // Both run paths park protected merges on the task-board ledger (public contract).
  const r = await approveTask(runId, taskId, (values.by as string | undefined) ?? "cli");
  if (json) out(r);
  else console.log(r.already ? `${taskId} was already merged` : `✓ Approved ${taskId}; merging into protected branch`);
  return EXIT.ok;
}

/** `capcomd answer <runId> <qst-…|agt-…> <answer…> [--recommended] [--note N]`: answer an agent's open question. */
async function answerCommand({ positionals, values, json }: Cmd): Promise<number> {
  const use = 'usage: capcomd answer <runId> <qst-…|agt-…> "<answer>" [--note N]  ·  capcomd answer <runId> <qst-…|agt-…> --recommended';
  const runId = positionals[1] ?? usage(use);
  const ref = positionals[2] ?? usage(use);
  const text = positionals.slice(3).join(" ").trim();
  if (!text && !values.recommended) usage(`an answer needs its text, or --recommended to take the question's recommendation (\`capcomd status ${runId}\` shows it). ${use}`);
  if (text && values.recommended) usage("give the answer's text or --recommended, not both");
  const r = await (await import("../../primitives/ops")).answerOpenQuestion(runId, ref, { ...(values.recommended ? { recommended: true } : { answer: text }), ...(values.note ? { note: String(values.note) } : {}),
    by: (values.by as string | undefined) ?? "operator", ...(values.key ? { key: String(values.key) } : {}) });
  if (json) out(r);
  else console.log(`answered ${r.questionId} (${r.agentId})${r.recommended ? " with its recommendation" : ""}: ${r.answer}${r.continued ? `; ${r.agentId} continues with it` : ""}`);
  return EXIT.ok;
}

export const COMMANDS: Record<string, KernelCommand> = {
  "run": runCommand,
  "goal": goalCommand,
  "pr": prCommand,
  "status": statusCommand,
  "inspect": inspectCommand,
  "logs": logsCommand,
  "agent-drive": agentDriveCommand,
  "cancel": cancelCommand,
  "pause": pauseCommand,
  "resume": resumeCommand,
  "events": eventsCommand,
  "replay": eventsCommand,
  "trace": traceCommand,
  "evidence": async (c) => (await import("../commands/evidence")).evidenceCommand(c),
  "approve": approveCommand,
  "answer": answerCommand,
  "triggers": triggersCommand,
};
