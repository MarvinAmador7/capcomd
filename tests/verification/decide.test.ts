// WP-03 (docs/specs/verification-layer/work-packages/wave-0.md): the decision, policies.md §4 steps 1-7, as a pure
// function over claim verdicts, a policy and what is known about the change. Each row is named after its step.
import { describe, expect, test } from "bun:test";
import { VerificationDecision } from "../../src/api/contract";
import { decide, matchRules } from "../../src/verification/decide";
import { DEFAULT_POLICY, Policy, type JudgedClaim, type PolicyChange } from "../../src/verification/policy-types";

const change = (over: Partial<PolicyChange> = {}): PolicyChange => ({ kinds: [], paths: ["src/a.ts"], changedLines: 10, reviewerConfigured: false, ...over });

let seq = 0;
function verdict(kind: JudgedClaim["kind"], over: Partial<JudgedClaim> = {}): JudgedClaim {
	seq += 1;
	const outcome = over.outcome ?? "pass";
	return {
		claimId: `clm-${String(seq).padStart(16, "0")}`, kind, key: "",
		outcome, strengths: [], attemptsAgree: true,
		evidenceIds: [`evd-${String(seq).padStart(16, "0")}`],
		reasons: outcome === "pass" ? [] : [`${kind} said no`],
		...over,
	};
}

const policy = (over: Record<string, unknown> = {}) => Policy.parse({
	version: 1,
	rules: [{ id: "always", when: {}, require: [{ claim: "checks_pass", key: "unit", strengths: ["reproduced"] }, { claim: "tests_not_weakened" }] }],
	...over,
});
const unitPass = () => verdict("checks_pass", { key: "unit", strengths: ["reproduced"] });

describe("the policy schema", () => {
	test("the example policy of policies.md §2 parses, with its defaults", () => {
		const r = Policy.safeParse({
			version: 1, mode: "shadow",
			testGlobs: ["tests/**", "**/*.test.ts", "apps/menubar/**/Tests/**", "e2e/**/*.e2e.ts"],
			protected: [".capcomd/verify.json", "**/__snapshots__/**", "e2e/**/baselines/**", "tests/replays/**"],
			kinds: {
				fix: { note: "changes/*.md", match: "^Kind: fix" },
				feature: { note: "changes/*.md", match: "^Kind: (feature|breaking)" },
				ui: { paths: ["apps/menubar/**"] },
				contract: { paths: ["src/api/contract.ts", "openapi/**", "docs/events.md", "packages/plugin/src/**"] },
				"tests-only": { onlyPaths: ["tests/**"] },
			},
			rules: [
				{ id: "always", when: {}, require: [{ claim: "checks_pass", key: "unit", strengths: ["reproduced"] }, { claim: "tests_not_weakened", strengths: ["reproduced"] }] },
				{ id: "fix", when: { kinds: ["fix"] }, require: [{ claim: "fails_without_change", strengths: ["reproduced", "discriminating"] }] },
				{ id: "contract", when: { kinds: ["contract"] }, require: [{ claim: "checks_pass", key: "contract-drift", strengths: ["reproduced"] }] },
				{ id: "ui", when: { kinds: ["ui"] }, require: [{ claim: "behavior_observed", strengths: ["reproduced"], fidelity: ["real", "logical"] }], advise: [{ claim: "accepted_by_person" }] },
				{ id: "review", when: { minChangedLines: 1 }, require: [{ claim: "accepted_by_judge", strengths: ["independent"] }] },
			],
			scope: { deny: [".github/**", "LICENSE"] },
			narrow: { unit: "^bun test --isolate [\\w./-]+( [\\w./-]+)*$" },
			inconclusive: { retry: 1, then: "hold" },
			baseline: "blocking", baselineRed: "ask", goalIntegration: "advisory",
			kindRequired: false, sameFamilyOk: false, holdOnInvariant: [],
			budgets: { perVerificationUsd: 2, perVerificationMinutes: 30 },
		});
		expect(r.success).toBe(true);
		expect(r.data!.rules[0]!.advise).toEqual([]);
		const minimal = Policy.parse({ version: 1, rules: [] });
		expect(minimal.mode).toBe("shadow");
		expect(minimal.inconclusive).toEqual({ retry: 0, then: "hold" });
	});
	test("decide step 6: allow_with_note under require is rejected by the policy schema", () => {
		const bad = Policy.safeParse({ version: 1, inconclusive: { then: "allow_with_note" }, rules: [{ id: "always", when: {}, require: [{ claim: "checks_pass" }] }] });
		expect(bad.success).toBe(false);
		expect(bad.error!.issues[0]!.path).toEqual(["rules", 0, "require"]);
		expect(Policy.safeParse({ version: 1, inconclusive: { then: "allow_with_note" }, rules: [{ id: "always", when: {}, advise: [{ claim: "checks_pass" }] }] }).success).toBe(true);
	});
	test("an unknown key, claim kind, strength or version is rejected", () => {
		expect(Policy.safeParse({ version: 1, rules: [], moed: "enforce" }).success).toBe(false);
		expect(Policy.safeParse({ version: 1, rules: [{ id: "a", when: {}, require: [{ claim: "looks_fine" }] }] }).success).toBe(false);
		expect(Policy.safeParse({ version: 1, rules: [{ id: "a", when: {}, require: [{ claim: "checks_pass", strengths: ["strong"] }] }] }).success).toBe(false);
		expect(Policy.safeParse({ version: 2, rules: [] }).success).toBe(false);
	});
});

describe("decide step 1: which rules match", () => {
	const p = Policy.parse({ version: 1, rules: [
		{ id: "always", when: {} },
		{ id: "fix", when: { kinds: ["fix", "hotfix"] } },
		{ id: "ui", when: { paths: ["apps/menubar/**"] } },
		{ id: "big", when: { minChangedLines: 100 } },
		{ id: "review", when: { reviewerConfigured: true } },
		{ id: "big-fix", when: { kinds: ["fix"], minChangedLines: 100 } },
	] });
	const ids = (c: PolicyChange) => matchRules(p, c).map((r) => r.id);
	test("decide step 1: an empty when always matches", () => {
		expect(ids(change())).toEqual(["always"]);
	});
	test("decide step 1: kinds, paths, size and the reviewer each select their rule", () => {
		expect(ids(change({ kinds: ["fix"] }))).toEqual(["always", "fix"]);
		expect(ids(change({ paths: ["docs/a.md", "apps/menubar/x.swift"] }))).toEqual(["always", "ui"]);
		expect(ids(change({ changedLines: 100 }))).toEqual(["always", "big"]);
		expect(ids(change({ reviewerConfigured: true }))).toEqual(["always", "review"]);
	});
	test("decide step 1: every condition of a when must hold", () => {
		expect(ids(change({ kinds: ["fix"], changedLines: 100 }))).toEqual(["always", "fix", "big", "big-fix"]);
		expect(ids(change({ kinds: ["fix"], changedLines: 99 }))).toEqual(["always", "fix"]);
	});
	test("decide step 1: a rule that does not match asks for nothing", () => {
		const fixOnly = Policy.parse({ version: 1, rules: [{ id: "fix", when: { kinds: ["fix"] }, require: [{ claim: "fails_without_change" }] }] });
		expect(decide([], fixOnly, change()).verdict).toBe("allow");
		expect(decide([], fixOnly, change({ kinds: ["fix"] })).verdict).toBe("hold");
	});
});

describe("decide steps 2-6: the verdict", () => {
	test("decide step 6: all met gives allow", () => {
		const d = decide([unitPass(), verdict("tests_not_weakened")], policy(), change());
		expect(d).toEqual({ verdict: "allow", policy: "default", mode: "shadow", reasons: [], waivers: [] });
	});
	test("decide step 6: a failed requirement gives deny", () => {
		const failed = verdict("checks_pass", { key: "unit", outcome: "fail", reasons: ["2 tests failed"] });
		const d = decide([failed, verdict("tests_not_weakened")], policy(), change());
		expect(d.verdict).toBe("deny");
		expect(d.reasons).toEqual([`always: checks_pass:unit fail — 2 tests failed (${failed.evidenceIds[0]})`]);
	});
	test("decide step 6: an open requirement gives hold by default", () => {
		const open = verdict("checks_pass", { key: "unit", outcome: "inconclusive", cause: "timeout", reasons: ["timed out after 600 s"] });
		const d = decide([open, verdict("tests_not_weakened")], policy(), change());
		expect(d.verdict).toBe("hold");
		expect(d.reasons).toEqual([`always: checks_pass:unit inconclusive/timeout — timed out after 600 s (${open.evidenceIds[0]})`]);
	});
	test("decide step 6: an open requirement gives deny when the policy says inconclusive.then deny", () => {
		const open = verdict("checks_pass", { key: "unit", outcome: "inconclusive", cause: "timeout" });
		expect(decide([open, verdict("tests_not_weakened")], policy({ inconclusive: { then: "deny" } }), change()).verdict).toBe("deny");
	});
	test("decide step 6: a failed requirement denies even beside an open one", () => {
		const d = decide([verdict("checks_pass", { key: "unit", outcome: "inconclusive", cause: "timeout" }), verdict("tests_not_weakened", { outcome: "fail" })], policy(), change());
		expect(d.verdict).toBe("deny");
		expect(d.reasons).toHaveLength(2);
		expect(d.reasons[0]).toContain("tests_not_weakened fail");
	});
	test("decide step 2: a requirement with no claim verdict is not_run, so open", () => {
		const d = decide([unitPass()], policy(), change());
		expect(d.verdict).toBe("hold");
		expect(d.reasons).toEqual(["always: tests_not_weakened not_run — no verdict for this claim (no evidence)"]);
	});
	test("decide step 2: a requirement is matched on kind and key", () => {
		const other = verdict("checks_pass", { key: "lint", strengths: ["reproduced"] });
		expect(decide([other, verdict("tests_not_weakened")], policy(), change()).verdict).toBe("hold");
	});
	test("decide step 2: a requirement without a key asks every claim of the kind", () => {
		const p = Policy.parse({ version: 1, rules: [{ id: "always", when: {}, require: [{ claim: "checks_pass" }] }] });
		expect(decide([verdict("checks_pass", { key: "unit" }), verdict("checks_pass", { key: "lint" })], p, change()).verdict).toBe("allow");
		expect(decide([verdict("checks_pass", { key: "unit" }), verdict("checks_pass", { key: "lint", outcome: "fail" })], p, change()).verdict).toBe("deny");
	});
	test("decide steps 3 and 5: a pass lacking a required strength is open", () => {
		const weak = verdict("checks_pass", { key: "unit" });
		const d = decide([weak, verdict("tests_not_weakened")], policy(), change());
		expect(d.verdict).toBe("hold");
		expect(d.reasons).toEqual([`always: checks_pass:unit pass — lacks reproduced (${weak.evidenceIds[0]})`]);
	});
	test("decide step 3: a required fidelity or place must be the passing evidence's", () => {
		const p = Policy.parse({ version: 1, rules: [{ id: "ui", when: {}, require: [{ claim: "behavior_observed", fidelity: ["real", "logical"], place: ["docker", "boxd"] }] }] });
		expect(decide([verdict("behavior_observed", { fidelities: ["real"], places: ["docker"] })], p, change()).verdict).toBe("allow");
		expect(decide([verdict("behavior_observed", { fidelities: ["mock"], places: ["docker"] })], p, change()).verdict).toBe("hold");
		expect(decide([verdict("behavior_observed", { fidelities: ["real"], places: ["host"] })], p, change()).verdict).toBe("hold");
		expect(decide([verdict("behavior_observed")], p, change()).verdict).toBe("hold");
	});
	test("decide step 4: a failed tests_not_weakened with a passing accepted_by_person is met, reason overridden by", () => {
		const person = verdict("accepted_by_person");
		const d = decide([unitPass(), verdict("tests_not_weakened", { outcome: "fail" }), person], policy(), change());
		expect(d.verdict).toBe("allow");
		expect(d.reasons).toEqual([`always: tests_not_weakened overridden by ${person.evidenceIds[0]}`]);
	});
	test("decide step 4: scope_respected is overridden the same way; another failed kind is not", () => {
		const p = Policy.parse({ version: 1, rules: [{ id: "always", when: {}, require: [{ claim: "scope_respected" }] }] });
		expect(decide([verdict("scope_respected", { outcome: "fail" }), verdict("accepted_by_person")], p, change()).verdict).toBe("allow");
		const d = decide([verdict("checks_pass", { key: "unit", outcome: "fail" }), verdict("tests_not_weakened"), verdict("accepted_by_person")], policy(), change());
		expect(d.verdict).toBe("deny");
	});
	test("decide step 4: a person who did not pass overrides nothing", () => {
		const d = decide([unitPass(), verdict("tests_not_weakened", { outcome: "fail" }), verdict("accepted_by_person", { outcome: "fail" })], policy(), change());
		expect(d.verdict).toBe("deny");
	});
	test("decide step 4: a waived requirement does not block, and its waiver id is in the decision", () => {
		const waived = verdict("checks_pass", { key: "unit", outcome: "not_run", cause: "waived", waiverId: "wvr-1", reasons: [] });
		const d = decide([waived, verdict("tests_not_weakened")], policy(), change());
		expect(d.verdict).toBe("allow");
		expect(d.waivers).toEqual(["wvr-1"]);
	});
	test("decide step 5: any other not_run is open", () => {
		const d = decide([verdict("checks_pass", { key: "unit", outcome: "not_run", cause: "budget", reasons: [], evidenceIds: [] }), verdict("tests_not_weakened")], policy(), change());
		expect(d.verdict).toBe("hold");
		expect(d.reasons).toEqual(["always: checks_pass:unit not_run/budget — no verdict for this claim (no evidence)"]);
	});
	test("an advised claim never blocks", () => {
		const p = Policy.parse({ version: 1, rules: [{ id: "always", when: {}, advise: [{ claim: "tests_not_weakened" }, { claim: "scope_respected" }] }] });
		const d = decide([verdict("tests_not_weakened", { outcome: "fail" })], p, change());
		expect(d.verdict).toBe("allow");
		expect(d.reasons).toEqual([]);
	});
	test("the decision names the policy and its mode", () => {
		const d = decide([unitPass(), verdict("tests_not_weakened")], policy({ mode: "enforce" }), change(), "3b18e512dba79e4c8300dd08aeb37f8e728b8dad");
		expect(d.policy).toBe("3b18e512dba79e4c8300dd08aeb37f8e728b8dad");
		expect(d.mode).toBe("enforce");
	});
});

describe("decide in the default policy", () => {
	// The package text says "with only a passing checks_pass". The default policy (policies.md §7) also requires
	// merges_cleanly, so the row gives both; the row after it pins what the literal wording would get.
	test("default policy: a passing merges_cleanly and a passing checks_pass give allow (today's behavior)", () => {
		const d = decide([verdict("merges_cleanly"), verdict("checks_pass", { key: "unit", strengths: ["reproduced"] })], DEFAULT_POLICY, change());
		expect(d).toEqual({ verdict: "allow", policy: "default", mode: "shadow", reasons: [], waivers: [] });
	});
	test("default policy: a passing checks_pass with no merges_cleanly verdict is hold", () => {
		expect(decide([verdict("checks_pass", { key: "unit", strengths: ["reproduced"] })], DEFAULT_POLICY, change()).verdict).toBe("hold");
	});
	test("default policy: advised claims that fail do not block; a failed check denies", () => {
		const base = [verdict("merges_cleanly"), verdict("tests_not_weakened", { outcome: "fail" }), verdict("scope_respected", { outcome: "fail" })];
		expect(decide([...base, verdict("checks_pass", { key: "unit", strengths: ["reproduced"] })], DEFAULT_POLICY, change()).verdict).toBe("allow");
		expect(decide([...base, verdict("checks_pass", { key: "unit", outcome: "fail" })], DEFAULT_POLICY, change()).verdict).toBe("deny");
	});
	test("default policy: with a reviewer configured, accepted_by_judge is required too", () => {
		const checks = [verdict("merges_cleanly"), verdict("checks_pass", { key: "unit", strengths: ["reproduced"] })];
		expect(decide(checks, DEFAULT_POLICY, change({ reviewerConfigured: true })).verdict).toBe("hold");
		expect(decide([...checks, verdict("accepted_by_judge")], DEFAULT_POLICY, change({ reviewerConfigured: true })).verdict).toBe("allow");
		expect(decide([...checks, verdict("accepted_by_judge", { outcome: "fail" })], DEFAULT_POLICY, change({ reviewerConfigured: true })).verdict).toBe("deny");
	});
});

describe("decide step 7: reasons", () => {
	test("decide step 7: at most 5 lines, each at most 200 characters", () => {
		const p = Policy.parse({ version: 1, rules: [{ id: "always", when: {}, require: [{ claim: "checks_pass" }] }] });
		const many = Array.from({ length: 8 }, (_, i) => verdict("checks_pass", { key: `check-${i}`, outcome: "fail", reasons: ["y".repeat(200)] }));
		const d = decide(many, p, change());
		expect(d.verdict).toBe("deny");
		expect(d.reasons).toHaveLength(5);
		for (const line of d.reasons) expect(line.length).toBeLessThanOrEqual(200);
		expect(d.reasons[0]!.startsWith("always: checks_pass:check-0 fail — yyy")).toBe(true);
		expect(d.reasons[4]).toBe("and 4 more");
		expect(VerificationDecision.safeParse(d).success).toBe(true);
	});
	test("decide is pure: the same inputs give the same decision and are not changed", () => {
		const verdicts = [verdict("checks_pass", { key: "unit", outcome: "fail" }), verdict("tests_not_weakened")];
		const before = JSON.stringify(verdicts);
		expect(decide(verdicts, policy(), change())).toEqual(decide(verdicts, policy(), change()));
		expect(JSON.stringify(verdicts)).toBe(before);
	});
});
