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

// The driver has no agent row. A new worker turn invalidates the prior report.
// Both roster views must use the same definition of active and current.
const active = "(a.agent_id IS NULL OR (a.status='running' AND a.asked IS NULL AND a.pause_requested IS NULL))";
const sameTurn = "r.turn=COALESCE(a.epoch,0)";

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
    SELECT p.id, a.profile, a.profile_version, a.status,
           ${active} AS active, ${sameTurn} AS same_turn,
           CASE WHEN json_type(a.spec,'$.skills')='array' THEN json_extract(a.spec,'$.skills') END AS skills,
           r.version, r.reported_at, r.expires_at, r.report
    FROM page p LEFT JOIN agents_v2 a ON a.agent_id=p.id
      LEFT JOIN board_reports r ON r.principal=p.id ORDER BY p.id`,
    ...team.args, cmd.after ?? "", ...(cmd.agent ? [cmd.agent] : []), cmd.limit + 1,
  );
  const workers = [];
  let bytes = 0;
  for (const row of rows.slice(0, cmd.limit)) {
    // Continuing a worker or resuming a paused agent advances its epoch.
    // Never attribute a prior attempt's tools or spare slots to this one.
    const state = closed || !row.active ? "inactive"
      : !row.report || !row.same_turn ? "unknown"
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

// Select across the whole visible team before applying the response limit.
// Only current reports enter the capability tests. An expired "busy" or
// "unavailable" report must not continue excluding a worker on a later turn.
export async function matchWorkers(
  tx: RawAccess, who: string, cmd: Extract<Command, { action: "match" }>,
  now: number, closed: boolean, assigned?: string[],
) {
  const base = { observedAt: now, untrusted: true };
  if (closed) return { ...base, workers: [], more: false };
  const team = population(who, cmd.agent);
  // Preferences rank equivalent evidence before LIMIT. Only requirements can veto a worker.
  const preferred = cmd.preferred?.length ? cmd.preferred : undefined;
  const rows = await tx.execute(`
    WITH RECURSIVE ${team.sql},
    requested(label) AS (SELECT value FROM json_each(?)),
    candidates AS (
      SELECT t.id, a.profile, r.reported_at, r.expires_at,
             CASE WHEN ${sameTurn} AND r.expires_at>? THEN r.report END AS current_report
      FROM team t LEFT JOIN agents_v2 a ON a.agent_id=t.id
        LEFT JOIN board_reports r ON r.principal=t.id
      WHERE ${active}
        ${cmd.agent ? "AND t.id=?" : ""}
        ${assigned ? "AND t.id IN (SELECT value FROM json_each(?))" : ""}
        ${cmd.exclude.length ? "AND t.id NOT IN (SELECT value FROM json_each(?))" : ""}
    )
    SELECT id, profile, reported_at, expires_at, current_report,
      (SELECT COUNT(*) FROM json_each(current_report,'$.capabilities') WHERE value IN requested) AS hits,
      ${preferred ? "(SELECT COUNT(*) FROM json_each(current_report,'$.capabilities') WHERE value IN (SELECT value FROM json_each(?))) AS preferred_hits," : ""}
      json_extract(current_report,'$.capacity') AS capacity
    FROM candidates
    WHERE COALESCE(json_extract(current_report,'$.capacity'),1)>0
      AND NOT EXISTS (SELECT 1 FROM json_each(current_report,'$.unavailable') WHERE value IN requested)
    ORDER BY hits DESC, capacity IS NOT NULL DESC, ${preferred ? "preferred_hits DESC," : ""} id<=?, id LIMIT ?`,
    ...team.args, JSON.stringify(cmd.capabilities), now, ...(cmd.agent ? [cmd.agent] : []),
    ...(assigned ? [JSON.stringify(assigned)] : []), ...(cmd.exclude.length ? [JSON.stringify(cmd.exclude)] : []),
    ...(preferred ? [JSON.stringify(preferred)] : []),
    cmd.rotateAfter ?? "", cmd.limit + 1,
  );
  const workers = [];
  let bytes = 0;
  for (const row of rows.slice(0, cmd.limit)) {
    const report: Extract<Command, { action: "advertise" }>["report"] =
      row.current_report ? JSON.parse(String(row.current_report)) : null;
    const worker = {
      agentId: row.id, profile: row.profile,
      reported: cmd.capabilities.filter(label => report?.capabilities.includes(label)),
      unknown: cmd.capabilities.filter(label => !report?.capabilities.includes(label)),
      ...(preferred ? { preferred: preferred.filter(label => report?.capabilities.includes(label)) } : {}),
      ...(report ? {
        reportedAt: row.reported_at, expiresAt: row.expires_at,
        ...(report.capacity !== undefined ? { capacity: report.capacity } : {}),
        ...(report.needs.length ? { needs: report.needs } : {}),
      } : {}),
    };
    bytes += valueBytes(worker) + 1;
    if (workers.length && bytes > 16 * 1024) break;
    workers.push(worker);
  }
  return { ...base, workers, more: rows.length > workers.length };
}
