import { expect, test } from "bun:test";
import { reviewOp, reviewRun, type ReviewSnapshot } from "../../src/core/review";
import type { ScopeOp } from "../../src/actors/scope";
import type { Evidence } from "../../src/verification/store";

const subject = { commit: "a".repeat(40), targetSha: "b".repeat(40), combinedSha: "c".repeat(40), combinedTree: "d".repeat(40) };
const heads = { main: subject.targetSha, feature: subject.commit };
function fixture() {
  const obligations = ["merges_cleanly", "checks_pass", "fails_without_change"].map((kind, i) =>
    ({ claimId: "c" + i, kind, key: "test", required: i < 2 }));
  const claims = obligations.map(({ claimId }, i) => ({ claimId, outcome: "pass", attemptsAgree: true, evidenceIds: ["e" + i] }));
  const op: ScopeOp = {
    id: "v", kind: "verify", state: "passed", paramsHash: "", createdAt: 1, updatedAt: 1,
    data: { branch: "feature", target: "main", checks: "secret command", claims: [obligations[2]] },
    result: { subject, commit: subject.commit, tested: { sha: subject.combinedSha, targetSha: subject.targetSha },
      combined: { checked: true, passed: true }, checks: { passed: true, output: "secret log", evidence: { evidenceId: "e1", outcome: "pass" } },
      decision: { verdict: "allow" }, outcome: "passed", claims, obligations, asked: [obligations[2]] },
  };
  const records = claims.map((c, i) => ({
    evidenceId: "e" + i, claimIds: [c.claimId], vfyId: "v", runId: "r", origin: "runner",
    subject: { tree: subject.combinedTree, commit: subject.commit, targetSha: subject.targetSha },
    recipe: i === 1 ? { command: "secret command", tree: subject.combinedTree, cwd: ".", envKeys: [], timeoutMs: 0 } : null,
    outcome: "pass", verifier: { name: ["merge-up", "command", "red-green"][i] },
  } as Evidence));
  const snap = (): ReviewSnapshot => ({ revision: 42, ended: null, agents: [], questions: [], operations: [reviewOp(op)] });
  const review = (extra: Partial<ReviewSnapshot> = {}, refs: Record<string, string | null> = heads) =>
    reviewRun("r", { ...snap(), ...extra }, "v", refs, records);
  return { op, records, review, snap };
}

test("a scoped receipt requires live refs and explicit evidence, and cannot mutate or leak the run", () => {
  const { review, snap } = fixture();
  const result = review();
  expect(result.verification).toMatchObject({ verified: true, blockers: [], caseCoverage: "unknown" });
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(reviewRun("r", snap()).next[0]).toEqual(["capcomd", "run", "review", "r", "--vfy", "v", "--require-verified", "--json"]);
  expect(reviewRun("r", snap(), "unknown").verification?.blockers).toContain("unknown_verification");
  expect(reviewRun("r", snap(), "v").verification?.blockers).toContain("refs_unknown");
  expect(review({}, { ...heads, feature: null }).verification?.blockers).toContain("branch_moved");
  expect(review({ questions: [{ agent: "a", id: "q", kind: "question" }] }).verification?.blockers).toContain("pending_decision");
  expect(review({ ended: "cancelled" }).verification?.verified).toBe(false);
});

test("an advised finding neither blocks its own receipt nor another verification of the same tree", () => {
  const { op, review, snap } = fixture();
  op.result!.obligations.push({ claimId: "c3", kind: "tests_not_weakened", key: "", required: false });
  op.result!.claims.push({ claimId: "c3", outcome: "fail", attemptsAgree: true, evidenceIds: ["e3"] });
  const again = { ...reviewOp(op), id: "v0" };
  expect(again.hasFailure).toBe(false);
  expect(review({ operations: [again, ...snap().operations] }).verification?.blockers ?? []).not.toContain("conflicting_evidence");
  op.result!.claims[1].outcome = "fail";
  expect(reviewOp(op).hasFailure).toBe(true);
});

test("missing obligations, an omitted requested claim, an inconclusive result and inconsistent attempts all fail closed", () => {
  for (const edit of [
    (r: any) => delete r.obligations, (r: any) => r.claims.pop(), (r: any) => r.claims.shift(),
    (r: any) => r.claims[1].evidenceIds = [], (r: any) => r.claims[2].outcome = "not_run",
    (r: any) => r.claims[1].attemptsAgree = false, (r: any) => r.claims[1].claimId = "c0",
    (r: any) => r.asked[0] = { ...r.asked[0], claimId: "c1" }, (r: any) => r.asked.push(null),
    (r: any) => r.decision.verdict = "deny", (r: any) => r.outcome = "inconclusive",
    (r: any) => r.tested.sha = "f".repeat(40), (r: any) => r.asked = [],
  ]) {
    const { op, review } = fixture();
    edit(op.result);
    expect(review().verification?.verified).toBe(false);
  }
});

test("sealed records from a different verification or tree and agent exhibits cannot substitute for a command", () => {
  for (const patch of [{ vfyId: "other" }, { runId: "other" }, { origin: "agent" }, { claimIds: ["wrong"] },
    { recipe: null }, { recipe: { command: "true", tree: "other" } }, { verifier: { name: "other" } }, { outcome: "fail" }, { subject: { tree: "unrelated" } }]) {
    const { records, review } = fixture();
    Object.assign(records[1]!, patch);
    expect(review().verification?.verified).toBe(false);
  }
});

test("a fresh key cannot bury a counterexample, and only the exact verified landing accounts for a moved target", () => {
  const { op, review, snap } = fixture();
  const prior = { ...reviewOp(op), id: "old", check: "fail" };
  expect(review({ operations: [prior, ...snap().operations] }).verification?.blockers).toContain("conflicting_evidence");
  const merge = reviewOp({ ...op, id: "m", kind: "merge", state: "merged", data: { require: "v", target: "main" }, result: { sha: subject.combinedSha } });
  const landed = { main: subject.combinedSha, feature: null };
  expect(review({ operations: [...snap().operations, merge] }, landed).verification?.verified).toBe(true);
  expect(review({ operations: [...snap().operations, { ...merge, require: "other" }] }, landed).verification?.verified).toBe(false);
});

test("an agent receipt belongs to the finished worker, its current commit and its pinned check", () => {
  const { op, records, snap } = fixture();
  op.data.agentId = "agt-worker";
  op.data.check = "unit";
  const agent = { id: "agt-worker", parent: null, status: "done" as const, held: false, epoch: 1, reason: null, checkpoint: null,
    branch: "feature", commit: subject.commit, handback: "done", pinnedCheck: "unit" };
  const receipt = (patch: Partial<ReviewSnapshot["agents"][number]> = {}, ref = agent.id, target = "main") =>
    reviewRun("r", { ...snap(), agents: [{ ...agent, ...patch }] }, "v", heads, records, undefined, { ref, target }).verification!;
  expect(receipt().verified).toBe(true);
  expect(receipt({ handback: null, pinnedCheck: null }).verified).toBe(true);
  for (const patch of [{ held: true }, { handback: "blocked" }, { handback: "partly" }, { handback: undefined }])
    expect(receipt(patch).blockers).toContain("agent_incomplete");
  expect(receipt({ id: "agt-other" }).blockers).toContain("agent_incomplete");
  expect(receipt({ branch: "other" }).blockers).toContain("agent_subject_mismatch");
  expect(receipt({ commit: null }).blockers).toContain("agent_subject_mismatch");
  expect(receipt({ commit: "e".repeat(40) }).blockers).toContain("agent_subject_mismatch");
  expect(receipt({ pinnedCheck: "integration" }).blockers).toContain("pinned_check_mismatch");
  expect(receipt({}, "agt-other").blockers).toContain("ref_mismatch");
  expect(receipt({}, agent.id, "release").blockers).toContain("target_mismatch");
  delete op.data.agentId;
  expect(receipt().blockers).toContain("ref_mismatch");
});

test("recovery keeps conflicts bounded, names the counterexamples and preserves the strict verdict", () => {
  const { snap, review } = fixture();
  const failed = Array.from({ length: 12 }, (_, i) => ({
    ...snap().operations[0]!, id: "prior-" + i, check: "fail", evidence: "ev-" + i,
  }));
  const r = review({ operations: [...failed, ...snap().operations] });
  expect(r.verification?.verified).toBeFalse();
  expect(r.verification?.recovery?.action).toBe("inspect_conflict");
  expect(r.verification?.recovery?.conflictCount).toBe(12);
  expect(r.verification?.recovery?.conflicts?.map(c => c.vfy)).toEqual(failed.slice(-10).map(c => c.id));
  expect(r.next).toContainEqual(["capcomd", "evidence", "show", "ev-11", "--run-id", "r", "--json"]);
  expect(JSON.stringify(r)).not.toContain("secret");
});

test("recovery never prepares acceptance when the snapshot, contract, coverage or authority changed", async () => {
  const { recoveryPlan } = await import("../../src/primitives/board-recovery");
  const { op, snap, review } = fixture();
  op.data.check = "unit";
  const context = {
    taskId: "wrk-one", outcome: "build", revision: 2, submission: "act-current", commit: subject.commit,
    cursor: 42, since: 10, started: 11, vfy: "v", contract: { ref: "feature", target: "main", check: "unit", cases: false },
    artifact: "code", by: "agt-worker", epoch: 1, inputs: [], resolutions: [], timeline: [], earlierHistory: false,
    attempts: [], earlierAttempts: false, untrusted: true, impact: { dependents: [], truncated: false }, retained: [],
  };
  const current = { revision: 42, state: "new", running: 0, pending: 0, op: reviewOp(op), proof: review().verification };
  const ok = recoveryPlan(context, "driver", current);
  expect(ok).toMatchObject({ eligible: true, action: "accept", accept: { data: { submission: "act-current" } } });
  for (const [result, action] of [
    [recoveryPlan(context, "driver", { ...current, revision: 43 }), "refresh"],
    [recoveryPlan({ ...context, started: 10 }, "driver", current), "verify"],
    [recoveryPlan({ ...context, commit: "d".repeat(40) }, "driver", current), "review_candidate"],
    [recoveryPlan({ ...context, contract: { ...context.contract, cases: true } }, "driver", current), "inspect_cases"],
    [recoveryPlan({ ...context, vfy: null }, "driver", { ...current, proof: null, op: undefined, pending: 1 }), "resolve_decision"],
    [recoveryPlan({ ...context, vfy: null }, "driver", { ...current, proof: null, op: undefined, running: 1 }), "wait"],
  ] as const) {
    expect(result).toMatchObject({ action, eligible: false });
    expect(result).not.toHaveProperty("accept");
  }
  const failure = { ...reviewOp(op), id: "private", check: "fail", evidence: "ev-private" };
  const proof = review({ operations: [failure, ...snap().operations] }).verification;
  const failed = { ...current, op: { ...current.op, check: "fail" as const }, proof: { ...current.proof!, verified: false, blockers: ["check_failed"] } };
  expect(recoveryPlan(context, "driver", failed)).toMatchObject({
    action: "repair", reject: { required: ["reason"], optional: ["evidenceRequest"] },
  });
  const outdated = recoveryPlan({ ...context, started: context.since }, "driver", failed);
  expect(outdated).toMatchObject({ action: "verify", eligible: false });
  expect(outdated).not.toHaveProperty("reject");
  const restricted = recoveryPlan(context, "agt-owner", { ...current, proof });
  expect(restricted.action).toBe("inspect_conflict");
  expect(JSON.stringify(restricted)).not.toContain("private");
});

test("an already integrated branch has no new proof to accept", () => {
  const { op, review } = fixture();
  op.result = { alreadyMerged: true, outcome: "passed", checks: { passed: true, status: "merged" } };
  expect(review().verification).toMatchObject({ verified: false, recovery: { action: "inspect_landing" } });
});
