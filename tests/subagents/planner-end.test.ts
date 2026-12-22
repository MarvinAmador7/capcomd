// An orchestrate agent (a planner or lead) never ends while its agents still work, or an op it waits on runs, or a wake it
// armed is pending (ADR-026 §1, §3; plugin API §16.1): found in a live run, where a planner ended `done` 5 s after its last
// message while a verification ran and two agents (one sent back for rework) still worked; its run read as finished, its
// agents were stopped ("its parent ended") and nothing was merged.
//
// The cause: the supervisor closed the CLI's input when a turn's result came with a message still unread in the pipe (the
// wake-up an `await --wake` fired at once, mid-turn). The CLI answered it after that result, armed a wake in that turn, and
// exited at the end of it (its input was closed), so the agent ended `done` with the wake armed (cancelled "ended").
//
// Here: that race through a real agent CLI (fake claude, the supervisor, the in-VM capcomd); then, on the scope actor, what
// finishing an orchestrate agent does with agents, ops and wakes pending, with mail unread, and with nothing pending; what
// a goal says when its planner ended with work not on the goal branch; and a cancel of the held agent.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

let engine: Engine;
let repo: Awaited<ReturnType<typeof bareRepo>>;
let env: Record<string, string>;
let dir = "";
const runs: string[] = [];
const saved = { ...process.env };

beforeAll(async () => {
  // The run's checks take a few seconds: the second wake of the race test waits on one.
  const r = (repo = await bareRepo({ mode: "direct", test: "sleep 3; echo checked-ok" }));
  dir = mkdtempSync(join(tmpdir(), "capcomd-planner-end-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    lead: { provider: "claude", auth: "apikey", maxTurns: 20, children: { allowSpawn: true, maxDepth: 1, maxChildren: 3, allowedChildProfiles: ["lead"] } },
    orch: { provider: "claude", auth: "apikey", maxTurns: 20, toolMode: "orchestrate", children: { allowSpawn: true, maxDepth: 1, maxChildren: 3, allowedChildProfiles: ["lead"] } },
  } }));
  env = {
    ...r.env,
    CAPCOMD_HOME: join(dir, "home"),
    CAPCOMD_AGENTS_FILE: agentsFile,
    CAPCOMD_SANDBOX: "fake-host",
    CAPCOMD_AGENT_CLAUDE_BIN: new URL("../agents/fake-claude.sh", import.meta.url).pathname,
    CAPCOMD_AGENT_WORKDIR: join(dir, "vm"),
    CAPCOMD_AGENT_POLL_MS: "100",
    CAPCOMD_VM_RPC_POLL_MS: "200",
    CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    ANTHROPIC_API_KEY: "sk-ant-api03-PLANNEREND-abcdefghijklmnopqrstuvwxyz0123456789",
    CAPCOMD_ENV: "image",
    CAPCOMD_MESSAGE_FALLBACK_MS: "600000",
  };
  Object.assign(process.env, env); // the engine (actors) inherits process.env
  const port = await testPort();
  engine = new Engine("planner-end", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

afterAll(async () => {
  const mine = Bun.spawnSync(["ps", "-A", "-o", "pid=,command="]).stdout.toString().split("\n").filter((l) => (dir && l.includes(dir)) || runs.some((r) => l.includes(`/${r}/`))).map((l) => Number(l.trim().split(/\s+/)[0]));
  for (const pid of mine) if (pid > 1 && pid !== process.pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  await engine?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
  if (repo?.root) rmSync(repo.root, { recursive: true, force: true });
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

const cj = async (args: string[]) => {
  const x = await capcomd([...args, "--json"], env);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};
const O = () => import("../../src/primitives/ops");
const scope = async (run: string) => (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
const events = async (run: string, type: string) => ((await (await scope(run)).getEvents({})) as any[]).filter((e) => e.type === type);
const newRun = async () => { const run = (await cj(["run", "new"])).j?.runId as string; runs.push(run); return run; };
/** An agent that isn't started (no CLI): the scope's record of it, to finish by hand. */
const spawn = async (run: string, key: string, profile: string, parent?: string) =>
  (await O()).spawnAgent({ runId: run, task: `[steady] ${key}`, key, profile, start: false, ...(parent ? { parent } : {}) }).then((x) => x.agentId as string);
const CHECK = (id: string, askedBy: string, agentId: string | null = null) => ({ ref: "main", branch: "main", sha: "0000000", agentId, askedBy, id });
const stop = async (run: string) => { await (await O()).cancelAgents(run, undefined, "test over"); };

test("a message unread when a turn's result comes doesn't end the agent: the wake armed in the turn that answers it still wakes it", async () => {
  const run = await newRun();
  const id = (await cj(["spawn", run, "--profile", "lead", "--task", "[wake-mid] build it", "--key", "race"])).j?.agentId;
  expect(id).toMatch(/^agt-/);
  const agent = (await cj(["await", run, id, "--timeout-ms", "90000"])).j?.agents?.[0];
  expect(agent?.status).toBe("done");
  const heard = await repo.show(agent.result.branch, "messages.txt");
  // Both wake-ups reached it: the check-in that fired mid-turn, and the check it armed answering that one.
  expect(heard.split("Wake-up ").length - 1).toBe(2);
  expect(heard).toMatch(/Wake-up wk-\S+: check chk-\S+ passed/);
  expect(heard).toContain("second");
  // It ended after both: no wake of its was cancelled because it ended.
  expect((await events(run, "AGENT_WAKE_CANCELLED")).filter((e: any) => e.agentId === id)).toHaveLength(0);
  expect((await events(run, "AGENT_WOKEN")).filter((e: any) => e.agentId === id)).toHaveLength(2);
}, 120_000);

test("an orchestrate agent whose turn ended with an agent of its own still working is held: no orphan is reaped, a wake is armed, and the agent's end is a wake away", async () => {
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "p1", "orch"), C = await spawn(run, "c1", "lead", P), D = await spawn(run, "d1", "lead", P);
  const fin: any = await s.finish({ agentId: P, status: "done", result: { summary: "the infra task is done, verification is running" } });
  expect(fin).toMatchObject({ changed: true, held: true, orphans: { reaped: [], adopted: [] } });
  expect(fin.continued).toBeUndefined();
  const p = await s.getAgent({ agentId: P });
  expect(p).toMatchObject({ status: "done", held: true });
  // Its agents work on: neither was stopped.
  expect((await s.getAgent({ agentId: C }))?.status).toBe("pending");
  expect((await s.getAgent({ agentId: D }))?.status).toBe("pending");
  expect(await events(run, "AGENT_REAPED")).toHaveLength(0);
  // capcomd armed a wake on them for it, and said so in its thread.
  const wakes = (await s.wakeList({ agentId: P, state: "armed" }));
  expect(wakes).toHaveLength(1);
  expect(wakes[0]).toMatchObject({ filter: { kind: "agents", agents: [C, D], mode: "any" } });
  expect(wakes[0]!.note).toContain("capcomd armed this when your turn ended");
  expect((await events(run, "AGENT_WAKE_ARMED")).filter((e: any) => e.agentId === P)).toHaveLength(1);
  const items = ((await s.getItems({ agentId: P })) as any).items ?? (await s.getItems({ agentId: P }));
  expect(JSON.stringify(items)).toContain("so it isn't finished");
  // One of them ends: it wakes the agent, which continues (a new attempt), its wake-up naming what happened.
  await s.finish({ agentId: C, status: "done", result: { summary: "c done" } });
  const woken = await s.getAgent({ agentId: P });
  expect(woken).toMatchObject({ status: "running", held: false, epoch: 2 });
  expect((await events(run, "AGENT_CONTINUED")).filter((e: any) => e.agentId === P)).toHaveLength(1);
  const mail = await s.inbox({ agentId: P });
  expect(mail.at(-1)!.body).toContain(`${C} ended: done`);
  expect(mail.at(-1)!.body).toContain("capcomd armed this when your turn ended");
  expect((await s.getAgent({ agentId: D }))?.status).not.toBe("cancelled");
  await stop(run);
}, 60_000);

test("a running op of its subtree holds it too (a verify, merge or check), and the op's end continues it", async () => {
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "p2", "orch"), C = await spawn(run, "c2", "lead", P);
  await s.finish({ agentId: C, status: "done", result: { summary: "c done" } }); // nothing of its own works now
  await s.startOp({ opId: "vfy-held", kind: "verify", paramsHash: "h", data: { ...CHECK("vfy-held", P, C) } });
  const fin: any = await s.finish({ agentId: P, status: "done", result: { summary: "verification is running" } });
  expect(fin).toMatchObject({ changed: true, held: true });
  expect((await s.wakeList({ agentId: P, state: "armed" })).map((w: any) => w.filter)).toEqual([{ kind: "op", op: "vfy-held" }]);
  expect(await s.getAgent({ agentId: P })).toMatchObject({ status: "done", held: true });
  await s.finishOp({ opId: "vfy-held", state: "passed", result: { pass: true, branch: "main", commit: "0000000", checks: { passed: true, status: "passed" } } });
  expect(await s.getAgent({ agentId: P })).toMatchObject({ status: "running", held: false });
  expect((await s.inbox({ agentId: P })).at(-1)!.body).toContain("verify vfy-held passed");
  await stop(run);
}, 60_000);

test("a wake it armed itself is kept when its attempt ends (it isn't cancelled as ended), and it continues the agent", async () => {
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "p3", "orch");
  await s.startOp({ opId: "chk-own", kind: "check", paramsHash: "o", data: { ...CHECK("chk-own", P) } });
  const w = (await s.wakeArm({ agentId: P, filter: { kind: "op", op: "chk-own" }, at: Date.now() + 60_000, key: "own" })).wake;
  const fin: any = await s.finish({ agentId: P, status: "done", result: { summary: "waiting on the check" } });
  expect(fin).toMatchObject({ held: true });
  // Its own wake, not a second one of capcomd's.
  expect((await s.wakeList({ agentId: P, state: "armed" })).map((x: any) => x.wakeId)).toEqual([w.wakeId]);
  expect((await events(run, "AGENT_WAKE_CANCELLED")).filter((e: any) => e.agentId === P)).toHaveLength(0);
  await s.finishOp({ opId: "chk-own", state: "passed", result: { pass: true, branch: "main", commit: "0000000", checks: { passed: true, status: "passed" } } });
  expect(await s.getAgent({ agentId: P })).toMatchObject({ status: "running" });
  await stop(run);
}, 60_000);

test("nothing pending: an orchestrate agent finishes, as before (its ended agents aren't work)", async () => {
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "p4", "orch"), C = await spawn(run, "c4", "lead", P);
  await s.finish({ agentId: C, status: "done", result: { summary: "c done" } });
  const fin: any = await s.finish({ agentId: P, status: "done", result: { summary: "all done" } });
  expect(fin).toMatchObject({ changed: true, orphans: { reaped: [], adopted: [] } });
  expect(fin.held).toBeUndefined();
  expect(await s.getAgent({ agentId: P })).toMatchObject({ status: "done", held: false });
  expect(await s.wakeList({ agentId: P, state: "armed" })).toHaveLength(0);
}, 60_000);

test("an agent that isn't an orchestrate agent still reaps its live agents when it ends, and a failed planner does too", async () => {
  const run = await newRun();
  const s = await scope(run);
  const L = await spawn(run, "l5", "lead"), LC = await spawn(run, "lc5", "lead", L);
  const fin: any = await s.finish({ agentId: L, status: "done", result: { summary: "done" } });
  expect(fin.held).toBeUndefined();
  expect(fin.orphans.reaped).toEqual([LC]);
  expect((await s.getAgent({ agentId: LC }))?.status).toBe("cancelled");
  const P = await spawn(run, "p5", "orch"), PC = await spawn(run, "pc5", "lead", P);
  const failed: any = await s.finish({ agentId: P, status: "failed", result: { error: "crashed" } });
  expect(failed.held).toBeUndefined();
  expect(failed.orphans.reaped).toEqual([PC]);
}, 60_000);

test("a message it hadn't read continues the agent instead of ending it: its agents aren't reaped, no goal is ready", async () => {
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "p6", "orch"), C = await spawn(run, "c6", "lead", P);
  await (await import("../../src/primitives/state")).kvWrite(run, { k: "_goal", value: { branch: "feat/x", base: "main" }, writer: "operator" });
  await (await import("../../src/primitives/state")).kvWrite(run, { k: "_planner", value: { agentId: P }, writer: "operator" });
  await s.sendMessage({ to: P, from: "operator", body: "one more thing" });
  // (sent to a pending agent: unread when it ends)
  const fin: any = await s.finish({ agentId: P, status: "done", readsMessages: true, result: { summary: "done" } });
  expect(fin).toMatchObject({ continued: true, orphans: { reaped: [], adopted: [] } });
  expect((await s.getAgent({ agentId: C }))?.status).toBe("pending");
  expect(await events(run, "RUN_GOAL_COMPLETED")).toHaveLength(0);
  await stop(run);
}, 60_000);

test("the goal: a planner that ended with finished work never verified or merged leaves the run stopped, with the reason; with nothing left, ready", async () => {
  const { goalSummary } = await import("../../src/primitives/goal");
  const State = await import("../../src/primitives/state");
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "p7", "orch"), C = await spawn(run, "c7", "lead", P);
  await State.kvWrite(run, { k: "_goal", value: { branch: "feat/x", base: "main" }, writer: "operator" });
  await State.kvWrite(run, { k: "_planner", value: { agentId: P }, writer: "operator" });
  // A child that finished with a commit nobody verified, then its planner ends.
  await s.finish({ agentId: C, status: "done", result: { summary: "c done", branch: `capcomd/${run}/${C}`, commit: "abc1234" } });
  const fin: any = await s.finish({ agentId: P, status: "done", result: { summary: "I'm done" } });
  expect(fin.held).toBeUndefined();
  expect(fin.stopped).toContain(`${C}: never verified`);
  expect(await events(run, "RUN_GOAL_COMPLETED")).toHaveLength(0);
  const meta = (await s.getScope({})) as any;
  const agents = await s.listAgents({});
  expect(goalSummary(meta.goalBranch, agents, !!meta.ended)).toMatchObject({ state: "stopped", readyAt: null, reason: expect.stringContaining("not on the goal branch") });
  // The same planner, its child's work now merged: ready (a verified and merged child isn't open work).
  const run2 = await newRun();
  const s2 = await scope(run2);
  const P2 = await spawn(run2, "p8", "orch"), C2 = await spawn(run2, "c8", "lead", P2), M2 = await spawn(run2, "m8", "lead", P2);
  await State.kvWrite(run2, { k: "_goal", value: { branch: "feat/x", base: "main" }, writer: "operator" });
  await State.kvWrite(run2, { k: "_planner", value: { agentId: P2 }, writer: "operator" });
  // A report agent has no work of its own to land: nothing is open.
  await s2.finish({ agentId: C2, status: "done", result: { summary: "found it" } });
  // (and one whose work was merged onto the goal branch: a goal is ready only with work landed on it)
  await s2.finish({ agentId: M2, status: "done", result: { summary: "m done", branch: `capcomd/${run2}/${M2}`, commit: "abc1234" } });
  await s2.startOp({ opId: "mrg-m8", kind: "merge", paramsHash: "m8", data: { ...CHECK("mrg-m8", P2, M2), target: "feat/x" } });
  await s2.finishOp({ opId: "mrg-m8", state: "merged", result: { status: "merged", sha: "def5678" } });
  const ok: any = await s2.finish({ agentId: P2, status: "done", result: { summary: "all done" } });
  expect(ok.stopped).toBeUndefined();
  expect(await events(run2, "RUN_GOAL_COMPLETED")).toHaveLength(1);
  const m2 = (await s2.getScope({})) as any;
  expect(goalSummary(m2.goalBranch, await s2.listAgents({}), !!m2.ended)).toMatchObject({ state: "ready", reason: null });
}, 60_000);

// Found in a live run: its one agent's verification failed, nothing was merged, and run.goal_completed still said "The work
// is ready on <branch>: open a pull request". A goal is ready only when work landed on its branch.
test("the goal: a planner that ended with nothing merged onto the goal branch isn't a completed goal: stopped, nothing landed, no run.goal_completed; with work merged, ready", async () => {
  const { goalSummary } = await import("../../src/primitives/goal");
  const { lifecycleEvents } = await import("../../src/api/lifecycle");
  const State = await import("../../src/primitives/state");
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "pn1", "orch"), C = await spawn(run, "cn1", "lead", P);
  await State.kvWrite(run, { k: "_goal", value: { branch: "feat/x", base: "main" }, writer: "operator" });
  await State.kvWrite(run, { k: "_planner", value: { agentId: P }, writer: "operator" });
  // Its agent's work failed verification (settled: the planner saw it and ended), so nothing was merged.
  await s.finish({ agentId: C, status: "done", result: { summary: "c done", branch: `capcomd/${run}/${C}`, commit: "abc1234" } });
  await s.startOp({ opId: "vfy-n1", kind: "verify", paramsHash: "n1", data: { ...CHECK("vfy-n1", P, C) } });
  await s.finishOp({ opId: "vfy-n1", state: "failed", result: { pass: false, branch: "main", commit: "abc1234", checks: { passed: false, status: "failed", reason: "tests failed" } } });
  const fin: any = await s.finish({ agentId: P, status: "done", result: { summary: "verification failed, I'm done" } });
  expect(fin.held).toBeUndefined();
  expect(await events(run, "RUN_GOAL_COMPLETED")).toHaveLength(0);
  expect(fin.stopped).toContain("nothing landed on feat/x");
  const meta = (await s.getScope({})) as any;
  expect(goalSummary(meta.goalBranch, await s.listAgents({}), !!meta.ended)).toMatchObject({ state: "stopped", readyAt: null, reason: expect.stringContaining("nothing landed on feat/x") });
  // The feed has no ready event, and nothing in it invites a pull request.
  const lc = lifecycleEvents(run, (await s.getEvents({})) as any);
  expect(lc.filter((e) => e.type === "run.goal_completed")).toEqual([]);
  expect(lc.filter((e) => /pull request/i.test(e.text)).map((e) => e.text)).toEqual([]);
  // The same, its agent's work verified and merged onto the goal branch: ready, once.
  const run2 = await newRun();
  const s2 = await scope(run2);
  const P2 = await spawn(run2, "pn2", "orch"), C2 = await spawn(run2, "cn2", "lead", P2);
  await State.kvWrite(run2, { k: "_goal", value: { branch: "feat/x", base: "main" }, writer: "operator" });
  await State.kvWrite(run2, { k: "_planner", value: { agentId: P2 }, writer: "operator" });
  await s2.finish({ agentId: C2, status: "done", result: { summary: "c done", branch: `capcomd/${run2}/${C2}`, commit: "abc1234" } });
  await s2.startOp({ opId: "mrg-n2", kind: "merge", paramsHash: "n2", data: { ...CHECK("mrg-n2", P2, C2), target: "feat/x" } });
  await s2.finishOp({ opId: "mrg-n2", state: "merged", result: { status: "merged", sha: "def5678" } });
  const ok: any = await s2.finish({ agentId: P2, status: "done", result: { summary: "all merged" } });
  expect(ok.stopped).toBeUndefined();
  expect(await events(run2, "RUN_GOAL_COMPLETED")).toHaveLength(1);
  const m2 = (await s2.getScope({})) as any;
  expect(goalSummary(m2.goalBranch, await s2.listAgents({}), !!m2.ended)).toMatchObject({ state: "ready", reason: null });
}, 60_000);

test("the goal: a driver's run marked done with nothing merged onto the goal branch isn't ready either; once work landed, marking it done makes it ready", async () => {
  const { goalSummary } = await import("../../src/primitives/goal");
  const State = await import("../../src/primitives/state");
  const run = await newRun();
  const s = await scope(run);
  // No planner agent: a top-level worker that only reported.
  const W = await spawn(run, "wn3", "lead");
  await State.kvWrite(run, { k: "_goal", value: { branch: "feat/y", base: "main" }, writer: "operator" });
  await s.finish({ agentId: W, status: "done", result: { summary: "looked into it, no change" } });
  const first: any = await s.goalDone({ by: "operator", summary: "nothing to change" });
  expect(first).toMatchObject({ changed: false, ready: null });
  expect(await events(run, "RUN_GOAL_COMPLETED")).toHaveLength(0);
  const meta = (await s.getScope({})) as any;
  expect(meta.goalBranch.ready).toBeNull();
  expect(goalSummary(meta.goalBranch, await s.listAgents({}), !!meta.ended)).toMatchObject({ state: "stopped", readyAt: null, reason: expect.stringContaining("nothing landed on feat/y") });
  // Work lands, and the driver marks it done again: ready, with the event.
  const W2 = await spawn(run, "wn4", "lead");
  expect(goalSummary(((await s.getScope({})) as any).goalBranch, await s.listAgents({}), false)).toMatchObject({ state: "working", reason: null });
  await s.finish({ agentId: W2, status: "done", result: { summary: "w done", branch: `capcomd/${run}/${W2}`, commit: "abc1234" } });
  await s.startOp({ opId: "mrg-n4", kind: "merge", paramsHash: "n4", data: { ...CHECK("mrg-n4", "operator", W2), target: "feat/y" } });
  await s.finishOp({ opId: "mrg-n4", state: "merged", result: { status: "merged", sha: "def5678" } });
  const second: any = await s.goalDone({ by: "operator", summary: "added it" });
  expect(second).toMatchObject({ changed: true, ready: { plannerId: null, by: "operator", summary: "added it" } });
  expect(await events(run, "RUN_GOAL_COMPLETED")).toHaveLength(1);
  const m2 = (await s.getScope({})) as any;
  expect(goalSummary(m2.goalBranch, await s.listAgents({}), !!m2.ended)).toMatchObject({ state: "ready", reason: null });
}, 60_000);

test("a held planner is still at its goal (not stopped), the run still reads as live, and stopping the run cancels its wakes without waking it", async () => {
  const { goalSummary } = await import("../../src/primitives/goal");
  const State = await import("../../src/primitives/state");
  const run = await newRun();
  const s = await scope(run);
  const P = await spawn(run, "p9", "orch"), C = await spawn(run, "c9", "lead", P);
  await State.kvWrite(run, { k: "_goal", value: { branch: "feat/x", base: "main" }, writer: "operator" });
  await State.kvWrite(run, { k: "_planner", value: { agentId: P }, writer: "operator" });
  await s.finish({ agentId: P, status: "done", result: { summary: "waiting" } });
  const meta = (await s.getScope({})) as any;
  expect(goalSummary(meta.goalBranch, await s.listAgents({}), false)).toMatchObject({ state: "working", reason: null });
  expect(await events(run, "RUN_GOAL_COMPLETED")).toHaveLength(0);
  // Stop: the planner's wake goes first, so the child's end doesn't wake it.
  await (await O()).cancelAgents(run, undefined, "the user stopped it");
  expect((await s.getAgent({ agentId: P }))).toMatchObject({ status: "done", held: false });
  expect((await s.getAgent({ agentId: C }))?.status).toBe("cancelled");
  expect((await events(run, "AGENT_CONTINUED")).filter((e: any) => e.agentId === P)).toHaveLength(0);
  expect((await s.wakeList({ agentId: P, state: "armed" }))).toHaveLength(0);
}, 60_000);

test("an open question is not 'nothing going': an asking planner with nothing running ends done with its question open, and one with an agent still working is held until it ends", async () => {
  const run = await newRun();
  const s = await scope(run);
  const ask = (agentId: string) => s.ask({ agentId, question: "Ship it at 100 or 500?", recommend: "100", key: "q" });
  // Asked, no agents, nothing running: not held, not continued, not failed; the question stays open.
  const P1 = await spawn(run, "pa", "orch");
  const q1 = (await ask(P1)).question;
  const f1: any = await s.finish({ agentId: P1, status: "done", result: { summary: "asked", asked: q1.questionId } });
  expect(f1.held).toBeUndefined();
  expect(f1.continued).toBeUndefined();
  expect(await s.getAgent({ agentId: P1 })).toMatchObject({ status: "done", held: false, asked: { questionId: q1.questionId } });
  expect(await s.wakeList({ agentId: P1, state: "armed" })).toHaveLength(0);
  // Asked, with an agent of its own still working: held (its agent isn't reaped), question still open, and the agent's end continues it.
  const P2 = await spawn(run, "pb", "orch"), C2 = await spawn(run, "cb", "lead", P2);
  const q2 = (await ask(P2)).question;
  const f2: any = await s.finish({ agentId: P2, status: "done", result: { summary: "asked", asked: q2.questionId } });
  expect(f2).toMatchObject({ held: true, orphans: { reaped: [], adopted: [] } });
  expect(await s.getAgent({ agentId: P2 })).toMatchObject({ status: "done", held: true, asked: { questionId: q2.questionId } });
  expect((await s.getAgent({ agentId: C2 }))?.status).toBe("pending");
  await s.finish({ agentId: C2, status: "done", result: { summary: "c done" } });
  expect(await s.getAgent({ agentId: P2 })).toMatchObject({ status: "running", held: false });
  await stop(run);
}, 60_000);

test("an unread answer at finish keeps the parent's agent wake armed until the child actually ends", async () => {
  const run = await newRun();
  const s = await scope(run);
  try {
    const parent = await spawn(run, "waiting", "lead");
    const child = await spawn(run, "answering", "lead", parent);
    // The answer arrives after the runner's last mailbox read. Its parent arms a fresh wait before finish commits.
    await s.sendMessage({ to: child, from: parent, body: "continue with the answer" });
    const waiting = await s.wakeArm({ agentId: parent, filter: { kind: "agents", agents: [child], mode: "any" }, key: "next" });
    expect(waiting.wake.state).toBe("armed");
    const attempt = await s.finish({ agentId: child, status: "done", result: { summary: "asked" } });
    expect(attempt).toMatchObject({ continued: true });
    expect((await events(run, "AGENT_DONE")).filter(e => e.agentId === child)).toHaveLength(1);
    expect(await events(run, "AGENT_WOKEN")).toHaveLength(0);
    expect((await s.wakeList({ agentId: parent }))[0]?.state).toBe("armed");
    const [answer] = await s.inbox({ agentId: child });
    await s.messagesDelivered({ agentId: child, seq: answer!.seq });
    await s.finish({ agentId: child, status: "done", result: { summary: "finished" } });
    const woken = await events(run, "AGENT_WOKEN");
    expect(woken).toHaveLength(1);
    expect(woken[0]).toMatchObject({ agentId: parent, data: { wakeId: waiting.wake.wakeId, text: child + " ended: done" } });
  } finally { await stop(run); }
}, 60_000);

test("an event wake sees a failed attempt while an agent wait follows its unread continuation", async () => {
  const run = await newRun();
  const s = await scope(run);
  try {
    const parent = await spawn(run, "watching", "lead");
    const child = await spawn(run, "resuming", "lead", parent);
    const agent = await s.wakeArm({ agentId: parent, filter: { kind: "agents", agents: [child], mode: "all" }, key: "agent" });
    const event = await s.wakeArm({ agentId: parent, filter: { kind: "events", types: ["AGENT_FAILED"], agent: child }, key: "event" });
    await s.wakeArm({ agentId: child, filter: { kind: "op", op: "chk-pending" }, key: "own" });
    await s.sendMessage({ to: child, from: parent, body: "keep going" });
    expect(await s.finish({ agentId: child, status: "failed", result: { error: "first attempt" } })).toMatchObject({ continued: true });
    expect((await events(run, "AGENT_WOKEN")).map(e => e.data.wakeId)).toEqual([event.wake.wakeId]);
    expect((await s.wakeList({ agentId: child }))[0]?.state).toBe("armed");
    // With no message reader, there is no next attempt. The agent wait fires and the child's own wait ends.
    await s.finish({ agentId: child, status: "done", result: {}, readsMessages: false });
    expect((await events(run, "AGENT_WOKEN")).map(e => e.data.wakeId)).toEqual([event.wake.wakeId, agent.wake.wakeId]);
    expect((await s.wakeList({ agentId: child }))[0]?.state).toBe("cancelled");
  } finally { await stop(run); }
}, 60_000);

test("an orchestration wait observes mailbox progress without consuming it or leaving an await edge", async () => {
  const run = await newRun();
  const s = await scope(run);
  const waiter = await spawn(run, "router", "orch"), child = await spawn(run, "slow", "lead", waiter);
  const poll = { waiter, targets: [child], watchInbox: true };
  try {
    const start = await s.awaitBegin(poll);
    expect(start).toMatchObject({ inboxAfter: 0 });
    expect(await s.listAwaits({})).toHaveLength(1);
    const { seq } = await s.sendMessage({ to: waiter, from: "operator", body: "change the priority" });
    const interrupted = await s.awaitBegin(poll);
    expect(interrupted).toMatchObject({ inbox: { after: 0, seq } });
    expect(await s.listAwaits({})).toHaveLength(0);
    expect(await s.pullMessages({ agentId: waiter })).toMatchObject([{ seq, body: "change the priority" }]);
    await s.messagesDelivered({ agentId: waiter, seq });
    // Delivery can race a running tool call. It must interrupt the old call once, but not the next one.
    expect(await s.awaitBegin({ ...poll, inboxAfter: 0 })).toMatchObject({ inbox: { after: 0, seq } });
    expect(await s.awaitBegin(poll)).toEqual({ ok: true, inboxAfter: seq });
    const other = await spawn(run, "other", "lead", waiter);
    await s.sendMessage({ to: other, from: waiter, body: "only for other" });
    expect(await s.awaitBegin(poll)).toEqual({ ok: true, inboxAfter: seq });
    // An ordinary worker and an older client retain their existing wait semantics.
    expect(await s.awaitBegin({ waiter: other, targets: [child], watchInbox: true })).toEqual({ ok: true });
    await s.sendMessage({ to: waiter, from: "operator", body: "later" });
    expect(await s.awaitBegin({ waiter, targets: [child] })).toEqual({ ok: true });
  } finally { await stop(run); }
}, 120_000);

test("a large inbox only acknowledges complete returned messages across byte and count boundaries", async () => {
  const run = await newRun();
  const s = await scope(run);
  const agentId = await spawn(run, "burst", "orch");
  const { mint, ALL_OPS } = await import("../../src/subagents/token");
  const { handleRpc } = await import("../../src/subagents/rpc");
  const { token } = mint({ run, sub: agentId, ops: [...ALL_OPS] });
  try {
    const sent = [];
    for (let i = 0; i < 55; i++) {
      const body = i < 20 ? "🍏".repeat(4000) : "small";
      sent.push((await s.sendMessage({ to: agentId, from: "operator", body })).seq);
    }
    const received: number[] = [];
    let after = 0;
    for (let page = 0; page < 4; page++) {
      const r = await handleRpc({ id: "burst-" + page, token, op: "inbox", args: { after } }, { runId: run, agentId });
      if (!r.ok) throw new Error(r.error.message);
      const result = r.result as { messages: { seq: number }[]; more?: boolean; after?: number };
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(256 * 1024);
      if (page === 0) expect(result.messages.length).toBeLessThan(20);
      if (page === 1) expect(result.messages).toHaveLength(32);
      received.push(...result.messages.map(m => m.seq));
      expect((await s.pullMessages({ agentId })).map(m => m.seq)).toEqual(sent.slice(received.length));
      if (!result.more) break;
      expect(result.after).toBe(received.at(-1));
      after = result.after!;
    }
    expect(received).toEqual(sent);

    const before = await s.sendMessage({ to: agentId, from: "operator", body: "read now" });
    const deferred = await s.sendMessage({ to: agentId, from: "operator", body: "new model", model: "other" });
    const later = await s.sendMessage({ to: agentId, from: "operator", body: "also later" });
    const read = (cursor: number) => handleRpc({ id: "model-" + cursor, token, op: "inbox", args: { after: cursor } }, { runId: run, agentId });
    expect(await read(sent.at(-1)!)).toMatchObject({ ok: true, result: { messages: [{ seq: before.seq }], nextTurn: true } });
    expect(await read(later.seq)).toMatchObject({ ok: true, result: { messages: [], nextTurn: true } });
    expect(await s.pullMessages({ agentId })).toMatchObject([{ seq: deferred.seq, nextTurn: true }]);
    expect(await s.inbox({ agentId, after: before.seq })).toHaveLength(2);
  } finally { await stop(run); }
}, 120_000);
