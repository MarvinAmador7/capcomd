// A planner's read of one rejected outcome. Worker reports are observations,
// never permission to assign, replace a holder, or relax a verification gate.
import type { RawAccess } from "rivetkit/db";
import { inspectWork, type Board, type Command, type Fail, type Work } from "../primitives/collaboration";
import { matchWorkers } from "./board-roster";

export async function repairOptions(
  tx: RawAccess, board: Board, task: Work, cmd: Extract<Command, { action: "options" }>,
  who: string, now: number, fail: Fail,
) {
  const index = task.outcomes.findIndex(o => o.id === cmd.outcome);
  const outcome = task.outcomes[index];
  if (!outcome) return fail("not_found", "Unknown outcome");
  if (!outcome.rejection) return fail("conflict", "Options require a rejected outcome. Use task recover for a pending verification.");
  const { id, revision, rejection } = outcome;
  const { taskId, holder, epoch, leaseUntil, workers, peers, version } = task;
  const info = inspectWork(board, task, who, now).info!;
  const { state, holds } = info.outcomes[index]!;

  // Bound both the scan and the projection. Never include other outcomes'
  // artifacts, questions, decisions or free-form logs in the attempt list.
  const recent = await tx.execute(
    `SELECT seq, json_extract(body,'$.action') AS action, json_extract(body,'$.data.outcome') AS outcome,
       json_extract(body,'$.data.revision') AS revision, json_extract(body,'$.id') AS submission,
       json_extract(body,'$.by') AS author, json_extract(body,'$.candidate.commit') AS sha
     FROM board_history WHERE task_id=? ORDER BY seq DESC LIMIT 33`, taskId,
  );
  const attempts = recent.slice(0, 32)
    .filter(r => r.action === "submit" && r.outcome === id && r.revision === revision)
    .map(r => ({ submission: String(r.submission), by: String(r.author), commit: r.sha, cursor: r.seq }));
  const author = rejection.previous?.by ?? attempts.find(a => a.submission === rejection.submission)?.by;

  if (!author) return fail("conflict", "Prior submitter is outside the recent history. Inspect task history before routing.");

  // Keep the work independent of run length. A check is historical context,
  // not a receipt. Never include raw results or unrelated verification IDs.
  const contract = outcome.verify, commit = rejection.previous?.commit;
  const checks = contract && commit ? await tx.execute(
    `SELECT p.op_id, p.state, e.seq
       FROM (SELECT seq, type, idem_key FROM scope_events ORDER BY seq DESC LIMIT 64) e
       CROSS JOIN ops p ON p.op_id=substr(e.idem_key,7)
       WHERE e.type='VERIFY_STARTED' AND e.idem_key='start-'||p.op_id AND p.kind='verify'
         AND COALESCE(json_extract(p.data,'$.agentId'),json_extract(p.data,'$.branch'))=?
         AND json_extract(p.data,'$.target')=? AND json_extract(p.data,'$.check')=?
         AND json_extract(p.result,'$.subject.commit')=?
       ORDER BY e.seq DESC LIMIT 5`, contract.ref, contract.target, contract.check, commit,
  ) : [];

  // A top-N alternative list must neither crowd out nor duplicate the prior author.
  const match = { action: "match" as const, capabilities: cmd.capabilities, preferred: cmd.preferred, limit: cmd.limit };
  const prior = await matchWorkers(tx, who, { ...match, agent: author, exclude: [], limit: 1 }, now, false);
  const alternatives = await matchWorkers(tx, who, { ...match, exclude: [who, author] }, now, false);
  const open = outcome.needs.filter(n => !n.resolution);
  const current = { outcome: id, revision };
  return {
    taskId, ...current, state, expect: outcome.expect, verify: outcome.verify, rejection,
    cursor: task.cursor, observedAt: now, untrusted: true,
    blockers: [...info.waits, ...holds], attempts: attempts.slice(0, 5),
    earlierAttempts: recent.length > 32 || attempts.length > 5,
    assignment: {
      scope: "task", holder, epoch, leaseUntil, workers,
      siblings: task.outcomes.flatMap((o, i) => i === index ? [] : [{ outcome: o.id, state: info.outcomes[i]!.state }]),
    },
    recentChecks: checks.map(c => ({ vfy: c.op_id, state: c.state, started: c.seq })),
    retry: prior.workers[0] ?? null,
    reassign: {
      workers: alternatives.workers, more: alternatives.more,
      assign: { data: { version, peers }, required: ["workers"] },
    },
    requestInput: {
      holder, need: holder ? { data: current, required: ["ask"] } : null,
      open: open.slice(0, 8).map(n => ({ need: n.id, to: n.to, replies: n.offers.length })), more: open.length > 8,
    },
    escalate: {
      owner: task.owner, submission: rejection.submission,
      ...(who === "driver" ? { via: "operator" } : { via: "ask", required: ["question", "recommend"] }),
    },
  };
}
