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
    "CREATE TABLE ops (kind TEXT, op_id TEXT, params_hash TEXT, state TEXT, result TEXT)",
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

test("effort measures actual responses, decisions once and time from the original plan across retries", async () => {
  const { db, plan, act } = fixture();
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const worker = "agt-dev", task = "wrk-stats", current = { task, outcome: "code", revision: 1 };
  const stats = () => act("stats", { scope: "run" });
  try {
    expect(await stats()).toMatchObject({ perAccepted: null, effort: { calls: 0 }, verification: { attempts: 0 } });
    await expect(act("stats", { scope: "run" }, worker)).rejects.toThrow("forbidden");
    const planned = await plan(task, [worker]);
    clock.mockReturnValue(1100);
    const claim = await act("take", {}, worker, "lease");
    expect(await act("take", {}, worker, "lease")).toEqual(claim);
    const start = await stats();
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    expect(start).toMatchObject({
      counts: { taken: 1, takeReplays: 1 },
      effort: { calls: 3, boardBytes: bytes(planned) + 2 * bytes(claim), claims: 1, firstClaimMs: 100, replays: 1 },
    });
    const { need } = await act("need", { ...current, epoch: 1, ask: "Which city? 🌏" }, worker);
    const { offer } = await act("respond", { ...current, need, text: "東京" });
    clock.mockReturnValue(1130);
    await act("resolve", { ...current, epoch: 1, need, offer }, worker);
    const view = await act("show", { task }, worker);
    const before = await stats();
    await act("show", { task }, worker);
    expect((await stats()).effort).toMatchObject({ boardBytes: (before.effort as any).boardBytes + bytes(view) });
    const { submission } = await act("submit", { ...current, epoch: 1, artifact: "a" }, worker);
    const accept = { ...current, submission, reason: "ok" };
    clock.mockReturnValue(1250);
    await act("accept", accept, "driver", "decision");
    await act("accept", accept, "driver", "decision");
    const end = await stats();
    expect(await stats()).toEqual(end);
    expect(end).toMatchObject({ effort: {
      calls: 11, accepted: 1, verified: 0, delivered: 1, submissions: 1, replays: 2, closedNeeds: 1, needMs: 30, acceptMs: 250,
    }, perAccepted: { calls: 11 } });
    expect(await act("stats", {}, worker)).toMatchObject({ scope: "self", effort: { delivered: 1, accepted: 0 } });
    expect(await act("stats", {}, worker)).not.toHaveProperty("verification");
    expect(await act("stats", {})).toMatchObject({ effort: { delivered: 0, accepted: 1 } });
    await act("revise", { ...current, replacement: { id: "code", expect: "Again" }, reason: "Updated" });
    expect((await stats()).effort).toMatchObject({ accepted: 1 });
  } finally {
    clock.mockRestore();
    db.close();
  }
});

test("only the next fresh acquisition consumes a wake, including a race lost during restart", async () => {
  const { db, plan, arm, act } = fixture();
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  try {
    const who = "agt-waiting", other = "agt-fast";
    await act("take", {}, who, "before");
    await arm(who);
    clock.mockReturnValue(1200);
    await plan("wrk-race", [who, other]);
    await act("take", { leaseMs: 100 }, other);
    for (const sql of BOARD_SQL) db.run(sql);
    await act("take", {}, who, "before");
    expect((await act("stats", {}, who)).effort).toMatchObject({ claimWakes: 1, wakeMs: 200, emptyAfterWake: 0 });
    await act("take", {}, who);
    await act("take", {}, who);
    clock.mockReturnValue(1400);
    await act("claim", { task: "wrk-race" }, who);
    expect((await act("stats", {}, who)).effort).toMatchObject({ emptyAfterWake: 1, takeovers: 1, firstClaims: 0 });
  } finally {
    clock.mockRestore();
    db.close();
  }
});

test("revoked candidates receive no later signal and blocked calls leave no partial counters", async () => {
  const { db, act, plan } = fixture();
  try {
    const worker = "agt-former", task = "wrk-revoke", current = { task, revision: 1, outcome: "code" };
    await plan(task, [worker]);
    await act("claim", { task }, worker);
    const { submission } = await act("submit", { ...current, epoch: 1, artifact: "a" }, worker);
    const before = await act("stats", {}, worker);
    await act("assign", { task, workers: ["driver"], version: 3 });
    await act("assign", { task, workers: ["driver"], version: 4 });
    await act("accept", { ...current, submission, reason: "accepted" });
    expect(await act("stats", {}, worker)).toEqual(before);
    expect((await act("stats", {})).effort).toMatchObject({ accepted: 1, reassignments: 1 });
    await act("take", {}, worker, "bad-key");
    await expect(act("take", { leaseMs: 500 }, worker, "bad-key")).rejects.toThrow("conflict");
    expect((await act("stats", {}, worker)).counts).toMatchObject({ empty: 1, takeReplays: 0 });
  } finally {
    db.close();
  }
});

test("repeat checks require the same parameters, commit, target and combined tree", async () => {
  const { db, act } = fixture();
  try {
    const subject = { commit: "c", targetSha: "t", combinedTree: "tree" };
    function add(id: string, state: string, params: string, facts?: Partial<typeof subject>) {
      db.run("INSERT INTO ops VALUES ('verify',?,?,?,?)", [id, params, state, JSON.stringify({ subject: facts })]);
    }
    add("one", "failed", "unit", subject);
    add("retry", "passed", "unit", subject);
    add("another", "passed", "unit", subject);
    add("different", "passed", "lint", subject);
    add("moved", "passed", "unit", { ...subject, targetSha: "new" });
    add("rebuilt", "passed", "unit", { ...subject, combinedTree: "other" });
    add("changed", "passed", "unit", { ...subject, commit: "different" });
    add("missing", "failed", "unit");
    add("incomplete", "failed", "unit");
    add("in-flight", "running", "unit");
    expect((await act("stats", { scope: "run" })).verification).toEqual({
      attempts: 10, passed: 6, failed: 3, repeats: 2, repeatPasses: 1,
    });
  } finally {
    db.close();
  }
});

test("compare identical queues by calls and bytes per accepted outcome", async () => {
  async function replay(atomic: boolean) {
    const { db, act } = fixture();
    const worker = "agt-worker";
    try {
      await act("plan", { version: 2, tasks: Array.from({ length: 20 }, (_, i) => ({
        task: "wrk-" + i, title: "Update file " + i, workers: [worker], outcomes: [{ id: "edit", expect: "Update" }],
      })) });
      for (let i = 0; i < 20; i++) {
        let task: string;
        if (atomic) task = String((await act("take", {}, worker)).taskId);
        else {
          const { tasks } = await act("work", { next: "claim" }, worker);
          task = (tasks as { taskId: string }[])[0]!.taskId;
          await act("claim", { task }, worker);
        }
        expect(task).toBe("wrk-" + i);
        const current = { task, outcome: "edit", revision: 1 };
        const { submission } = await act("submit", { ...current, epoch: 1, artifact: "patch" }, worker);
        await act("accept", { ...current, submission, reason: "reviewed" });
      }
      const summary = await act("stats", { scope: "run" });
      expect(summary.effort).toMatchObject({ claims: 20, accepted: 20, delivered: 20 });
      return summary.perAccepted as { calls: number; boardBytes: number };
    } finally {
      db.close();
    }
  }
  const separate = await replay(false), atomic = await replay(true);
  expect(separate.calls).toBe(4.05);
  expect(atomic.calls).toBe(3.05);
  expect(atomic.boardBytes).toBeLessThan(separate.boardBytes);
});

test("an upgrade marks pre-existing work once and preserves the six original counters", async () => {
  const { db, act, plan } = fixture();
  try {
    await plan("wrk-upgrade", ["driver"]);
    await act("take", {}, "driver", "first");
    for (const sql of BOARD_SQL) db.run(sql);
    expect((await act("stats", { scope: "run" })).priorHistory).toBe(false);
    db.run("DELETE FROM board_metrics WHERE metric!='taken'");
    for (const sql of BOARD_SQL) db.run(sql);
    expect(await act("stats", { scope: "run" })).toMatchObject({
      priorHistory: true, counts: { taken: 1 }, effort: { calls: 0, claims: 0 }, perAccepted: null,
    });
    expect(await act("stats", {})).not.toHaveProperty("priorHistory");
    const before = db.query("SELECT total_changes() AS n").get();
    await act("stats", {});
    await act("stats", { scope: "run" });
    expect(db.query("SELECT total_changes() AS n").get()).toEqual(before);
  } finally {
    db.close();
  }
});

test("one decision subscription covers a burst of reviews and requests without taking authority", async () => {
  const { db, arm, wakes, act } = fixture();
  try {
    const owner = "agt-lead", peer = "agt-peer", worker = "agt-worker";
    const task = "wrk-choice";
    await act("plan", { version: 2, tasks: [{ task, title: "private", workers: [worker], peers: [peer],
      outcomes: ["api", "ui", "mail"].map(id => ({ id, expect: "private detail" })) }] }, owner);
    await act("claim", { task }, worker);
    const decisions = (who: string) => act("work", { next: "decision", brief: true }, who);
    expect(await decisions(owner)).toMatchObject({ tasks: [] });
    await arm(owner, "decision");
    const api = { task, revision: 1, outcome: "api" };
    const request = await act("need", { ...api, epoch: 1, to: peer, ask: "Timestamp?" }, worker) as any;
    expect(wakes()).toHaveLength(0);
    const addressed = await decisions(peer);
    expect(addressed).toMatchObject({ tasks: [{ taskId: task, decisions: { count: 1, items: [
      { actions: ["respond"], outcome: "api", revision: 1, need: request.need },
    ] } }] });
    expect(JSON.stringify(addressed)).not.toMatch(/private|Timestamp|agt-worker/);
    await act("respond", { ...api, need: request.need, text: "unsure", declined: true }, peer);
    const submitted = await act("submit", { task, epoch: 1, outcome: "ui", revision: 1, artifact: "private" }, worker) as any;
    await act("need", { task, epoch: 1, outcome: "mail", revision: 1, ask: "Provider?" }, worker);
    expect(wakes()).toHaveLength(1);
    expect(await decisions(peer)).toMatchObject({ tasks: [] });
    const page = await decisions(owner) as any;
    expect(page.tasks).toHaveLength(1);
    expect(page.tasks[0].decisions).toMatchObject({ count: 3, outcomes: 3, more: false, items: [
      { actions: ["route", "withdraw"], need: request.need },
      { actions: ["accept", "reject"], submission: submitted.submission, outcome: "ui", revision: 1 },
      { actions: ["respond"], outcome: "mail" },
    ] });
    expect(page.tasks[0].decisions.oldestAt).toBeNumber();
    expect(await act("wait", { next: "decision" }, owner)).toMatchObject({ changed: true, taskId: task });
    const offer = await act("respond", { ...api, need: request.need, text: "UTC" }, peer) as any;
    expect(await decisions(worker)).toMatchObject({ tasks: [{ decisions: { count: 1, items: [
      { actions: ["resolve"], need: request.need, offer: offer.offer },
    ] } }] });
    await act("respond", { ...api, need: request.need, text: "local" }, peer);
    const multiple = (await decisions(owner) as any).tasks[0].decisions;
    expect(multiple.count).toBe(3);
    expect(multiple.items[0]).toMatchObject({ actions: ["resolve", "route", "withdraw"], offerCount: 2 });
    expect(multiple.items[0]).not.toHaveProperty("offer");
    await act("resolve", { ...api, epoch: 1, need: request.need, offer: offer.offer }, worker);
    expect(await decisions(worker)).toMatchObject({ tasks: [] });
    expect(await act("wait", { next: "decision" }, worker)).toMatchObject({ changed: false });
    expect((await decisions(owner) as any).tasks[0].decisions.count).toBe(2);
  } finally { db.close(); }
});
