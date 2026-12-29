import type { ScopeAgent, ScopeOp } from "../actors/scope";
import type { Evidence } from "../verification/store";
import { HANDBACK } from "../schemas/builtin";
import { caseSummary } from "../verification/case-summary";
import { explainBlockers } from "./verification-recovery";
import { goalState } from "./goal-state";

const text = (v: unknown) => typeof v === "string" && v ? v : null;
type Obligation = { claimId: string; kind: string; key: string; required: boolean };

/** Deliberately leave command text, environment, raw logs and agent messages in their own stores. */
export function reviewAgent(a: Pick<ScopeAgent, "agentId" | "parent" | "status" | "held" | "epoch" | "result" | "checkpoint">, pinnedCheck: unknown) {
  const typed = a.result?.typed as { schema?: unknown; value?: { status?: unknown } } | undefined;
  return { id: a.agentId, parent: a.parent, status: a.status, held: a.held, epoch: a.epoch,
    pinnedCheck: text(pinnedCheck), handback: typed?.schema === HANDBACK ? text(typed.value?.status) ?? "invalid" : null,
    reason: text(a.result?.errorKind), checkpoint: a.checkpoint?.sha ?? null, branch: text(a.result?.branch), commit: text(a.result?.commit) };
}

export function reviewOp(op: ScopeOp, selected = true) {
  const r = op.result, d = op.data;
  const s = r?.subject, e = r?.checks?.evidence;
  const failures = selected && Array.isArray(r?.checks?.failures) ? r.checks.failures : [];
  const entries: Obligation[] = Array.isArray(r?.obligations) ? r.obligations : [];
  const obligations = new Map(entries.filter(o => text(o?.claimId) && text(o?.kind) && typeof o.required === "boolean").map(o => [o.claimId, o]));
  const asked = Array.isArray(r?.asked) ? r.asked : [];
  const requested = new Set(asked.map(o => text(o?.claimId)));
  const claims = (Array.isArray(r?.claims) ? r.claims : []).filter(c => text(c?.claimId)).map(c => {
    const o = obligations.get(c.claimId);
    const evidence = Array.isArray(c.evidenceIds) ? c.evidenceIds.filter((v: unknown) => text(v)) as string[] : [];
    return {
      id: c.claimId as string, kind: o?.kind, key: o?.key,
      binding: requested.has(c.claimId) || o?.required !== false || o.kind === "merges_cleanly" || (o.kind === "checks_pass" && evidence.includes(e?.evidenceId)),
      outcome: text(c.outcome), cause: text(c.cause), consistent: c.attemptsAgree === true,
      evidence,
    };
  });
  const present = new Set(claims.map(c => c.id));
  const complete = entries.length === obligations.size && entries.length === claims.length && present.size === claims.length &&
    entries.every(o => present.has(o.claimId)) && entries.some(o => o.kind === "merges_cleanly") &&
    (r?.asked === undefined || Array.isArray(r.asked)) && requested.size === asked.length &&
    asked.every(a => {
      const obligation = obligations.get(a?.claimId);
      return obligation && obligation.kind === a.kind && obligation.key === a.key;
    }) && (d.claims === undefined || Array.isArray(d.claims) &&
      d.claims.every(a => asked.some(b => a?.kind === b.kind && a?.key === b.key)));
  return {
    id: op.id, kind: op.kind, state: op.state, agent: d.agentId ?? null,
    namedCheck: text(d.check), branch: d.branch ?? null, target: d.target ?? null, require: d.require ?? null,
    commit: s?.commit ?? r?.commit ?? d.sha ?? null, targetSha: s?.targetSha ?? null,
    combinedTree: s?.combinedTree ?? null, combinedSha: s?.combinedSha ?? null,
    ...(r?.alreadyMerged === true ? { alreadyMerged: true } : {}),
    landed: op.state === "merged" ? r?.sha ?? null : null,
    outcome: r?.outcome ?? null, cause: e?.cause ?? r?.checks?.kind ?? null,
    ...(failures.length ? { failureCounts: {
      reported: failures.length, timedOut: failures.filter((f: unknown) => f && typeof f === "object" && "timedOut" in f && f.timedOut === true).length,
    } } : {}),
    evidence: e?.evidenceId ?? null, check: e?.outcome ?? null,
    decision: r?.decision?.verdict ?? null, policy: r?.decision?.policy ?? null,
    checked: r?.combined?.checked === true && r?.combined?.passed === true && r?.checks?.passed === true,
    matched: !!s && r?.tested?.sha === s.combinedSha && r?.tested?.targetSha === s.targetSha && r?.commit === s.commit,
    claims: selected ? claims : [], complete, // Only what binds: an advised finding (a test removed, a file outside the task) is a reason to look, never a refusal.
    hasFailure: claims.some(c => c.binding && c.outcome === "fail"),
    updatedAt: op.updatedAt,
  };
}

export interface ReviewSnapshot {
  revision: number;
  ended: string | null;
  agents: ReturnType<typeof reviewAgent>[];
  operations: ReturnType<typeof reviewOp>[];
  questions: { id: string; agent: string; kind: string }[];
}

const sha = (value: unknown) => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

/** A receipt concerns exactly one verification. It never certifies an entire goal,
 * authorizes a merge, or infers test-case coverage from a command's output. */
export function reviewRun(runId: string, snap: ReviewSnapshot, selected?: string, heads?: Record<string, string | null>, sealed: readonly Evidence[] = [],
  cases?: { required: boolean; read: (digest: string) => Uint8Array | null },
  expected: { ref?: string; target?: string } = {}) {
  const { agents, operations: ops, questions } = snap;
  const approvals = ops.filter(o => o.state === "awaiting_approval").map(o => o.id);
  const running = ops.filter(o => o.state === "running").map(o => o.id);
  const waiting = questions.length + approvals.length > 0;
  const state = snap.ended ?? (waiting ? "waiting" : running.length ? "running" : goalState(agents));
  const blockers = new Set<string>();
  const subject = selected ? ops.find(o => o.id === selected && o.kind === "verify") : undefined;
  let coverage: ReturnType<typeof caseSummary> = null;
  let conflicts: typeof ops = [];
  if (subject) {
    const v = subject;
    if (expected.ref !== undefined && expected.ref !== (v.agent ?? v.branch)) blockers.add("ref_mismatch");
    if (expected.target !== undefined && expected.target !== v.target) blockers.add("target_mismatch");
    // Re-read the actual hand-back on every receipt, including keyed replays. A worker can
    // resume or return a different commit while the previously tested refs are still live.
    if (v.agent != null) {
      const worker = agents.find(a => a.id === v.agent);
      if (!worker || worker.status !== "done" || worker.held ||
          (worker.handback !== null && worker.handback !== "done")) blockers.add("agent_incomplete");
      if (!worker || worker.branch !== v.branch || worker.commit !== v.commit) blockers.add("agent_subject_mismatch");
      if (worker && worker.pinnedCheck !== null && worker.pinnedCheck !== v.namedCheck) blockers.add("pinned_check_mismatch");
    }
    if (waiting) blockers.add("pending_decision");
    if (running.length) blockers.add("operation_running");
    if (state === "failed" || state === "cancelled") blockers.add("run_" + state);
    if (v.state !== "passed" || v.outcome !== "passed") blockers.add(v.outcome === "inconclusive" ? "inconclusive" : "verification_not_passed");
    if (!v.matched || ![v.commit, v.targetSha, v.combinedTree, v.combinedSha].every(sha)) blockers.add("incomplete_subject");
    if (!v.checked || v.check !== "pass" || !v.evidence || !v.claims.some(c => c.kind === "checks_pass" && c.evidence.includes(v.evidence))) blockers.add("missing_check_evidence");
    if (!v.complete) blockers.add("incomplete_claims");
    const records = new Map(sealed.filter(e => e.runId === runId && e.vfyId === v.id && e.subject.tree === v.combinedTree &&
      e.subject.commit === v.commit && e.subject.targetSha === v.targetSha && e.origin !== "agent").map(e => [e.evidenceId, e]));
    const check = records.get(v.evidence);
    if (check?.origin !== "runner" || check.verifier.name !== "command" || check.outcome !== "pass" ||
        check.recipe?.tree !== v.combinedTree || !check.recipe?.command?.trim()) blockers.add("invalid_check_record");
    if (check?.origin === "runner" && check.verifier.name === "command" && check.artifacts?.some(a => a.name === "cases.json")) {
      if (cases) coverage = caseSummary(check, cases.read);
      if (!coverage?.complete) blockers.add("incomplete_case_coverage");
    }
    if (cases?.required && !coverage) blockers.add("case_coverage_unknown");
    for (const c of v.claims.filter(c => c.binding)) {
      const proof = c.evidence.map(id => records.get(id));
      if (proof.some(e => !e?.claimIds.includes(c.id) || e.outcome === "fail") ||
          !proof.some(e => e?.outcome === "pass" && (c.kind !== "merges_cleanly" || e.origin === "runner" && e.verifier.name === "merge-up")))
        blockers.add("invalid_claim_record");
    }
    if (v.decision !== "allow") blockers.add("policy_not_satisfied");
    if (v.claims.some(c => c.binding && (c.outcome !== "pass" || !c.consistent || !c.evidence.length))) blockers.add("unproven_claim");
    conflicts = ops.filter(o => o.id !== v.id && o.kind === "verify" && o.combinedTree && o.combinedTree === v.combinedTree &&
        (o.check === "fail" || o.hasFailure));
    if (conflicts.length) blockers.add("conflicting_evidence");
    if (!heads || !v.branch || !v.target) blockers.add("refs_unknown");
    else {
      const landed = ops.some(o => o.kind === "merge" && o.require === v.id && o.target === v.target && o.landed === v.combinedSha && heads[v.target] === o.landed);
      if (!landed && heads[v.branch] !== v.commit) blockers.add("branch_moved");
      if (!landed && heads[v.target] !== v.targetSha) blockers.add("target_moved");
    }
  } else if (selected) blockers.add("unknown_verification");
  const recovery = blockers.size ? explainBlockers([...blockers], subject, conflicts) : undefined;
  const next = evidenceActions(runId, subject?.evidence, recovery);
  for (const a of agents) if (a.status === "failed") next.push(["capcomd", "inspect", runId, a.id, "--json"]);
  if (waiting) next.push(["capcomd", "status", runId, "--json"]);
  const latest = ops.findLast(o => o.kind === "verify");
  if (!selected && latest && latest.state !== "running")
    next.push(["capcomd", "run", "review", runId, "--vfy", latest.id, "--require-verified", "--json"]);
  if (state === "running" || state === "new" && !latest) next.push(["capcomd", "run", "review", runId, "--since-seq", String(snap.revision), "--timeout-ms", "30000", "--json"]);
  if (!next.length) next.push(["capcomd", "evidence", "list", runId, "--json"]);
  const operations = ops.map(o => {
    const { id, kind, state, branch, target, agent, namedCheck, commit, outcome, evidence, cause, landed, require, decision, combinedSha, combinedTree, targetSha } = o;
    return Object.fromEntries(Object.entries({ id, kind, state, branch, target, agent, namedCheck, commit, outcome, evidence, cause, landed, require, decision, combinedSha, combinedTree, targetSha }).filter(([, v]) => v != null));
  });
  return { runId, revision: snap.revision, state, questions, approvals, running,
    agents, operations, next, verification: selected ? {
      id: selected, verified: !!subject && blockers.size === 0, blockers: [...blockers], heads: heads ?? null,
      claims: subject?.claims ?? [], scope: "recorded_checks_and_claims", caseCoverage: coverage ? coverage.complete ? "complete" : "incomplete" : "unknown",
      ...(recovery ? { recovery } : {}),
      ...(coverage ? { caseCounts: coverage.counts } : {}),
    } : null };
}

// Put evidence before any blocking wait. A failed policy claim can conflict
// even when its command passed. Inspect that verification, not the green log.
function evidenceActions(runId: string, evidence?: string | null, recovery?: ReturnType<typeof explainBlockers>) {
  const show = (id: string) => ["capcomd", "evidence", "show", id, "--run-id", runId, "--json"];
  const actions = evidence ? [show(evidence)] : [];
  for (const c of recovery?.conflicts ?? []) {
    actions.push(c.evidence ? show(c.evidence) : ["capcomd", "run", "review", runId, "--vfy", c.vfy, "--inspect-only", "--json"]);
  }
  return actions;
}

/** Stable-size progress, even when thousands of agents or approvals are present.
 * Include all requested proof when a verification was explicitly selected. */
export function briefReview(runId: string, progress: {
  revision: number; state: string; agentsByStatus: Record<string, number>; runningOps: number;
  pendingQuestions: number; pendingApprovals: number; latestVerification: string | null;
}, detail?: ReturnType<typeof reviewRun>) {
  const { state, revision } = progress;
  const verification = detail?.verification ?? null;
  const subject = detail?.operations.find(o => o.id === verification?.id) ?? null;
  const next = [["capcomd", "run", "review", runId, "--json"]];
  if (state === "running" || state === "new") next.unshift(["capcomd", "run", "review", runId, "--brief",
    "--since-seq", String(revision), "--timeout-ms", "30000", "--json"]);
  next.unshift(...evidenceActions(runId, subject?.evidence, verification?.recovery));
  return { runId, ...progress, brief: true, subject, verification, next };
}

export function countStatuses(statuses: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = Object.create(null);
  for (const status of statuses) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}
