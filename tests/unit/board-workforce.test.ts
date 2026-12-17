import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { BOARD_SQL, boardTx } from "../../src/actors/board-work";
import { dispatchBoard } from "../../src/actors/board-wakes";
import { WAKES_SQL, parseFilter, wakeRow, type AddEvent } from "../../src/actors/wakes";
import { WorkCommand } from "../../src/primitives/collaboration";

function fixture() {
  const db = new Database(":memory:");
  for (const sql of [
    "CREATE TABLE scope_events (seq INTEGER PRIMARY KEY, type TEXT, idem_key TEXT UNIQUE)",
    "CREATE TABLE scope_meta (k TEXT PRIMARY KEY, v TEXT)",
    "CREATE TABLE messages (seq INTEGER PRIMARY KEY, to_agent TEXT, from_agent TEXT, body TEXT, at INTEGER, idem_key TEXT UNIQUE, skills TEXT)",
    ...BOARD_SQL, ...WAKES_SQL,
  ]) db.run(sql);
  const tx = { execute: async (sql: string, ...args: any[]) => db.query(sql).all(...args) } as Parameters<typeof boardTx>[0];
  const append: AddEvent = async (_, type, _agent, _data, key) => {
    db.run("INSERT INTO scope_events(type,idem_key) VALUES (?,?)", [type, key]);
  };
  const alarm = (at: number) => dispatchBoard(tx, append, { alarm: at });
  const wakes = () => db.query("SELECT * FROM wakes WHERE state='fired' ORDER BY message_seq").all().map(wakeRow);
  async function arm(who: string, next = "claim") {
    const filter = parseFilter({ kind: "events", types: ["TASK_CHANGED"], boardAction: next, after: 0 });
    const w = wakeRow(db.query(`INSERT INTO wakes (wake_id,agent_id,filter,board_action,state,created_at)
      VALUES (?,?,?,?,'armed',?) RETURNING *`).get("wk-" + who, who, JSON.stringify(filter), next, Date.now()));
    return dispatchBoard(tx, append, { arm: w });
  }
  async function act(action: string, fields: object, who = "driver", key?: string) {
    const cmd = WorkCommand.parse({ action, ...fields });
    db.run("BEGIN");
    try {
      const result = await boardTx(tx, { cmd, who, key }, (code, message) => { throw new Error(code + " " + message); },
        async (_, type, _agent, _data, idem) => { db.run("INSERT INTO scope_events(type,idem_key) VALUES (?,?)", [type, idem]); },
        false, async () => {}, async () => { await dispatchBoard(tx, append); });
      db.run("COMMIT");
      return result;
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  }
  const plan = (task: string, workers: string[]) => act("plan", {
    version: 2, tasks: [{ task, workers, title: task, outcomes: [{ id: "code", expect: "Build" }] }],
  });
  return { db, arm, alarm, wakes, act, plan };
}

test("one signal for 50 sleepers, then one fallback per unclaimed task, with no reservation", async () => {
  const { db, arm, alarm, wakes, plan, act } = fixture();
  const time = spyOn(Date, "now").mockReturnValue(1000);
  try {
    const workers = Array.from({ length: 50 }, (_, i) => "agt-" + i);
    for (const worker of workers) await arm(worker);
    await plan("wrk-private", ["driver"]);
    expect(wakes()).toHaveLength(0);
    await plan("wrk-shared", workers);
    expect(wakes()).toHaveLength(1);
    const first = wakes()[0]!;
    time.mockReturnValue(31000);
    await alarm(31000);
    await alarm(31000);
    expect(wakes()).toHaveLength(2);
    expect(wakes()[1]!.agentId).not.toBe(first.agentId);
    expect(await act("take", {}, "agt-9")).toMatchObject({ taken: true, taskId: "wrk-shared" });
    time.mockReturnValue(61000);
    await alarm(61000);
    expect(wakes()).toHaveLength(2);
    await plan("wrk-next", workers);
    expect(wakes()).toHaveLength(3);
    expect(db.query("SELECT * FROM messages").all()).toHaveLength(3);
  } finally {
    time.mockRestore();
    db.close();
  }
});

test("a cold queue, a late arm and a lost response neither lose work nor leak a stale assignment", async () => {
  const { db, arm, wakes, plan, act } = fixture();
  try {
    const worker = "agt-worker";
    expect(await act("take", {}, worker, "empty")).toMatchObject({ taken: false });
    await plan("wrk-a", [worker]);
    await plan("wrk-b", [worker]);
    db.run("DROP TABLE board_actions");
    for (const sql of BOARD_SQL) db.run(sql);
    await arm(worker);
    expect(wakes()).toHaveLength(1);
    expect(await act("take", {}, worker, "empty")).toMatchObject({ taken: false });
    const take = () => act("take", {}, worker, "one");
    const result = await take();
    expect(result).toMatchObject({ taskId: "wrk-a", epoch: 1, task: { outcomes: [{ state: "ready" }] } });
    expect(await take()).toEqual(result);
    await expect(act("take", { leaseMs: 900 }, worker, "one")).rejects.toThrow("conflict");
    await act("checkpoint", { task: "wrk-a", epoch: 1, note: "progress" }, worker);
    expect(await take()).toMatchObject({ task: { checkpoint: { note: "progress" } } });
    await act("assign", { task: "wrk-a", version: 3, workers: ["driver"] });
    await expect(take()).rejects.toThrow("lease_lost");
    expect(await act("stats", {}, worker)).toMatchObject({ counts: { taken: 1, empty: 1, takeReplays: 3, matches: 1 } });
    expect(await act("stats", {})).toMatchObject({ counts: { taken: 0, empty: 0, matches: 0 } });
    expect(await act("take", {}, worker, "two")).toMatchObject({ taskId: "wrk-b" });
  } finally {
    db.close();
  }
});

test("an action subscription sees only its own live requests and decisions", async () => {
  const { db, arm, wakes, act } = fixture();
  try {
    const worker = "agt-worker", peer = "agt-peer", owner = "agt-lead";
    const task = "wrk-request", current = { task, outcome: "code", revision: 1 };
    await arm(peer, "respond");
    await arm(owner, "accept");
    await arm("agt-unrelated", "respond");
    await act("plan", { version: 2, tasks: [{ task, title: "Review", workers: [worker], peers: [peer], outcomes: [{ id: "code", expect: "Build" }] }] }, owner);
    await act("take", {}, worker);
    const { need } = await act("need", { ...current, epoch: 1, ask: "Which?" }, worker);
    expect(wakes()).toHaveLength(0);
    await act("route", { ...current, need, to: peer }, owner);
    expect(wakes().map((w) => w.agentId)).toEqual([peer]);
    const { offer } = await act("respond", { ...current, need, text: "A" }, peer);
    await act("resolve", { ...current, need, offer }, owner);
    await act("submit", { ...current, epoch: 1, artifact: "file" }, worker);
    expect(wakes().map((w) => w.agentId)).toEqual([peer, owner]);
  } finally {
    db.close();
  }
});

test("an action wait has no cursor or task, and take can acquire claims only", () => {
  for (const input of [
    { action: "take", next: "accept" }, { action: "wait" }, { action: "wait", next: "claim", since: 8 },
    { action: "wait", task: "wrk-x", next: "respond" }, { action: "wait", next: "other" },
  ]) expect(WorkCommand.safeParse(input).success).toBe(false);
});
