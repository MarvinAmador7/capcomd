// The re-run of a check whose failing tests all ran out of time (src/verification/rerun.ts): the command each file is
// run again with (the check's own runner and flags, its path filters replaced by the file), what is never re-run, the
// second attempt's verdict, and the `command` verifier's two records, in the order the fold reads them.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Claim } from "../../packages/plugin/src/shapes";
import type { VerifierContext } from "../../packages/plugin/src/verifier";
import { foldClaim } from "../../src/verification/fold";
import { failureReport, type FailureReport } from "../../src/verification/reach";
import { runVerifierSafely } from "../../src/verification/registry";
import { rerunCommand, rerunPlan, rerunVerdict, type FileRun, type Rerun } from "../../src/verification/rerun";
import { openStore, type EvidenceStore } from "../../src/verification/store";
import { evidenceWriter } from "../../src/verification/writer";
import { commandVerifier, type CheckRun } from "../../src/verification/verifiers/command";

/** capcomd's own scripts, as package.json has them. */
const SCRIPTS = {
	setup: "bun install --frozen-lockfile --silent && (cd apps/canvas && bun install --frozen-lockfile --silent)",
	typecheck: "bun scripts/check-deps.ts && bun check --build tsconfig.check.json",
	"test:fast": "bun test --isolate --parallel=${CAPCOMD_TEST_JOBS:-8} --timeout=20000 packages/plugin tests/unit tests/verification",
	lint: "bun scripts/lint.ts",
};
const HEADER = "bun test v1.4.3 (c6da4a4d3) 8x PARALLEL\n";
const timedOut = (name: string, ms = 20000) => `(fail) ${name} [${ms}.41ms]\n  ^ this test timed out after ${ms}ms.\n`;
const summary = (pass: number, fail: number) => `\n ${pass} pass\n ${fail} fail\n 9 expect() calls\nRan ${pass + fail} tests across 3 files. [30.00s]\n`;
const FIRST = `${HEADER}\ntests/unit/a.test.ts:\n${timedOut("a > slow")}${timedOut("a > slower", 60000)}\ntests/verification/b.test.ts:\n${timedOut("b > slow")}${summary(40, 3)}error: script "test:fast" exited with code 1\n`;
const report = () => failureReport(FIRST)!;
const passAlone = (n: number) => `bun test v1.4.3 (c6da4a4d3)\n${summary(n, 0)}`;

describe("the command a file is re-run with", () => {
	test("capcomd's own check: the bun test step with every flag it had, the file for its paths; on this Mac, nothing before it", () => {
		const c = rerunCommand("bun run setup && bun run typecheck && bun run test:fast", SCRIPTS, "tests/unit/a.test.ts", false);
		expect(c).toEqual({ command: "bun test --isolate --parallel=${CAPCOMD_TEST_JOBS:-8} --timeout=20000 ./tests/unit/a.test.ts", filters: ["packages/plugin", "tests/unit", "tests/verification"] });
	});

	test("in a place that keeps nothing (a VM): the steps before the tests again, as the check ran them", () => {
		const c = rerunCommand("bun run typecheck && bun run test:fast && bun run lint", SCRIPTS, "tests/unit/a.test.ts", true);
		// The step after the tests never ran in the first attempt (&&): it is not run now either.
		expect(c).toMatchObject({ command: "bun scripts/check-deps.ts && bun check --build tsconfig.check.json && bun test --isolate --parallel=${CAPCOMD_TEST_JOBS:-8} --timeout=20000 ./tests/unit/a.test.ts" });
	});

	test("a script it cannot split (a subshell) is one step, run as it was; one that runs bun test itself is refused", () => {
		const c = rerunCommand("bun run setup && bun run typecheck && bun run test:fast", SCRIPTS, "tests/unit/a.test.ts", true);
		expect(c).toMatchObject({ command: "bun run setup && bun scripts/check-deps.ts && bun check --build tsconfig.check.json && bun test --isolate --parallel=${CAPCOMD_TEST_JOBS:-8} --timeout=20000 ./tests/unit/a.test.ts" });
		expect(rerunCommand("bun run t", { t: "(cd x && bun test tests)" }, "x/tests/a.test.ts", false)).toMatchObject({ refused: expect.stringContaining("shell operators") });
	});

	test("assignments before a step are kept, through bun run too", () => {
		expect(rerunCommand("BUN_OPTIONS= bun run t", { t: "bun test --timeout=1000 tests" }, "tests/a.test.ts", false)).toMatchObject({ command: "BUN_OPTIONS= bun test --timeout=1000 ./tests/a.test.ts" });
		expect(rerunCommand("CI=1 bun test ./tests/", {}, "tests/a.test.ts", false)).toEqual({ command: "CI=1 bun test ./tests/a.test.ts", filters: ["tests"] });
	});

	test("what it cannot read faithfully is refused, saying why", () => {
		const refused = (cmd: string, scripts: Record<string, string> = {}) => (rerunCommand(cmd, scripts, "tests/a.test.ts", false) as { refused?: string }).refused;
		// A word after a flag without `=` could be its value: never guessed.
		expect(refused("bun test --timeout 20000 tests")).toContain("could be the value of `--timeout`");
		expect(refused("sh check.sh")).toBe("the check runs no bun test step");
		expect(refused("bun test tests/a && bun test tests/b")).toBe("the check runs bun test 2 times");
		expect(refused("bun test tests || true")).toContain("shell operators");
		expect(refused("bun test 'tests'")).toContain("quotes");
		expect(refused("bun test $(ls tests)")).toContain("shell operators");
		expect(refused("bun run a", { a: "bun run a" })).toBe("the script a runs itself");
		expect(refused("bun test -- tests")).toContain("`--`");
	});
});

describe("which files are re-run", () => {
	const inputs = (o: Partial<Parameters<typeof rerunPlan>[0]> = {}) => ({ command: "bun run test:fast", report: report(), scripts: SCRIPTS, isTreeFile: () => true, prefix: false, ...o });

	test("each file whose tests timed out, once, in the order printed", () => {
		const p = rerunPlan(inputs());
		expect(p).toEqual({ files: [
			{ file: "tests/unit/a.test.ts", command: "bun test --isolate --parallel=${CAPCOMD_TEST_JOBS:-8} --timeout=20000 ./tests/unit/a.test.ts" },
			{ file: "tests/verification/b.test.ts", command: "bun test --isolate --parallel=${CAPCOMD_TEST_JOBS:-8} --timeout=20000 ./tests/verification/b.test.ts" },
		] });
	});

	test("a file header a test printed is not trusted: the file must be a test file git tracks, among the check's paths", () => {
		expect(rerunPlan(inputs({ isTreeFile: (f) => f !== "tests/verification/b.test.ts" }))).toEqual({ refused: "tests/verification/b.test.ts is not a test file of the tree" });
		const forged = (file: string) => ({ ...report(), timedOutFiles: [file] });
		expect(rerunPlan(inputs({ report: forged("../../etc/x.test.ts") }))).toMatchObject({ refused: expect.stringContaining("is not a test file of the tree") });
		expect(rerunPlan(inputs({ report: forged("tests/a.txt") }))).toMatchObject({ refused: expect.stringContaining("is not a test file of the tree") });
		expect(rerunPlan(inputs({ report: forged("tests/a;rm.test.ts") }))).toMatchObject({ refused: expect.stringContaining("is not a test file of the tree") });
		expect(rerunPlan(inputs({ report: forged("tests/cli/c.test.ts") }))).toEqual({ refused: "tests/cli/c.test.ts is not among the paths the check's bun test step runs" });
	});

	test("never for a run with any other failure, nor when a timed-out test has no file", () => {
		expect(rerunPlan(inputs({ report: { ...report(), cause: "failure" } }))).toEqual({ refused: "a test failed for another reason than its time limit" });
		expect(rerunPlan(inputs({ report: { ...report(), filesKnown: false } }))).toMatchObject({ refused: expect.stringContaining("does not name the file") });
	});
});

const run = (file: string, whole: string, o: Partial<FileRun> = {}): FileRun => ({ file, command: `bun test ./${file}`, code: /\n 0 fail\n/.test(whole) ? 0 : 1, timedOut: false, whole, ms: 10, ...o });

describe("the second attempt's verdict", () => {
	test("every file passes alone: pass; each timed-out test passed this time", () => {
		const v = rerunVerdict(report(), [run("tests/unit/a.test.ts", passAlone(12)), run("tests/verification/b.test.ts", passAlone(3))]);
		expect(v).toMatchObject({ attempt: 2, outcome: "pass", agree: true, disagreements: [] });
		expect(v.tests).toEqual([
			{ name: "a > slow", file: "tests/unit/a.test.ts", first: "timed out", second: "passed" },
			{ name: "a > slower", file: "tests/unit/a.test.ts", first: "timed out", second: "passed" },
			{ name: "b > slow", file: "tests/verification/b.test.ts", first: "timed out", second: "passed" },
		]);
	});

	test("a test times out again: inconclusive/timeout, never a pass", () => {
		const v = rerunVerdict(report(), [run("tests/unit/a.test.ts", passAlone(12)), run("tests/verification/b.test.ts", `${HEADER}\ntests/verification/b.test.ts:\n${timedOut("b > slow")}${summary(2, 1)}`)]);
		expect(v).toMatchObject({ outcome: "inconclusive", cause: "timeout", agree: true });
		expect(v.tests.at(-1)).toEqual({ name: "b > slow", file: "tests/verification/b.test.ts", first: "timed out", second: "timed out" });
	});

	test("an assertion in a re-run: fail, final, even beside a timeout; a test that passed before and fails now disagrees", () => {
		const bad = `${HEADER}\ntests/unit/a.test.ts:\nerror: expect(received).toBe(expected)\n(fail) a > fine before [1.00ms]\n${summary(11, 1)}`;
		const v = rerunVerdict(report(), [run("tests/unit/a.test.ts", bad), run("tests/verification/b.test.ts", `${HEADER}\ntests/verification/b.test.ts:\n${timedOut("b > slow")}${summary(2, 1)}`)]);
		expect(v).toMatchObject({ outcome: "fail", agree: false, disagreements: ["a > fine before"] });
		expect(v.tests).toContainEqual({ name: "a > fine before", file: "tests/unit/a.test.ts", first: "passed", second: "failed" });
	});

	test("a re-run that ran no test, or could not be made: inconclusive, not a pass", () => {
		expect(rerunVerdict(report(), [run("tests/unit/a.test.ts", passAlone(0)), run("tests/verification/b.test.ts", passAlone(3))])).toMatchObject({ outcome: "inconclusive", cause: "vacuous" });
		const broken = rerunVerdict(report(), [run("tests/unit/a.test.ts", "", { code: null, error: "the actor did not answer" }), run("tests/verification/b.test.ts", passAlone(3))]);
		expect(broken).toMatchObject({ outcome: "inconclusive", cause: "infrastructure" });
		expect(broken.tests[0]).toMatchObject({ second: "not run" });
	});
});

let tmp: string;
let store: EvidenceStore;
let n = 0, calls = 0;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "capcomd-timeout-rerun-")); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { store = openStore(join(tmp, `case-${++n}`)); });

const TREE = "a".repeat(40);
const CLAIM: Claim = { claimId: "clm-test", kind: "checks_pass", key: "test", statement: "the test check passes", origin: "policy", madeBy: null, params: { check: "test" } };

/** The `command` verifier's records for a check that printed `first` (exit 1), with `rerun` as its runner's re-run. */
async function records(first: string, rerun?: (r: FailureReport) => Promise<Rerun>, o: { timedOut?: boolean } = {}) {
	const runId = `rr-${n}-${++calls}`;
	const subject = { tree: TREE, commit: "b".repeat(40), baseTree: null, targetSha: "c".repeat(40) };
	let asked = 0;
	const verifier = commandVerifier({
		runCheck: async (): Promise<CheckRun> => ({ command: "bun run test:fast", result: { passed: false, output: first, code: 1, timedOut: !!o.timedOut }, ...(rerun ? { rerun: (r) => { asked++; return rerun(r); } } : {}) }),
	});
	const d = verifier.describe();
	const ctx: VerifierContext = {
		runId, vfyId: "vfy-1", subject, claims: [CLAIM], task: null, acceptance: null,
		diff: { files: [], read: async () => null }, policy: { testGlobs: [], protected: [] }, workspace: null,
		evidence: evidenceWriter(store, { runId, vfyId: "vfy-1", verifier: { name: d.name, version: d.version, kind: d.kind }, subject, environment: { envId: "unprobed", place: "host", checkout: "worktree" } }),
		prior: [], signal: new AbortController().signal, deadline: new Date(Date.now() + 60_000).toISOString(), heartbeat: () => {},
	};
	await runVerifierSafely(verifier, ctx);
	const list = store.listRecords(runId);
	const blob = (i: number, name: string) => { const a = list[i]?.artifacts.find((x) => x.name === name); return a ? new TextDecoder().decode(store.readBlob(a.digest)!) : null; };
	const fold = foldClaim(CLAIM, list, { tree: TREE, authors: [], authorFamilies: [], sameFamilyOk: false, waived: false });
	return { list, blob, fold, asked: () => asked };
}

/** A runner's re-run whose files print `outputs` (by file), slowly enough that the records' times differ. */
const rerunOf = (outputs: Record<string, string>) => async (r: FailureReport): Promise<Rerun> => ({
	files: r.timedOutFiles,
	async run() {
		await Bun.sleep(5);
		const runs = r.timedOutFiles.map((f) => run(f, outputs[f]!, { ms: 3 }));
		return { verdict: rerunVerdict(r, runs), runs };
	},
});

describe("command verifier: the re-run, as attempt 2", () => {
	test("every file passes alone: attempt 1 inconclusive/timeout, attempt 2 pass, in that order; the claim passes", async () => {
		const { list, blob, fold } = await records(FIRST, rerunOf({ "tests/unit/a.test.ts": passAlone(12), "tests/verification/b.test.ts": passAlone(3) }));
		expect(list.map((e) => [e.attempt, e.outcome, e.cause ?? null])).toEqual([[1, "inconclusive", "timeout"], [2, "pass", null]]);
		expect(list[0]!.startedAt <= list[1]!.startedAt).toBe(true);
		expect(list[0]!.summary).toContain("their files are re-run alone (attempt 2)");
		expect(list[1]!.summary).toBe("test: re-run alone (attempt 2) of the 2 files whose tests timed out: passed (tests/unit/a.test.ts: 12 pass; tests/verification/b.test.ts: 3 pass)");
		expect(list[1]).toMatchObject({ attemptsAgree: true, reach: { units: 15 }, recipe: { command: "bun test ./tests/unit/a.test.ts\nbun test ./tests/verification/b.test.ts" } });
		expect(list[1]!.artifacts.map((a) => a.name)).toEqual(["output.txt", "rerun.json"]);
		expect(blob(1, "output.txt")).toContain("### tests/unit/a.test.ts (attempt 2, alone): bun test ./tests/unit/a.test.ts");
		expect(JSON.parse(blob(1, "rerun.json")!)).toMatchObject({ outcome: "pass", files: [{ file: "tests/unit/a.test.ts", outcome: "pass" }, { file: "tests/verification/b.test.ts", outcome: "pass" }] });
		expect(fold).toMatchObject({ outcome: "pass" });
	});

	test("one file times out again: attempt 2 inconclusive/timeout, and so is the claim", async () => {
		const { list, fold } = await records(FIRST, rerunOf({ "tests/unit/a.test.ts": passAlone(12), "tests/verification/b.test.ts": `${HEADER}\ntests/verification/b.test.ts:\n${timedOut("b > slow")}${summary(2, 1)}` }));
		expect(list.map((e) => [e.attempt, e.outcome, e.cause ?? null])).toEqual([[1, "inconclusive", "timeout"], [2, "inconclusive", "timeout"]]);
		expect(list[1]!.summary).toContain("could not finish: 1 timed out again: b > slow");
		expect(fold).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
	});

	test("an assertion in a re-run after a timeout elsewhere in it: one record of attempt 2, a fail the fold keeps", async () => {
		const bad = `${HEADER}\ntests/unit/a.test.ts:\nerror: expect(received).toBe(expected)\n(fail) a > fine before [1.00ms]\n${summary(11, 1)}`;
		const { list, fold, blob } = await records(FIRST, rerunOf({ "tests/unit/a.test.ts": bad, "tests/verification/b.test.ts": `${HEADER}\ntests/verification/b.test.ts:\n${timedOut("b > slow")}${summary(2, 1)}` }));
		// One record for the whole attempt: a last file that timed out cannot hide the earlier file's failure.
		expect(list.map((e) => [e.attempt, e.outcome])).toEqual([[1, "inconclusive"], [2, "fail"]]);
		expect(list[1]).toMatchObject({ attemptsAgree: false });
		expect(list[1]!.summary).toContain("failed, tests/unit/a.test.ts exit 1: a > fine before: error: expect(received).toBe(expected); the attempts disagree on a > fine before");
		expect(JSON.parse(blob(1, "rerun.json")!)).toMatchObject({ agree: false, disagreements: ["a > fine before"] });
		expect(fold).toMatchObject({ outcome: "fail" });
	});

	test("an assertion in the first attempt, or a run stopped at its limit: never re-run", async () => {
		const mixed = `${HEADER}\ntests/unit/a.test.ts:\n${timedOut("a > slow")}error: expect(received).toBe(expected)\n(fail) a > adds [0.3ms]\n${summary(40, 2)}`;
		const fails = await records(mixed, rerunOf({}));
		expect(fails.asked()).toBe(0);
		expect(fails.list.map((e) => [e.attempt, e.outcome])).toEqual([[1, "fail"]]);
		const stopped = await records(FIRST, rerunOf({}), { timedOut: true });
		expect(stopped.asked()).toBe(0);
		expect(stopped.list.map((e) => [e.attempt, e.outcome, e.cause])).toEqual([[1, "inconclusive", "timeout"]]);
	});

	test("a re-run the runner refuses: the first attempt stands alone and says why", async () => {
		const { list } = await records(FIRST, async () => ({ refused: "the check runs no bun test step" }));
		expect(list.map((e) => [e.attempt, e.outcome, e.cause])).toEqual([[1, "inconclusive", "timeout"]]);
		expect(list[0]!.summary).toContain("not re-run: the check runs no bun test step");
	});
});
