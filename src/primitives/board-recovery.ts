import type { RecoveryContext } from "../actors/board-recovery";
import { readReview } from "../core/read-review";
import { recoveryStep } from "../core/verification-recovery";
import { proofProblems } from "./collaboration";

// When there is no matching check, read counts and the revision without
// pulling unrelated operation results, agent contracts or any evidence.
export async function recoverSubmission(
  runId: string, scope: NonNullable<Parameters<typeof readReview>[1]>,
  context: RecoveryContext, who: string, requested?: string,
) {
  if (!context.vfy) {
    const summary = await scope.reviewSummary({ brief: true });
    const p = summary?.progress;
    return recoveryPlan(context, who, {
      revision: p?.revision ?? -1, state: p?.state ?? "unknown", running: p?.runningOps ?? 0,
      pending: (p?.pendingQuestions ?? 0) + (p?.pendingApprovals ?? 0),
    }, requested);
  }
  const { review, snap, handbackIssues } = await readReview(runId, scope, context.vfy,
    context.contract.cases, context.contract, context.handbacks);
  const op = snap.operations.find(o => o.kind === "verify" && o.id === context.vfy);
  return recoveryPlan(context, who, {
    revision: review.revision, state: review.state, running: review.running.length,
    pending: review.questions.length + review.approvals.length, proof: review.verification,
    op, handbackIssues,
  }, requested);
}

type Review = Awaited<ReturnType<typeof readReview>>;

// A diagnosis is a point-in-time read. The only writer remains task accept,
// which checks the current contract and obtains its own sealed proof again.
export function recoveryPlan(
  context: RecoveryContext, who: string, review: {
    revision: number; state: string; running: number; pending: number;
    handbackIssues?: Review["handbackIssues"];
    proof?: Review["review"]["verification"]; op?: Review["snap"]["operations"][number];
  }, requested?: string,
) {
  const { taskId, outcome, revision, submission, commit, contract, vfy, since, started, cursor } = context;
  if (review.revision !== cursor) return {
    taskId, outcome, eligible: false, action: "refresh", blockers: ["snapshot_changed"],
    hint: "The run changed during review. Read recovery again.",
  };
  const { proof, op } = review;
  const blockers = new Set(proof?.blockers);
  if (!vfy) {
    blockers.add(requested ? "contract_mismatch" : "missing_verification");
    if (review.running) blockers.add("operation_running");
    if (review.pending) blockers.add("pending_decision");
    if (review.state === "failed" || review.state === "cancelled") blockers.add("run_" + review.state);
  } else if (!proof || proof.id !== vfy || !op || op.id !== vfy || op.kind !== "verify") {
    blockers.add("unknown_verification");
  } else {
    if (!proof.verified && !blockers.size) blockers.add("unverified");
    if (!op.branch || !op.commit || !op.targetSha || !op.combinedTree || !op.evidence) blockers.add("incomplete_subject");
    if (op.commit) {
      for (const code of proofProblems(contract, commit, since, {
        started, check: op.namedCheck ?? "", target: op.target ?? "", ref: op.agent ?? op.branch ?? "",
        commit: op.commit, coverage: proof.caseCoverage,
      })) blockers.add(code);
    }
  }
  for (const issue of review.handbackIssues ?? []) blockers.add(issue.blocker);
  const codes = [...blockers];
  const step = codes.length ? recoveryStep(codes, op) : { action: "accept", hint: "Review the artifact before accepting the current submission." };
  const current = { outcome, revision, submission };
  // A sandbox owner may see its own assigned attempt, never cross-subtree
  // evidence IDs, questions or operation identities from a run-wide review.
  return {
    ...context, ...step, blockers: codes, eligible: !codes.length,
    ...(review.handbackIssues?.length ? { handbackIssues: review.handbackIssues } : {}),
    ...(review.pending || review.running ? { pendingDecisions: review.pending, runningOps: review.running } : {}),
    ...(op && proof ? {
      attempt: {
        state: op.state, cause: op.cause, failureCounts: op.failureCounts, commit: op.commit, tree: op.combinedTree, targetSha: op.targetSha,
        evidence: op.evidence, caseCoverage: proof.caseCoverage, caseCounts: proof.caseCounts,
      },
      ...(who === "driver" && proof.recovery?.conflicts ? {
        conflicts: proof.recovery.conflicts, conflictCount: proof.recovery.conflictCount,
      } : {}),
    } : {}),
    ...(step.action === "accept" ? { accept: { data: { ...current, vfy }, ...(context.publishTo ? { required: ["ruling"] } : {}) } } : {}),
    ...(step.action === "verify" ? { verify: { ref: contract.ref, target: contract.target, check: contract.check } } : {}),
    ...(step.action === "repair" ? { reject: { data: current, required: ["reason"], optional: ["evidenceRequest"] } } : {}),
  };
}
