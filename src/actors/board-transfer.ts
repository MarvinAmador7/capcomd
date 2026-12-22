// The board writer calls this inside the same transaction as access, history and wakes.
// An after/requirement/source edge cannot cross owners. Follow both indexes, including
// completed inputs and shared consumers, without scanning the owner's other projects.
import type { RawAccess } from "rivetkit/db";
import { owns, type Command, type Fail, type Work } from "../primitives/collaboration";
import { paramsHash } from "../primitives/policy";

export async function prepareTransfer(
  tx: RawAccess, anchor: Work, cmd: Extract<Command, { action: "transfer" }>, who: string, fail: Fail,
) {
  if (!owns(anchor, who)) return fail("forbidden", "Only the owner or driver may transfer responsibility");
  const { task, to, reason, confirm, page } = cmd;
  const from = anchor.owner;
  if (to === from) return fail("conflict", "This agent already owns the task");
  if (to !== "driver" && !(await tx.execute(
    "SELECT 1 FROM agents_v2 WHERE agent_id=? AND status IN ('pending','running') AND pause_requested IS NULL AND asked IS NULL", to,
  )).length) return fail("conflict", "Choose a pending or running agent in this run, or driver");

  const rows = await tx.execute(
    `WITH RECURSIVE linked(id) AS (
       VALUES (?)
       UNION SELECT l.source FROM linked t CROSS JOIN board_links l ON l.consumer=t.id
       UNION SELECT l.consumer FROM linked t CROSS JOIN board_links l ON l.source=t.id
     )
     SELECT t.id, w.owner, json_extract(w.body,'$.version') AS version, json_extract(w.body,'$.status') AS status
     FROM linked t LEFT JOIN board_work w ON w.task_id=t.id ORDER BY t.id`, task,
  );
  if (rows.some(r => r.owner !== from)) return fail("conflict", "Linked tasks must share one owner");
  const tasks = rows.map(r => ({ taskId: String(r.id), version: Number(r.version), status: String(r.status) }));
  const snapshot = paramsHash({ who, task, from, to, reason, tasks });
  const continuation = (offset: number) => paramsHash({ snapshot, offset });
  if ((page && page.snapshot !== continuation(page.offset)) || (confirm && confirm !== snapshot))
    return fail("conflict", "Transfer changed. Preview again with to and reason.");
  if (confirm) return { ids: new Set(tasks.map(t => t.taskId)) };

  // Keep each response bounded even for a large fan-out. Each continuation
  // checks the same snapshot, so the reviewed pages cannot silently drift.
  const start = page?.offset ?? 0;
  if (start >= tasks.length) return fail("usage", "Invalid transfer page");
  const offset = start + 100;
  const more = offset < tasks.length;
  const step = more
    ? { next: { data: { to, reason, page: { offset, snapshot: continuation(offset) } } } }
    : { confirm: { data: { to, reason, confirm: snapshot } } };
  return { preview: { preview: true, taskId: task, from, to, count: tasks.length, tasks: tasks.slice(start, offset), more, ...step } };
}

export const decisionKey = (agentId: string) => "board_decision:" + agentId;

// Keep one pointer per agent to a committed decision on inherited work. Key replays
// return before mutation, so an earlier attempt cannot credit a later empty one.
export async function recordInheritedDecision(tx: RawAccess, task: Work, who: string, action: Command["action"], id: string) {
  if (who !== task.owner || who === "driver" || !task.transferId) return;
  if (!["accept", "reject", "respond", "resolve"].includes(action)) return;
  await tx.execute(
    `INSERT OR REPLACE INTO scope_meta(k,v)
     SELECT ?,json_object('epoch',epoch,'transfer',?,'decision',?) FROM agents_v2
     WHERE agent_id=? AND status='running'`,
    decisionKey(who), task.transferId, id, who,
  );
}
