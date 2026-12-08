// The decision (docs/specs/verification-layer/policies.md §4): what a policy concludes from the claim verdicts of
// one subject. A pure function: no clock, no environment, no I/O. Retrying an inconclusive check is the pipeline's;
// this reads the verdicts it is given.
import type { VerificationDecision } from "../../packages/plugin/src/shapes";
import { matchAny } from "./globs";
import type { JudgedClaim, Policy, PolicyChange, Requirement, Rule } from "./policy-types";

const REASONS_MAX = 5;
const REASON_MAX_CHARS = 200;
/** A failed claim of these kinds is a finding a person may accept (step 4). */
const OVERRIDABLE: ReadonlyArray<JudgedClaim["kind"]> = ["tests_not_weakened", "scope_respected"];

/** Step 1: the rules whose `when` matches the change, in the policy's order. Every condition present must hold. */
export function matchRules(policy: Policy, change: PolicyChange): Rule[] {
	return policy.rules.filter(({ when }) => {
		if (when.kinds !== undefined && !when.kinds.some((k) => change.kinds.includes(k))) return false;
		if (when.paths !== undefined && !change.paths.some((p) => matchAny(when.paths!, p))) return false;
		if (when.minChangedLines !== undefined && change.changedLines < when.minChangedLines) return false;
		if (when.reviewerConfigured !== undefined && when.reviewerConfigured !== change.reviewerConfigured) return false;
		return true;
	});
}

const clip = (s: string) => (s.length > REASON_MAX_CHARS ? `${s.slice(0, REASON_MAX_CHARS - 1)}…` : s);
const label = (kind: string, key: string | undefined) => (key ? `${kind}:${key}` : kind);

/** Step 3: what a passing verdict still lacks for a requirement; null when it is met. */
function lacking(v: JudgedClaim, req: Requirement): string | null {
	const missing = (req.strengths ?? []).filter((s) => !v.strengths.includes(s));
	if (missing.length > 0) return `lacks ${missing.join(", ")}`;
	if (req.fidelity !== undefined) {
		const have = v.fidelities ?? [];
		if (have.length === 0 || !have.every((f) => req.fidelity!.includes(f))) return `fidelity ${have.join(", ") || "unknown"} is not ${req.fidelity.join(" or ")}`;
	}
	if (req.place !== undefined) {
		const have = v.places ?? [];
		if (have.length === 0 || !have.every((p) => req.place!.includes(p))) return `place ${have.join(", ") || "unknown"} is not ${req.place.join(" or ")}`;
	}
	return null;
}

/**
 * The decision for one subject. `verdicts` are its claim verdicts, each with its claim's kind and key; `policyId` is
 * the policy file's blob hash ("default" for the built-in policy). Steps 1 to 7 of policies.md §4. Of step 4's two
 * overrides only a person's is here: a judge's needs per-claim judge verdicts, which no record carries yet.
 */
export function decide(verdicts: readonly JudgedClaim[], policy: Policy, change: PolicyChange, policyId = "default"): VerificationDecision {
	const failed: string[] = [];
	const open: string[] = [];
	const notes: string[] = [];
	const waivers: string[] = [];
	const person = verdicts.find((v) => v.kind === "accepted_by_person" && v.outcome === "pass");

	for (const rule of matchRules(policy, change)) {
		for (const req of rule.require) {
			// 2. The verdicts this requirement asks: one key, or every claim of the kind.
			const asked = verdicts.filter((v) => v.kind === req.claim && (req.key === undefined || v.key === req.key));
			if (asked.length === 0) { open.push(`${rule.id}: ${label(req.claim, req.key)} not_run — no verdict for this claim (no evidence)`); continue; }
			for (const v of asked) {
				const name = `${rule.id}: ${label(v.kind, v.key)}`;
				const tail = `${v.reasons[0] ?? "no reason recorded"} (${v.evidenceIds[v.evidenceIds.length - 1] ?? "no evidence"})`;
				if (v.outcome === "pass") {
					// 3. Met, or 5. open for what it lacks.
					const lacks = lacking(v, req);
					if (lacks !== null) open.push(`${name} pass — ${lacks} (${v.evidenceIds[v.evidenceIds.length - 1] ?? "no evidence"})`);
				} else if (v.outcome === "fail") {
					// 4. Failed, unless a person accepted the finding for this tree.
					if (OVERRIDABLE.includes(v.kind) && person) notes.push(`${name} overridden by ${person.evidenceIds[person.evidenceIds.length - 1] ?? "a person"}`);
					else failed.push(`${name} fail — ${tail}`);
				} else if (v.outcome === "not_run" && v.cause === "waived") {
					// 4. Waived: it does not block.
					if (v.waiverId !== undefined && !waivers.includes(v.waiverId)) waivers.push(v.waiverId);
				} else {
					// 5. Open.
					open.push(`${name} ${v.outcome}${v.cause ? `/${v.cause}` : ""} — ${tail}`);
				}
			}
		}
	}

	// 6. The verdict.
	let verdict: VerificationDecision["verdict"] = "allow";
	if (failed.length > 0) verdict = "deny";
	else if (open.length > 0) verdict = policy.inconclusive.then === "hold" ? "hold" : policy.inconclusive.then === "deny" ? "deny" : "allow";

	// 7. One line per failed or open requirement, failed first, then what was overridden.
	const lines = [...failed, ...open, ...notes].map(clip);
	const reasons = lines.length > REASONS_MAX ? [...lines.slice(0, REASONS_MAX - 1), `and ${lines.length - (REASONS_MAX - 1)} more`] : lines;
	return { verdict, policy: policyId, mode: policy.mode, reasons, waivers };
}
