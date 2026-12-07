// A project's named check (`run.checks` in its .capcomd/config.json, as `capcomd setup project` writes it) is what a
// run started in its checkout verifies with: `run new` records it with the run, and a verify that names no check, of a
// child pinned to none, in a repository with no test command of its own, runs the run's one named check (plugin API
// §16.1, as `capcomd check` does) instead of passing on "no test command configured". The merge re-runs that command.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { world, newRun, spawnRoot, waitAll, agentsOf, WORKER, type World } from "./harness";
import { CLI } from "../helpers/engine";

const CHECK = "grep -qx good src/p.txt";
let w: World;
let worker: string;
let project: string;
// The repository has no test command (bareRepo's CAPCOMD_TEST_COMMAND is empty).
beforeAll(async () => {
  w = await world("project-checks");
  worker = w.script("worker", WORKER);
  project = join(w.dir, "project");
  mkdirSync(join(project, ".capcomd"), { recursive: true });
  writeFileSync(join(project, ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: CHECK } } }));
}, 120_000);
afterAll(async () => { await w?.stop(); });

/** `capcomd run new` as a person types it in the project's checkout: its config read (the tests' CAPCOMD_NO_CONFIG off). */
async function runNewInProject(key: string): Promise<string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...w.env })) if (v !== undefined && k !== "CAPCOMD_NO_CONFIG") env[k] = v;
  const p = Bun.spawn(["bun", CLI, "run", "new", "--budget", "usd=10,turns=400,wallSeconds=3600", "--key", `${key}-${Date.now()}`, "--json"], { cwd: project, env: { ...env, PWD: project }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`run new: ${code} ${err}`);
  return JSON.parse(out.trim().split("\n").pop()!).runId as string;
}

async function spawnDone(run: string, key: string, content: string) {
  const sp = await w.cj(["spawn", run, "--profile", "worker", "--task", `write ${key}`, "--key", key, "--contract", JSON.stringify({ script: `FILE=src/p.txt CONTENT=${content} ${worker}` })]);
  const id = sp.j.agentId as string;
  expect((await waitAll(w, run, [id])).agents[0].status).toBe("done");
  return id;
}

test("run new in a project's checkout verifies with the project's one named check, and the merge re-runs it", async () => {
  const run = await runNewInProject("proj");
  expect((await w.cj(["kv", "get", run, "_checks"])).j.value).toEqual({ unit: CHECK });

  // The check fails for this one: before, the verify passed without running anything.
  const bad = await spawnDone(run, "bad", "bad");
  const vb = (await w.cj(["verify", run, "--ref", bad, "--key", "v-bad"])).j;
  expect(vb).toMatchObject({ state: "failed", check: "unit", checks: CHECK });

  const good = await spawnDone(run, "good", "good");
  const v = (await w.cj(["verify", run, "--ref", good, "--key", "v-good"])).j;
  expect(v).toMatchObject({ state: "passed", check: "unit", checks: CHECK });
  const m = (await w.cj(["merge", run, "--ref", good, "--require", v.id, "--key", "m-good"])).j;
  expect(m).toMatchObject({ state: "merged", result: { merged: true } });
}, 180_000);

test("an unpinned child's in-VM verify takes the project's one check too, though naming it from the VM is still refused", async () => {
  // The live run's shape: a lead verifies its children from its VM, none pinned to a check at spawn.
  const run = await runNewInProject("vm");
  const p = w.script("vm-verify", `W=${JSON.stringify(worker)}
c=$(capcomd spawn --profile worker --task "write p" --key c --budget turns=10 --children.maxChildren=0 --contract "$($S/json script="FILE=src/p.txt CONTENT=bad SPENT=2 $W")" | $S/jget agentId)
capcomd await $c >/dev/null || exit 1
capcomd verify --ref $c --check unit --key named; echo "named rc=$?"
v=$(capcomd verify --ref $c --key v-c)
echo "recorded: $(echo "$v" | $S/jget check) $(echo "$v" | $S/jget state)"
capcomd result --summary checked >/dev/null`);
  const root = await spawnRoot(w, run, "planner", p);
  expect((await waitAll(w, run, [root])).agents[0].status).toBe("done");
  const logs = (await w.cj(["logs", run, root])).j.lines.map((l: any) => l.line).join("\n");
  // ADR-017: a child gets a named check only through a pin; the run's one check is the run's checks, not a name it picks.
  expect(logs).toMatch(/verify → error forbidden: agt-\S+ has no pinned check; named checks are pinned at spawn/);
  // Before, it passed on "no test command configured" without running anything.
  expect(logs).toContain("recorded: unit failed");
}, 180_000);

test("with several named checks and no repository command, an unpinned verify is as it was: nothing is chosen for it", async () => {
  const r = await w.cj(["run", "new", "--budget", "usd=10,turns=400,wallSeconds=3600", "--key", `several-${Date.now()}`, "--checks-set", `unit=${CHECK}`, "--checks-set", "lint=true"]);
  const run = r.j.runId as string;
  const id = await spawnDone(run, "several", "bad");
  const v = (await w.cj(["verify", run, "--ref", id, "--key", "v-several"])).j;
  expect(v.check).toBeUndefined();
  expect(v.checks).toBeNull();
}, 180_000);

// A dogfood run's trace (finding F4): the checks sandbox had no bun, and verify reported "checks couldn't run" as an
// ordinary failed verify, after the run had spent its agents' work.
test("checks that can't start are the verify's `environment` outcome; checks that ran and failed are not", async () => {
  const run = await newRun(w);
  // A file of its own: the tests above landed src/p.txt on the target.
  const sp = await w.cj(["spawn", run, "--profile", "worker", "--task", "write env", "--key", "env", "--contract", JSON.stringify({ script: `FILE=src/env.txt CONTENT=good ${worker}` })]);
  const id = sp.j.agentId as string;
  expect((await waitAll(w, run, [id])).agents[0].status).toBe("done");
  // The check's program isn't there: nothing of the branch was tested.
  const cant = (await w.cj(["verify", run, "--ref", id, "--checks", "capcomd-no-such-tool run typecheck", "--key", "v-cant"])).j;
  expect(cant).toMatchObject({ state: "failed", result: { pass: false, checks: { passed: false, status: "failed", kind: "environment", reason: "checks couldn't run: setting up the checks sandbox failed (not the branch's tests)" } } });
  expect(cant.result.checks.output).toContain("capcomd-no-such-tool");
  // The agent's result says the same (the app's card, a planner's await).
  const a = (await agentsOf(run)).find((x: any) => x.agentId === id);
  expect(a.result.verification).toMatchObject({ id: cant.id, pass: false, checks: { passed: false, status: "failed", kind: "environment" } });

  // The check ran and failed: an ordinary failed check, as before.
  const ran = (await w.cj(["verify", run, "--ref", id, "--checks", "grep -qx bad src/env.txt", "--key", "v-ran"])).j;
  expect(ran).toMatchObject({ state: "failed", result: { pass: false, checks: { passed: false, status: "failed", reason: "tests failed on branch merged with latest target" } } });
  expect(ran.result.checks.kind).toBeUndefined();
  expect((await agentsOf(run)).find((x: any) => x.agentId === id).result.verification.checks.kind).toBeUndefined();
  // And one that passes has none either.
  const ok = (await w.cj(["verify", run, "--ref", id, "--checks", "grep -qx good src/env.txt", "--key", "v-ok"])).j;
  expect(ok).toMatchObject({ state: "passed", result: { pass: true, checks: { passed: true } } });
  expect(ok.result.checks.kind).toBeUndefined();
}, 180_000);

test("capcomd run on This Mac refuses, in one line and before any agent, a project check whose program isn't on the checks' PATH", async () => {
  const dir = join(w.dir, "project-no-tool");
  mkdirSync(join(dir, ".capcomd"), { recursive: true });
  writeFileSync(join(dir, ".capcomd", "config.json"), JSON.stringify({ run: { checks: { unit: "capcomd-no-such-tool run typecheck && capcomd-no-such-tool run test:fast", lint: "sh -c true" } } }));
  /** `capcomd run` as a person types it in that checkout (its config read); the agent, were one started, fails at once. */
  const runIn = async (args: string[], extra: Record<string, string> = {}) => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...process.env, ...w.env, CAPCOMD_SCRIPT_WORKER: `EXIT=3 ${worker}`, ...extra })) if (v !== undefined && k !== "CAPCOMD_NO_CONFIG") env[k] = v;
    const p = Bun.spawn(["bun", CLI, "run", "--json", "--profile", "worker", "--no-goal-branch", ...args, "--", "write p"], { cwd: dir, env: { ...env, PWD: dir }, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, err, lines: out.trim().split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) };
  };
  const { existingActor } = await import("../../src/core/relay");

  // This Mac (the host sandbox): refused before the run exists, naming the program and the check, in one line.
  const refused = `run-probe-${Date.now().toString(36)}`;
  const x = await runIn(["--run-id", refused, "--sandbox", "host"], { CAPCOMD_HOST_ANY_OS: "1" });
  if (x.code !== 2) console.log(JSON.stringify(x.lines).slice(-3000), x.err.slice(-2000));
  expect(x.code).toBe(2);
  expect(x.lines.at(-1)).toMatchObject({ ok: false, error: { code: "config" } });
  const message = x.lines.at(-1).error.message as string;
  expect(message).toContain("capcomd-no-such-tool");
  expect(message).toContain("unit");
  expect(message).not.toContain("lint"); // its program (sh) is there
  expect(message).not.toContain("\n");
  expect(x.lines.map((l) => l.type)).not.toContain("run.started");
  expect(await existingActor("scope", [refused])).toBeNull(); // no run, so no agent

  // Any other sandbox isn't probed (its checks run in its own machines): the run starts and spawns its agent. (With no
  // sandbox named at all, a run in a project is on This Mac, and is probed.)
  const started = `run-noprobe-${Date.now().toString(36)}`;
  const y = await runIn(["--run-id", started], { CAPCOMD_SANDBOX: "fake" });
  if (!y.lines.some((l) => l.type === "agent.spawned")) console.log(JSON.stringify(y.lines).slice(-3000), y.err.slice(-2000));
  expect(y.lines.map((l) => l.type)).toEqual(expect.arrayContaining(["run.started", "agent.spawned"]));
  expect((await agentsOf(started)).length).toBe(1);
}, 180_000);
