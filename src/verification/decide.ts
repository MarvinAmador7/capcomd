// The decision (docs/specs/verification-layer/policies.md §4). Stub: the red commit.
import type { VerificationDecision } from "../../packages/plugin/src/shapes";
import type { JudgedClaim, Policy, PolicyChange, Rule } from "./policy-types";

export function matchRules(_policy: Policy, _change: PolicyChange): Rule[] {
	throw new Error("not implemented");
}

export function decide(_verdicts: readonly JudgedClaim[], _policy: Policy, _change: PolicyChange, _policyId = "default"): VerificationDecision {
	throw new Error("not implemented");
}
