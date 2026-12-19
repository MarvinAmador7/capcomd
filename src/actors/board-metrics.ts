// Fixed-size counters per run and principal. No task text, agent profiles,
// receipts or request keys. Observations never move a cursor or wake a worker.
import type { RawAccess } from "rivetkit/db";
import type { Command, Fail, Work } from "../primitives/collaboration";
import { valueBytes } from "../primitives/board";

const counters = ["taken", "empty", "takeReplays", "subscriptions", "matches", "deadlines"] as const;
const effort = [
  "calls", "boardBytes", "replays", "claims", "claimFailures", "takeovers", "reassignments",
  "submissions", "rejections", "accepted", "verified", "delivered", "recoveries", "recoveryContextBytes",
  "firstClaims", "firstClaimMs", "acceptMs", "closedNeeds", "needMs", "wakeMs", "claimWakes", "emptyAfterWake",
] as const;
export type Delta = Partial<Record<typeof counters[number] | typeof effort[number] | "pendingWake", number>>;

export async function countBoard(tx: RawAccess, who: string, delta: Delta) {
  const rows = Object.entries(delta);
  await tx.execute(
    "INSERT INTO board_metrics VALUES " + rows.map(() => "(?,?,?)").join(",") +
    " ON CONFLICT(principal,metric) DO UPDATE SET n=n+excluded.n",
    ...rows.flatMap(([metric, n]) => [who, metric, n]),
  );
}

// Called only for a fresh, successful mutation, including the inner claim
// of a take. The task's first history row is indexed by (task_id,seq).
export async function measureMutation(
  tx: RawAccess, delta: Delta, cmd: Command, who: string, task: Work | undefined, now: number,
) {
  if (!task) return;
  if (cmd.action === "claim" || cmd.action === "accept") {
    if (cmd.action === "claim") {
      delta.claims = 1;
      if (task.epoch !== 1) return;
      delta.firstClaims = 1;
    } else {
      delta.accepted = 1;
      if (cmd.vfy) delta.verified = 1;
      // Do not reveal later decisions to a worker whose access was revoked.
      const author = task.outcomes.find(o => o.id === cmd.outcome)!.candidate!.by;
      if (author === who) delta.delivered = 1;
      else if (task.workers.includes(author)) await countBoard(tx, author, { delivered: 1 });
    }
    const [plan] = await tx.execute(
      "SELECT json_extract(body,'$.at') AS at FROM board_history WHERE task_id=? ORDER BY seq LIMIT 1", task.taskId,
    );
    if (plan?.at != null) delta[cmd.action === "claim" ? "firstClaimMs" : "acceptMs"] = Math.max(0, now - Number(plan.at));
  } else if (cmd.action === "submit") delta.submissions = 1;
  else if (cmd.action === "reject") delta.rejections = 1;
  else if (cmd.action === "resolve" || cmd.action === "withdraw") {
    // Look up the opening event by the same key used by boardTx. No
    // history scan or timestamps added to the contract or its projections.
    const [need] = await tx.execute(
      `SELECT json_extract(body,'$.at') AS at FROM board_history
       WHERE seq=(SELECT seq FROM scope_events WHERE idem_key=?) AND task_id=?`,
      cmd.need + "-" + task.taskId, task.taskId,
    );
    if (need?.at != null) {
      delta.closedNeeds = 1;
      delta.needMs = Math.max(0, now - Number(need.at));
    }
  }
}

export async function measureResponse(tx: RawAccess, who: string, cmd: Command, delta: Delta, result: Record<string, unknown>) {
  // A blocking wait can re-read on every unrelated run event. Don't turn
  // those probes into writes. Proof preflight isn't a second user call.
  if (cmd.action === "wait" || result.pendingProof) return;
  delta.calls = 1;
  delta.boardBytes = valueBytes(result);
  if (cmd.action === "recover") {
    delta.recoveries = 1;
    delta.recoveryContextBytes = delta.boardBytes;
  }
  if (delta.claims || delta.empty) {
    const pending = await tx.execute("DELETE FROM board_metrics WHERE principal=? AND metric='pendingWake' RETURNING n", who);
    if (pending.length && delta.empty) delta.emptyAfterWake = 1;
  }
  await countBoard(tx, who, delta);
}

// Only the driver can ask about verification operations across the run.
// A repeated check can be deliberate. Never infer redundancy from a branch
// name, an incomplete subject, or a previous pass under another contract.
async function verificationStats(tx: RawAccess) {
  const [row] = await tx.execute(`
    WITH checks AS (
      SELECT params_hash, state, op_id,
        json_extract(result,'$.subject.commit') AS sha,
        json_extract(result,'$.subject.targetSha') AS base,
        json_extract(result,'$.subject.combinedTree') AS tree
      FROM ops WHERE kind='verify'
    ), groups_of_checks AS (
      SELECT COUNT(*) AS n, SUM(state='passed') AS passed, SUM(state='failed') AS failed
      FROM checks
      GROUP BY params_hash, sha, base, tree,
        CASE WHEN sha IS NULL OR base IS NULL OR tree IS NULL THEN op_id END
    )
    SELECT SUM(n) AS attempts, SUM(passed) AS passed, SUM(failed) AS failed,
           SUM(n-1) AS repeats, SUM(MAX(0,passed-1)) AS repeatPasses FROM groups_of_checks`);
  return Object.fromEntries(Object.entries(row!).map(([key, v]) => [key, Number(v ?? 0)]));
}

export async function boardStats(tx: RawAccess, who: string, run: boolean, fail: Fail) {
  if (run && who !== "driver") return fail("forbidden", "Only the driver can read run-wide statistics");
  const rows = run
    ? await tx.execute("SELECT metric,SUM(n) AS n FROM board_metrics GROUP BY metric")
    : await tx.execute("SELECT metric,n FROM board_metrics WHERE principal=?", who);
  const totals = new Map(rows.map(row => [String(row.metric), Number(row.n)]));
  const read = (keys: readonly string[]) => Object.fromEntries(keys.map(k => [k, totals.get(k) ?? 0]));
  const accepted = totals.get("accepted") ?? 0;
  return {
    scope: run ? "run" : "self",
    counts: read(counters), effort: read(effort),
    ...(run ? {
      priorHistory: Boolean(totals.get("priorHistory")),
      perAccepted: accepted ? {
        calls: (totals.get("calls") ?? 0) / accepted,
        boardBytes: (totals.get("boardBytes") ?? 0) / accepted,
      } : null,
      verification: await verificationStats(tx),
    } : {}),
  };
}
