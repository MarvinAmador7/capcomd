import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { boardTx, BOARD_SQL } from "../../src/actors/board-work";
import { WorkCommand, boardSchema } from "../../src/primitives/collaboration";

function fixture() {
  const db = new Database(":memory:");
  for (const sql of [
    "CREATE TABLE scope_events (seq INTEGER PRIMARY KEY, type TEXT, idem_key TEXT UNIQUE)",
    "CREATE TABLE scope_meta (k TEXT PRIMARY KEY, v TEXT)",
    `CREATE TABLE agents_v2 (agent_id TEXT PRIMARY KEY, parent TEXT, profile TEXT, profile_version INTEGER,
       status TEXT, epoch INTEGER, asked TEXT, pause_requested TEXT, spec TEXT)`,
    "CREATE INDEX agents_by_parent ON agents_v2(parent,agent_id)",
    ...BOARD_SQL,
  ]) db.run(sql);
  const add = (agent: string, parent: string | null = null, status = "running") =>
    db.run("INSERT INTO agents_v2 VALUES (?,?, 'qa', 2, ?, 1, NULL, NULL, ?)", [
      agent, parent, status, JSON.stringify({
        persona: "private", env: "private", skills: [{ name: "integration", source: "private", hash: "private" }],
      }),
    ]);
  const tx = { execute: async (sql: string, ...args: any[]) => db.query(sql).all(...args) } as Parameters<typeof boardTx>[0];
  const unexpected = () => { throw new Error("discovery cannot emit task events, notifications or wakes"); };
  async function run(who: string, request: object, key?: string, archived = false) {
    const cmd = WorkCommand.parse(request);
    db.run("BEGIN");
    try {
      const result = await boardTx(tx, { who, key, cmd },
        (code, message) => { throw new Error(code + " " + message); }, unexpected, archived, unexpected, unexpected);
      db.run("COMMIT");
      return result;
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  }
  const list = async (who = "driver", query: object = {}) => (await run(who, { action: "roster", ...query })).workers as Record<string, unknown>[];
  return { db, add, run, list };
}

const worker = "agt-qa";
const first = {
  action: "advertise", report: { capabilities: ["browser:chromium"], capacity: 0, prefer: ["review"], needs: ["staging"] }, ttlMs: 1000,
};

test("report TTL, retries, compare-and-swap and withdrawal survive restart without resurrecting stale capacity", async () => {
  const { db, add, run, list } = fixture();
  const clock = spyOn(Date, "now").mockReturnValue(10000);
  try {
    add(worker);
    expect(await list()).toMatchObject([{ version: 0, state: "unknown", report: null }]);
    const receipt = await run(worker, first, "first");
    expect(receipt).toMatchObject({ version: 1, reportedAt: 10000, expiresAt: 11000 });
    for (const sql of BOARD_SQL) db.run(sql);
    clock.mockReturnValue(10999);
    expect(await list()).toMatchObject([{
      agentId: worker, profile: "qa", profileVersion: 2, skills: ["integration"], state: "current", report: first.report,
    }]);
    clock.mockReturnValue(11000);
    expect(await run(worker, first, "first")).toEqual(receipt);
    expect(await list()).toMatchObject([{ version: 1, state: "expired", report: null }]);
    await expect(run(worker, first, "different")).rejects.toThrow("conflict");
    await expect(run(worker, { ...first, version: 1 }, "first")).rejects.toThrow("conflict");
    const refresh = await run(worker, { ...first, version: 1, report: { capacity: 1 } }, "refresh");
    expect(await list()).toMatchObject([{ version: 2, state: "current", report: { capacity: 1, capabilities: [], needs: [] } }]);
    await run(worker, { action: "advertise", report: null, version: 2 });
    expect(await run(worker, { ...first, version: 1, report: { capacity: 1 } }, "refresh")).toEqual(refresh);
    expect(await list()).toMatchObject([{ state: "unknown", version: 3, report: null }]);
    expect((await run(worker, { action: "stats" })).effort).toMatchObject({ calls: 5, replays: 2, claims: 0 });
  } finally {
    clock.mockRestore();
    db.close();
  }
});

test("roster pages expose only pinned skill names and reports in the calling subtree", async () => {
  const { db, add, run, list } = fixture();
  try {
    add("agt-planner");
    add(worker, "agt-planner");
    add("agt-nested", worker);
    add("agt-unrelated");
    await run("driver", first);
    await run("agt-unrelated", first);
    await run("agt-nested", first);
    const visible = await list("agt-planner");
    expect(visible.map(x => x.agentId)).toEqual(["agt-nested", "agt-planner", worker]);
    expect(JSON.stringify(visible)).not.toContain("private");
    expect(await list("agt-planner", { agent: "agt-nested" })).toEqual([visible[0]!]);
    expect(await list(worker, { agent: worker })).toEqual([visible[2]!]);
    expect(await list(worker, { agent: "agt-planner" })).toEqual([]);
    expect(await list(worker, { agent: "agt-unrelated" })).toEqual([]);
    expect(await list(worker, { agent: "driver" })).toEqual([]);
    expect(await list("agt-unknown")).toEqual([]);
    expect(await list("driver", { agent: "driver" })).toMatchObject([{ agentId: "driver", report: first.report }]);
    expect((await list()).map(x => x.agentId)).toEqual(["agt-nested", "agt-planner", worker, "agt-unrelated", "driver"]);
    db.run("UPDATE agents_v2 SET status='done' WHERE agent_id=?", [worker]);
    expect(await list("agt-planner", { agent: "agt-nested" })).toEqual([visible[0]!]);
    expect((await list("agt-planner")).map(x => x.agentId)).toEqual(["agt-nested", "agt-planner"]);
    await expect(run("agt-unknown", first)).rejects.toThrow("forbidden");
  } finally {
    db.close();
  }
});

test("a paused or blocked worker cannot look available, and a new turn requires a fresh report", async () => {
  const { db, add, run, list } = fixture();
  try {
    add(worker);
    await run(worker, first);
    for (const column of ["asked", "pause_requested"]) {
      db.run("UPDATE agents_v2 SET " + column + "='private'");
      expect(await list()).toMatchObject([{ state: "inactive", report: null }]);
      db.run("UPDATE agents_v2 SET " + column + "=NULL");
    }
    db.run("UPDATE agents_v2 SET status='paused'");
    expect(await list()).toMatchObject([{ state: "inactive", report: null }]);
    await expect(run(worker, { ...first, version: 1 })).rejects.toThrow("forbidden");
    db.run("UPDATE agents_v2 SET status='running', epoch=2");
    expect(await list()).toMatchObject([{ state: "unknown", report: null, version: 1 }]);
    await run(worker, { ...first, version: 1 });
    expect(await list()).toMatchObject([{ state: "current", report: first.report }]);
    expect((await run("driver", { action: "roster" }, undefined, true)).workers).toMatchObject([{ state: "inactive", report: null }]);
    await expect(run("driver", first, undefined, true)).rejects.toThrow("archived");
    db.run("INSERT INTO scope_meta VALUES ('ended','true')");
    expect(await list()).toMatchObject([{ state: "inactive", report: null }]);
    await expect(run(worker, { ...first, version: 2 })).rejects.toThrow("ended");
    db.run("UPDATE agents_v2 SET status='done'");
    expect(await list()).toEqual([]);
  } finally {
    db.close();
  }
});

test("a byte-limited roster resumes after its last emitted worker and never drops a row", async () => {
  const { db, run, add } = fixture();
  try {
    const expected = Array.from({ length: 61 }, (_, i) => "agt-" + String(i).padStart(2, "0"));
    const capabilities = Array.from({ length: 16 }, (_, i) => "a".repeat(62) + i);
    for (const agent of expected) {
      add(agent);
      await run(agent, { ...first, ttlMs: 60000, report: { capabilities, prefer: capabilities, needs: capabilities } });
    }
    const seen: unknown[] = [];
    let after;
    do {
      const page = await run("driver", { action: "roster", after, limit: 50 });
      const rows = page.workers as Record<string, unknown>[];
      expect(rows.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(JSON.stringify(rows))).toBeLessThanOrEqual(16 * 1024 + 2);
      seen.push(...rows.map(r => r.agentId));
      expect(page.more).toBe(seen.length < expected.length);
      if (page.more) expect(page.after).toBe(seen.at(-1));
      after = page.after;
    } while (after);
    expect(seen).toEqual(expected);
  } finally {
    db.close();
  }
});

test("schemas reject identity injection, contradictory claims, excessive lists and unbounded lifetimes", () => {
  expect(boardSchema("advertise").commands).toHaveLength(1);
  for (const invalid of [
    { who: "driver" }, { agent: worker }, { task: "wrk-other" }, { epoch: 7 }, { ttlMs: 0 }, { ttlMs: 3600001 },
    { report: { capabilities: ["x", "x"] } }, { report: { capacity: -1 } }, { report: { prefer: ["run this command"] } },
    { report: { capabilities: ["x"], unavailable: ["x"] } }, { report: { grants: ["shell"] } },
    { report: { needs: Array.from({ length: 17 }, (_, i) => "x" + i) } },
  ]) expect(WorkCommand.safeParse({ ...first, ...invalid }).success).toBe(false);
  expect(WorkCommand.safeParse({ action: "roster", agent: worker, after: worker }).success).toBe(false);
});
