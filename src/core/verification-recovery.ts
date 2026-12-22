import type { ReviewSnapshot } from "./review";

type Op = ReviewSnapshot["operations"][number];

// Ordered by the first decision an agent can safely make. A failed attempt
// commonly has several secondary proof errors. Preserve every gate blocker.
export function recoveryStep(blockers: readonly string[], op?: Op) {
  const has = (...codes: string[]) => codes.some(code => blockers.includes(code));
  if (has("run_failed", "run_cancelled", "board_closed"))
    return { action: "stop", hint: "Inspect the closed run before starting further work." };
  if (has("conflicting_evidence"))
    return { action: "inspect_conflict", hint: "Compare the failed attempts on this tree. A fresh key cannot clear a counterexample." };
  if (has("pending_decision"))
    return { action: "resolve_decision", hint: "Resolve the pending question or approval, then review this same verification." };
  if (has("operation_running") || op?.state === "running")
    return { action: "wait", hint: "Wait for the active operation and review again before starting any checks." };
  if (has("unknown_verification", "ref_mismatch", "target_mismatch", "contract_mismatch"))
    return { action: "select_verification", hint: "Select a verification for the assigned ref, target and named check." };
  if (has("agent_incomplete", "agent_subject_mismatch", "pinned_check_mismatch"))
    return { action: "inspect_worker", hint: "Check the worker's current handback, commit and pinned check." };
  if (op?.alreadyMerged)
    return { action: "inspect_landing", hint: "The change was already integrated. No new check evidence was produced. Locate the original verification." };
  if (has("branch_moved", "commit_mismatch"))
    return { action: "review_candidate", hint: "Compare the submitted commit with the current candidate before submitting or verifying again." };
  if (has("refs_unknown"))
    return { action: "restore_refs", hint: "Restore access to the candidate and target, then review this same verification." };
  if (has("target_moved"))
    return { action: "verify", hint: "Verify against the current target. The previous integration tree is stale." };
  if (has("stale_verification"))
    return { action: "verify", hint: "Run the assigned check after the latest requirement, input or evidence request with a fresh key." };
  if (has("invalid_handback_evidence"))
    return { action: "inspect_evidence", hint: "Inspect the named child receipts. Restore sealed evidence or revise and verify the affected output." };
  if (has("handback_history_unavailable"))
    return { action: "verify", hint: "Reverify the integration with a fresh key to restore the local commit history." };
  if (has("handback_not_integrated"))
    return { action: "repair", hint: "Include the missing child commits in the integration branch before resubmitting and verifying." };
  if (op?.check === "fail" || op?.claims.some(c => c.binding && c.outcome === "fail"))
    return { action: "repair", hint: "Inspect the failing evidence. Correct the affected work before verifying a new candidate." };
  if (has("inconclusive") || op?.check === "inconclusive") {
    if (op?.cause === "timeout")
      return { action: "inspect_timeout", hint: "Check the time limit and runner load. Retry the affected check after resolving the timeout." };
    if (op?.cause === "environment" || op?.cause === "infrastructure")
      return { action: "restore_runner", hint: "Restore the runner and dependencies before repeating the affected check." };
    return { action: "inspect_inconclusive", hint: "Inspect the cause and restore the check prerequisites. Preserve the required coverage." };
  }
  if (has("missing_verification"))
    return { action: "verify", hint: "Run the assigned check after the current revision and inputs, using a fresh key." };
  if (has("case_coverage_unknown", "incomplete_case_coverage"))
    return { action: "inspect_cases", hint: "Inspect the case report. Supply complete recorded cases for the required check." };
  if (has("invalid_check_record", "invalid_claim_record", "incomplete_subject", "missing_check_evidence", "incomplete_claims"))
    return { action: "inspect_evidence", hint: "Check the sealed records and subject. Missing or invalid records cannot prove this outcome." };
  return { action: "inspect_policy", hint: "Inspect the required claims and policy decision before changing the work." };
}

export function explainBlockers(blockers: readonly string[], op: Op | undefined, conflicts: readonly Op[]) {
  const failed = op?.claims.filter(c => c.binding && (c.outcome !== "pass" || !c.consistent)) ?? [];
  return {
    ...recoveryStep(blockers, op),
    ...(op?.failureCounts ? { failureCounts: op.failureCounts } : {}),
    ...(op?.cause ? { cause: op.cause } : {}),
    ...(failed.length ? { unresolvedClaims: failed.map(c => c.id) } : {}),
    ...(conflicts.length ? {
      conflicts: conflicts.slice(-10).map(c => ({ vfy: c.id, evidence: c.check === "fail" ? c.evidence : null, check: c.namedCheck })),
      conflictCount: conflicts.length,
    } : {}),
  };
}
