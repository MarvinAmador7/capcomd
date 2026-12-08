// The verdict fold (docs/specs/verification-layer/model.md §7): all the evidence for one claim on one tree becomes
// one verdict. A pure function: no clock, no environment, no I/O; the same inputs give the same verdict. The daemon,
// `capcomd verify --explain`, replay and the evals all call this one.
import type { Cause, Claim, ClaimKind, ClaimVerdict, Evidence, EvidenceOutcome, Strength } from "../../packages/plugin/src/shapes";

/** What the fold needs beside the claim and its evidence; the caller reads it from the run tree and the policy. */
export interface FoldContext {
	/** The claim's subject tree: a `Claim` does not carry it. Evidence for another tree is ignored. */
	tree: string;
	/** Agent ids of everyone who worked on the change. */
	authors: string[];
	/** Model families of the authors. */
	authorFamilies: string[];
	/** The policy's `sameFamilyOk`: a judge of an author's family may be independent. */
	sameFamilyOk: boolean;
	/** An open waiver names this claim. */
	waived: boolean;
	/** Why nothing ran, from the pipeline, when no record is left; "not_applicable" when absent. */
	notRunCause?: Cause;
}

const REASONS_MAX = 5;
const REASON_MAX_CHARS = 200;
const STRENGTH_ORDER: readonly Strength[] = ["reproduced", "discriminating", "independent"];
/** Kinds whose evidence may be `reproduced` with `reach: null` (a command whose output cannot be counted; model.md §6). */
const UNKNOWN_REACH_OK: readonly ClaimKind[] = ["checks_pass"];
/** Kinds for which attempts that disagree still pass (step 4): a flake cannot forge them. For any other kind it is `inconclusive/flaky`. */
const PASS_ON_DISAGREEMENT: readonly ClaimKind[] = ["checks_pass", "no_regression", "behavior_observed"];

function isIndependent(e: Evidence, ctx: Pick<FoldContext, "authors" | "authorFamilies" | "sameFamilyOk">): boolean {
	if (!e.judge) return false;
	if (ctx.authors.includes(e.judge.agentId)) return false;
	return ctx.sameFamilyOk || !ctx.authorFamilies.includes(e.judge.family);
}

/**
 * The strengths one evidence record has (model.md §5), in the order reproduced, discriminating, independent.
 * `kind` is the claim's kind: without it a record with `reach: null` is never `reproduced`. An agent's record
 * (an exhibit) has none.
 */
export function strengthsOf(evidence: Evidence, ctx: Pick<FoldContext, "authors" | "authorFamilies" | "sameFamilyOk">, kind?: ClaimKind): Strength[] {
	if (evidence.origin === "agent") return [];
	const out: Strength[] = [];
	const ranByCapcomd = evidence.origin === "runner" || evidence.origin === "service";
	const reached = evidence.reach === null ? kind !== undefined && UNKNOWN_REACH_OK.includes(kind) : evidence.reach.units > 0;
	if (ranByCapcomd && reached) out.push("reproduced");
	if (evidence.sensitivity.kind !== "none") out.push("discriminating");
	if (isIndependent(evidence, ctx)) out.push("independent");
	return out;
}

interface GroupResult { outcome: EvidenceOutcome; cause?: Cause; agree: boolean; passing: Evidence[] }

/** Step 4: the attempts of one verifier, in order. */
function foldGroup(attempts: Evidence[], kind: ClaimKind): GroupResult {
	const last = attempts[attempts.length - 1]!;
	if (last.outcome === "inconclusive" || last.outcome === "not_run") return { outcome: last.outcome, cause: last.cause ?? "verifier_error", agree: true, passing: [] };
	const conclusive = attempts.filter((e) => e.outcome === "pass" || e.outcome === "fail");
	const passing = conclusive.filter((e) => e.outcome === "pass");
	if (passing.length === conclusive.length) return { outcome: "pass", agree: true, passing };
	if (passing.length === 0) return { outcome: "fail", agree: true, passing };
	if (PASS_ON_DISAGREEMENT.includes(kind)) return { outcome: "pass", agree: false, passing };
	return { outcome: "inconclusive", cause: "flaky", agree: false, passing: [] };
}

const byTime = (a: Evidence, b: Evidence) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.attempt - b.attempt);
const clip = (s: string) => (s.length > REASON_MAX_CHARS ? `${s.slice(0, REASON_MAX_CHARS - 1)}…` : s);

/**
 * The verdict for `claim` from `evidence` (every record whose `claimIds` contain it; records for other claims or
 * other trees are ignored). Steps 1 to 7 of model.md §7.
 */
export function foldClaim(claim: Claim, evidence: readonly Evidence[], ctx: FoldContext): ClaimVerdict {
	// 1. Only this tree.
	const onTree = evidence.filter((e) => e.subject.tree === ctx.tree && e.claimIds.includes(claim.claimId)).sort(byTime);
	const evidenceIds = onTree.map((e) => e.evidenceId);
	// 2. An agent's record is an exhibit: its id is kept, its outcome is not read.
	const counted = onTree.filter((e) => e.origin !== "agent");
	const notRun = (cause: Cause): ClaimVerdict => ({ claimId: claim.claimId, outcome: "not_run", cause: ctx.waived ? "waived" : cause, strengths: [], attemptsAgree: true, evidenceIds, reasons: [] });
	// 3. Nothing left.
	if (counted.length === 0) return notRun(ctx.notRunCause ?? "not_applicable");

	// 4. By verifier, attempts in order.
	const groups = new Map<string, Evidence[]>();
	for (const e of counted) {
		const g = groups.get(e.verifier.name);
		if (g) g.push(e); else groups.set(e.verifier.name, [e]);
	}
	const results = [...groups.values()].map((g) => foldGroup([...g].sort((a, b) => a.attempt - b.attempt || byTime(a, b)), claim.kind));
	const attemptsAgree = results.every((r) => r.agree);
	// 7. The summaries of the records that did not pass, newest first.
	const reasons = counted.filter((e) => e.outcome !== "pass").reverse().slice(0, REASONS_MAX).map((e) => clip(e.summary));

	// 5. Across verifiers.
	if (results.some((r) => r.outcome === "fail")) return { claimId: claim.claimId, outcome: "fail", strengths: [], attemptsAgree, evidenceIds, reasons };
	const inconclusive = results.find((r) => r.outcome === "inconclusive");
	if (inconclusive) return { claimId: claim.claimId, outcome: "inconclusive", cause: inconclusive.cause, strengths: [], attemptsAgree, evidenceIds, reasons };
	const passed = results.filter((r) => r.outcome === "pass");
	// Every verifier ended in not_run: nothing judged the claim.
	if (passed.length === 0) return { ...notRun(results[0]!.cause ?? "not_applicable"), reasons };

	// 6. What every passing verifier's passing records have, plus `independent` when one passing record is an
	// independent judge's.
	const perGroup = passed.map((r) => STRENGTH_ORDER.filter((s) => s !== "independent" && r.passing.every((e) => strengthsOf(e, ctx, claim.kind).includes(s))));
	const strengths = STRENGTH_ORDER.filter((s) => s !== "independent" && perGroup.every((g) => g.includes(s)));
	if (passed.some((r) => r.passing.some((e) => isIndependent(e, ctx)))) strengths.push("independent");
	return { claimId: claim.claimId, outcome: "pass", strengths, attemptsAgree, evidenceIds, reasons };
}
