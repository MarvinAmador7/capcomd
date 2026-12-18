// WP-01 (docs/specs/verification-layer/work-packages/wave-0.md): the verification layer's shared shapes exist in the
// contract, are validated, and nothing uses them yet. Field names are the spec's (model.md §4, verifier-interface.md §3, §6).
import { describe, expect, test } from "bun:test";
import { ClaimVerdict, Evidence, EventData, Verification } from "../../src/api/contract";

const subject = { tree: "a".repeat(40), commit: "b".repeat(40), baseTree: "c".repeat(40), targetSha: "d".repeat(40) };
const evidence = () => ({
	evidenceId: "evd-0123456789abcdef",
	runId: "run-1", vfyId: "vfy-k1",
	claimIds: ["clm-0123456789abcdef"],
	verifier: { name: "command", version: "1" },
	origin: "runner",
	subject,
	environment: { envId: "env-1", place: "host", checkout: "worktree" },
	recipe: { command: "bun test tests/x.test.ts", cwd: ".", tree: subject.tree, envKeys: ["PATH"], timeoutMs: 60_000 },
	outcome: "pass",
	reach: { units: 3, witness: "3 pass" },
	sensitivity: { kind: "none", detail: "" },
	fidelity: null,
	attempt: 1, attemptsAgree: null,
	summary: "bun test tests/x.test.ts: 3 pass, 0 fail",
	excerpt: "3 pass\n0 fail",
	artifacts: [{ name: "output.txt", digest: `sha256:${"e".repeat(64)}`, bytes: 120, mediaType: "text/plain", kept: "full" }],
	startedAt: "2026-12-08T10:00:00.000Z", durationMs: 1200,
	queuedMs: 0,
	cost: null,
	fingerprint: null,
	seal: "f".repeat(64),
});

describe("Evidence", () => {
	test("a valid record parses, with every field kept", () => {
		const r = Evidence.safeParse(evidence());
		expect(r.success).toBe(true);
		expect(r.data).toEqual(evidence() as any);
	});
	test("a judge's record: recipe null, judge and examined set, an overlay on a recipe", () => {
		expect(Evidence.safeParse({ ...evidence(), origin: "judge", recipe: null, cost: { usd: 0, notionalUsd: 1.5 }, judge: { agentId: "agt-1", profile: "reviewer", family: "gpt" }, examined: ["evd-0123456789abcdef", "src/a.ts"] }).success).toBe(true);
		expect(Evidence.safeParse({ ...evidence(), recipe: { ...evidence().recipe, overlay: { fromTree: subject.tree, paths: ["tests/x.test.ts"] } } }).success).toBe(true);
	});
	test("inconclusive or not_run without a cause is rejected; with one it parses", () => {
		expect(Evidence.safeParse({ ...evidence(), outcome: "inconclusive" }).success).toBe(false);
		expect(Evidence.safeParse({ ...evidence(), outcome: "not_run" }).success).toBe(false);
		expect(Evidence.safeParse({ ...evidence(), outcome: "inconclusive", cause: "environment" }).success).toBe(true);
		expect(Evidence.safeParse({ ...evidence(), outcome: "not_run", cause: "waived" }).success).toBe(true);
		expect(Evidence.safeParse({ ...evidence(), outcome: "inconclusive", cause: "because" }).success).toBe(false);
	});
	test("an unknown outcome, origin or checkout is rejected", () => {
		expect(Evidence.safeParse({ ...evidence(), outcome: "flaky" }).success).toBe(false);
		expect(Evidence.safeParse({ ...evidence(), origin: "author" }).success).toBe(false);
		expect(Evidence.safeParse({ ...evidence(), environment: { ...evidence().environment, checkout: "copy" } }).success).toBe(false);
	});
	test("a record over 4 KB, not counting the excerpt, is rejected", () => {
		// 30 artifacts of about 150 bytes each: every field within its own limit, the record over 4 KB.
		const artifacts = Array.from({ length: 30 }, (_, i) => ({ ...evidence().artifacts[0]!, name: `output-${i}.txt` }));
		const big = { ...evidence(), excerpt: null, artifacts };
		expect(Buffer.byteLength(JSON.stringify(big))).toBeGreaterThan(4096);
		expect(Evidence.safeParse(big).success).toBe(false);
		// The excerpt doesn't count: a small record with a 6 KB excerpt is over 4 KB in all and still parses.
		const withExcerpt = { ...evidence(), excerpt: Array.from({ length: 40 }, () => "x".repeat(150)).join("\n") };
		expect(Buffer.byteLength(JSON.stringify(withExcerpt))).toBeGreaterThan(4096);
		expect(Evidence.safeParse(withExcerpt).success).toBe(true);
	});
	test("an excerpt over 8 KB is rejected (UTF-8 bytes, not characters)", () => {
		expect(Evidence.safeParse({ ...evidence(), excerpt: "x".repeat(8192) }).success).toBe(true);
		expect(Evidence.safeParse({ ...evidence(), excerpt: "x".repeat(8193) }).success).toBe(false);
		expect(Evidence.safeParse({ ...evidence(), excerpt: "é".repeat(4097) }).success).toBe(false);
	});
});

describe("ClaimVerdict", () => {
	const verdict = { claimId: "clm-0123456789abcdef", outcome: "pass", strengths: ["reproduced", "discriminating"], attemptsAgree: true, evidenceIds: ["evd-0123456789abcdef"], reasons: [] };
	test("a valid verdict parses", () => {
		expect(ClaimVerdict.safeParse(verdict).success).toBe(true);
		expect(ClaimVerdict.safeParse({ ...verdict, outcome: "not_run", cause: "upstream_failed", strengths: [] }).success).toBe(true);
	});
	test("an unknown strength, or inconclusive with no cause, is rejected", () => {
		expect(ClaimVerdict.safeParse({ ...verdict, strengths: ["trusted"] }).success).toBe(false);
		expect(ClaimVerdict.safeParse({ ...verdict, outcome: "inconclusive" }).success).toBe(false);
	});
});

describe("Claim", () => {
	test("an unknown ClaimKind is rejected; every kind of model.md §4 parses", async () => {
		const { Claim, ClaimKind } = await import("../../src/api/contract");
		const claim = { claimId: "clm-0123456789abcdef", kind: "checks_pass", key: "test", statement: "the check `test` exits 0", origin: "policy", madeBy: null, params: { check: "test" } };
		expect(Claim.safeParse(claim).success).toBe(true);
		expect(Claim.safeParse({ ...claim, kind: "looks_fine" }).success).toBe(false);
		expect(Claim.safeParse({ ...claim, statement: "x".repeat(201) }).success).toBe(false);
		expect(ClaimKind.options).toEqual(["checks_pass", "fails_without_change", "no_regression", "tests_not_weakened", "scope_respected", "behavior_observed",
			"accepted_by_judge", "accepted_by_person", "premise_holds", "merges_cleanly", "findings_addressed"]);
	});
});

describe("Verification", () => {
	const old = { vfyId: "vfy-k1", runId: "run-1", ref: "agt-1", target: "main", check: "bun test", state: "passed", tested: { sha: "a".repeat(40), targetSha: "b".repeat(40) }, passed: true, reasons: [] };
	test("the old shape, with none of the new fields, is still valid", () => {
		const r = Verification.safeParse(old);
		expect(r.success).toBe(true);
		expect(r.data).toEqual(old as any);
		expect(Verification.safeParse({ ...old, state: "running", tested: null, passed: null, check: null }).success).toBe(true);
	});
	test("the four new fields are optional and checked when present", () => {
		const full = { ...old, state: "failed", passed: false, outcome: "inconclusive",
			claims: [{ claimId: "clm-0123456789abcdef", outcome: "inconclusive", cause: "environment", strengths: [], attemptsAgree: true, evidenceIds: [], reasons: ["bun isn't on the PATH"] }],
			decision: { verdict: "hold", policy: "default", mode: "shadow", reasons: ["checks_pass: inconclusive/environment"], waivers: [] },
			evidence: { count: 1, bytes: 512 } };
		expect(Verification.safeParse(full).success).toBe(true);
		expect(Verification.safeParse({ ...old, outcome: "maybe" }).success).toBe(false);
		expect(Verification.safeParse({ ...old, decision: { ...full.decision, verdict: "approve" } }).success).toBe(false);
		// `state` keeps its three values for old clients.
		expect(Verification.safeParse({ ...old, state: "inconclusive" }).success).toBe(false);
	});
});

describe("events", () => {
	test("the three event types are in the contract's event list", () => {
		for (const t of ["evidence.recorded", "verification.claim_judged", "verification.decided"]) expect(Object.keys(EventData)).toContain(t);
	});
	test("their payloads are the spec's (verifier-interface.md §6); evidence.recorded carries no excerpt", () => {
		const data = EventData as Record<string, any>;
		expect(data["evidence.recorded"].safeParse({ evidenceId: "evd-0123456789abcdef", vfyId: "vfy-k1", claimIds: ["clm-0123456789abcdef"], verifier: { name: "command", version: "1" }, origin: "runner", outcome: "inconclusive", cause: "timeout", summary: "timed out after 600 s", bytes: 2048 }).success).toBe(true);
		expect(Object.keys(data["evidence.recorded"].shape)).not.toContain("excerpt");
		expect(data["verification.claim_judged"].safeParse({ vfyId: "vfy-k1", claimId: "clm-0123456789abcdef", kind: "checks_pass", key: "test", outcome: "pass", strengths: ["reproduced"], required: true }).success).toBe(true);
		expect(data["verification.claim_judged"].safeParse({ vfyId: "vfy-k1", claimId: "clm-0123456789abcdef", kind: "looks_fine", key: "test", outcome: "pass", strengths: [], required: true }).success).toBe(false);
		expect(data["verification.decided"].safeParse({ vfyId: "vfy-k1", verdict: "allow", policy: "default", mode: "shadow", reasons: [] }).success).toBe(true);
		expect(data["verification.decided"].safeParse({ vfyId: "vfy-k1", verdict: "pass", policy: "default", mode: "shadow", reasons: [] }).success).toBe(false);
	});
});
