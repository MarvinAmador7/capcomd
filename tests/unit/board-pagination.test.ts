import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { BOARD_SQL, boardTx } from "../../src/actors/board-work";
import { WorkCommand } from "../../src/primitives/collaboration";

const item = (i: number) => ({
  task: "wrk-paper" + i,
  title: "Study wrk-paper" + i,
  workers: ["driver", "agt-assistant"],
  outcomes: [
    { id: "source", expect: "Reference", requires: i ? ["wrk-paper" + (i - 1) + ".source"] : [] },
    { id: "independent", expect: "Draw" },
  ],
});

function fixture() {
  const db = new Database(":memory:");
  db.run("CREATE TABLE scope_events (seq INTEGER PRIMARY KEY, type TEXT, idem_key TEXT UNIQUE)");
  db.run("CREATE TABLE scope_meta (k TEXT PRIMARY KEY, v TEXT)");
  for (const sql of BOARD_SQL) db.run(sql);
  const stats = { bodies: 0 };
  const tx = {
    execute: async (sql: string, ...args: any[]) => {
      const rows = db.query(sql).all(...args);
      if (sql.startsWith("SELECT") && sql.includes("body")) stats.bodies += rows.length;
      return rows;
    },
  } as Parameters<typeof boardTx>[0];
  async function run(action: string, args: object, who = "driver") {
    const cmd = WorkCommand.parse({ action, ...args });
    db.run("BEGIN");
    try {
      const result = await boardTx(
        tx, { cmd, who },
        (code, message) => { throw new Error(code + " " + message); },
        async (_, type, _agent, _data, key) => { db.run("INSERT INTO scope_events(type,idem_key) VALUES (?,?)", [type, key]); },
        false, async () => {},
      );
      db.run("COMMIT");
      return result;
    } catch (e) {
      db.run("ROLLBACK");
      throw e;
    }
  }
  async function work(args: object) {
    return (await run("work", args)) as { tasks: { taskId: string; cursor: number }[]; cursor: number; more: boolean };
  }
  const plan = (...tasks: object[]) => run("plan", { version: 2, tasks });
  return { db, run, work, plan, stats };
}

test("linked batches load only their external inputs, compact scans preserve order and sparse cursors resume", async () => {
  const { db, stats, plan, work, run } = fixture();
  try {
    for (let batch = 0; batch < 3; batch++)
      await plan(...Array.from({ length: 100 }, (_, i) => item(batch * 100 + i)));
    expect(stats.bodies).toBe(2);
    const scan = async (brief: boolean) => {
      const ids = [];
      let bytes = 0, pages = 0, since = 0;
      do {
        const result = await work({ brief, since, limit: brief ? 150 : 50 });
        const size = Buffer.byteLength(JSON.stringify(result));
        expect(size).toBeLessThanOrEqual(16384);
        bytes += size;
        pages++;
        expect(result.cursor).toBeGreaterThan(since);
        since = result.cursor;
        ids.push(...result.tasks.map((t) => t.taskId));
        if (!result.more) break;
      } while (pages <= 300);
      return { ids, bytes, pages };
    };
    const full = await scan(false), brief = await scan(true);
    expect(brief.ids).toEqual(Array.from({ length: 300 }, (_, i) => item(i).task));
    expect(brief.ids).toEqual(full.ids);
    expect(brief.bytes * 5).toBeLessThan(full.bytes);
    expect(brief.pages * 3).toBeLessThan(full.pages);
    const task = item(0).task;
    await run("claim", { task });
    const filter = { brief: true, next: "submit", limit: 1 };
    stats.bodies = 0;
    const direct = await work(filter);
    expect(direct.tasks.map((t) => t.taskId)).toEqual([task]);
    expect(direct.more).toBe(false);
    expect(stats.bodies).toBe(1);
    stats.bodies = 0;
    expect(await work({ next: "accept" })).toMatchObject({ tasks: [], cursor: 301, more: false });
    expect(stats.bodies).toBe(0);

    // Upgrade with an existing board. Cold pages stay bounded and index
    // every reader, even when the first reader sees no matching tasks.
    db.run("DROP TABLE board_actions");
    for (const sql of BOARD_SQL) db.run(sql);
    const empty = await work(filter);
    expect(empty).toMatchObject({ tasks: [], more: true, cursor: 151 });
    const hit = await work({ ...filter, since: empty.cursor });
    expect(hit.tasks.map((t) => t.taskId)).toEqual([task]);
    expect(hit.more).toBe(false);
    for (const sql of BOARD_SQL) db.run(sql);
    stats.bodies = 0;
    expect(await work(filter)).toEqual(direct);
    expect(await run("work", filter, "agt-assistant")).toMatchObject({ tasks: [], cursor: 301, more: false });
    expect(stats.bodies).toBe(1);
    expect(await work({ ...filter, since: hit.cursor })).toMatchObject({ tasks: [], more: false, cursor: hit.cursor });
    const one = await work({ next: "claim", limit: 1 });
    expect(one.tasks[0]?.taskId).toBe(item(1).task);
    expect(one.more).toBe(true);
    expect((await work({ next: "claim", since: one.cursor, limit: 1 })).tasks[0]?.taskId).toBe(item(2).task);
    await run("submit", { task, epoch: 1, revision: 1, outcome: "source", artifact: "file" });
    expect((await work({ next: "accept", since: hit.cursor })).tasks[0]).toHaveProperty("outcomes.0.accept.data.submission");
  } finally {
    db.close();
  }
});

test("new batches validate external endpoints, collisions and cycles without reading unrelated graph branches", async () => {
  const { db, plan, run, work } = fixture();
  try {
    await plan(item(0));
    await plan(item(1));
    await plan({ ...item(2), after: [item(1).task] });
    await expect(plan(item(3), item(0))).rejects.toThrow("conflict");
    await expect(plan(item(3), item(5))).rejects.toThrow("Unknown");
    await expect(plan({ ...item(3), after: [item(4).task] }, item(4))).rejects.toThrow("cycle");
    await expect(run("plan", { version: 2, tasks: [item(3)] }, "agt-assistant")).rejects.toThrow("unauthorized");
    expect((await work({})).tasks).toHaveLength(3);
    const large = Array.from({ length: 10 }, (_, i) => ({ ...item(3 + i), title: "本".repeat(2048) }));
    await plan(...large);
    const page = await work({ brief: true, next: "claim", since: 3 });
    expect(page.tasks).toHaveLength(2);
    expect(page.more).toBe(true);
    expect((await work({ brief: true, next: "claim", since: page.cursor })).tasks[0]?.taskId).toBe(item(5).task);
  } finally {
    db.close();
  }
});

test("cursor-only writes keep every reader current and reassignment revokes peer and worker access", async () => {
  const { db, run, plan } = fixture();
  try {
    const workers = Array.from({ length: 64 }, (_, i) => "agt-worker" + i);
    const task = item(0).task;
    const peer = "agt-reader";
    await plan({ ...item(0), workers, peers: [peer] });
    const holder = workers[63]!;
    const lease = await run("claim", { task }, holder);
    const current = { task, outcome: "source", revision: 1 };
    const need = await run("need", { ...current, to: peer, ask: "Which source?", epoch: 1 }, holder);
    const answer = await run("respond", { ...current, need: need.id, text: "Survey" }, peer);
    const page = await run("work", { since: lease.cursor, brief: true }, workers[0]);
    expect(page).toMatchObject({ cursor: answer.cursor, tasks: [{ taskId: task, next: ["wait"] }] });
    expect(await run("work", { brief: true, since: need.cursor }, peer)).toMatchObject({
      cursor: answer.cursor, tasks: [{ taskId: task, next: ["wait"] }],
    });
    const assigned = await run("assign", { task, version: answer.version, workers: ["agt-new"] });
    for (const removed of [holder, peer, workers[0]!]) {
      expect(await run("work", { brief: true }, removed)).toMatchObject({ tasks: [] });
      expect(await run("work", { brief: true, next: "wait" }, removed)).toEqual({
        tasks: [], cursor: 0, more: false, untrusted: true,
      });
      await expect(run("show", { task }, removed)).rejects.toThrow("not_found");
    }
    expect(await run("work", { brief: true, next: "claim" }, "agt-new")).toMatchObject({
      cursor: assigned.cursor, tasks: [{ taskId: task }],
    });
  } finally {
    db.close();
  }
});

test("claim and wait switch at the exact renewed deadline without an event or a stale takeover", async () => {
  const { db, run, plan, stats } = fixture();
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  try {
    const task = item(0).task;
    await plan(item(0));
    const worker = (next: string, extra = {}) => run("work", { next, brief: true, ...extra }, "agt-assistant");
    await run("claim", { task, leaseMs: 100 });
    await run("renew", { task, epoch: 1, leaseMs: 300 });
    clock.mockReturnValue(1100);
    stats.bodies = 0;
    expect(await worker("claim")).toEqual({ tasks: [], cursor: 3, more: false, untrusted: true, refreshAt: 1300 });
    expect(stats.bodies).toBe(0);
    expect(await worker("claim", { task })).toMatchObject({ tasks: [], cursor: 3, refreshAt: 1300 });
    expect(await worker("wait")).toMatchObject({ tasks: [{ taskId: task }], cursor: 3, refreshAt: 1300 });
    clock.mockReturnValue(1300);
    expect(await worker("claim")).toMatchObject({ tasks: [{ taskId: task }], cursor: 3 });
    expect(await worker("wait")).toEqual({ tasks: [], cursor: 3, untrusted: true, more: false });
    expect(await run("claim", { task, leaseMs: 150 }, "agt-assistant")).toMatchObject({ epoch: 2 });
    await expect(run("renew", { task, epoch: 1 })).rejects.toThrow("lease_lost");
    expect(await run("work", { next: "submit" })).toMatchObject({ tasks: [], cursor: 4, refreshAt: 1450 });
    await run("release", { task, epoch: 2 }, "agt-assistant");
    expect(await run("work", { next: "claim" })).not.toHaveProperty("refreshAt");
  } finally {
    clock.mockRestore();
    db.close();
  }
});

test("acceptance indexes all consumer inputs, revision removes the match, failed writes roll back", async () => {
  const { db, run, plan, work } = fixture();
  try {
    const [a, b, c] = ["wrk-a", "wrk-b", "wrk-c"] as const;
    const source = (task: string) => ({ ...item(0), task, workers: ["driver"], outcomes: [{ id: "x", expect: "Source" }] });
    await plan(source(a), source(b), {
      ...source(c), workers: ["agt-assistant"], after: [b], outcomes: [{ id: "view", expect: "Use both", requires: [a + ".x"] }],
    });
    const matching = () => run("work", { next: "claim", brief: true }, "agt-assistant");
    const accept = async (task: string) => {
      await run("claim", { task });
      const current = { task, revision: 1, outcome: "x" };
      const sub = await run("submit", { ...current, artifact: "source", epoch: 1 });
      await run("accept", { ...current, submission: sub.id, reason: "reviewed" });
    };
    await accept(b);
    expect(await matching()).toMatchObject({ tasks: [] });
    await accept(a);
    expect(await matching()).toMatchObject({ tasks: [{ taskId: c }] });
    const before = await work({ next: "wait" });
    db.run("CREATE TRIGGER reject_index BEFORE INSERT ON board_actions BEGIN SELECT RAISE(ABORT,'index fault'); END");
    const revise = () => run("revise", { task: a, outcome: "x", revision: 1, replacement: source(a).outcomes[0], reason: "repair" });
    await expect(revise()).rejects.toThrow("index fault");
    expect(await matching()).toMatchObject({ tasks: [{ taskId: c }] });
    expect(await work({ next: "wait" })).toEqual(before);
    db.run("DROP TRIGGER reject_index");
    await revise();
    expect(await matching()).toMatchObject({ tasks: [] });
    expect(await run("work", { next: "wait" }, "agt-assistant")).toMatchObject({ tasks: [{ taskId: c }] });
  } finally {
    db.close();
  }
});

test("filtered queues agree with the live policy across routing, offers, rejection and a fresh submission", async () => {
  const { db, run, plan } = fixture();
  try {
    const task = "wrk-check";
    const worker = "agt-worker", peer = "agt-peer";
    const current = { task, outcome: "sample", revision: 1 };
    const actions = ["claim", "respond", "submit", "resolve", "route", "withdraw", "assign", "accept", "reject", "wait", "release"];
    async function compare() {
      for (const who of ["driver", worker, peer]) {
        const full = await run("work", {}, who);
        const tasks = full.tasks as { next: string[] }[];
        for (const next of actions) {
          const page = await run("work", { next }, who);
          expect(page.tasks).toEqual(tasks.filter((w) => w.next.includes(next)));
          expect(page.cursor).toBe(full.cursor);
        }
      }
    }
    await plan({ task, title: "Check", workers: [worker], peers: [peer], outcomes: [{ id: "sample", expect: "Example" }] });
    await compare();
    await run("claim", { task }, worker);
    await run("checkpoint", { task, epoch: 1, note: "private" }, worker);
    await compare();
    const { need } = await run("need", { ...current, epoch: 1, ask: "Which?" }, worker);
    await compare();
    await run("route", { ...current, need, to: peer });
    await compare();
    await run("respond", { ...current, need, text: "Unknown", declined: true }, peer);
    await compare();
    const { offer } = await run("respond", { ...current, need, text: "Use A" }, peer);
    await compare();
    await run("resolve", { ...current, need, offer });
    await compare();
    const submit = () => run("submit", { ...current, epoch: 1, artifact: "sample" }, worker);
    const first = await submit();
    await compare();
    await run("reject", { ...current, submission: first.id, reason: "Correct the example" });
    await compare();
    const second = await submit();
    await run("accept", { ...current, submission: second.id, reason: "Checked" });
    await compare();
  } finally {
    db.close();
  }
});

test("recovery traces exact outcome edges, retains independent decisions and bounds the context", async () => {
  const { db, run, plan } = fixture();
  try {
    db.run("CREATE TABLE ops(op_id TEXT PRIMARY KEY, kind TEXT, state TEXT, data TEXT)");
    const task = "wrk-paper0", outcome = "source", source = task + "." + outcome;
    const verify = { ref: "candidate", target: "main", check: "unit" };
    const one = { id: outcome, expect: "Source" };
    await plan(
      { ...item(0), outcomes: [{ ...one, verify, requires: [task + ".independent"] }, item(0).outcomes[1]] },
      item(1), { ...item(2), after: [task] },
      { ...item(3), outcomes: [{ ...one, requires: ["wrk-paper1.source", "wrk-paper2.independent"] }] },
      { ...item(4), outcomes: [one] },
      { ...item(5), outcomes: [{ ...one, requires: [task + ".independent"] }] },
    );
    const dynamic = { task: "wrk-paper4", outcome, revision: 1 };
    await run("claim", { task: dynamic.task });
    const { need } = await run("need", { ...dynamic, epoch: 1, ask: "Source?", source });
    await run("claim", { task });
    const agreed = { task, outcome: "independent", revision: 1 };
    const { submission } = await run("submit", { ...agreed, epoch: 1, artifact: "sample" });
    await run("accept", { ...agreed, submission, reason: "reviewed" });
    const commit = "b".repeat(40);
    await run("submit", { task, outcome, epoch: 1, revision: 1, artifact: "article", commit, inputs: [submission] });
    for (let i = 0; i < 10; i++) await run("checkpoint", { task, epoch: 1, note: "private note" });
    const read = () => run("recover", { task, outcome });
    const context = await read();
    expect(context).toMatchObject({
      submission: expect.any(String), commit, by: "driver", earlierHistory: true,
      inputs: [{ output: task + ".independent", submission, revision: 1 }],
      retained: [{ outcome: "independent", submission, revision: 1 }],
      impact: { dependents: ["wrk-paper1.source", "wrk-paper2.source", "wrk-paper2.independent", "wrk-paper4.source", "wrk-paper3.source"], truncated: false },
    });
    expect(context.timeline).toHaveLength(8);
    expect(JSON.stringify(context)).not.toContain("private note");
    await expect(run("recover", { task, outcome }, "agt-assistant")).rejects.toThrow("forbidden");
    await expect(run("recover", { task, outcome }, "agt-unknown")).rejects.toThrow("not_found");
    await run("withdraw", { ...dynamic, need, reason: "alternate" });
    expect(JSON.stringify((await read()).impact)).not.toContain(dynamic.task);
    await plan(...Array.from({ length: 100 }, (_, i) => ({ ...item(10 + i), outcomes: [{ ...one, requires: [source] }] })));
    const impact = (await read()).impact as { dependents: string[]; truncated: boolean };
    expect(impact.truncated).toBe(true);
    expect(impact.dependents).toHaveLength(100);
  } finally {
    db.close();
  }
});
