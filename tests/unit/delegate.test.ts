// Delegate with an outcome (src/primitives/delegate.ts): `spawn` with `work` spawns the child and plans its task with the
// child as the only worker and the caller as owner. Here on the real in-memory board (applyWork) with the scope's key
// replay and spawnAgent's key semantics stood in: one child and one task per key across duplicate and interrupted
// requests, a conflict for the same key with other work, validation before the child exists, no orphan task, and the
// sandbox's authority (the same rules as its own task plan).
import { beforeEach, expect, test } from "bun:test";
import { RelayError } from "../../src/core/errors";
import { applyWork, type Board, type Command } from "../../src/primitives/collaboration";
import { delegate, planKeyFor, workPlan, type DelegatePorts } from "../../src/primitives/delegate";
import { childAgentIdFor } from "../../src/primitives/ops";
import { paramsHash } from "../../src/primitives/policy";
import { planAuthority } from "../../src/subagents/rpc";
import { toCall } from "../../src/subagents/vm-cli.mjs";

const RUN = "run-delegate";
const LEAD = "agt-lead";
type Agent = { agentId: string; parent: string | null; status: string; hash: string; task: string; contract: Record<string, unknown> };

let board: Board;
let writes: Map<string, { hash: string; result: Record<string, unknown> }>;
let agents: Map<string, Agent>;
let log: string[];
let planFault: null | (() => never);
let tick: number;

beforeEach(() => {
  board = new Map();
  writes = new Map();
  agents = new Map();
  log = [];
  planFault = null;
  tick = 0;
});

const fail = (code: string, message: string): never => {
  throw new RelayError(code === "usage" || code === "cycle" ? "usage" : code === "not_found" ? "not_found" : "conflict", message, "", { code: "board_" + code });
};
// The scope's board write: a key replays its recorded receipt, or conflicts on other parameters; `dry` rolls back.
async function write(cmd: Command, who: string, key: string, dry: boolean) {
  const prior = writes.get(JSON.stringify([who, key]));
  if (prior) {
    if (prior.hash !== paramsHash(cmd)) fail("conflict", "Key already used for a different request");
    return { replayed: true, result: prior.result };
  }
  const next = structuredClone(board);
  const id = `act-${++tick}`;
  await applyWork(next, cmd, who, id, tick, Date.now(), fail, { async load() {}, async consumers() { return []; } });
  if (dry) return { replayed: false, result: {} };
  board = next;
  const result = { id, action: cmd.action };
  writes.set(JSON.stringify([who, key]), { hash: paramsHash(cmd), result });
  return { replayed: false, result };
}
const ports: DelegatePorts = {
  async check(_run, who, cmd, key) { log.push("check"); return (await write(cmd, who, key, true)).replayed ? { replayed: true } : {}; },
  async plan(_run, who, cmd, key) { log.push("plan"); planFault?.(); return (await write(cmd, who, key, false)).result; },
  async start(_run, agentId) { log.push("start " + agentId); },
  async cancel(_run, agentId) { log.push("cancel " + agentId); agents.get(agentId)!.status = "cancelled"; },
};
// spawnAgent: the id comes from the parent and key; the same key replays, other parameters conflict.
const spawner = (parent: string, key: string) => async (s: { task: string; contract: Record<string, unknown> }) => {
  log.push("spawn");
  const agentId = childAgentIdFor(RUN, parent, key);
  const hash = paramsHash(s);
  const had = agents.get(agentId);
  if (had) {
    if (had.hash !== hash) throw new RelayError("conflict", `spawn key ${key} was used with different parameters`, "");
    return { ...had, created: false };
  }
  const a = { agentId, parent, status: "pending", hash, ...s };
  agents.set(agentId, a);
  return { ...a, created: true };
};
const work = {
  task: "wrk-login", title: "Login API",
  outcomes: [{ id: "api", expect: "Login passes the contract test", verify: { check: "unit", target: "main" } }, { id: "notes", expect: "Notes" }],
};
const go = (o: { key?: string; work?: unknown; authorize?: Parameters<typeof delegate>[0]["authorize"] } = {}) => {
  const key = `${LEAD}:${o.key ?? "k1"}`;
  return delegate({ runId: RUN, owner: LEAD, parent: LEAD, key, work: o.work ?? work, task: "Build the login API", authorize: o.authorize, spawn: spawner(LEAD, key) }, ports);
};
const child = (key = "k1") => childAgentIdFor(RUN, LEAD, `${LEAD}:${key}`);

test("one call: the child is spawned, its task planned with it as the only worker and the caller as owner, then started", async () => {
  const r = await go();
  expect(r.agentId).toBe(child());
  expect(r.work).toMatchObject({ task: "wrk-login", owner: LEAD, worker: child() });
  const w = board.get("wrk-login")!;
  expect(w.owner).toBe(LEAD);
  expect(w.workers).toEqual([child()]);
  // A verify without ref verifies the child; an explicit one is kept.
  expect(w.outcomes[0]!.verify).toMatchObject({ ref: child(), check: "unit", target: "main" });
  // Validate, record the child (not started), plan, and only then start it: it never runs before its task exists.
  expect(log).toEqual(["check", "spawn", "plan", "start " + child()]);
  const a = agents.get(child())!;
  expect(a.task).toContain("Build the login API");
  expect(a.task).toContain("task `wrk-login`");
  expect(a.task).toContain(`your parent (${LEAD}) owns it`);
  // A wait with --wake comes with what an agent that can't be woken does instead.
  expect(a.task).toContain("--wake --key");
  expect(a.task).toContain("capcomd task wait --next claim --timeout-ms 60000");
  expect(a.contract).toMatchObject({ work: { task: "wrk-login" } });
});

test("an empty key is a usage error and spawns nothing", async () => {
  for (const key of ["", "  "])
    await expect(delegate({ runId: RUN, owner: LEAD, parent: LEAD, key, work, task: "t", spawn: spawner(LEAD, key) }, ports)).rejects.toMatchObject({ code: "usage" });
  await expect(delegate({ runId: RUN, owner: LEAD, parent: LEAD, key: undefined as unknown as string, work, task: "t", spawn: spawner(LEAD, "") }, ports)).rejects.toMatchObject({ code: "usage" });
  expect(log).toEqual([]);
  expect(agents.size).toBe(0);
  expect(board.size).toBe(0);
});

test("a same-key retry on a running child starts it once; one interrupted before its start is started by the retry", async () => {
  await go();
  agents.get(child())!.status = "running"; // its driver claimed it
  await go();
  await go();
  expect(log.filter((x) => x.startsWith("start"))).toEqual(["start " + child()]);
  // Planned, then interrupted before the start: the retry replays both and starts the still-pending child once.
  const real = ports.start;
  ports.start = async () => { throw new RelayError("engine_unreachable", "engine away", "Retry.", { retryable: true }); };
  try { await expect(go({ key: "k2", work: { ...work, task: "wrk-second" } })).rejects.toThrow("engine away"); } finally { ports.start = real; }
  log = [];
  await go({ key: "k2", work: { ...work, task: "wrk-second" } });
  expect(log).toEqual(["check", "spawn", "plan", "start " + child("k2")]);
});

test("a duplicate request with the same key converges on one child and one task with that one worker", async () => {
  const first = await go();
  const again = await go();
  expect(again.agentId).toBe(first.agentId);
  expect(again.created).toBe(false);
  expect(again.work.receipt).toBe(first.work.receipt);
  expect([...agents.keys()]).toEqual([child()]);
  expect([...board.keys()]).toEqual(["wrk-login"]);
  expect(board.get("wrk-login")!.workers).toEqual([child()]);
});

test("a retry after the spawn succeeded but the plan did not converges on one child and one task", async () => {
  planFault = () => { throw new RelayError("engine_unreachable", "engine away", "Retry.", { retryable: true }); };
  await expect(go()).rejects.toThrow("engine away");
  // The child is recorded but neither started nor cancelled, and no task exists yet.
  expect(agents.get(child())!.status).toBe("pending");
  expect(board.size).toBe(0);
  expect(log).toEqual(["check", "spawn", "plan"]);
  planFault = null;
  const r = await go();
  expect(r.created).toBe(false);
  expect([...agents.keys()]).toEqual([child()]);
  expect(board.get("wrk-login")!.workers).toEqual([child()]);
  expect(log.filter((x) => x.startsWith("start"))).toEqual(["start " + child()]);
});

test("the same key with other work conflicts, whether the plan was recorded or only the spawn", async () => {
  await go();
  const other = { ...work, outcomes: [{ id: "api", expect: "Something else" }] };
  log = [];
  await expect(go({ work: other })).rejects.toThrow("Key already used for a different request");
  expect(log).toEqual(["check"]);
  // Interrupted after the spawn: the work is part of the spawn's parameters, so the child's key conflicts.
  planFault = () => { throw new RelayError("engine_unreachable", "engine away", "Retry.", { retryable: true }); };
  const second = { ...work, task: "wrk-second" };
  await expect(go({ key: "k2", work: second })).rejects.toThrow("engine away");
  planFault = null;
  await expect(go({ key: "k2", work: { ...second, title: "Changed" } })).rejects.toThrow("different parameters");
  expect([...board.keys()]).toEqual(["wrk-login"]);
  expect(agents.get(child("k2"))!.status).toBe("pending");
});

test("an invalid plan fails before a child is spawned", async () => {
  const bad: unknown[] = [
    { ...work, workers: ["agt-x"] }, // the child is the worker
    { task: "wrk-login", title: "No outcomes", outcomes: [] },
    { ...work, task: "not-a-task" },
    { ...work, after: ["wrk-missing"] }, // the board's own validation, run and rolled back
    { ...work, outcomes: [{ id: "a", expect: "x", requires: ["wrk-login.a"] }] }, // a cycle
    "not an object",
  ];
  for (const w of bad) await expect(go({ work: w, key: `bad-${bad.indexOf(w)}` })).rejects.toThrow();
  expect(agents.size).toBe(0);
  expect(board.size).toBe(0);
  // A task ID another plan already took is refused the same way.
  await write(workPlan({ ...work }, "driver"), "driver", "theirs", false);
  await expect(go()).rejects.toThrow("Task already exists");
  expect(agents.size).toBe(0);
});

test("a plan refused after the spawn cancels the never-started child and leaves no orphan task", async () => {
  // Another owner takes the task ID between the check and the plan.
  const real = ports.plan;
  ports.plan = async (run, who, cmd, key) => { await write(workPlan({ ...work }, "driver"), "driver", "race", false); return real(run, who, cmd, key); };
  try {
    await expect(go()).rejects.toThrow("Task already exists");
  } finally { ports.plan = real; }
  expect(agents.get(child())!.status).toBe("cancelled");
  expect(log).not.toContain("start " + child());
  expect(board.get("wrk-login")!.owner).toBe("driver");
  expect(board.get("wrk-login")!.workers).toEqual(["driver"]);
  // A retry meets the taken ID at the check, before anything is spawned or started.
  log = [];
  await expect(go()).rejects.toThrow("Task already exists");
  expect(log).toEqual(["check"]);
});

test("a cancelled delegation can't be revived with its key", async () => {
  planFault = () => { throw new RelayError("conflict", "refused by the board", "", { code: "board_conflict" }); };
  await expect(go()).rejects.toThrow("refused by the board");
  expect(agents.get(child())!.status).toBe("cancelled");
  expect(board.size).toBe(0);
  planFault = null;
  await expect(go()).rejects.toMatchObject({ reason: "delegation_failed" });
  expect(board.size).toBe(0);
  // A new key delegates the same work afresh.
  const r = await go({ key: "k2" });
  expect(board.get("wrk-login")!.workers).toEqual([r.agentId]);
});

test("authority is the caller's: a sandbox delegates only within its own subtree, as its task plan does", async () => {
  const roster = [
    { agentId: "agt-planner", parent: null },
    { agentId: LEAD, parent: "agt-planner" },
    { agentId: "agt-sibling", parent: "agt-planner" },
    { agentId: "agt-helper", parent: LEAD },
  ];
  const authorize = (cmd: Parameters<typeof planAuthority>[2], c: string) => planAuthority(roster, LEAD, cmd, c);
  const refused = [
    { ...work, outcomes: [{ id: "api", expect: "x", verify: { ref: "agt-sibling", check: "unit", target: "main" } }] },
    { ...work, peers: ["agt-sibling"] },
    { ...work, outcomes: [{ id: "api", expect: "x", publishTo: ["agt-sibling"] }] },
  ];
  for (const [i, w] of refused.entries()) await expect(go({ work: w, key: `deny-${i}`, authorize })).rejects.toThrow(/subtree/);
  expect(agents.size).toBe(0);
  expect(board.size).toBe(0);
  // Its parent, the driver and its own subtree may take requests; the new child is a verification subject.
  const r = await go({ work: { ...work, peers: ["agt-planner", "driver", "agt-helper"] }, authorize });
  expect(board.get(r.work.task)!.peers).toEqual(["agt-planner", "driver", "agt-helper"]);
  // Without the child joining it, the same plan names a worker outside the subtree.
  expect(() => planAuthority(roster, LEAD, workPlan(work, "agt-stranger"))).toThrow(/subtree/);
});

test("the agent CLI passes --work only when given; plain spawn is unchanged", () => {
  const plain = toCall(["spawn", "--task", "t", "--key", "k"]) as { args: Record<string, unknown> };
  expect(plain.args).not.toHaveProperty("work");
  const withWork = toCall(["spawn", "--task", "t", "--work", JSON.stringify(work)]) as { args: Record<string, unknown> };
  expect(withWork.args.work).toEqual(work);
  expect(() => toCall(["spawn", "--task", "t", "--work", "{"])).toThrow("--work: invalid JSON");
  expect(planKeyFor("k")).toBe("spawn:k");
  expect(planKeyFor("x".repeat(300)).length).toBeLessThanOrEqual(256);
});
