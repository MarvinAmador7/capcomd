// Availability is a property of the committed board projection, not the
// TASK_CHANGED event that precedes its update. Dispatch after indexing.
import type { RawAccess } from "rivetkit/db";
import { countBoard } from "./board-metrics";
import { decisionActions } from "../primitives/collaboration";
import { availableAction } from "./board-actions";
import { prepareActions } from "./board-work";
import { fireWake, wakeRow, type AddEvent, type WakeRow } from "./wakes";

const SIGNAL_MS = 30_000;
const alarmKey = "board_action_alarm";

export async function dispatchBoard(
  tx: RawAccess,
  add: AddEvent,
  opts: { arm?: WakeRow; alarm?: number } = {},
): Promise<{ schedule?: number; fired?: number }> {
  if (opts.alarm !== undefined) {
    // Earlier bookings supersede old alarms. Expiry never authorizes a
    // delivery by itself. Check the current index, including any renewals.
    const due = await tx.execute("DELETE FROM scope_meta WHERE k=? AND v=? RETURNING k", alarmKey, String(opts.alarm));
    if (!due.length) return {};
  }
  if (opts.arm) {
    await prepareActions(tx, opts.arm.agentId);
    await countBoard(tx, opts.arm.agentId, { subscriptions: 1 });
  }
  const waits = opts.arm ? [opts.arm] : (await tx.execute(
    `SELECT w.* FROM wakes w WHERE w.state='armed' AND w.board_action IS NOT NULL
     AND (EXISTS (SELECT 1 FROM board_actions q WHERE q.principal=w.agent_id AND q.action=w.board_action)
       OR (w.board_action='decision' AND EXISTS (SELECT 1 FROM board_actions q
         WHERE q.principal=w.agent_id AND q.action IN ('${decisionActions.join("','")}'))))
     ORDER BY w.created_at,w.wake_id`,
  )).map(wakeRow);
  const now = Date.now();
  let next = Infinity;
  let fired: number | undefined;
  for (const w of waits) {
    if (w.filter.kind !== "events" || !w.filter.boardAction || (w.at != null && w.at <= now)) continue;
    const action = w.filter.boardAction;
    const match = await availableAction(tx, w.agentId, action, now, true);
    if (!match.taskId) {
      if (match.refreshAt && (w.at == null || match.refreshAt < w.at)) next = Math.min(next, match.refreshAt);
      continue;
    }
    const claim = action === "claim";
    const hint = claim
      ? "Use capcomd task take with a fresh key. Another worker may have claimed it."
      : "Read capcomd task work --next " + action + " before acting.";
    const seq = await fireWake(tx, w, { text: "board action available: " + action, by: "event", hint }, match.cursor!, add);
    if (seq == null) continue;
    fired = seq;
    await countBoard(tx, w.agentId, {
      matches: 1, wakeMs: Math.max(0, now - w.createdAt),
      ...(claim ? { claimWakes: 1, pendingWake: 1 } : {}),
    });
    if (claim) {
      await tx.execute("INSERT OR REPLACE INTO board_signals VALUES (?,?,?)", match.taskId, match.cursor, now + SIGNAL_MS);
    }
  }
  // One lease or fallback alarm per run. Individual wake deadlines remain
  // independent, and fireWake enforces one-shot mailbox delivery.
  if (Number.isFinite(next)) {
    const prior = Number((await tx.execute("SELECT v FROM scope_meta WHERE k=?", alarmKey))[0]?.v);
    if (!prior || next < prior || prior <= now) {
      await tx.execute("INSERT OR REPLACE INTO scope_meta VALUES (?,?)", alarmKey, String(next));
      return { schedule: next, fired };
    }
  }
  return { fired };
}
