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
  const stats = { bodies: 0, statements: 0 };
  const tx = {
    execute: async (sql: string, ...args: any[]) => {
      stats.statements++;
      const rows = db.query(sql).all(...args);
      if (sql.startsWith("SELECT") && sql.includes("body")) stats.bodies += rows.length;
      return rows;
    },
  } as Parameters<typeof boardTx>[0];
  async function run(action: string, args: object, who = "driver", key?: string) {
    const cmd = WorkCommand.parse({ action, ...args });
    db.run("BEGIN");
    try {
      const result = await boardTx(
        tx, { cmd, who, key },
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

const assignment = (task: string, requires: string[] = [], after: string[] = []) => ({
  ...item(0), task, after,
  outcomes: [{ id: "source", expect: "Reference", requires }, { id: "other", expect: "Independent" }],
});
const root = { task: "wrk-root", outcome: "source", revision: 1 };
const revise = (requires: string[] = []) => ({
  ...root, reason: "New edition", replacement: { id: root.outcome, expect: "New", requires },
});

test("unrelated assignments do not increase need or revision reads, and a diamond preserves cursor order", async () => {
  const { db, run, plan, stats } = fixture();
  try {
    await plan(
      assignment("wrk-base"), assignment(root.task),
      assignment("wrk-z", ["wrk-root.source"]), assignment("wrk-a", ["wrk-root.source"]),
      assignment("wrk-join", ["wrk-a.source", "wrk-z.source"]), assignment("wrk-final", [], ["wrk-join"]),
    );
    for (let i = 0; i < 10; i++)
      await plan(...Array.from({ length: 100 }, (_, j) => assignment("wrk-unrelated" + (i * 100 + j))));
    await run("claim", { task: root.task });
    stats.bodies = 0;
    const need = await run("need", { ...root, source: "wrk-base.source", epoch: 1, ask: "Source?" });
    expect(stats.bodies).toBe(2);
    stats.bodies = 0;
    await run("revise", revise());
    expect(stats.bodies).toBe(5);
    const events = db.query("SELECT task_id FROM board_history WHERE seq>? ORDER BY seq").values(need.cursor as number);
    expect(events.flat()).toEqual(["wrk-root", "wrk-z", "wrk-a", "wrk-join", "wrk-final"]);
    const revisions = (task: string) => db.query(
      "SELECT json_extract(body,'$.outcomes[0].revision'),json_extract(body,'$.outcomes[1].revision') FROM board_work WHERE task_id=?",
    ).values(task)[0];
    expect(revisions("wrk-join")).toEqual([2, 1]);
    expect(revisions("wrk-final")).toEqual([2, 2]);
    expect(revisions("wrk-base")).toEqual([1, 1]);
  } finally {
    db.close();
  }
});

test("cycle checks follow exact named, sibling, whole-task and dynamic edges before writing", async () => {
  const { db, run, plan, stats } = fixture();
  try {
    await plan(
      assignment(root.task),
      { ...assignment("wrk-mid", ["wrk-root.source"]), outcomes: [
        { id: "source", expect: "First", requires: ["wrk-root.source"] },
        { id: "other", expect: "Later", requires: ["wrk-mid.source"] },
      ] },
      assignment("wrk-dynamic"), assignment("wrk-leaf", [], ["wrk-dynamic"]),
    );
    const dynamic = { task: "wrk-dynamic", outcome: "source", revision: 1 };
    await run("claim", { task: root.task });
    await run("claim", { task: dynamic.task });
    const { need } = await run("need", { ...dynamic, source: "wrk-mid.other", epoch: 1, ask: "Cite?" });
    const before = db.query("SELECT * FROM board_history ORDER BY seq").all();
    const path = "wrk-root.source → wrk-leaf.other → wrk-dynamic.source → wrk-mid.other → wrk-mid.source → wrk-root.source";
    await expect(run("need", { ...root, epoch: 1, source: "wrk-leaf.other", ask: "Use?" })).rejects.toThrow(path);
    await expect(run("revise", revise(["wrk-leaf.other"]))).rejects.toThrow(path);
    await expect(run("revise", revise(["wrk-root.source"]))).rejects.toThrow("cycle");
    await expect(run("revise", revise(["wrk-leaf.unknown"]))).rejects.toThrow("unauthorized");
    await expect(run("need", { ...root, epoch: 1, source: "wrk-ghost.x", ask: "Use?" })).rejects.toThrow("unauthorized");
    expect(db.query("SELECT * FROM board_history ORDER BY seq").all()).toEqual(before);

    // A link to an independent sibling does not form a cycle. Withdrawal
    // also cuts the reverse path, including the whole-task edge beyond it.
    await run("need", { ...root, epoch: 1, source: "wrk-dynamic.other", ask: "Independent?" });
    await run("withdraw", { ...dynamic, need, reason: "Alternative" });
    stats.bodies = 0;
    await run("revise", revise(["wrk-leaf.other"]));
    expect(stats.bodies).toBe(3);
    const show = async (task: string) => (await run("show", { task })).task as { outcomes: { revision: number }[] };
    expect((await show("wrk-mid")).outcomes.map(o => o.revision)).toEqual([2, 2]);
    expect((await show("wrk-leaf")).outcomes.map(o => o.revision)).toEqual([1, 1]);
  } finally {
    db.close();
  }
});

test("a worker assigned by two owners cannot probe the other owner's source", async () => {
  const { db, run, plan } = fixture();
  try {
    await plan(assignment(root.task));
    await run("plan", { version: 2, tasks: [assignment("wrk-private")] }, "agt-owner");
    await run("claim", { task: root.task }, "agt-assistant");
    for (const source of ["wrk-private.source", "wrk-private.unknown", "wrk-missing.source"])
      await expect(run("need", { ...root, source, ask: "Read?", epoch: 1 }, "agt-assistant")).rejects.toThrow("forbidden");
    await expect(run("revise", revise(["wrk-private.source"]))).rejects.toThrow("unauthorized");
  } finally {
    db.close();
  }
});

test("revision exceeds the preview limit and a resolved need reopens without stale offers", async () => {
  const { db, run, plan, stats } = fixture();
  try {
    await plan(assignment(root.task), assignment("wrk-dynamic"));
    const d = { task: "wrk-dynamic", outcome: "source", revision: 1 };
    for (const task of [d.task, root.task]) await run("claim", { task });
    const { need } = await run("need", { ...d, epoch: 1, ask: "Read?", source: "wrk-root.source" });
    const { offer } = await run("respond", { ...d, need, text: "New source" });
    const { submission } = await run("submit", { ...root, epoch: 1, artifact: "book" });
    await run("accept", { ...root, submission, reason: "OK" });
    await run("resolve", { ...d, need, offer });
    const pending = await run("submit", { ...d, epoch: 1, artifact: "text", inputs: [submission] });
    await plan(...Array.from({ length: 100 }, (_, i) => assignment("wrk-child" + i, ["wrk-dynamic.source"])));
    await plan(assignment("wrk-tail", ["wrk-child99.source", "wrk-child0.source"]));
    stats.bodies = 0;
    await run("revise", revise());
    expect(stats.bodies).toBe(103);
    const tail = await run("show", { task: "wrk-tail" });
    expect(tail.task).toMatchObject({ outcomes: [{ revision: 2 }, { revision: 1 }] });
    await expect(run("accept", { ...d, submission: pending.submission, reason: "old" })).rejects.toThrow("revision");
    await expect(run("resolve", { ...d, revision: 2, need, offer })).rejects.toThrow("offer");
    await expect(run("submit", { ...d, revision: 2, epoch: 1, artifact: "stale", inputs: [submission] })).rejects.toThrow("unresolved");
    await run("revise", { ...revise(), revision: 2 });
    expect((await run("show", { task: "wrk-tail" })).task).toMatchObject({ outcomes: [{ revision: 3 }, { revision: 1 }] });
  } finally {
    db.close();
  }
});

test("a deep cycle crosses bounded read batches and stops at the exact sibling", async () => {
  const { db, run, plan, stats } = fixture();
  try {
    await plan(item(0));
    for (let i = 1; i <= 300; i += 100) {
      await plan(...Array.from({ length: 100 }, (_, j) => {
        const t = item(i + j);
        return { ...t, outcomes: [t.outcomes[0]] };
      }));
    }
    const task = item(0).task;
    await run("claim", { task });
    const ask = (outcome: string) => run("need", {
      task, outcome, revision: 1, epoch: 1, ask: "Need final result", source: "wrk-paper300.source",
    });
    stats.statements = stats.bodies = 0;
    await expect(ask("source")).rejects.toThrow("cycle");
    expect(stats.bodies).toBe(301);
    expect(stats.statements).toBeLessThan(12);
    await ask("independent");
    await expect(run("revise", {
      ...revise(["wrk-paper0.independent"]), task,
    })).rejects.toThrow("cycle");
  } finally {
    db.close();
  }
});

test("a worker can learn that a dependency is circular without seeing private intermediate tasks", async () => {
  const { db, run, plan } = fixture();
  try {
    await plan(
      assignment(root.task),
      { ...assignment("wrk-private", ["wrk-root.source"]), workers: ["driver"] },
      assignment("wrk-visible", ["wrk-private.source"]),
    );
    await run("claim", { task: root.task }, "agt-assistant");
    const need = { ...root, epoch: 1, ask: "Input?", source: "wrk-visible.source" };
    await expect(run("need", need, "agt-assistant")).rejects.toThrow(
      /^cycle Circular dependency\. Ask the owner to inspect the dependency path\.$/,
    );
    await expect(run("revise", revise([need.source]))).rejects.toThrow("wrk-private.source");
  } finally {
    db.close();
  }
});

test("a replacement takes the rejected artifact at its submitted commit without reopening the decision", async () => {
  const { db, run, plan } = fixture();
  try {
    const task = "wrk-report", author = "agt-author", next = "agt-next", peer = "agt-peer";
    const current = { task, outcome: "report", revision: 1 };
    const verify = { ref: "candidate", target: "main", check: "sql" };
    const commit = "a".repeat(40), artifact = "reports/jobs.sql";
    const reason = "Equal timestamps must choose the failure.";
    await plan({ task, title: "Reports", workers: [author, next], peers: [peer], outcomes: [
      { id: "report", expect: "Show the latest job status", verify },
      { id: "other", expect: "Separate question" },
    ] });
    const { epoch } = await run("claim", { task }, author);
    await run("need", { task, outcome: "other", revision: 1, epoch, to: peer, ask: "Which interval?" }, author);
    const { id: submission } = await run("submit", { ...current, epoch, commit, artifact }, author);
    const reject = { ...current, submission, reason };
    await expect(run("reject", reject, author)).rejects.toThrow("forbidden");
    expect(WorkCommand.safeParse({ action: "reject", ...reject, previous: { artifact: "fake" } }).success).toBe(false);
    await run("reject", reject);
    await run("release", { task, epoch }, author);
    const previous = { artifact, commit, by: author, epoch };
    const repair = { state: "repair", verify, rejection: { submission, by: "driver", reason, previous } };
    const view = () => run("show", { task }, next);
    expect(await view()).toMatchObject({ task: { outcomes: [repair, { id: "other" }] } });
    for (const page of [await run("show", { task }, peer), await run("work", {}, next), await run("work", { brief: true }, next)]) {
      for (const privateField of [artifact, commit, reason]) expect(JSON.stringify(page)).not.toContain(privateField);
    }
    const take = await run("take", {}, next);
    expect(take).toMatchObject({ taken: true, epoch: 2, task: { outcomes: [repair, { id: "other" }] } });
    await expect(run("accept", { ...current, submission, reason: "try again" })).rejects.toThrow("conflict");
    await expect(run("submit", { ...current, epoch, commit, artifact }, author)).rejects.toThrow("lease_lost");
    const changed = await run("submit", { ...current, epoch: take.epoch, commit: "b".repeat(40), artifact }, next);
    await expect(run("reject", reject)).rejects.toThrow("conflict");
    expect(JSON.stringify(await view())).not.toContain(reason);
    await run("reject", { ...reject, submission: changed.id, reason: "Check recovery" });
    expect(JSON.stringify(await view())).not.toContain(commit);
    await run("revise", { ...current, reason: "New contract", replacement: { id: "report", expect: "Count jobs", verify } });
    expect(JSON.stringify(await view())).not.toContain("Check recovery");
  } finally { db.close(); }
});

test("a verification identifies only pending outcomes on its exact subject, never an arbitrary sibling", async () => {
  const { db, run, plan } = fixture();
  try {
    db.run("CREATE TABLE ops(op_id TEXT PRIMARY KEY, kind TEXT, state TEXT, data TEXT, result TEXT)");
    const task = "wrk-proof", verify = { ref: "agt-worker", target: "main", check: "sql" };
    const commit = "a".repeat(40);
    await plan({ task, title: "Report", workers: ["driver", "agt-helper"], outcomes:
      ["one", "two", "old", "other"].map(id => ({ id, expect: id, verify: id === "other" ? { ...verify, check: "lint" } : verify })) });
    await run("claim", { task });
    for (const outcome of ["one", "two", "old", "other"])
      await run("submit", { task, outcome, revision: 1, epoch: 1, artifact: "private", commit: outcome === "old" ? "b".repeat(40) : commit });
    const attempt = (id: string, target: string, sha?: string) =>
      db.run("INSERT INTO ops VALUES (?, 'verify', 'failed', ?, ?)", [id,
        JSON.stringify({ agentId: verify.ref, branch: "topic", target, check: verify.check }),
        JSON.stringify({ subject: { commit: sha }, output: "private log" })]);
    attempt("vfy-test", "main", commit);
    attempt("vfy-moved", "trunk", commit);
    attempt("vfy-unknown", "main");
    const lookup = { task, vfy: "vfy-test" };
    await expect(run("recover", lookup, "agt-helper")).rejects.toThrow("forbidden");
    const ambiguous = await run("recover", lookup);
    expect(ambiguous).toMatchObject({ action: "select_outcome", eligible: false, outcomes: ["one", "two"] });
    expect(ambiguous).not.toHaveProperty("reject");
    expect(JSON.stringify(ambiguous)).not.toContain("private");
    for (const vfy of ["vfy-moved", "vfy-unknown", "vfy-missing"])
      expect(await run("recover", { task, vfy })).toMatchObject({ action: "select_outcome", outcomes: [], eligible: false });
    const explicit = await run("recover", { ...lookup, outcome: "one" });
    await run("reject", { task, outcome: "one", revision: 1, submission: explicit.submission, reason: "Fix" });
    expect(await run("recover", lookup)).toMatchObject({ taskId: task, outcome: "two", vfy: lookup.vfy });
    expect(WorkCommand.safeParse({ action: "recover", task }).success).toBe(false);
  } finally { db.close(); }
});

test("repair options compare the last author separately, preserve reach and never route a worker", async () => {
  const { db, run } = fixture();
  try {
    db.run("CREATE TABLE agents_v2(agent_id TEXT PRIMARY KEY,parent TEXT,status TEXT,epoch INTEGER,profile TEXT,asked TEXT,pause_requested TEXT)");
    const lead = "agt-lead", author = "agt-author", alternate = "agt-alt", peer = "agt-peer", task = "wrk-report";
    const query = { task, outcome: "query", capabilities: ["sql"], preferred: ["jobs"], limit: 1 };
    const current = { task, outcome: "query", revision: 1 };
    for (const id of [lead, author, alternate, "agt-unrelated", "agt-busy", "agt-missing"]) {
      db.run("INSERT INTO agents_v2 VALUES (?,?, 'running', 1, 'qa', NULL, NULL)",
        [id, id === lead || id === "agt-unrelated" ? null : lead]);
      await run("advertise", { report: { capabilities: id === author ? ["sql"] : ["sql","jobs"], capacity: id === "agt-busy" ? 0 : 1 } }, id);
    }
    await run("plan", { version: 2, tasks: [{ task, title: "Report", workers: [author], peers: [peer],
      outcomes: [{ id: "query", expect: "SQL" }, { id: "copy", expect: "Private sibling" }] }] }, lead);
    const { epoch } = await run("claim", { task }, author);
    const options = () => run("options", query, lead);
    await expect(options()).rejects.toThrow("conflict");
    const copy = { task, outcome: "copy", revision: 1 };
    const accepted = await run("submit", { ...copy, epoch, artifact: "private-file" }, author);
    await run("accept", { ...copy, submission: accepted.id, reason: "private-review" }, lead);
    for (let i = 0; i < 7; i++) {
      const { submission } = await run("submit", { ...current, epoch, artifact: "query-" + i }, author);
      await run("reject", { ...current, submission, reason: "Bad join " + i }, lead);
    }
    await expect(run("options", query, author)).rejects.toThrow("forbidden");
    const before = await run("show", { task }, lead);
    const decision = await options();
    expect(decision).toMatchObject({
      untrusted: true, rejection: { reason: "Bad join 6" }, earlierAttempts: true,
      assignment: { scope: "task", workers: [author], holder: author, epoch, siblings: [{ outcome: "copy", state: "accepted" }] },
      retry: { agentId: author, reported: ["sql"], preferred: [] },
      reassign: { workers: [{ agentId: alternate, preferred: ["jobs"] }], more: true, assign: { data: { peers: [peer] } } },
      requestInput: { holder: author, need: { data: { outcome: "query", revision: 1 } } },
      escalate: { owner: lead },
    });
    expect(decision.attempts).toHaveLength(5);
    expect(JSON.stringify(decision)).not.toMatch(/private-|Private sibling|agt-unrelated|agt-busy/);
    expect(await run("show", { task }, lead)).toEqual(before);
    await run("need", { ...current, epoch, ask: "date range?", to: peer }, author);
    expect(await options()).toMatchObject({ state: "waiting", requestInput: { open: [{ to: peer }] } });
    const draft = (decision.reassign as { assign: { data: object } }).assign.data;
    await expect(run("assign", { task, ...draft, workers: [alternate] }, lead)).rejects.toThrow("conflict");
    db.run("UPDATE agents_v2 SET status='done' WHERE agent_id=?", [author]);
    expect((await options()).retry).toBeNull();
    db.run("INSERT INTO scope_meta VALUES ('ended','true')");
    await expect(options()).rejects.toThrow("conflict");
  } finally { db.close(); }
});

test("transfer follows both directions, fences owner decisions and preserves independent leases and evidence", async () => {
  const { db, run } = fixture();
  try {
    const from = "agt-first", to = "agt-next", worker = "agt-assistant";
    db.run("CREATE TABLE agents_v2(agent_id TEXT PRIMARY KEY, status TEXT, epoch INTEGER, asked TEXT, pause_requested TEXT)");
    db.run("INSERT INTO agents_v2 VALUES (?, 'running', 3, NULL, NULL)", [to]);
    const task = item(0).task, anchor = item(1).task;
    const single = (task: string) => ({ ...item(0), task });
    await run("plan", { version: 2, tasks: [
      { ...item(0), workers: [from, worker] }, item(1),
      { ...single("wrk-after"), after: [task] }, single("wrk-input"), single("wrk-other"),
    ] }, from);
    const request = { task: anchor, to, reason: "Take over review" };
    const preview = async () => await run("transfer", request, from) as any;
    await expect(run("transfer", request, worker)).rejects.toThrow("forbidden");
    await expect(run("transfer", { ...request, to: from }, from)).rejects.toThrow("already owns");
    await expect(run("transfer", { ...request, to: "agt-absent" }, from)).rejects.toThrow("conflict");
    const lease = await run("claim", { task }, worker);
    const before = await preview();
    expect(before.count).toBe(3);
    const question = { task, outcome: "independent", revision: 1 };
    const need = await run("need", { ...question, epoch: lease.epoch, ask: "Input?", source: "wrk-input.source" }, worker);
    const reply = { ...question, need: need.id, text: "ready" };
    await run("respond", reply, from);
    const submitted = await run("submit", { task, epoch: lease.epoch, outcome: "source", revision: 1, artifact: "schema" }, worker);
    const decision = { task, outcome: "source", revision: 1, submission: submitted.id, reason: "checked" };
    const confirm = (data: object, as = from) => run("transfer", { task: anchor, ...data }, as, "handoff");
    await expect(confirm(before.confirm.data)).rejects.toThrow("Preview again");
    const history = () => run("history", { task });
    const prior = await history();
    const ready = await preview();
    expect(ready).toMatchObject({ preview: true, from, to, count: 4, more: false });
    expect(await history()).toEqual(prior);
    await expect(confirm(ready.confirm.data, "driver")).rejects.toThrow("Preview again");
    await expect(confirm({ ...ready.confirm.data, reason: "different" })).rejects.toThrow("Preview again");
    db.run("UPDATE agents_v2 SET status='done'");
    await expect(confirm(ready.confirm.data)).rejects.toThrow("conflict");
    db.run("UPDATE agents_v2 SET status='running'");
    const receipt = await confirm(ready.confirm.data);
    expect(receipt).toMatchObject({ taskId: anchor, from, to, count: 4 });
    expect(await confirm(ready.confirm.data)).toEqual(receipt);
    expect((await history() as any).events.at(-1)).toMatchObject({
      id: receipt.id, by: from, action: "transfer", data: { anchor, from, to, reason: request.reason },
    });
    expect((await run("show", { task: "wrk-other" }) as any).task.owner).toBe(from);
    await expect(run("show", { task: anchor }, from)).rejects.toThrow("not_found");
    expect((await run("work", { next: "accept" }, from)).tasks).toEqual([]);
    expect((await run("work", { next: "respond", brief: true }, to)).tasks).toMatchObject([
      { taskId: task, transferId: receipt.id },
    ]);
    await expect(run("respond", reply, from)).rejects.toThrow("forbidden");
    await expect(run("accept", decision, from)).rejects.toThrow("forbidden");
    expect((await run("show", { task }, to) as any).task).toMatchObject({
      owner: to, transferId: receipt.id, epoch: lease.epoch, holder: worker, leaseUntil: lease.leaseUntil,
      outcomes: [{ candidate: { id: submitted.id, by: worker } }, { needs: [{ to, offers: [] }] }],
    });
    await run("respond", reply, to, "answer");
    await run("accept", decision, to, "approve");
    const evidence = () => db.query("SELECT v FROM scope_meta WHERE k=?").get("board_decision:" + to) as { v: string };
    expect(JSON.parse(evidence().v)).toMatchObject({ epoch: 3, transfer: receipt.id });
    db.run("UPDATE agents_v2 SET epoch=4");
    await run("accept", decision, to, "approve");
    expect(JSON.parse(evidence().v).epoch).toBe(3);
    await run("checkpoint", { task, epoch: lease.epoch, note: "Still held" }, worker);
    const back = await run("transfer", { ...request, to: "driver" }, to) as any;
    await run("transfer", { task: anchor, ...back.confirm.data }, to);
    expect(await confirm(ready.confirm.data)).toEqual(receipt);
    expect((await run("show", { task }) as any).task).toMatchObject({ owner: "driver", outcomes: [
      { accepted: { by: to } }, { needs: [{ to: "driver" }] },
    ] });
  } finally {
    db.close();
  }
});

test("large handoffs page the same snapshot and reject a changed member or a forged continuation", async () => {
  const { db, run } = fixture();
  try {
    const owner = "agt-retired";
    await run("plan", { version: 2, tasks: Array.from({ length: 100 }, (_, i) => item(i)) }, owner);
    await run("plan", { version: 2, tasks: [item(100)] }, owner);
    const task = item(57).task;
    const transfer = async (data: object = { to: "driver", reason: "Recover" }) =>
      await run("transfer", { task, ...data }) as any;
    const first = await transfer();
    expect(first).toMatchObject({ count: 101, more: true });
    expect(first.tasks).toHaveLength(100);
    expect(first.confirm).toBeUndefined();
    const { page, ...data } = first.next.data;
    await expect(transfer({ ...data, confirm: page.snapshot })).rejects.toThrow("Preview again");
    await expect(transfer({ ...data, page: { ...page, offset: 99 } })).rejects.toThrow("Preview again");
    const last = await transfer(first.next.data);
    expect(last.tasks).toHaveLength(1);
    await run("claim", { task: item(0).task });
    await expect(transfer(first.next.data)).rejects.toThrow("Preview again");
    await expect(transfer(last.confirm.data)).rejects.toThrow("Preview again");
    const final = await transfer((await transfer()).next.data);
    expect((await transfer(final.confirm.data)).count).toBe(101);
    expect((await run("work", {}, owner)).tasks).toEqual([]);
  } finally {
    db.close();
  }
});

test("decision pages merge sparse actions once per cursor, resume through upgrades and survive retries", async () => {
  const { db, stats, plan, run, work } = fixture();
  try {
    for (let batch = 0; batch < 2; batch++)
      await plan(...Array.from({length: 100}, (_, i) => ({ ...item(batch * 100 + i), outcomes: [{ id: "api", expect: "Build" }] })));
    for (const i of [87, 193]) {
      const task = item(i).task;
      await run("claim", { task });
      for (let n = 0; n < 12; n++)
        await run("need", { task, outcome: "api", revision: 1, epoch: 1, ask: "Q".repeat(2048) }, "driver", "q-" + i + "-" + n);
    }
    const filter = { next: "decision", limit: 1, brief: true };
    stats.bodies = 0;
    const first = await work(filter);
    expect(first.tasks).toMatchObject([{ taskId: item(87).task, decisions: { count: 12, outcomes: 1, more: true } }]);
    expect(stats.bodies).toBeLessThan(5);
    expect(JSON.stringify(first).length).toBeLessThan(4096);
    const last = await work({ ...filter, since: first.cursor });
    expect(last.tasks).toMatchObject([{ taskId: item(193).task }]);
    expect(last.more).toBe(false);
    db.run("DROP TABLE board_actions");
    for (const sql of BOARD_SQL) db.run(sql);
    const recovered = await work(filter);
    expect(recovered.more).toBe(true);
    const resumed = await work({ ...filter, since: recovered.cursor });
    expect([...recovered.tasks, ...resumed.tasks].map(t => t.taskId)).toEqual([item(87).task]);
    expect((await work({ ...filter, since: resumed.cursor })).tasks).toMatchObject([{ taskId: item(193).task }]);
  } finally { db.close(); }
});
