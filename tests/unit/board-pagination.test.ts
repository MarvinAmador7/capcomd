import { expect, test } from "bun:test";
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
    const empty = await work(filter);
    expect(empty).toMatchObject({ tasks: [], more: true, cursor: 151 });
    const hit = await work({ ...filter, since: empty.cursor });
    expect(hit.tasks.map((t) => t.taskId)).toEqual([task]);
    expect(hit.more).toBe(false);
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
      await expect(run("show", { task }, removed)).rejects.toThrow("not_found");
    }
    expect(await run("work", { brief: true, next: "claim" }, "agt-new")).toMatchObject({
      cursor: assigned.cursor, tasks: [{ taskId: task }],
    });
  } finally {
    db.close();
  }
});
