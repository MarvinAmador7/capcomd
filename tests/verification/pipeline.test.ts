// WP-10 (docs/specs/verification-layer/work-packages/wave-1.md): the pipeline, with fake verifiers and a fake integrate
// step. The five rows of the package, then what the landed code adds to them: a conflict, the fallback record, the
// legacy judges, and the worktree released on every path. One temporary store per test.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { testkit } from "../../packages/plugin/src/testkit";
import type { ClaimKind, Evidence } from "../../packages/plugin/src/shapes";
import type { Verifier, VerifierDescriptor } from "../../packages/plugin/src/verifier";
import type { Integration } from "../../src/merge/types";
import { claimIdOf, runPipeline, verificationOutcome, worktreeWorkspace, type PipelineContext, type PipelineResult } from "../../src/verification/pipeline";
import { DEFAULT_POLICY, Policy } from "../../src/verification/policy-types";
import { openStore, type EvidenceStore } from "../../src/verification/store";
import { judgeClaims, legacyJudge, type LegacyJudges } from "../../src/verification/verifiers/legacy-judge";

const TREE = "1".repeat(40), TASK = "2".repeat(40), TARGET = "3".repeat(40), MERGED = "4".repeat(40);
const OK: Integration = { ok: true, sha: MERGED, tree: TREE, targetSha: TARGET, taskSha: TASK, worktree: "/nowhere/checks-1", how: "squash" };
/** Every claim kind the rows use is required, except the scope's. */
const POLICY = Policy.parse({ version: 1, mode: "shadow", rules: [{ id: "always", when: {},
	require: [{ claim: "merges_cleanly" }, { claim: "checks_pass" }, { claim: "fails_without_change" }, { claim: "accepted_by_judge" }],
	advise: [{ claim: "scope_respected" }] }] });

let tmp: string;
let n = 0;
let store: EvidenceStore;
let ran: string[];
let released: string[];
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "capcomd-pipeline-")); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });
// A fresh store and fresh counters per test, so the file can run in any order.
beforeEach(() => { store = openStore(join(tmp, `case-${++n}`)); ran = []; released = []; });

type Set = Parameters<typeof testkit.fakeVerifier>[0]["outcomes"];
/** A fake verifier of one stage that says when it ran. */
function fake(name: string, stage: VerifierDescriptor["stage"], outcomes: Set, o: { throws?: unknown; kind?: VerifierDescriptor["kind"]; hermetic?: boolean } = {}): Verifier {
	const v = testkit.fakeVerifier({ name, outcomes, descriptor: { stage, kind: o.kind ?? (stage === 1 ? "command" : stage === 2 ? "contrast" : stage === 4 ? "judge" : "static"), hermetic: o.hermetic ?? true }, ...("throws" in o ? { throws: o.throws } : {}) });
	return { ...v, run: (c) => { ran.push(name); return v.run(c); } };
}
const cmd = (outcome: "pass" | "fail") => fake("cmd", 1, { checks_pass: outcome });
const contrast = () => fake("contrast", 2, { fails_without_change: "pass" });
const judge = () => fake("judge", 4, { accepted_by_judge: "pass" });

function pipeline(vfyId: string, verifiers: Verifier[], o: Partial<PipelineContext> = {}): Promise<PipelineResult> {
	return runPipeline({ runId: "run-p", vfyId, store, policy: POLICY, checks: ["unit"], verifiers, integrate: async () => OK, release: async (w) => { released.push(w); }, sleep: async () => {}, ...o });
}
const of = (r: PipelineResult, kind: ClaimKind, key?: string) => {
	const v = r.verdicts.filter((x) => x.kind === kind && (key === undefined || x.key === key));
	if (v.length !== 1) throw new Error(`${v.length} verdicts for ${kind} ${key ?? ""}: ${JSON.stringify(r.verdicts)}`);
	return v[0]!;
};

describe("the five rows", () => {
	test("row 1: a required stage-1 fail: stages 2 and 4 are not run, and their claims are not_run/upstream_failed", async () => {
		const r = await pipeline("vfy-row1", [cmd("fail"), contrast(), judge()]);
		expect(ran).toEqual(["cmd"]);
		expect(of(r, "checks_pass")).toMatchObject({ outcome: "fail", required: true, key: "unit" });
		expect(of(r, "fails_without_change")).toMatchObject({ outcome: "not_run", cause: "upstream_failed", required: true });
		expect(of(r, "accepted_by_judge")).toMatchObject({ outcome: "not_run", cause: "upstream_failed", required: true });
		// Listed, never dropped: every claim the policy names has a verdict, the advised one too.
		expect(r.verdicts.map((v) => v.kind).sort()).toEqual(["accepted_by_judge", "checks_pass", "fails_without_change", "merges_cleanly", "scope_respected"]);
		expect(r.claims.map((c) => c.claimId).sort()).toEqual(r.verdicts.map((v) => v.claimId).sort());
		expect(r.decision).toMatchObject({ verdict: "deny" });
		expect(verificationOutcome(false, r.verdicts)).toBe("failed");
	});

	test("row 2: an advisory stage-0 fail does not stop stage 1", async () => {
		const r = await pipeline("vfy-row2", [fake("scope", 0, { scope_respected: "fail" }), cmd("pass"), contrast(), judge()]);
		expect(ran).toEqual(["scope", "cmd", "contrast", "judge"]);
		expect(of(r, "scope_respected")).toMatchObject({ outcome: "fail", required: false });
		expect(of(r, "checks_pass")).toMatchObject({ outcome: "pass", required: true });
		expect(r.decision).toMatchObject({ verdict: "allow", reasons: [] });
		expect(verificationOutcome(true, r.verdicts)).toBe("passed");
	});

	test("row 3: a verifier that throws is inconclusive/verifier_error, and the worktree is released", async () => {
		const r = await pipeline("vfy-row3", [fake("cmd", 1, { checks_pass: "pass" }, { throws: new Error("boom") }), contrast(), judge()]);
		expect(of(r, "checks_pass")).toMatchObject({ outcome: "inconclusive", cause: "verifier_error" });
		expect(ran).toEqual(["cmd"]);
		expect(of(r, "fails_without_change")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
		expect(r.decision).toMatchObject({ verdict: "hold" });
		expect(released).toEqual([OK.worktree]);
		// It could not tell: a verification that is `failed` for old clients is `inconclusive` here.
		expect(verificationOutcome(false, r.verdicts)).toBe("inconclusive");
	});

	test("row 4: a resumed verification with a recorded stage-1 record does not run stage 1 again", async () => {
		const first = await pipeline("vfy-row4", [cmd("pass")]);
		expect(ran).toEqual(["cmd"]);
		const recorded = of(first, "checks_pass").evidenceIds;
		expect(recorded).toHaveLength(1);
		const count = store.listRecords("run-p", { vfyId: "vfy-row4" }).length;
		// The same verification id again (a resume): what is recorded is reused, only what is missing runs.
		const second = await pipeline("vfy-row4", [cmd("pass"), contrast(), judge()]);
		expect(ran).toEqual(["cmd", "contrast", "judge"]);
		expect(of(second, "checks_pass")).toMatchObject({ outcome: "pass", evidenceIds: recorded });
		expect(of(second, "fails_without_change")).toMatchObject({ outcome: "pass" });
		// The integrate step's record is not written twice either.
		expect(of(second, "merges_cleanly").evidenceIds).toEqual(of(first, "merges_cleanly").evidenceIds);
		expect(store.listRecords("run-p", { vfyId: "vfy-row4" }).length).toBe(count + 2);
		expect(released).toEqual([OK.worktree, OK.worktree]);
	});

	test("row 5: the decision's mode is shadow, under the default policy too", async () => {
		const r = await pipeline("vfy-row5", [cmd("pass")]);
		expect(r.decision).toMatchObject({ mode: "shadow", policy: "default" });
		const d = await pipeline("vfy-row5d", [cmd("pass")], { policy: DEFAULT_POLICY, policyId: "default" });
		expect(d.decision).toMatchObject({ mode: "shadow", policy: "default", verdict: "allow" });
		// The default policy asks for `reproduced`: the fake command verifier is the runner's, on a kind whose reach may be unknown.
		expect(of(d, "checks_pass").strengths).toContain("reproduced");
		expect((await pipeline("vfy-row5b", [cmd("pass")], { policyId: "a".repeat(40) })).decision?.policy).toBe("a".repeat(40));
	});
});

describe("the integrate step", () => {
	test("its result is the merge-up record for merges_cleanly, for the tree it made", async () => {
		const seen: Evidence[] = [];
		const r = await pipeline("vfy-int", [cmd("pass")], { treeOf: async (sha) => (sha === TARGET ? "5".repeat(40) : null), onEvidence: (e) => { seen.push(e); } });
		expect(r.subject).toEqual({ tree: TREE, commit: TASK, baseTree: "5".repeat(40), targetSha: TARGET });
		const merge = of(r, "merges_cleanly");
		expect(merge).toMatchObject({ outcome: "pass", required: true });
		const record = store.getRecord("run-p", merge.evidenceIds[0]!)!;
		expect(record).toMatchObject({ verifier: { name: "merge-up" }, origin: "runner", outcome: "pass", vfyId: "vfy-int", subject: { tree: TREE }, environment: { envId: "unprobed" } });
		expect(merge.claimId).toBe(claimIdOf("run-p", TREE, "merges_cleanly", ""));
		expect(merge.claimId).toMatch(/^clm-[0-9a-f]{16}$/);
		// Every record written is announced once, and counted.
		expect(seen.map((e) => e.evidenceId).sort()).toEqual(store.listRecords("run-p", { vfyId: "vfy-int" }).map((e) => e.evidenceId).sort());
		expect(r.evidence.count).toBe(2);
		expect(r.evidence.bytes).toBeGreaterThan(0);
	});

	test("a conflict is inconclusive/conflict: nothing runs, the rest is upstream_failed, and the outcome is inconclusive", async () => {
		const conflict: Integration = { ok: false, conflictFiles: ["shared.txt"], targetSha: TARGET, taskSha: TASK, outcome: { status: "conflict", files: ["shared.txt"], targetSha: TARGET, taskSha: TASK } };
		// Even when the caller would start a stage the rule does not: there is no tree to test.
		const r = await pipeline("vfy-conflict", [cmd("pass"), contrast()], { integrate: async () => conflict, startAnyway: () => true });
		expect(ran).toEqual([]);
		expect(of(r, "merges_cleanly")).toMatchObject({ outcome: "inconclusive", cause: "conflict" });
		expect(of(r, "merges_cleanly").reasons[0]).toContain("shared.txt");
		expect(of(r, "checks_pass")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
		expect(r.decision).toMatchObject({ verdict: "hold" });
		expect(verificationOutcome(false, r.verdicts)).toBe("inconclusive");
		expect(released).toEqual([]); // a conflict keeps no worktree
	});

	test("nothing to verify (no repository, already on the target): no subject, no claims, no decision", async () => {
		const none: Integration = { ok: false, outcome: { status: "verified", sha: "", output: "(no repository configured)" } };
		const r = await pipeline("vfy-none", [cmd("pass")], { integrate: async () => none });
		expect(r).toMatchObject({ subject: null, claims: [], verdicts: [], decision: null, evidence: { count: 0, bytes: 0 }, ran: [] });
		expect(ran).toEqual([]);
		expect(verificationOutcome(true, r.verdicts)).toBe("passed");
		expect(verificationOutcome(false, r.verdicts)).toBe("failed");
	});
});

describe("with no verifier for the checks", () => {
	test("the fallback wraps the checks' result as one record of the command verifier", async () => {
		const r = await pipeline("vfy-fallback", [], { fallback: async (claim) => ({
			claimIds: [claim.claimId], recipe: null, outcome: "pass", reach: null, sensitivity: { kind: "none", detail: "" }, fidelity: null, attempt: 1, attemptsAgree: null,
			summary: "unit: passed", excerpt: null, artifacts: [], durationMs: 5, queuedMs: 0, cost: null, fingerprint: null }) });
		const checks = of(r, "checks_pass");
		expect(checks).toMatchObject({ outcome: "pass", key: "unit" });
		expect(store.getRecord("run-p", checks.evidenceIds[0]!)).toMatchObject({ verifier: { name: "command" }, origin: "runner" });
	});

	test("without one either, the claim is listed as not_run/not_applicable", async () => {
		const r = await pipeline("vfy-nothing", []);
		expect(of(r, "checks_pass")).toMatchObject({ outcome: "not_run", cause: "not_applicable" });
		expect(r.decision).toMatchObject({ verdict: "hold" });
	});
});

describe("the workspace over the integrated worktree", () => {
	test("exec runs the recipe's command there and stores its output; another tree or an overlay is refused", async () => {
		if (!OK.ok) throw new Error("unreachable");
		const subject = { tree: TREE, commit: TASK, baseTree: null, targetSha: TARGET };
		const asked: string[] = [];
		const ws = worktreeWorkspace(OK, subject, store, async (command) => { asked.push(command); return { code: null, stage: "setup" as const, timedOut: false, output: "tail", whole: "the whole output\n" }; });
		const recipe = { command: "bun test x", cwd: ".", tree: TREE, envKeys: [], timeoutMs: 0 };
		const r = await ws.exec(recipe);
		expect(asked).toEqual(["bun test x"]);
		expect(r).toMatchObject({ code: -1, stage: "setup", timedOut: false, output: { name: "output.txt", kept: "full" } });
		expect(Buffer.from(store.readBlob(r.output.digest)!).toString()).toBe("the whole output\n");
		expect((await ws.checkout(TREE)).path).toBe(OK.worktree);
		await expect(ws.checkout("9".repeat(40))).rejects.toThrow("own tree only");
		await expect(ws.exec({ ...recipe, overlay: { fromTree: "9".repeat(40), paths: ["a"] } })).rejects.toThrow("own tree only");
		await expect(ws.exec({ ...recipe, cwd: "sub" })).rejects.toThrow("checkout's root");
	});
});

describe("retries", () => {
	test("an inconclusive/environment of a non-hermetic verifier is tried again, each attempt recorded with its number", async () => {
		const policy = Policy.parse({ ...POLICY, inconclusive: { retry: 1, then: "hold" } });
		const r = await pipeline("vfy-retry", [fake("cmd", 1, { checks_pass: { outcome: "inconclusive", cause: "environment" } }, { hermetic: false })], { policy });
		expect(ran).toEqual(["cmd", "cmd"]);
		const records = of(r, "checks_pass").evidenceIds.map((id) => store.getRecord("run-p", id)!);
		expect(records.map((e) => e.attempt)).toEqual([1, 2]);
		// A hermetic one is not: the same tree gives the same answer.
		ran = [];
		await pipeline("vfy-retry-h", [fake("cmd", 1, { checks_pass: { outcome: "inconclusive", cause: "environment" } })], { policy });
		expect(ran).toEqual(["cmd"]);
	});
});

describe("legacy-judge", () => {
	const judges = (o: Partial<LegacyJudges> = {}): LegacyJudges => ({ plugins: ["alpha", "gate-reviewer"], deniedBy: null, reasons: [], review: null, ...o });
	const extra = (reviewer: string | null) => (s: { tree: string }) => judgeClaims({ runId: "run-p", tree: s.tree, plugins: ["alpha", "gate-reviewer"], reviewer });
	const run = (vfyId: string, answer: LegacyJudges | null, reviewer: string | null = null, checks: "pass" | "fail" = "pass") => {
		let asked = 0;
		return pipeline(vfyId, [cmd(checks), legacyJudge({ judge: async () => { asked++; return answer; } })], { policy: DEFAULT_POLICY, reviewerConfigured: !!reviewer, claims: extra(reviewer) }).then((r) => ({ r, asked: () => asked }));
	};

	test("it is a stage-4 service verifier, and its claims go to it alone", async () => {
		expect(legacyJudge({ judge: async () => null }).describe()).toMatchObject({ name: "legacy-judge", kind: "service", stage: 4 });
		const { r, asked } = await run("vfy-lj-allow", judges());
		expect(asked()).toBe(1);
		// The command verifier ran the one check, not one per judge.
		expect(store.listRecords("run-p", { vfyId: "vfy-lj-allow" }).filter((e) => e.verifier.name === "cmd")).toHaveLength(1);
		expect(of(r, "checks_pass", "judge:alpha")).toMatchObject({ outcome: "pass", required: true });
		expect(of(r, "checks_pass", "judge:gate-reviewer")).toMatchObject({ outcome: "pass" });
		expect(store.getRecord("run-p", of(r, "checks_pass", "judge:alpha").evidenceIds[0]!)).toMatchObject({ verifier: { name: "legacy-judge" }, origin: "service" });
		expect(r.decision).toMatchObject({ verdict: "allow", mode: "shadow" });
	});

	test("a deny is a fail with its reasons; a judge after it was not asked", async () => {
		const { r } = await run("vfy-lj-deny", judges({ deniedBy: "alpha", reasons: ["no tests for the new flag"] }));
		expect(of(r, "checks_pass", "judge:alpha")).toMatchObject({ outcome: "fail" });
		expect(of(r, "checks_pass", "judge:alpha").reasons[0]).toContain("no tests for the new flag");
		expect(of(r, "checks_pass", "judge:gate-reviewer")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
		expect(r.decision).toMatchObject({ verdict: "deny" });
		expect(verificationOutcome(false, r.verdicts)).toBe("failed");
	});

	test("judges that could not be asked are inconclusive/verifier_error", async () => {
		const { r } = await run("vfy-lj-error", judges({ deniedBy: "capcomd", reasons: ["the judges could not be asked: engine gone"] }));
		expect(of(r, "checks_pass", "judge:alpha")).toMatchObject({ outcome: "inconclusive", cause: "verifier_error" });
		expect(verificationOutcome(false, r.verdicts)).toBe("inconclusive");
	});

	test("the reviewer's review is accepted_by_judge: pass, fail with its reasons, or no verdict", async () => {
		const review = { profile: "reviewer", agentId: "agt-r1", passed: true, reasons: [] as string[] };
		const pass = (await run("vfy-lj-r1", judges({ review }), "reviewer")).r;
		expect(of(pass, "accepted_by_judge")).toMatchObject({ outcome: "pass", required: true });
		expect(pass.decision).toMatchObject({ verdict: "allow" });
		const fail = (await run("vfy-lj-r2", judges({ deniedBy: "gate-reviewer", reasons: ["misses the empty case"], review: { ...review, passed: false, reasons: ["misses the empty case"] } }), "reviewer")).r;
		expect(of(fail, "accepted_by_judge")).toMatchObject({ outcome: "fail" });
		expect(of(fail, "accepted_by_judge").reasons[0]).toContain("misses the empty case");
		const none = (await run("vfy-lj-r3", judges({ deniedBy: "gate-reviewer", reasons: ["no verdict"], review: { ...review, passed: false, error: "the reviewer ended without a verdict" } }), "reviewer")).r;
		expect(of(none, "accepted_by_judge")).toMatchObject({ outcome: "inconclusive", cause: "verifier_error" });
	});

	test("checks that failed: the judges are not asked (no reviewer is spawned), their claims are upstream_failed", async () => {
		const { r, asked } = await run("vfy-lj-skip", judges(), "reviewer", "fail");
		expect(asked()).toBe(0);
		expect(of(r, "accepted_by_judge")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
		expect(of(r, "checks_pass", "judge:alpha")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
	});

	test("shadow: a stage the rule would not start is started when the caller says so, and today's flow still says no", async () => {
		let asked = 0;
		const r = await pipeline("vfy-lj-shadow", [cmd("fail"), legacyJudge({ judge: async () => { asked++; return null; } })], { policy: DEFAULT_POLICY, claims: extra(null), startAnyway: (stage) => stage === 4 });
		expect(asked).toBe(1);
		expect(ran).toEqual(["cmd"]);
		expect(of(r, "checks_pass", "judge:alpha")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
	});
});
