// Read-only. Follow the reverse task index, but propagate only the outcomes
// that would be invalidated by a revision (including resolved source needs).
import type { RawAccess } from "rivetkit/db";
import { owns, dependentOutputs, type Command, type Fail, type Work } from "../primitives/collaboration";

async function impact(tx: RawAccess, root: Work, outcome: string) {
  const first = root.taskId + "." + outcome;
  const affected = new Set([first]);
  // A task can depend on a sibling outcome. Set iteration also handles
  // multiple paths to the same consumer without reporting it twice.
  for (const key of affected) {
    const source = key.split(".")[0]!;
    let after = "";
    for (;;) {
      const rows = await tx.execute(
        `SELECT w.body FROM board_links l JOIN board_work w ON w.task_id=l.consumer
         WHERE l.source=? AND l.consumer>? AND w.owner=? ORDER BY l.consumer LIMIT 16`, source, after, root.owner,
      );
      for (const row of rows) {
        const w = JSON.parse(String(row.body)) as Work;
        after = w.taskId;
        for (const out of dependentOutputs(w, source, key)) {
          affected.add(out);
          if (affected.size > 101) return { dependents: [...affected].slice(1, 101), truncated: true };
        }
      }
      if (rows.length < 16) break;
    }
  }
  return { dependents: [...affected].slice(1), truncated: false };
}

export async function recoveryContext(
  tx: RawAccess, w: Work, cmd: Extract<Command, { action: "recover" }>, who: string, cursor: number, fail: Fail,
) {
  if (!owns(w, who)) return fail("forbidden", "Only the owner may review a submission");
  // Resolve an attempt only within the owner's pending work. Never return
  // another task's operation metadata, or guess between identical contracts.
  let selected = cmd.outcome;
  if (!selected) {
    const [subject] = await tx.execute(
      `SELECT COALESCE(json_extract(data,'$.agentId'),json_extract(data,'$.branch')) AS ref,
              json_extract(data,'$.target') AS target, json_extract(data,'$.check') AS check_name,
              json_extract(result,'$.subject.commit') AS sha
       FROM ops WHERE kind='verify' AND op_id=?`, cmd.vfy!,
    );
    const matches = w.outcomes.filter(o => subject?.sha && o.candidate?.commit === subject.sha && !o.accepted &&
      o.verify && o.verify.ref === subject.ref && o.verify.target === subject.target && o.verify.check === subject.check_name);
    if (matches.length !== 1) return {
      action: "select_outcome" as const, taskId: w.taskId, eligible: false, outcomes: matches.map(o => o.id),
      blockers: [matches.length ? "ambiguous_outcome" : "no_matching_outcome"],
      hint: matches.length ? "Choose a matching outcome and repeat recovery with both outcome and vfy."
        : "No pending outcome matches this check and commit. Read task show and recover by outcome.",
    };
    selected = matches[0]!.id;
  }
  const o = w.outcomes.find(o => o.id === selected);
  if (!o) return fail("not_found", "Unknown outcome");
  if (!o.candidate || o.accepted || !o.verify || !o.candidate.commit)
    return fail("conflict", "Recovery needs a pending submission with a verification contract. Read task show.");
  // Never select an unrelated verification just because it was the last one
  // in the run. Project only its identity. readReview checks the live proof.
  const { ref, target, check } = o.verify;
  const attempts = await tx.execute(
    `SELECT p.op_id, p.state, e.seq FROM ops p LEFT JOIN scope_events e
       ON e.idem_key='start-'||p.op_id AND e.type='VERIFY_STARTED'
     WHERE p.kind='verify' AND COALESCE(json_extract(p.data,'$.agentId'),json_extract(p.data,'$.branch'))=?
       AND json_extract(p.data,'$.target')=? AND json_extract(p.data,'$.check')=?
       ${cmd.vfy ? "AND p.op_id=?" : ""}
     ORDER BY e.seq DESC LIMIT 6`, ref, target, check, ...(cmd.vfy ? [cmd.vfy] : []),
  );
  const attempt = attempts[0];
  const history = await tx.execute(
    "SELECT body FROM board_history WHERE task_id=? ORDER BY seq DESC LIMIT 9", w.taskId,
  );
  const timeline = history.slice(0, 8).reverse().map(row => {
    const event = JSON.parse(String(row.body));
    return { cursor: event.cursor, by: event.by, action: event.action, at: event.at, outcome: event.data?.outcome };
  });
  return {
    cursor, taskId: w.taskId, outcome: o.id, revision: o.revision, since: o.since,
    ...(o.publishTo ? { publishTo: o.publishTo } : {}),
    submission: o.candidate.id, commit: o.candidate.commit, contract: o.verify,
    by: o.candidate.by, epoch: o.candidate.epoch, artifact: o.candidate.artifact,
    inputs: o.candidate.inputs, resolutions: o.candidate.resolutions,
    ...(o.candidate.handbacks ? { handbacks: o.candidate.handbacks } : {}),
    ...(o.candidate.repair ? { repair: o.candidate.repair } : {}),
    timeline, earlierHistory: history.length > timeline.length, untrusted: true,
    vfy: attempt ? String(attempt.op_id) : null, started: Number(attempt?.seq ?? 0),
    attempts: attempts.slice(0, 5).map(a => ({ vfy: String(a.op_id), state: String(a.state), started: Number(a.seq ?? 0) })),
    earlierAttempts: attempts.length > 5,
    impact: await impact(tx, w, o.id),
    retained: w.outcomes.filter(s => s.accepted).map(s => ({
      outcome: s.id, revision: s.revision, submission: s.candidate!.id, evidence: s.accepted?.receipt?.evidence,
    })),
  };
}

export type RecoveryResult = Awaited<ReturnType<typeof recoveryContext>>;
export type RecoveryContext = Exclude<RecoveryResult, { action: "select_outcome" }>;
