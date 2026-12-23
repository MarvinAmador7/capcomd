// A background job's completion and its fallback deadline are ONE durable wait (a job wake, src/actors/wakes.ts kind
// `job`): `capcomd job start --deadline 40m -- <cmd>` or `capcomd wake --job <id> [--in …]`. The job's end fires it in
// the transaction that records the end (scope.jobWrite), with the job's own message (its key and sender), so the agent
// gets exactly one actionable message whichever way the end and the arming interleave; a deadline that comes first says
// the job still runs, and the result still comes once later. A quiet end (the agent killed it) retires it without a
// message; `wake --cancel` takes it back and the job's normal message still comes. The deadline is a durable alarm (it
// survives an engine restart). An agent waits only on its own jobs; a Codex agent (no message after its prompt) gets
// the synchronous path. Through the RPC and the scope, in-process, with real jobs in this host's "machine".
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";
import type { JobMachine } from "../../src/jobs/machine";

let engine: Engine;
let repo: Awaited<ReturnType<typeof bareRepo>>;
let env: Record<string, string>;
let dir = "";
const saved = { ...process.env };

beforeAll(async () => {
  repo = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-job-wake-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    worker: { provider: "claude", auth: "apikey", maxTurns: 20, children: { allowSpawn: true, maxDepth: 1, maxChildren: 2, allowedChildProfiles: ["worker"] } },
    cworker: { provider: "codex", auth: "apikey", maxTurns: 20 },
  } }));
  env = {
    ...repo.env,
    CAPCOMD_HOME: join(dir, "home"),
    CAPCOMD_AGENTS_FILE: agentsFile,
    CAPCOMD_SANDBOX: "fake-host",
    CAPCOMD_AGENT_WORKDIR: join(dir, "vm"),
    CAPCOMD_JOBS_POLL_MS: "100",
    CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    ANTHROPIC_API_KEY: "sk-ant-api03-JOBWAKE-abcdefghijklmnopqrstuvwxyz0123456789",
    CAPCOMD_ENV: "image",
  };
  Object.assign(process.env, env); // the engine (actors) inherits process.env
  const port = await testPort();
  engine = new Engine("job-wake", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

afterAll(async () => {
  (await import("../../src/jobs/service")).resetJobs();
  // This file's jobs run on this host, named by its dir: none outlives it.
  const mine = Bun.spawnSync(["ps", "-A", "-o", "pid=,command="]).stdout.toString().split("\n").filter((l) => dir && l.includes(dir)).map((l) => Number(l.trim().split(/\s+/)[0]));
  for (const pid of mine) if (pid > 1 && pid !== process.pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  await engine?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
  if (repo) rmSync(repo.root, { recursive: true, force: true });
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

const scope = async (run: string) => (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
const newRun = async () => {
  const x = await capcomd(["run", "new", "--json"], env);
  return JSON.parse(x.stdout.trim().split("\n").pop()!).runId as string;
};
const spawn = async (run: string, key: string, profile = "worker", parent?: string) =>
  (await (await import("../../src/primitives/ops")).spawnAgent({ runId: run, task: `[steady] ${key}`, key, profile, start: false, ...(parent ? { parent } : {}) })).agentId;

/** The agent's "machine": this host, a directory of this file's. */
function machine(run: string, agentId: string): JobMachine {
  const m = mkdtempSync(join(dir, "m-"));
  return {
    runId: run, agentId, dir: join(m, "jobs"), cwd: m, node: Bun.which("node") ?? "node",
    exec: (cmd, o) => new Promise((done) => execFile(cmd[0]!, cmd.slice(1), { cwd: o.cwd, timeout: o.timeoutMs, encoding: "utf8" }, (e, stdout, stderr) => done({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0, stdout, stderr }))),
  };
}
const machines = new Map<string, JobMachine>();
const rpc = async (run: string, agentId: string, op: string, args: Record<string, unknown>) => {
  const { mint, ALL_OPS } = await import("../../src/subagents/token");
  const { handleRpc } = await import("../../src/subagents/rpc");
  const { token } = mint({ run, sub: agentId, ops: [...ALL_OPS] });
  const k = `${run}/${agentId}`;
  if (!machines.has(k)) machines.set(k, machine(run, agentId));
  return handleRpc({ id: `t-${Math.random().toString(36).slice(2)}`, token, op, args }, { runId: run, agentId, jobs: machines.get(k)! }) as Promise<any>;
};
const inbox = async (run: string, agentId: string) => (await (await scope(run)).inbox({ agentId })) as Array<{ from: string; body: string; seq: number }>;
const wakesOf = async (run: string, agentId: string) => (await (await scope(run)).wakeList({ agentId })) as any[];
const events = async (run: string, type: string) => ((await (await scope(run)).getEvents({})) as any[]).filter((e) => e.type === type);
async function until<T>(f: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(50); }
}
/** A command that runs until the test writes `go` in its machine's folder, then prints `out`. */
const gated = (go: string, out: string) => `while [ ! -e ${go} ]; do sleep 0.05; done; echo ${out}`;

/** A job record as src/jobs/service.ts writes it (the scope's kv), for tests that drive the scope directly. */
const record = (run: string, agentId: string, jobId: string, state: "running" | "done", stdout = "") => ({
  jobId, plugin: null, spec: { kind: "exec", runId: run, owner: { agentId }, cmd: ["x"], label: "build" }, state, startedAt: new Date(Date.now() - 1000).toISOString(),
  endedAt: state === "running" ? null : new Date().toISOString(), result: state === "running" ? null : { code: 0, stdout, stderr: "", truncated: false }, reason: null, by: agentId, timeoutMs: null, paramsHash: "h",
});
const started = (s: any, run: string, agentId: string, jobId: string) =>
  s.jobWrite({ job: record(run, agentId, jobId, "running"), event: "JOB_STARTED", agentId, data: { jobId, kind: "exec", owner: agentId, label: "build", plugin: null } });
const end = (s: any, run: string, agentId: string, jobId: string, o: { quiet?: boolean } = {}) =>
  s.jobWrite({ job: record(run, agentId, jobId, "done", `${jobId}-out`), event: "JOB_ENDED", agentId, data: { jobId, state: "done", code: 0, reason: null, ms: 1000 }, ...(o.quiet ? { quiet: true } : {}) });
/** What src/jobs/service.ts notifyAgent sends when no wake delivered the job's message. */
const notify = (s: any, agentId: string, jobId: string) => s.sendMessage({ to: agentId, from: jobId, body: `job ${jobId} ended`, key: `job-ended-${jobId}` });

test("job start --deadline: the job's end is its one message (from the job), and it retires the deadline; a retry is the same wait", async () => {
  const run = await newRun();
  const A = await spawn(run, "A");
  const go = join(dir, `go-${run}`);
  const start = { cmd: [gated(go, "built-ok")], label: "build", foregroundMs: 0, deadline: "40m", note: "read the build", key: "build" };
  const r = await rpc(run, A, "job.start", start);
  expect(r.ok).toBe(true);
  expect(r.result).toMatchObject({ state: "running", wakeState: "armed", wakeKind: "job", wakeJob: r.result.jobId });
  expect(r.result.wake).toMatch(/^wk-/);
  expect(r.result.wakeAt - Date.now()).toBeGreaterThan(39 * 60_000);
  expect(r.result.hint).toMatch(/Arm no other timer/);
  // Retried with the same key while it runs: the same job and the same wake, nothing armed twice.
  const again = await rpc(run, A, "job.start", start);
  expect(again.result).toMatchObject({ jobId: r.result.jobId, wake: r.result.wake, wakeState: "armed" });
  expect((await wakesOf(run, A)).filter((w) => w.filter.kind === "job")).toHaveLength(1);
  writeFileSync(go, "");
  const msgs = await until(async () => { const m = await inbox(run, A); return m.length ? m : null; });
  expect(msgs).toHaveLength(1);
  expect(msgs[0]).toMatchObject({ from: r.result.jobId });
  expect(msgs[0]!.body).toContain(`Your background job ${r.result.jobId} (build) finished (exit 0)`);
  expect(msgs[0]!.body).toContain("built-ok");
  expect(msgs[0]!.body).toContain("Your note when you asked for it: read the build");
  // The wake fired at the job's end (its cause seq), once; the service sent nothing more.
  await Bun.sleep(1000);
  expect(await inbox(run, A)).toHaveLength(1);
  const w = (await wakesOf(run, A)).find((x) => x.wakeId === r.result.wake);
  expect(w).toMatchObject({ state: "fired", reason: `job ${r.result.jobId} ended: done` });
  expect(w.firedSeq).not.toBeNull();
  expect((await events(run, "AGENT_WOKEN")).filter((e) => e.data.wakeId === r.result.wake)).toHaveLength(1);
  expect((await events(run, "AGENT_WAKE_ARMED")).find((e) => e.data.wakeId === r.result.wake)?.data).toMatchObject({ kind: "job", job: r.result.jobId });
}, 60_000);

test("completion before registration: the wake fires at once onto the job's message, never a second one", async () => {
  const run = await newRun();
  const A = await spawn(run, "A");
  const s = await scope(run);
  // Its result message was already sent (the job ended, nobody waited on it): arming on it adds nothing.
  await started(s, run, A, "job-before1");
  expect((await end(s, run, A, "job-before1")).woke).toBeUndefined();
  await notify(s, A, "job-before1");
  const r = await rpc(run, A, "wake", { job: "job-before1", in: "10m" });
  expect(r.result).toMatchObject({ wakeState: "fired", wakeKind: "job", jobId: "job-before1" });
  expect(await inbox(run, A)).toHaveLength(1);
  // Ended with no message yet (its end and its delivery not done): the wake delivers the job's message itself, and the
  // delivery that comes after finds it there (one key).
  await started(s, run, A, "job-before2");
  await end(s, run, A, "job-before2");
  expect((await rpc(run, A, "wake", { job: "job-before2" })).result.wakeState).toBe("fired");
  expect((await notify(s, A, "job-before2")).replayed).toBe(true);
  const m = (await inbox(run, A)).filter((x) => x.from === "job-before2");
  expect(m).toHaveLength(1);
  expect(m[0]!.body).toContain("job-before2-out");
}, 60_000);

test("completion during registration: arming and the end race, and exactly one message comes each time", async () => {
  const run = await newRun();
  const A = await spawn(run, "A");
  const s = await scope(run);
  for (let i = 0; i < 6; i++) {
    const id = `job-race${i}aa`;
    await started(s, run, A, id);
    const arm = () => rpc(run, A, "wake", { job: id, in: "10m" });
    const ended = async () => { const r = await end(s, run, A, id); if (!r.woke) await notify(s, A, id); return r; };
    const [a] = i % 2 ? await Promise.all([arm(), ended()]) : (await Promise.all([ended(), arm()])).reverse();
    expect(a.ok).toBe(true);
    // The end was seen in the arming transaction or the arming in the end's: no wake left waiting on a job that ended.
    const w = (await wakesOf(run, A)).find((x) => x.wakeId === a.result.wake);
    expect(w.state).toBe("fired");
    expect((await inbox(run, A)).filter((m) => m.from === id)).toHaveLength(1);
  }
  expect(await inbox(run, A)).toHaveLength(6);
}, 60_000);

test("a deadline that comes first says the job still runs; its later end still delivers the result, once", async () => {
  const run = await newRun();
  const A = await spawn(run, "A");
  const go = join(dir, `go-${run}`);
  const r = await rpc(run, A, "job.start", { cmd: [gated(go, "late-ok")], label: "slow", foregroundMs: 0, deadline: "2s" });
  expect(r.result).toMatchObject({ state: "running", wakeState: "armed" });
  const first = await until(async () => { const m = await inbox(run, A); return m.length ? m : null; });
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ from: `wake-${r.result.wake}` });
  expect(first[0]!.body).toContain(`your deadline for job ${r.result.jobId} came, and it is still running`);
  expect(first[0]!.body).toContain(`capcomd job kill ${r.result.jobId}`);
  writeFileSync(go, "");
  const both = await until(async () => { const m = await inbox(run, A); return m.length >= 2 ? m : null; });
  expect(both[1]).toMatchObject({ from: r.result.jobId });
  expect(both[1]!.body).toContain("late-ok");
  await Bun.sleep(800);
  expect(await inbox(run, A)).toHaveLength(2);
  expect((await events(run, "AGENT_WOKEN")).filter((e) => e.data.wakeId === r.result.wake).map((e) => e.data.by)).toEqual(["deadline"]);
}, 60_000);

test("wake --job with a new time retimes the armed job wake: one wake, its new deadline and note, one deadline message", async () => {
  const run = await newRun();
  const A = await spawn(run, "A");
  const go = join(dir, `go-${run}`);
  const r = await rpc(run, A, "job.start", { cmd: [gated(go, "moved-ok")], label: "moved", foregroundMs: 0, deadline: "2s", note: "old note" });
  expect(r.result).toMatchObject({ state: "running", wakeState: "armed" });
  // Later: the same wake takes the new deadline and note; the old alarm (2s) fires nothing.
  const later = await rpc(run, A, "wake", { job: r.result.jobId, in: "5s", note: "new note" });
  expect(later.result).toMatchObject({ wake: r.result.wake, wakeState: "armed", wakeJob: r.result.jobId, retimed: true });
  expect(later.result.wakeAt - Date.now()).toBeGreaterThan(4000);
  expect((await wakesOf(run, A)).filter((w) => w.state === "armed")).toMatchObject([{ wakeId: r.result.wake, at: later.result.wakeAt, note: "new note" }]);
  await Bun.sleep(3000);
  expect(await inbox(run, A)).toHaveLength(0);
  const m = await until(async () => { const x = await inbox(run, A); return x.length ? x : null; });
  expect(m).toMatchObject([{ from: `wake-${r.result.wake}` }]);
  expect(m[0]!.body).toContain(`your deadline for job ${r.result.jobId} came`);
  expect(m[0]!.body).toContain("new note");
  // Without a time it stays the wait it was; an earlier time moves it sooner.
  const k = await rpc(run, A, "job.start", { cmd: [gated(go + "-2", "soon-ok")], label: "soon", foregroundMs: 0, deadline: "10m" });
  expect((await rpc(run, A, "wake", { job: k.result.jobId })).result).toMatchObject({ wake: k.result.wake, wakeAt: k.result.wakeAt });
  const sooner = await rpc(run, A, "wake", { job: k.result.jobId, in: "1s" });
  expect(sooner.result).toMatchObject({ wake: k.result.wake, retimed: true });
  const n = await until(async () => { const x = await inbox(run, A); return x.length >= 2 ? x : null; });
  expect(n[1]).toMatchObject({ from: `wake-${k.result.wake}` });
  writeFileSync(go, ""); writeFileSync(go + "-2", "");
  const all = await until(async () => { const x = await inbox(run, A); return x.length >= 4 ? x : null; });
  expect(all.slice(2).map((x) => x.from).sort()).toEqual([k.result.jobId, r.result.jobId].sort());
  await Bun.sleep(800);
  expect(await inbox(run, A)).toHaveLength(4);
  expect((await events(run, "AGENT_WOKEN")).filter((e) => [r.result.wake, k.result.wake].includes(e.data.wakeId)).map((e) => e.data.by)).toEqual(["deadline", "deadline"]);
}, 60_000);

test("wake --cancel takes the wait back (the job's own message still comes); job kill retires it with no message", async () => {
  const run = await newRun();
  const A = await spawn(run, "A");
  const go = join(dir, `go-${run}`);
  const r = await rpc(run, A, "job.start", { cmd: [gated(go, "kept-ok")], label: "kept", foregroundMs: 0, deadline: "10m" });
  expect((await rpc(run, A, "wake", { cancel: r.result.wake })).result.wake).toMatchObject({ state: "cancelled" });
  writeFileSync(go, "");
  const m = await until(async () => { const x = await inbox(run, A); return x.length ? x : null; });
  expect(m).toHaveLength(1);
  expect(m[0]).toMatchObject({ from: r.result.jobId });
  expect(m[0]!.body).toContain("kept-ok");
  // Killed by its agent: no message comes, and the wait on it is retired in the end's transaction.
  const k = await rpc(run, A, "job.start", { cmd: ["sleep 30"], label: "doomed", foregroundMs: 0, deadline: "10m" });
  expect((await rpc(run, A, "job.kill", { job: k.result.jobId })).ok).toBe(true);
  const w = await until(async () => { const x = (await wakesOf(run, A)).find((y) => y.wakeId === k.result.wake); return x?.state !== "armed" ? x : null; });
  expect(w).toMatchObject({ state: "cancelled", reason: "job" });
  expect((await events(run, "AGENT_WAKE_CANCELLED")).find((e) => e.data.wakeId === k.result.wake)?.data.reason).toBe("job");
  await Bun.sleep(800);
  expect(await inbox(run, A)).toHaveLength(1);
  // A quiet end (scope level): the same.
  const s = await scope(run);
  await started(s, run, A, "job-quiet01");
  const q = await rpc(run, A, "wake", { job: "job-quiet01" });
  expect((await end(s, run, A, "job-quiet01", { quiet: true })).woke).toBeUndefined();
  expect((await wakesOf(run, A)).find((y) => y.wakeId === q.result.wake)).toMatchObject({ state: "cancelled", reason: "job" });
  expect(await inbox(run, A)).toHaveLength(1);
}, 60_000);

test("an agent waits only on its own jobs", async () => {
  const run = await newRun();
  const A = await spawn(run, "A"), B = await spawn(run, "B");
  const A1 = await spawn(run, "A1", "worker", A);
  const s = await scope(run);
  await started(s, run, A1, "job-child01");
  for (const who of [A, B]) {
    const r = await rpc(run, who, "wake", { job: "job-child01" });
    expect(r.ok).toBe(false);
    expect(r.error.message).toMatch(/isn't one of yours/);
  }
  expect((await rpc(run, A1, "wake", { job: "job-nothere1" })).error.message).toMatch(/isn't one of yours/);
  expect((await rpc(run, A1, "wake", { job: "job-child01" })).result.wakeState).toBe("armed");
  // Its end wakes only its owner.
  await end(s, run, A1, "job-child01");
  expect((await inbox(run, A1)).map((m) => m.from)).toEqual(["job-child01"]);
  expect(await inbox(run, A)).toHaveLength(0);
}, 60_000);

test("a deadline survives an engine restart (a durable alarm), and the job's later end still comes once", async () => {
  const run = await newRun();
  const A = await spawn(run, "A");
  const s = await scope(run);
  await started(s, run, A, "job-restart1");
  const w = await rpc(run, A, "wake", { job: "job-restart1", inMs: 6000 });
  expect(w.result.wakeState).toBe("armed");
  await engine.stop();
  await engine.start(null);
  const s2 = await scope(run);
  const m = await until(async () => { const x = await s2.inbox({ agentId: A }).catch(() => []); return x.length ? x : null; }, 60_000);
  expect(m).toHaveLength(1);
  expect(m[0]!.body).toContain("your deadline for job job-restart1 came");
  expect((await end(s2, run, A, "job-restart1")).woke).toBeUndefined();
  await notify(s2, A, "job-restart1");
  expect((await s2.inbox({ agentId: A })).map((x: any) => x.from)).toEqual([`wake-${w.result.wake}`, "job-restart1"]);
}, 120_000);

test("a Codex agent (no message after its prompt) gets the synchronous path: no wake, a foreground wait up to its deadline", async () => {
  const run = await newRun();
  const C = await spawn(run, "C", "cworker");
  const t0 = Date.now();
  const r = await rpc(run, C, "job.start", { cmd: ["sleep 30"], label: "long", deadline: "2s" });
  expect(r.result).toMatchObject({ state: "running", deadline: "not armed" });
  expect(r.result.wake).toBeUndefined();
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
  expect(r.result.hint).toMatch(/capcomd job output/);
  expect(await wakesOf(run, C)).toHaveLength(0);
  expect((await rpc(run, C, "wake", { job: r.result.jobId })).error.message).toMatch(/Codex agent can't be woken/);
  // A quick one answers with its result, as any start does.
  const q = await rpc(run, C, "job.start", { cmd: ["echo quick-ok"], label: "quick", deadline: "2s" });
  expect(q.result).toMatchObject({ state: "done", stdout: "quick-ok\n" });
  await rpc(run, C, "job.kill", { job: r.result.jobId });
}, 60_000);
