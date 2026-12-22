// Derived routing only. The board remains authoritative for membership, drafts
// and every write. A cursor identifies one immutable version of one task.
import type { RawAccess } from "rivetkit/db";
import { decisionActions, inspectWork, type Board, type Work } from "../primitives/collaboration";

export const ACTION_SQL = [
  "CREATE TABLE IF NOT EXISTS board_signals (task_id TEXT PRIMARY KEY, cursor INTEGER NOT NULL, until_ms INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS board_metrics (principal TEXT, metric TEXT, n INTEGER NOT NULL, PRIMARY KEY(principal,metric))",
  // The empty principal is reserved. Persist the upgrade boundary once,
  // before new requests arrive, without replaying historical contracts.
  "INSERT OR IGNORE INTO board_metrics VALUES ('','priorHistory',EXISTS(SELECT 1 FROM board_history))",
  `CREATE TABLE IF NOT EXISTS board_actions (
     principal TEXT NOT NULL, action TEXT NOT NULL, cursor INTEGER NOT NULL,
     task_id TEXT NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL,
     PRIMARY KEY (principal,action,cursor)
   )`,
  "CREATE INDEX IF NOT EXISTS board_action_task ON board_actions(task_id)",
  "CREATE INDEX IF NOT EXISTS board_action_head ON board_actions(cursor)",
  "CREATE INDEX IF NOT EXISTS board_action_deadline ON board_actions(principal,starts,cursor) WHERE action='@lease'",
  // Cursors only increase. On upgrade, mark pre-index assignments (including
  // writes by an older binary) without parsing any contracts during startup.
  // Even completed tasks retain a row so the high-water mark survives restart.
  `INSERT INTO board_actions
     SELECT a.principal,'@pending',a.cursor,a.task_id,0,0
     FROM board_work w CROSS JOIN board_access a ON a.task_id=w.task_id
     WHERE w.cursor > COALESCE((SELECT MAX(cursor) FROM board_actions),0)`,
];

export function readers(w: Work) {
  return [...new Set([
    "driver", w.owner, ...w.workers,
    ...w.outcomes.flatMap((o) => o.needs.filter((n) => !n.resolution).map((n) => n.to)),
  ])];
}

// Derive both sides of lease expiry from the same policy used by show.
// No timer, polling write, or extra task event is needed for a takeover.
export async function indexActions(tx: RawAccess, board: Board, tasks: Work[], fresh = false) {
  if (!fresh) {
    for (let i = 0; i < tasks.length; i += 100) {
      const batch = tasks.slice(i, i + 100);
      await tx.execute("DELETE FROM board_actions WHERE task_id IN (" + batch.map(() => "?").join(",") + ")",
        ...batch.map((w) => w.taskId));
    }
  }
  const rows: (string | number)[][] = [];
  const flush = async () => {
    while (rows.length) {
      const batch = rows.splice(0, 16);
      await tx.execute("INSERT INTO board_actions VALUES " + batch.map(() => "(?,?,?,?,?,?)").join(","), ...batch.flat());
    }
  };
  for (const w of tasks) {
    for (const who of readers(w)) {
      const deadline = w.workers.includes(who) && w.holder !== who ? w.leaseUntil : 0;
      const before = inspectWork(board, w, who, 0).next;
      const after = deadline ? inspectWork(board, w, who, deadline).next : before;
      if (deadline) rows.push([who, "@lease", w.cursor, w.taskId, deadline, 0]);
      if (!before.length && !after.length) rows.push([who, "@idle", w.cursor, w.taskId, 0, 0]);
      for (const action of new Set([...before, ...after])) {
        rows.push([who, action, w.cursor, w.taskId, before.includes(action) ? 0 : deadline, after.includes(action) ? 0 : deadline]);
      }
      if (rows.length >= 16) await flush();
    }
  }
  await flush();
}

// Merge ordered index ranges by cursor before reading task bodies. UNION
// removes a task offered by multiple actions. Existing boards need no reindex.
const decisionRanges = decisionActions.map(action =>
  `SELECT cursor FROM board_actions WHERE principal=? AND action='${action}' AND cursor>? AND starts<=? AND (ends=0 OR ends>?)`
).join(" UNION ");
const decisionArgs = (who: string, since: number, now: number) => decisionActions.flatMap(() => [who, since, now, now]);

// Two ordered index ranges merge in cursor order. Avoid an IN + temporary
// sort over an entire queue. Only load bodies for matches and legacy rows.
export function actionPage(tx: RawAccess, who: string, action: string, since: number, now: number, limit: number) {
  if (action === "decision") return tx.execute(
    `SELECT d.cursor, 'decision' AS action, w.body FROM (${decisionRanges} ORDER BY 1 LIMIT ?) d
       CROSS JOIN board_work w ON w.cursor=d.cursor
     UNION ALL
     SELECT q.cursor,q.action,w.body FROM board_actions q CROSS JOIN board_work w ON w.cursor=q.cursor
       WHERE q.principal=? AND q.action='@pending' AND q.cursor>?
     ORDER BY 1 LIMIT ?`,
    ...decisionArgs(who, since, now), limit, who, since, limit,
  );
  return tx.execute(
    `SELECT q.cursor,q.action,w.body FROM board_actions q CROSS JOIN board_work w ON w.cursor=q.cursor
       WHERE q.principal=? AND q.action=? AND q.cursor>? AND q.starts<=? AND (q.ends=0 OR q.ends>?)
     UNION ALL
     SELECT q.cursor,q.action,w.body FROM board_actions q CROSS JOIN board_work w ON w.cursor=q.cursor
       WHERE q.principal=? AND q.action='@pending' AND q.cursor>?
     ORDER BY 1 LIMIT ?`,
    who, action, since, now, now, who, since, limit,
  );
}

export async function actionBoundary(tx: RawAccess, who: string, since: number, now: number, end?: number) {
  const cursor = end ?? Math.max(since, Number((await tx.execute(
    "SELECT MAX(cursor) AS last FROM board_access WHERE principal=?", who,
  ))[0]!.last));
  if (cursor === since) return { cursor };
  const deadline = await tx.execute(
    `SELECT q.starts FROM board_actions q CROSS JOIN board_access a
       ON a.task_id=q.task_id AND a.principal=q.principal AND a.cursor=q.cursor
     WHERE q.principal=? AND q.action='@lease' AND q.starts>? AND q.cursor>? AND q.cursor<=?
     ORDER BY q.starts LIMIT 1`,
    who, now, since, cursor,
  );
  return { cursor, ...(deadline.length ? { refreshAt: Number(deadline[0]!.starts) } : {}) };
}

// An armed claim wait gives another recipient time to act on its signal.
// Explicit reads and takes ignore this delay. Never reserve work on a wake.
export async function availableAction(tx: RawAccess, who: string, action: string, now: number, signal = false) {
  if (action === "decision") {
    const hit = (await tx.execute(
      `SELECT w.task_id, d.cursor FROM (${decisionRanges} ORDER BY 1 LIMIT 1) d
       CROSS JOIN board_work w ON w.cursor=d.cursor`, ...decisionArgs(who, 0, now),
    ))[0];
    return hit ? { taskId: String(hit.task_id), cursor: Number(hit.cursor) } : {};
  }
  const stagger = signal && action === "claim";
  const start = stagger ? "MAX(q.starts,COALESCE(s.until_ms,0))" : "q.starts";
  const from = `FROM board_actions q CROSS JOIN board_work w ON w.cursor=q.cursor
    ${stagger ? "LEFT JOIN board_signals s ON s.task_id=q.task_id AND s.cursor=q.cursor" : ""}
    WHERE q.principal=? AND q.action=? AND (q.ends=0 OR q.ends>?)`;
  const hit = (await tx.execute(
    `SELECT q.task_id,q.cursor ${from} AND ${start}<=? ORDER BY q.cursor LIMIT 1`, who, action, now, now,
  ))[0];
  if (hit) return { taskId: String(hit.task_id), cursor: Number(hit.cursor) };
  // Only claims can appear just because time passed. A renewed lease
  // changes its cursor and invalidates any previously booked signal.
  if (action === "claim") {
    const row = (await tx.execute(`SELECT MIN(${start}) AS due ${from} AND ${start}>?`, who, action, now, now))[0];
    if (row?.due != null) return { refreshAt: Number(row.due) };
  }
  return {};
}
