// Reports are observations by a principal, not grants. Neither the task
// index, the lease policy nor verification consumes them.
import type { RawAccess } from "rivetkit/db";
import { valueBytes } from "../primitives/board";
import type { Command, Fail } from "../primitives/collaboration";

export const REPORT_SQL = `CREATE TABLE IF NOT EXISTS board_reports (
  principal TEXT PRIMARY KEY, version INTEGER NOT NULL, turn INTEGER NOT NULL,
  reported_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, report TEXT
)`;

export async function advertise(
  tx: RawAccess, who: string, cmd: Extract<Command, { action: "advertise" }>, now: number, fail: Fail,
) {
  let turn = 0;
  if (who !== "driver") {
    const [agent] = await tx.execute(
      "SELECT epoch FROM agents_v2 WHERE agent_id=? AND status='running' AND pause_requested IS NULL", who,
    );
    if (!agent) return fail("forbidden", "Only a running worker can report its availability");
    turn = Number(agent.epoch);
  }
  const [previous] = await tx.execute("SELECT version FROM board_reports WHERE principal=?", who);
  if (Number(previous?.version ?? 0) !== cmd.version)
    return fail("conflict", "Report changed. Read task roster for your agent and use its current version.");
  const version = cmd.version + 1;
  const expiresAt = cmd.report ? now + cmd.ttlMs : null;
  // A withdrawal keeps its version so a delayed first write cannot revive it.
  await tx.execute("INSERT OR REPLACE INTO board_reports VALUES (?,?,?,?,?,?)",
    who, version, turn, now, expiresAt ?? 0, cmd.report ? JSON.stringify(cmd.report) : null);
  return { action: cmd.action, agentId: who, version, reportedAt: now, expiresAt };
}

// Search up for an individual lookup and down for a page. A lead with
// thousands of workers can refresh a known one with only its parent chain.
function population(who: string, agent?: string) {
  if (who === "driver") return {
    sql: `team(id) AS (
      SELECT agent_id FROM agents_v2 UNION ALL SELECT principal FROM board_reports WHERE principal='driver'
    )`,
    args: [],
  };
  if (agent) return {
    sql: `lineage(id,parent) AS (
      SELECT agent_id,parent FROM agents_v2 WHERE agent_id=?
      UNION ALL SELECT a.agent_id,a.parent FROM lineage l JOIN agents_v2 a ON a.agent_id=l.parent WHERE l.id<>?
    ), team(id) AS (SELECT ? FROM lineage WHERE id=?)`,
    args: [agent, who, agent, who],
  };
  return {
    sql: `team(id) AS (
      SELECT agent_id FROM agents_v2 WHERE agent_id=?
      UNION ALL SELECT a.agent_id FROM team t JOIN agents_v2 a ON a.parent=t.id
    )`,
    args: [who],
  };
}

export async function roster(
  tx: RawAccess, who: string, cmd: Extract<Command, { action: "roster" }>, now: number, closed: boolean,
) {
  // Restrict the page before loading any pinned skills or worker reports.
  // A sandbox planner can assign work only inside its own subtree. A
  // targeted lookup has the same visibility and absence behavior as a page.
  const team = population(who, cmd.agent);
  const rows = await tx.execute(`
    WITH RECURSIVE ${team.sql}, page AS (
      SELECT t.id FROM team t LEFT JOIN agents_v2 a ON a.agent_id=t.id
      WHERE t.id>? ${cmd.agent ? "AND t.id=?" : ""}
        AND (t.id='driver' OR a.status NOT IN ('done','failed','cancelled'))
      ORDER BY t.id LIMIT ?
    )
    SELECT p.id, a.profile, a.profile_version, a.status, a.epoch,
           a.asked IS NOT NULL OR a.pause_requested IS NOT NULL AS blocked,
           CASE WHEN json_type(a.spec,'$.skills')='array' THEN json_extract(a.spec,'$.skills') END AS skills,
           r.version, r.turn, r.reported_at, r.expires_at, r.report
    FROM page p LEFT JOIN agents_v2 a ON a.agent_id=p.id
      LEFT JOIN board_reports r ON r.principal=p.id ORDER BY p.id`,
    ...team.args, cmd.after ?? "", ...(cmd.agent ? [cmd.agent] : []), cmd.limit + 1,
  );
  const workers = [];
  let bytes = 0;
  for (const row of rows.slice(0, cmd.limit)) {
    const active = !closed && (row.id === "driver" || (row.status === "running" && !row.blocked));
    // Continuing a worker or resuming a paused agent advances its epoch.
    // Never attribute a prior attempt's tools or spare slots to this one.
    const state = !active ? "inactive"
      : !row.report || Number(row.turn) !== Number(row.epoch ?? 0) ? "unknown"
      : Number(row.expires_at) <= now ? "expired" : "current";
    const pins = JSON.parse(String(row.skills ?? "[]"));
    const skills = Array.isArray(pins) ? pins.flatMap(s => typeof s?.name === "string" ? [s.name] : []) : [];
    const worker = {
      agentId: String(row.id), profile: row.profile, profileVersion: row.profile_version, status: row.status,
      skills, version: Number(row.version ?? 0), state,
      report: state === "current" ? JSON.parse(String(row.report)) : null,
      ...(state === "current" ? { reportedAt: Number(row.reported_at), expiresAt: Number(row.expires_at) } : {}),
    };
    bytes += valueBytes(worker) + 1;
    if (workers.length && bytes > 16 * 1024) break;
    workers.push(worker);
  }
  const more = rows.length > workers.length;
  return { workers, more, ...(more ? { after: workers.at(-1)!.agentId } : {}), observedAt: now, untrusted: true };
}
