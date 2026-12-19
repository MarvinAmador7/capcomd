import { Database } from "bun:sqlite";
import { boardTx, BOARD_SQL } from "../../../src/actors/board-work";
import { WorkCommand } from "../../../src/primitives/collaboration";
import type { Person } from "../scenarios";

export type Row = {
  agentId: string; version: number; profile: string; skills: string[]; state: string;
  report: NonNullable<Person["report"]> | null;
};
export const planner = "agt-lead";
export class Refused extends Error {}

// Production board mutations, ACL-filtered roster pages, leases and telemetry.
// The actor transport, notifications and clock are outside this measurement.
export class Board {
  private db = new Database(":memory:");
  refusals = 0;
  constructor() {
    for (const sql of [
      "CREATE TABLE scope_events(seq INTEGER PRIMARY KEY,type TEXT,idem_key TEXT UNIQUE)",
      "CREATE TABLE scope_meta(k TEXT PRIMARY KEY,v TEXT)",
      "CREATE TABLE ops(kind TEXT,op_id TEXT,params_hash TEXT,state TEXT,result TEXT)",
      "CREATE TABLE agents_v2(agent_id TEXT PRIMARY KEY,parent TEXT,profile TEXT,profile_version INTEGER,status TEXT,epoch INTEGER,asked TEXT,pause_requested TEXT,spec TEXT)",
      "CREATE INDEX agents_by_parent ON agents_v2(parent,agent_id)",
      ...BOARD_SQL,
    ]) this.db.run(sql);
  }
  close() { this.db.close(); }
  async call(action: string, fields: object = {}, who = planner) {
    const cmd = WorkCommand.parse({ action, ...fields });
    const db = this.db;
    const tx = { execute: async (sql: string, ...args: any[]) => db.query(sql).all(...args) } as Parameters<typeof boardTx>[0];
    db.run("BEGIN");
    try {
      const value = await boardTx(tx, { cmd, who }, code => { throw new Refused(code); },
        async (_, type, _agent, _data, key) => { db.run("INSERT INTO scope_events(type,idem_key) VALUES (?,?)", [type, key]); },
        false, async () => {});
      db.run("COMMIT");
      return value;
    } catch (e) {
      db.run("ROLLBACK");
      if (e instanceof Refused) this.refusals++;
      throw e;
    }
  }
  async populate(people: Map<string, Person>, advertise: boolean) {
    this.db.run("INSERT INTO agents_v2 VALUES (?,NULL,'planner',1,'running',1,NULL,NULL,'{}')", [planner]);
    for (const [id, p] of people) {
      this.db.run("INSERT INTO agents_v2 VALUES (?,?,?,1,'running',1,NULL,NULL,?)",
        [id, p.hidden ? null : planner, p.profile, JSON.stringify({ skills: [{ name: p.profile }] })]);
      if (advertise && p.report) {
        await this.call("advertise", { report: p.report }, id);
        if (p.expired) this.db.run("UPDATE board_reports SET expires_at=1 WHERE principal=?", [id]);
      }
    }
  }
  lose(id: string) { this.db.run("UPDATE agents_v2 SET status='failed' WHERE agent_id=?", [id]); }
  async roster() {
    const rows: Row[] = [];
    let after: unknown;
    do {
      const page = await this.call("roster", { after, limit: 50 });
      rows.push(...page.workers as Row[]);
      after = page.after;
    } while (after);
    return rows.filter(r => r.agentId !== planner);
  }
  async stats() {
    const { effort } = await this.call("stats", { scope: "run" }, "driver");
    const { accepted, calls, boardBytes, reassignments } = effort as Record<string, number>;
    return { accepted: accepted!, calls: calls! + this.refusals, boardBytes: boardBytes!, reassignments: reassignments! };
  }
}
