// Delegate with an outcome through the agent RPC against a real engine: `spawn` with `work` spawns the child and plans
// its task (checked on the scope first, run and rolled back), the child as its only worker and the caller as owner.
// Retries with the same key give one child and one task; other work under that key conflicts; a bad plan or one
// outside the caller's subtree spawns nothing; a plain spawn still makes no task. Drivers are off: nothing runs.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";

let engine: Engine;
let env: Record<string, string>;
let dir = "";
const saved = { ...process.env };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "capcomd-delegate-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    lead: { provider: "claude", auth: "apikey", maxTurns: 20, children: { allowSpawn: true, maxDepth: 1, maxChildren: 8, allowedChildProfiles: ["worker"] } },
    worker: { provider: "claude", auth: "apikey", maxTurns: 20 },
  } }));
  env = {
    CAPCOMD_HOME: join(dir, "home"),
    CAPCOMD_AGENTS_FILE: agentsFile,
    CAPCOMD_SANDBOX: "fake-host",
    CAPCOMD_NO_DRIVER: "1",
    CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    CAPCOMD_RPC_KEY: `delegate-${Math.random()}`,
    ANTHROPIC_API_KEY: "sk-ant-api03-DELEGATE-abcdefghijklmnopqrstuvwxyz0123456789",
    CAPCOMD_ENV: "image",
  };
  Object.assign(process.env, env);
  const port = await testPort();
  engine = new Engine("delegate", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

afterAll(async () => {
  await engine?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

const work = { task: "wrk-api", title: "Login API", outcomes: [{ id: "api", expect: "Passes the contract test", verify: { check: "unit", target: "main" } }] };

test("spawn with work: one child, one task with it as the only worker, across retries; conflicts and refusals spawn nothing", async () => {
  const run = JSON.parse((await capcomd(["run", "new", "--json"], env)).stdout.trim().split("\n").pop()!).runId as string;
  const O = await import("../../src/primitives/ops");
  const S = await import("../../src/primitives/state");
  const { mint, ALL_OPS } = await import("../../src/subagents/token");
  const { handleRpc } = await import("../../src/subagents/rpc");
  const scope = (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
  try {
    const lead = (await O.spawnAgent({ runId: run, task: "[steady] lead", key: "lead", profile: "lead", start: false })).agentId;
    const sibling = (await O.spawnAgent({ runId: run, task: "[steady] sibling", key: "sibling", profile: "lead", start: false })).agentId;
    const { token } = mint({ run, sub: lead, ops: [...ALL_OPS] });
    let n = 0;
    const spawn = (args: Record<string, unknown>) => handleRpc({ id: `s-${++n}`, token, op: "spawn", args: { profile: "worker", task: "Build the login API", ...args } }, { runId: run, agentId: lead });
    const show = (task: string) => S.boardWork(run, "driver", S.boardCommand({ action: "show", task })) as Promise<any>;
    const tasks = async () => ((await S.boardWork(run, "driver", S.boardCommand({ action: "work", data: { brief: true } }))) as any).tasks.map((t: any) => t.taskId);
    const childOf = (key: string) => O.childAgentIdFor(run, lead, `${lead}:${key}`);

    const first: any = await spawn({ key: "d1", work });
    expect(first).toMatchObject({ ok: true, result: { agentId: childOf("d1"), created: true, work: { task: "wrk-api", owner: lead, worker: childOf("d1") } } });
    const t = (await show("wrk-api")).task;
    expect(t).toMatchObject({ owner: lead, workers: [childOf("d1")] });
    expect(t.outcomes[0].verify).toMatchObject({ ref: childOf("d1"), check: "unit" });
    const child: any = await scope.getAgent({ agentId: childOf("d1") });
    expect(child).toMatchObject({ parent: lead, status: "pending" });
    expect(child.task).toContain("task `wrk-api`");

    // A duplicate request (a lost reply) converges: the same child, the same task, still one worker.
    const again: any = await spawn({ key: "d1", work });
    expect(again).toMatchObject({ ok: true, result: { agentId: childOf("d1"), created: false, work: { receipt: first.result.work.receipt } } });
    expect(await tasks()).toEqual(["wrk-api"]);
    expect((await show("wrk-api")).task.workers).toEqual([childOf("d1")]);
    // The same key with other work conflicts.
    expect(await spawn({ key: "d1", work: { ...work, title: "Other" } })).toMatchObject({ ok: false, error: { code: "conflict" } });

    // Refused before a child exists: a plan the board rejects (an unknown prerequisite), a task ID already taken, and
    // a peer outside the caller's subtree.
    const refused = [
      ["bad-after", { ...work, task: "wrk-ui", after: ["wrk-missing"] }],
      ["taken", work],
      ["sibling", { ...work, task: "wrk-ui", peers: [sibling] }],
      ["workers", { ...work, task: "wrk-ui", workers: [sibling] }],
    ] as const;
    for (const [key, w] of refused) {
      expect(await spawn({ key, work: w })).toMatchObject({ ok: false });
      expect(await scope.getAgent({ agentId: childOf(key) })).toBeNull();
    }
    expect(await tasks()).toEqual(["wrk-api"]);
    // The check runs a valid plan and rolls it back: no task, and its key is still unused.
    const { workPlan } = await import("../../src/primitives/delegate");
    expect(await S.boardCheck(run, lead, workPlan({ ...work, task: "wrk-ui" }, childOf("x")), "probe")).toEqual({ checked: true });
    expect(await tasks()).toEqual(["wrk-api"]);
    expect(await S.boardCheck(run, lead, workPlan({ ...work, task: "wrk-ui" }, childOf("x")), "probe")).toEqual({ checked: true });

    // Work needs the caller's own key: with none (the CLI's per-request default would give a retry after a lost reply
    // a new child and a conflicting task) or an empty one, it's a usage error naming --key, and nothing is spawned or planned.
    const agents = async () => ((await scope.listAgents({})) as any[]).length;
    const before = await agents();
    expect(await spawn({ key: "", work: { ...work, task: "wrk-empty" } })).toMatchObject({ ok: false, error: { code: "usage" } });
    const byRequest = (id: string) => handleRpc({ id, token, op: "spawn", args: { profile: "worker", task: "Build the form", work: { ...work, task: "wrk-form" } } }, { runId: run, agentId: lead });
    const keyless: any = await byRequest("req-form");
    expect(keyless).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(keyless.error.message).toContain("--key");
    expect(await scope.getAgent({ agentId: childOf("r:req-form") })).toBeNull();
    expect(await tasks()).toEqual(["wrk-api"]);
    expect(await agents()).toBe(before);
    expect((await spawn({ key: "form", work: { ...work, task: "wrk-form" } }) as any).result).toMatchObject({ agentId: childOf("form"), work: { task: "wrk-form" } });

    // A plain spawn is unchanged: a child, no task, no board pointer in its prompt.
    const plain: any = await spawn({ key: "plain" });
    expect(plain).toMatchObject({ ok: true, result: { agentId: childOf("plain"), created: true } });
    expect(plain.result).not.toHaveProperty("work");
    expect(((await scope.getAgent({ agentId: childOf("plain") })) as any).task).toBe("Build the login API");
    expect((await tasks()).sort()).toEqual(["wrk-api", "wrk-form"]);

    // On the host (capcomd_spawn with work) the driver owns the task.
    const D = await import("../../src/mcp/driver");
    const hostBefore = await agents();
    for (const key of [undefined, " "]) await expect(D.spawn({ runId: run, task: "Write the notes", profile: "worker", ...(key !== undefined ? { key } : {}), work: { ...work, task: "wrk-hostless" } })).rejects.toMatchObject({ code: "usage" });
    expect(await agents()).toBe(hostBefore);
    expect((await tasks()).sort()).toEqual(["wrk-api", "wrk-form"]);
    const host: any = await D.spawn({ runId: run, task: "Write the notes", profile: "worker", key: "host-1", work: { ...work, task: "wrk-notes" } });
    expect(host).toMatchObject({ agentId: O.rootAgentIdFor(run, "host-1"), work: { task: "wrk-notes", owner: "driver" } });
    expect((await show("wrk-notes")).task).toMatchObject({ owner: "driver", workers: [O.rootAgentIdFor(run, "host-1")] });
    expect((await D.spawn({ runId: run, task: "Write the notes", profile: "worker", key: "host-1", work: { ...work, task: "wrk-notes" } }) as any).agentId).toBe(host.agentId);
    expect((await tasks()).sort()).toEqual(["wrk-api", "wrk-form", "wrk-notes"]);
  } finally {
    await O.cancelAgents(run, undefined, "test over").catch(() => {});
  }
}, 120_000);
