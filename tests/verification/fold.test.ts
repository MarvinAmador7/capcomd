// WP-03 (docs/specs/verification-layer/work-packages/wave-0.md): the verdict fold, model.md §7 steps 1-7, as a pure
// function. Each row is named after the step it pins. No I/O, no daemon.
import { describe, expect, test } from "bun:test";
import { ClaimVerdict as ClaimVerdictSchema } from "../../src/api/contract";
import { foldClaim, strengthsOf, type FoldContext } from "../../src/verification/fold";
import { matchAny, matchGlob } from "../../src/verification/globs";
import type { Claim, ClaimKind, Evidence } from "../../packages/plugin/src/shapes";

const TREE = "a".repeat(40);
const OTHER_TREE = "9".repeat(40);
const subject = (tree = TREE) => ({ tree, commit: "b".repeat(40), baseTree: "c".repeat(40), targetSha: "d".repeat(40) });

const claim = (kind: ClaimKind = "checks_pass", key = "unit"): Claim => ({
	claimId: "clm-0123456789abcdef", kind, key, statement: `${kind} ${key}`, origin: "policy", madeBy: null, params: {},
});

let seq = 0;
/** One evidence record; each call is later than the one before unless `startedAt` is given. */
function ev(over: Partial<Evidence> = {}): Evidence {
	seq += 1;
	return {
		evidenceId: `evd-${String(seq).padStart(16, "0")}`,
		runId: "run-1", vfyId: "vfy-1",
		claimIds: ["clm-0123456789abcdef"],
		verifier: { name: "command", version: "1" },
		origin: "runner",
		subject: subject(),
		environment: { envId: "env-1", place: "host", checkout: "worktree" },
		recipe: null,
		outcome: "pass",
		reach: { units: 3, witness: "3 pass" },
		sensitivity: { kind: "none", detail: "" },
		fidelity: null,
		attempt: 1, attemptsAgree: null,
		summary: `record ${seq}`,
		excerpt: null,
		artifacts: [],
		startedAt: new Date(Date.UTC(2026, 11, 8, 10, 0, seq)).toISOString(), durationMs: 10, queuedMs: 0,
		cost: null, fingerprint: null, seal: "f".repeat(64),
		...over,
	};
}
const judge = (agentId: string, family: string) => ({ agentId, profile: "reviewer", family });

const ctx = (over: Partial<FoldContext> = {}): FoldContext => ({ tree: TREE, authors: ["agt-author"], authorFamilies: ["claude"], sameFamilyOk: false, waived: false, ...over });

describe("fold step 1: evidence for another tree", () => {
	test("fold step 1: evidence for another tree is ignored", () => {
		const stale = ev({ subject: subject(OTHER_TREE), outcome: "fail" });
		const fresh = ev();
		const v = foldClaim(claim(), [stale, fresh], ctx());
		expect(v.outcome).toBe("pass");
		expect(v.evidenceIds).toEqual([fresh.evidenceId]);
		expect(v.reasons).toEqual([]);
	});
	test("fold step 1: only evidence for another tree is no evidence: not_run", () => {
		const v = foldClaim(claim(), [ev({ subject: subject(OTHER_TREE) })], ctx());
		expect(v).toEqual({ claimId: "clm-0123456789abcdef", outcome: "not_run", cause: "not_applicable", strengths: [], attemptsAgree: true, evidenceIds: [], reasons: [] });
	});
});

describe("fold steps 2-3: exhibits, and nothing left", () => {
	test("fold steps 2-3: an origin agent pass alone gives not_run, with its id kept in evidenceIds", () => {
		const exhibit = ev({ origin: "agent" });
		const v = foldClaim(claim(), [exhibit], ctx());
		expect(v.outcome).toBe("not_run");
		expect(v.cause).toBe("not_applicable");
		expect(v.evidenceIds).toEqual([exhibit.evidenceId]);
		expect(v.strengths).toEqual([]);
	});
	test("fold step 2: an origin agent fail does not fail the claim a runner passed", () => {
		const exhibit = ev({ origin: "agent", outcome: "fail" });
		const run = ev();
		const v = foldClaim(claim(), [exhibit, run], ctx());
		expect(v.outcome).toBe("pass");
		expect(v.evidenceIds).toEqual([exhibit.evidenceId, run.evidenceId]);
		expect(v.reasons).toEqual([]);
	});
	test("fold step 3: ctx.waived and no runner record gives not_run/waived", () => {
		const v = foldClaim(claim(), [ev({ origin: "agent" })], ctx({ waived: true }));
		expect(v.outcome).toBe("not_run");
		expect(v.cause).toBe("waived");
	});
	test("fold step 3: the pipeline's cause is used when nothing ran, and a waiver wins over it", () => {
		expect(foldClaim(claim(), [], ctx({ notRunCause: "upstream_failed" })).cause).toBe("upstream_failed");
		expect(foldClaim(claim(), [], ctx({ notRunCause: "upstream_failed", waived: true })).cause).toBe("waived");
	});
});

describe("fold step 4: attempts of one verifier", () => {
	test("fold step 4a: all attempts pass is pass, attempts agree", () => {
		const v = foldClaim(claim(), [ev({ attempt: 1 }), ev({ attempt: 2 })], ctx());
		expect(v.outcome).toBe("pass");
		expect(v.attemptsAgree).toBe(true);
	});
	test("fold step 4b: all attempts fail is fail", () => {
		const v = foldClaim(claim(), [ev({ attempt: 1, outcome: "fail" }), ev({ attempt: 2, outcome: "fail" })], ctx());
		expect(v.outcome).toBe("fail");
		expect(v.cause).toBeUndefined();
		expect(v.attemptsAgree).toBe(true);
		expect(v.strengths).toEqual([]);
	});
	test("fold step 4c: fail then pass on checks_pass stays failed with attemptsAgree false", () => {
		const v = foldClaim(claim("checks_pass"), [ev({ attempt: 1, outcome: "fail" }), ev({ attempt: 2 })], ctx());
		expect(v.outcome).toBe("fail");
		expect(v.attemptsAgree).toBe(false);
	});
	test("fold step 4c: fail then pass retains the red-green counterexample", () => {
		const v = foldClaim(claim("fails_without_change", "t1"), [ev({ attempt: 1, outcome: "fail" }), ev({ attempt: 2, sensitivity: { kind: "red_green", detail: "t1" } })], ctx());
		expect(v.outcome).toBe("fail");
		expect(v.cause).toBeUndefined();
		expect(v.attemptsAgree).toBe(false);
		expect(v.strengths).toEqual([]);
	});
	test("fold step 4c: attempts are read in attempt order, not in the order given", () => {
		const second = ev({ attempt: 2 });
		const first = ev({ attempt: 1, outcome: "fail", startedAt: "2026-12-08T09:00:00.000Z" });
		const v = foldClaim(claim("no_regression"), [second, first], ctx());
		expect(v.outcome).toBe("fail");
		expect(v.attemptsAgree).toBe(false);
		expect(v.evidenceIds).toEqual([first.evidenceId, second.evidenceId]);
	});
	test("a timeout cannot erase a prior failure or a disagreement", () => {
    const fail = ev({ attempt: 1, outcome: "fail" });
    const timeout = ev({ attempt: 3, outcome: "inconclusive", cause: "timeout" });
    expect(foldClaim(claim(), [fail, timeout], ctx())).toMatchObject({ outcome: "fail", attemptsAgree: true });
    expect(foldClaim(claim(), [fail, ev({ attempt: 2 }), timeout], ctx())).toMatchObject({ outcome: "fail", attemptsAgree: false });
  });
  test("fold step 4d: an inconclusive with no later conclusive attempt is inconclusive with that cause", () => {
		const v = foldClaim(claim(), [ev({ attempt: 1 }), ev({ attempt: 2, outcome: "inconclusive", cause: "timeout" })], ctx());
		expect(v.outcome).toBe("inconclusive");
		expect(v.cause).toBe("timeout");
	});
	test("fold step 4d: an inconclusive attempt followed by a pass is pass, and the attempts agree", () => {
		const v = foldClaim(claim(), [ev({ attempt: 1, outcome: "inconclusive", cause: "environment" }), ev({ attempt: 2 })], ctx());
		expect(v.outcome).toBe("pass");
		expect(v.attemptsAgree).toBe(true);
	});
});

describe("fold step 5: across verifiers", () => {
	test("fold step 5: one verifier passes, another fails: fail", () => {
		const v = foldClaim(claim(), [ev(), ev({ verifier: { name: "regression", version: "1" }, outcome: "fail" })], ctx());
		expect(v.outcome).toBe("fail");
		expect(v.strengths).toEqual([]);
	});
	test("fold step 5: no fail, one inconclusive: inconclusive with the first cause", () => {
		const v = foldClaim(claim(), [
			ev(),
			ev({ verifier: { name: "b", version: "1" }, outcome: "inconclusive", cause: "vacuous" }),
			ev({ verifier: { name: "c", version: "1" }, outcome: "inconclusive", cause: "timeout" }),
		], ctx());
		expect(v.outcome).toBe("inconclusive");
		expect(v.cause).toBe("vacuous");
	});
	test("fold step 5: every verifier passes: pass", () => {
		const v = foldClaim(claim(), [ev(), ev({ verifier: { name: "regression", version: "1" } })], ctx());
		expect(v.outcome).toBe("pass");
	});
});

describe("fold step 6: strengths", () => {
	test("fold step 6: runner + red_green gives reproduced and discriminating", () => {
		const v = foldClaim(claim("fails_without_change", "t1"), [ev({ sensitivity: { kind: "red_green", detail: "t1 red on base" } })], ctx());
		expect(v.outcome).toBe("pass");
		expect(v.strengths).toEqual(["reproduced", "discriminating"]);
	});
	test("fold step 6: a runner pass that reached nothing countable is reproduced for checks_pass only", () => {
		expect(foldClaim(claim("checks_pass"), [ev({ reach: null })], ctx()).strengths).toEqual(["reproduced"]);
		expect(foldClaim(claim("fails_without_change", "t1"), [ev({ reach: null, sensitivity: { kind: "red_green", detail: "" } })], ctx()).strengths).toEqual(["discriminating"]);
		expect(foldClaim(claim("checks_pass"), [ev({ reach: { units: 0, witness: null } })], ctx()).strengths).toEqual([]);
	});
	test("fold step 6: strengths are the intersection over the passing verifiers", () => {
		const v = foldClaim(claim("fails_without_change", "t1"), [
			ev({ sensitivity: { kind: "red_green", detail: "" } }),
			ev({ verifier: { name: "regression", version: "1" } }),
		], ctx());
		expect(v.strengths).toEqual(["reproduced"]);
	});
	test("fold step 6 (I2): a judge who is an author is never independent, even with sameFamilyOk", () => {
		const rec = () => ev({ origin: "judge", verifier: { name: "judge", version: "1" }, reach: null, judge: judge("agt-author", "gpt") });
		expect(foldClaim(claim("accepted_by_judge", ""), [rec()], ctx()).strengths).toEqual([]);
		expect(foldClaim(claim("accepted_by_judge", ""), [rec()], ctx({ sameFamilyOk: true })).strengths).toEqual([]);
	});
	test("fold step 6 (I3): a judge of an author's family is not independent unless sameFamilyOk", () => {
		const rec = () => ev({ origin: "judge", verifier: { name: "judge", version: "1" }, reach: null, judge: judge("agt-judge", "claude") });
		const strict = foldClaim(claim("accepted_by_judge", ""), [rec()], ctx());
		expect(strict.outcome).toBe("pass");
		expect(strict.strengths).toEqual([]);
		expect(foldClaim(claim("accepted_by_judge", ""), [rec()], ctx({ sameFamilyOk: true })).strengths).toEqual(["independent"]);
	});
	test("fold step 6: a judge of another family who is not an author is independent", () => {
		const v = foldClaim(claim("accepted_by_judge", ""), [ev({ origin: "judge", verifier: { name: "judge", version: "1" }, reach: null, judge: judge("agt-judge", "gpt") })], ctx());
		expect(v.strengths).toEqual(["independent"]);
	});
	test("fold step 6: a failing independent judge gives no strength", () => {
		const v = foldClaim(claim("accepted_by_judge", ""), [ev({ origin: "judge", outcome: "fail", verifier: { name: "judge", version: "1" }, judge: judge("agt-judge", "gpt") })], ctx());
		expect(v.strengths).toEqual([]);
	});
	test("strengthsOf: one record's strengths, in the order reproduced, discriminating, independent", () => {
		const c = ctx();
		expect(strengthsOf(ev(), c, "checks_pass")).toEqual(["reproduced"]);
		expect(strengthsOf(ev({ origin: "service", sensitivity: { kind: "seeded", detail: "" } }), c, "checks_pass")).toEqual(["reproduced", "discriminating"]);
		expect(strengthsOf(ev({ origin: "agent", sensitivity: { kind: "red_green", detail: "" } }), c, "checks_pass")).toEqual([]);
		expect(strengthsOf(ev({ reach: null }), c)).toEqual([]);
		expect(strengthsOf(ev({ origin: "judge", judge: judge("agt-judge", "gpt") }), c, "accepted_by_judge")).toEqual(["independent"]);
	});
});

describe("fold step 7: reasons", () => {
	test("fold step 7: reasons are the summaries of the non-pass records, newest first", () => {
		const a = ev({ outcome: "fail", summary: "first failure" });
		const b = ev({ verifier: { name: "b", version: "1" }, outcome: "inconclusive", cause: "timeout", summary: "timed out" });
		const v = foldClaim(claim(), [a, ev({ verifier: { name: "c", version: "1" }, summary: "fine" }), b], ctx());
		expect(v.reasons).toEqual(["timed out", "first failure"]);
	});
	test("fold step 7: at most 5 lines, each at most 200 characters", () => {
		const records = Array.from({ length: 7 }, (_, i) => ev({ attempt: i + 1, outcome: "fail", summary: `${i} ${"x".repeat(238)}` }));
		const v = foldClaim(claim(), records, ctx());
		expect(v.reasons).toHaveLength(5);
		expect(v.reasons[0]!.startsWith("6 ")).toBe(true);
		for (const line of v.reasons) expect(line.length).toBeLessThanOrEqual(200);
		expect(ClaimVerdictSchema.safeParse(v).success).toBe(true);
	});
});

describe("the fold is pure", () => {
	test("the same inputs give the same verdict, the inputs are not changed, and every verdict fits the contract", () => {
		const records = [ev({ attempt: 2 }), ev({ attempt: 1, outcome: "fail" }), ev({ origin: "agent" })];
		const before = JSON.stringify(records);
		const one = foldClaim(claim(), records, ctx());
		const two = foldClaim(claim(), records, ctx());
		expect(two).toEqual(one);
		expect(JSON.stringify(records)).toBe(before);
		for (const v of [one, foldClaim(claim(), [], ctx()), foldClaim(claim(), [ev({ outcome: "inconclusive", cause: "vacuous" })], ctx())]) {
			expect(ClaimVerdictSchema.safeParse(v).success).toBe(true);
		}
	});
});

describe("globs", () => {
	test("the policy's example patterns match what they name", () => {
		expect(matchGlob("tests/**", "tests/verification/fold.test.ts")).toBe(true);
		expect(matchGlob("**/*.test.ts", "a.test.ts")).toBe(true);
		expect(matchGlob("**/*.test.ts", "src/x/a.test.ts")).toBe(true);
		expect(matchGlob("apps/menubar/**", "apps/menubar/x.swift")).toBe(true);
		expect(matchGlob("**/__snapshots__/**", "tests/__snapshots__/a.snap")).toBe(true);
		expect(matchGlob(".github/**", ".github/workflows/ci.yml")).toBe(true);
		expect(matchGlob("LICENSE", "LICENSE")).toBe(true);
		expect(matchGlob("src/**", "./src/a.ts")).toBe(true);
	});
	test("a star stays inside one segment, and other paths do not match", () => {
		expect(matchGlob("changes/*.md", "changes/a/b.md")).toBe(false);
		expect(matchGlob("changes/*.md", "changes/a.md")).toBe(true);
		expect(matchGlob("src/**", "docs/src/a.ts")).toBe(false);
		expect(matchGlob("apps/menubar/**", "apps/canvas/x.ts")).toBe(false);
	});
	test("matchAny: any pattern is enough; no pattern matches nothing", () => {
		expect(matchAny(["docs/**", "src/**"], "src/a.ts")).toBe(true);
		expect(matchAny(["docs/**"], "src/a.ts")).toBe(false);
		expect(matchAny([], "src/a.ts")).toBe(false);
	});
});
