// Plugin API §16.1 item 3 and ADR-026 §4: an orchestrate agent that spawned no agents ends `failed`
// (orchestrate_no_children), unless its turn ended because it asked a question that is still open: "ask and stop" is
// not giving up. Found in a live run: a planner investigated, asked the user to approve its plan before spawning
// anyone, and was finished failed (and the run with it) for the four minutes the user took to answer.
//
// Against a real engine and runner (the fake claude in a host-exec sandbox): the asking planner ends as any agent that
// asked does (done, `result.asked`, its question open as the user's approval), no agent.failed and no run.failed come
// out of its events, and the user's answer continues it as before. A planner that asks and then spawns finishes done;
// one that never asked still fails; a worker that asks is unchanged.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";
import { lifecycleEvents } from "../../src/api/lifecycle";
import { approvalIdFor } from "../../src/api/source";
import { rivetSource } from "../../src/api/rivet-source";

let engine: Engine;
let env: Record<string, string>;
let dir = "";
const runs: string[] = [];
const saved = { ...process.env };

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-orch-ask-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    planner: { provider: "claude", auth: "apikey", maxTurns: 20, toolMode: "orchestrate", children: { allowSpawn: true, maxChildren: 2, maxDepth: 2, allowedChildProfiles: ["lead", "worker"] } },
    lead: { provider: "claude", auth: "apikey", maxTurns: 20, children: { allowSpawn: true, maxChildren: 2, maxDepth: 1, allowedChildProfiles: ["worker"] } },
    worker: { provider: "claude", auth: "apikey", maxTurns: 20 },
  } }));
  env = {
    ...r.env,
    CAPCOMD_HOME: join(dir, "home"),
    CAPCOMD_HARNESS_SOCKET: join(dir, "home", "harness.sock"),
    CAPCOMD_AGENTS_FILE: agentsFile,
    CAPCOMD_SANDBOX: "fake-host",
    CAPCOMD_AGENT_CLAUDE_BIN: new URL("../agents/fake-claude.sh", import.meta.url).pathname,
    CAPCOMD_AGENT_WORKDIR: join(dir, "vm"),
    CAPCOMD_AGENT_POLL_MS: "100",
    CAPCOMD_AGENT_CHECKPOINT_MS: "300",
    CAPCOMD_VM_RPC_POLL_MS: "200",
    CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    CAPCOMD_RPC_KEY: `orch-ask-${Math.random()}`,
    ANTHROPIC_API_KEY: "sk-ant-api03-ORCHASK-abcdefghijklmnopqrstuvwxyz0123456789",
    CAPCOMD_ENV: "image",
    CAPCOMD_MESSAGE_FALLBACK_MS: "600000",
  };
  Object.assign(process.env, env); // the engine (actors) inherits process.env
  const port = await testPort();
  engine = new Engine("orch-ask", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

afterAll(async () => {
  const mine = Bun.spawnSync(["ps", "-A", "-o", "pid=,command="]).stdout.toString().split("\n").filter((l) => (dir && l.includes(dir)) || runs.some((r) => l.includes(`/${r}/`))).map((l) => Number(l.trim().split(/\s+/)[0]));
  for (const pid of mine) if (pid > 1 && pid !== process.pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  await engine?.stop();
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const cj = async (args: string[]) => {
  const x = await capcomd([...args, "--json"], env);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};
const scope = async (run: string) => (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
const events = async (run: string) => (await (await scope(run)).getEvents({})) as any[];
const newRun = async () => { const run = (await cj(["run", "new", "--key", `oa-${Math.random().toString(36).slice(2)}`])).j?.runId as string; runs.push(run); return run; };
const awaitOne = async (run: string, id: string) => (await cj(["await", run, id, "--timeout-ms", "90000"])).j?.agents?.[0];
/** Until `pred` holds of the agent's record, at most `ms`. */
async function until(run: string, id: string, pred: (a: any) => boolean, ms = 90_000) {
  const t = Date.now();
  for (;;) {
    const a = await (await scope(run)).getAgent({ agentId: id });
    if (a && pred(a)) return a;
    if (Date.now() - t > ms) throw new Error(`${id} never got there: ${JSON.stringify({ status: a?.status, epoch: a?.epoch, asked: a?.asked, result: a?.result })}`);
    await Bun.sleep(150);
  }
}
/** The run.* lifecycle events of a run's events so far, in order (what a client folds the run's state from). */
const runStates = async (run: string) => lifecycleEvents(run, await events(run) as any).filter((e) => e.type.startsWith("run.")).map((e) => e.type);

test("an orchestrate agent that asks and stops, with no children yet, is not failed: its question is open and the run doesn't fail", async () => {
  const run = await newRun();
  const planner = (await cj(["spawn", run, "--profile", "planner", "--task", "[ask][nochange] plan it, then ask the user to approve", "--key", "pl"])).j?.agentId as string;
  const first = await awaitOne(run, planner);
  // The same end as any agent that asked: done, with its question open (not failed, no orchestrate_no_children).
  const qid = String(first.result.asked); // (read before toMatchObject: bun's asymmetric matchers overwrite what they match)
  expect(qid).toMatch(/^qst-/);
  expect(first.status).toBe("done");
  expect(first.result.errorKind).toBeUndefined();
  expect(first.result.error).toBeUndefined();
  const a = await (await scope(run)).getAgent({ agentId: planner });
  expect(a!.asked).toMatchObject({ questionId: qid, question: "Ship the limiter at 100 or 500 req/min?" });
  // Its question is the user's approval, still pending.
  const approvalId = approvalIdFor(run, qid);
  expect(await rivetSource().approvals(run)).toEqual([expect.objectContaining({ approvalId, kind: "question", requestedBy: { agentId: planner, runId: run } })]);
  // What the events say: asked, no agent.failed, and the run never failed.
  const evs = await events(run);
  expect(evs.filter((e) => e.type === "AGENT_FAILED")).toEqual([]);
  expect(evs.filter((e) => e.type === "AGENT_ASKED")).toHaveLength(1);
  const lc = lifecycleEvents(run, evs as any);
  expect(lc.filter((e) => e.type === "agent.failed")).toEqual([]);
  expect(lc.map((e) => e.type)).toContain("agent.asked");
  expect(lc.map((e) => e.type)).toContain("approval.requested");
  expect(lc.filter((e) => e.type === "run.failed")).toEqual([]);
  // It stays so while the user thinks about it.
  await Bun.sleep(1500);
  expect((await (await scope(run)).getAgent({ agentId: planner }))!).toMatchObject({ status: "done", asked: { questionId: qid } });
  expect(await runStates(run)).not.toContain("run.failed");

  // The user's answer continues it, as for any agent that asked; it then spawns a helper and finishes done.
  const sent = await cj(["send", run, planner, "Go with 500 req/min. Spawn it now: capcomd spawn --profile worker", "--key", "answer"]);
  expect(sent.j).toMatchObject({ continued: true, epoch: 2 });
  const second = await until(run, planner, (x) => x.epoch === 2 && x.status === "done");
  expect(second.asked).toBeNull();
  expect(second.result.errorKind).toBeUndefined();
  expect((await (await scope(run)).listAgents({})).filter((x: any) => x.parent === planner)).toHaveLength(1);
  expect((await events(run)).filter((e) => e.type === "AGENT_FAILED" && e.agentId === planner)).toEqual([]);
  expect(await runStates(run)).not.toContain("run.failed");
  expect(await (await scope(run)).getQuestion({ questionId: qid })).toMatchObject({ state: "answered", answer: "Go with 500 req/min. Spawn it now: capcomd spawn --profile worker" });
}, 180_000);

test("the old rule stands: an orchestrate agent that asked, was answered and spawned nothing fails then", async () => {
  const run = await newRun();
  const planner = (await cj(["spawn", run, "--profile", "planner", "--task", "[ask][nochange] plan it", "--key", "pl"])).j?.agentId as string;
  const first = await awaitOne(run, planner);
  expect(first).toMatchObject({ status: "done", result: { asked: expect.stringMatching(/^qst-/) } });
  // Answered, it gives up without spawning: its question is no longer open, so it ends as an agent that spawned none.
  await cj(["send", run, planner, "[nochange] go with 500 req/min", "--key", "answer"]);
  const second = await until(run, planner, (x) => x.epoch === 2 && (x.status === "done" || x.status === "failed"));
  expect(second).toMatchObject({ status: "failed", result: { errorKind: "orchestrate_no_children" } });
  expect(await runStates(run)).toContain("run.failed");
}, 180_000);

test("the run's planner that only replied to the user is not failed: it talked, and their next message continues it", async () => {
  const run = await newRun();
  // The key makes it the run's planner (plannerOf), who the user talks to.
  const planner = (await cj(["spawn", run, "--profile", "planner", "--task", "[nochange] hi", "--key", "planner"])).j?.agentId as string;
  const first = await awaitOne(run, planner);
  expect(first).toMatchObject({ status: "done", result: { talked: true } });
  expect(first.result.errorKind).toBeUndefined();
  expect((await events(run)).filter((e) => e.type === "AGENT_FAILED")).toEqual([]);
  await cj(["send", run, planner, "[nochange] and how are you?", "--key", "more"]);
  expect(await until(run, planner, (x) => x.epoch === 2 && ["done", "failed"].includes(x.status))).toMatchObject({ status: "done", result: { talked: true } });
}, 180_000);

test("a worker that asks is unchanged; an orchestrate agent that never asked and spawned nothing still fails", async () => {
  const run = await newRun();
  const worker = (await cj(["spawn", run, "--profile", "worker", "--task", "[ask] ship the limiter", "--key", "w"])).j?.agentId as string;
  expect(await awaitOne(run, worker)).toMatchObject({ status: "done", result: { asked: expect.stringMatching(/^qst-/) } });
  const planner = (await cj(["spawn", run, "--profile", "planner", "--task", "[nochange] plan it", "--key", "pl"])).j?.agentId as string;
  const done = await awaitOne(run, planner);
  expect(done).toMatchObject({ status: "failed", result: { errorKind: "orchestrate_no_children" } });
}, 180_000);
