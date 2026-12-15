// WP-06 (docs/specs/verification-layer/work-packages/wave-1.md): the `command` verifier. A check run becomes an evidence
// record with the whole output, an excerpt, units of work, and `inconclusive` when it could not run. Host mode: a
// temporary git repository with a `check.sh`, the branch put on its target by WP-46's `integrate`, the check run by
// WP-46's `runCheck`, the record written through WP-04's store and writer under one temporary directory.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { bareRepo, withoutEngine } from "../merge/gitfixture";
import { taskBranch } from "../../src/merge/config";
import { integrate, releaseWorktree, runCheck } from "../../src/merge/direct";
import { produceFakeWork } from "../../src/merge/fakework";
import type { Claim } from "../../packages/plugin/src/shapes";
import type { VerifierContext } from "../../packages/plugin/src/verifier";
import { outcomeOf } from "../../src/verification/outcome";
import { parseUnits } from "../../src/verification/reach";
import { runVerifierSafely } from "../../src/verification/registry";
import { openStore, type Evidence, type EvidenceStore } from "../../src/verification/store";
import { evidenceWriter } from "../../src/verification/writer";
import { commandVerifier, type CheckRun } from "../../src/verification/verifiers/command";

type Repo = Awaited<ReturnType<typeof bareRepo>>;

/** The repository's check: one script, one case per row. Its output is what bun test 1.4.3 prints (assumption A1). */
const CHECK_SH = `case "$1" in
pass) echo "bun test v1.4.3 (c6da4a4d3)"; echo; echo " 3 pass"; echo " 0 fail"; echo " 3 expect() calls"; echo "Ran 3 tests across 1 file. [3.00ms]" ;;
fail)
  n=0; while [ $n -lt 60 ]; do echo "before $n"; n=$((n + 1)); done
  echo "error: expect(received).toBe(expected)"; echo "Expected: 2"; echo "Received: 1"; echo "(fail) math > adds [0.10ms]"
  n=0; while [ $n -lt 60 ]; do echo "after $n"; n=$((n + 1)); done
  echo " 2 pass"; echo " 1 fail"; echo "Ran 3 tests across 1 file. [3.00ms]"; exit 1 ;;
zero) echo "bun test v1.4.3 (c6da4a4d3)"; echo; echo " 0 pass"; echo " 0 fail"; echo "Ran 0 tests across 1 file. [2.00ms]" ;;
opaque) echo "everything looks fine" ;;
slow) echo started-slow; while [ -e check.sh ]; do sleep 0.1; done; echo late ;;
big) printf A; awk 'BEGIN { for (n = 0; n < 19998; n++) printf "x" }'; printf Z ;;
esac
`;
/** The run's recorded checks, by name: a claim names one, never a command. */
const CHECKS: Record<string, string> = {
	masked: "sh check.sh fail || true", pass: "sh check.sh pass", fail: "sh check.sh fail", zero: "sh check.sh zero", opaque: "sh check.sh opaque", slow: "sh check.sh slow", big: "sh check.sh big",
	missing: "capcomd-no-such-tool check.sh pass",
};

withoutEngine();
const saved = { checks: process.env.CAPCOMD_CHECKS, limit: process.env.CAPCOMD_CHECKS_TIMEOUT_MS };
const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
let tmp: string;
// The checks run on this host whatever sandbox the shell that runs the tests names.
beforeAll(() => { process.env.CAPCOMD_CHECKS = "host"; tmp = mkdtempSync(join(tmpdir(), "capcomd-command-verifier-")); });
afterAll(() => { restore("CAPCOMD_CHECKS", saved.checks); restore("CAPCOMD_CHECKS_TIMEOUT_MS", saved.limit); rmSync(tmp, { recursive: true, force: true }); });

let n = 0;
let store: EvidenceStore;
let repos: Repo[] = [];
let held: string[] = [];
let outputFiles: string[] = [];
// A fresh store per test, so the file can run in any order.
beforeEach(() => { store = openStore(join(tmp, `case-${++n}`)); });
afterEach(async () => {
	restore("CAPCOMD_CHECKS_TIMEOUT_MS", saved.limit);
	try { for (const w of held) await releaseWorktree(w); }
	finally {
		for (const f of outputFiles) rmSync(f, { force: true });
		for (const r of repos) rmSync(r.root, { recursive: true, force: true });
		repos = []; held = []; outputFiles = [];
	}
});

/** The check named `check` verified on a fake agent's branch put on the target: the one record it left. `answer`, when
 *  given, is how the check run ended, handed to the verifier in place of running it (no process, no clock). */
async function verified(runId: string, check: string, answer?: (command: string) => CheckRun): Promise<{ record: Evidence; records: Evidence[]; evidenceIds: string[]; ran: CheckRun[] }> {
	const r = await bareRepo();
	repos.push(r);
	await r.pushToMain("check.sh", CHECK_SH);
	const req = { runId, taskId: "t", branch: taskBranch(runId, "t"), target: "main" };
	await produceFakeWork(r.cfg, { ...req, epoch: 1 });
	const i = await integrate(r.cfg, req, `${runId}-merge`);
	if (!i.ok) throw new Error(`integrate: ${JSON.stringify(i)}`);
	held.push(i.worktree);
	const subject = { tree: i.tree, commit: i.taskSha, baseTree: null, targetSha: i.targetSha };
	const claim: Claim = { claimId: `clm-${check}`, kind: "checks_pass", key: check, statement: `the ${check} check passes`, origin: "policy", madeBy: null, params: { check } };
	const ran: CheckRun[] = [];
	const verifier = commandVerifier({
		async runCheck(name) {
			const command = CHECKS[name];
			if (command === undefined) throw new Error(`the run has no check named ${name}`);
			if (answer) { const run = answer(command); ran.push(run); return run; }
			const result = await runCheck(i.worktree, { ...req, testCommand: command });
			if (result.outputFile) outputFiles.push(result.outputFile);
			const run = { command, result, timeoutMs: Number(process.env.CAPCOMD_CHECKS_TIMEOUT_MS ?? 0) };
			ran.push(run);
			return run;
		},
	});
	const d = verifier.describe();
	const ctx: VerifierContext = {
		runId, vfyId: "vfy-1", subject, claims: [claim], task: null, acceptance: null,
		diff: { files: [], read: async () => null },
		policy: { testGlobs: [], protected: [] },
		workspace: null,
		evidence: evidenceWriter(store, { runId, vfyId: "vfy-1", verifier: { name: d.name, version: d.version, kind: d.kind }, subject, environment: { envId: "unprobed", place: "host", checkout: "worktree" } }),
		prior: [], signal: new AbortController().signal, deadline: new Date(Date.now() + 60_000).toISOString(), heartbeat: () => {},
	};
	expect(verifier.applies(ctx)).toBe(true);
	const { evidenceIds } = await runVerifierSafely(verifier, ctx);
	const records = store.listRecords(runId);
	return { record: records[0]!, records, evidenceIds, ran };
}

describe("command verifier: a check run as an evidence record", () => {
	test("it is the kernel's `command` verifier for checks_pass, stage 1, heavy lock", () => {
		const d = commandVerifier({ runCheck: async () => { throw new Error("unused"); } }).describe();
		expect(d).toMatchObject({ name: "command", kind: "command", claimKinds: ["checks_pass"], stage: 1, lockClass: "heavy", needs: ["git", "exec"] });
	});

	test("1. exit 0 with `3 pass`, `0 fail` in the output: pass, reach.units 3, origin runner", async () => {
		const { record, records, evidenceIds } = await verified("cmd-pass", "pass");
		expect(records.length).toBe(1);
		expect(evidenceIds).toEqual([record.evidenceId]);
		expect(record).toMatchObject({ outcome: "pass", origin: "runner", claimIds: ["clm-pass"], verifier: { name: "command" }, attempt: 1 });
		expect(record.cause).toBeUndefined();
		expect(record.reach?.units).toBe(3);
		expect(record.recipe).toMatchObject({ command: "sh check.sh pass", tree: record.subject.tree });
		expect(record.fingerprint).toMatch(/^[0-9a-f]{64}$/);
		expect(store.verifySeal(record)).toBe(true);
	});

	test("2. exit 1: fail; the excerpt contains the first failing line", async () => {
		const { record } = await verified("cmd-fail", "fail");
		expect(record.outcome).toBe("fail");
		expect(record.cause).toBeUndefined();
		const excerpt = record.excerpt!.split("\n");
		expect(excerpt).toContain("error: expect(received).toBe(expected)");
		expect(excerpt).toContain("(fail) math > adds [0.10ms]");
		expect(excerpt.length).toBeLessThanOrEqual(40);
		// The units are counted on a failing run too, and the summary names the failing test.
		expect(record.reach?.units).toBe(3);
		expect(record.summary).toContain("math > adds");
		expect(record.summary).toContain("exit 1");
	});

	test("3. the check's first program missing from PATH: inconclusive/environment, never a fail", async () => {
		const { record, ran } = await verified("cmd-missing", "missing");
		expect(ran[0]!.result).toMatchObject({ passed: false, stage: "setup", code: null });
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "environment", reach: null });
		expect(record.summary).toContain("capcomd-no-such-tool");
	});

	test("exit 0 cannot cover up a failing test summary", async () => {
		const { record } = await verified("cmd-masked", "masked");
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "verifier_error" });
		expect(record.artifacts.map(a => a.name)).toContain("failures.json");
	});

	test("4. exit 0 with `0 pass`, `0 fail`: inconclusive/vacuous", async () => {
		const { record, ran } = await verified("cmd-zero", "zero");
		expect(ran[0]!.result).toMatchObject({ passed: true, code: 0 });
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "vacuous" });
		expect(record.reach?.units).toBe(0);
	});

	test("5. exit 0 with unparseable output: pass, reach null", async () => {
		const { record } = await verified("cmd-opaque", "opaque");
		expect(record.outcome).toBe("pass");
		expect(record.reach).toBeNull();
	});

	test("6. a timeout: inconclusive/timeout, with its limit in the recipe and what it printed before it was stopped", async () => {
		// The check run's answer as WP-46's host run gives it for a command stopped at a 1 s limit (src/merge/verify.ts),
		// its whole output in a file: the decision is the verifier's, with no process and no clock in it.
		const outputFile = join(tmp, "slow-output.txt");
		writeFileSync(outputFile, "started-slow\n");
		const said = "checks (host): `sh check.sh slow` didn't finish within 1.0 s (CAPCOMD_CHECKS_TIMEOUT_MS), so it was stopped.";
		const { record, ran } = await verified("cmd-slow", "slow", (command) => ({
			command, timeoutMs: 1000,
			result: { passed: false, output: `started-slow\n\n${said}`, where: "host", code: 124, timedOut: true, outputFile },
		}));
		expect(ran[0]!.result).toMatchObject({ timedOut: true, code: 124 });
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
		expect(record.summary).toBe("slow: stopped at its time limit (1000 ms)");
		expect(record.recipe).toMatchObject({ command: "sh check.sh slow", timeoutMs: 1000 });
		expect(record.excerpt).toContain("started-slow");
		expect(existsSync(outputFile)).toBe(false);
	});

	test("6. a timeout, wired: a real check stopped at its 1 s host limit is inconclusive/timeout (however long the stop took)", async () => {
		// The host has a limit only when one is set; afterEach restores it. The check never ends by itself (it waits while
		// its worktree is there; afterEach removes it): only the limit stops it, so a late timer can't lose a race to it.
		// How long the stop took is not asserted: on a busy machine the timer and the kill run late, and the test's own
		// limit is wide enough for that.
		process.env.CAPCOMD_CHECKS_TIMEOUT_MS = "1000";
		const { record, ran } = await verified("cmd-slow-wired", "slow");
		expect(ran[0]!.result).toMatchObject({ timedOut: true, code: 124, where: "host" });
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
		expect(record.recipe?.timeoutMs).toBe(1000);
	}, 120_000);

	test("7. the stored artifact holds the entire output, not its last 4,000 characters", async () => {
		const { record, ran } = await verified("cmd-big", "big");
		// What the check's result keeps is the end only.
		expect(ran[0]!.result.output.length).toBe(4000);
		expect(record.artifacts.length).toBe(1);
		const a = record.artifacts[0]!;
		expect(a).toMatchObject({ bytes: 20_000, kept: "full", mediaType: "text/plain" });
		const whole = new TextDecoder().decode(store.readBlob(a.digest)!);
		expect(whole.length).toBe(20_000);
		expect(whole).toBe(`A${"x".repeat(19_998)}Z`);
		// The temporary file the check run left is the verifier's to delete.
		expect(ran[0]!.result.outputFile).toBeString();
		expect(existsSync(ran[0]!.result.outputFile!)).toBe(false);
	});

	test("a check the run does not have: inconclusive/infrastructure with the error line, not a verifier error", async () => {
		const { record, records } = await verified("cmd-unknown", "no-such-check");
		expect(records.length).toBe(1);
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "infrastructure", recipe: null });
		expect(record.summary).toContain("the run has no check named no-such-check");
	});
});

describe("outcomeOf: the outcome table (verifier-interface.md §3)", () => {
	const rows: Array<[string, Parameters<typeof outcomeOf>[0], ReturnType<typeof outcomeOf>]> = [
		["exit 0", { code: 0 }, { outcome: "pass" }],
		["a non-zero exit after the command started", { code: 1 }, { outcome: "fail" }],
		["a command that exits 124 of its own", { code: 124, timedOut: false }, { outcome: "fail" }],
		["the stage is setup (rollout.md §1: checks.kind environment)", { code: null, stage: "setup" }, { outcome: "inconclusive", cause: "environment" }],
		["the stage is deps", { code: null, stage: "deps" }, { outcome: "inconclusive", cause: "environment" }],
		["exit 127: a program was not found", { code: 127 }, { outcome: "inconclusive", cause: "environment" }],
		["the limit was reached", { code: 124, timedOut: true }, { outcome: "inconclusive", cause: "timeout" }],
		["aborted by the signal", { code: 137, aborted: true }, { outcome: "inconclusive", cause: "cancelled" }],
		["aborted wins over a timeout and a stage", { code: null, stage: "setup", timedOut: true, aborted: true }, { outcome: "inconclusive", cause: "cancelled" }],
		["no exit code and no stage: the run's machinery failed", { code: null }, { outcome: "inconclusive", cause: "infrastructure" }],
	];
	for (const [name, end, want] of rows) test(name, () => { expect(outcomeOf(end)).toEqual(want); });
});

describe("parseUnits: bun test's summary (assumption A1, outputs of bun 1.4.3)", () => {
	test("a passing run, as an agent's shell sees it", () => {
		const out = "bun test v1.4.3 (c6da4a4d3)\n\nt/pass.test.ts:\n\n 3 pass\n 1 skip\n 1 todo\n 0 fail\n 1 expect() calls\nRan 5 tests across 1 file. [13.00ms]\n";
		expect(parseUnits(out)).toMatchObject({ units: 3, passed: 3, failed: 0, failedNames: [] });
	});
	test("a failing run names its failing tests", () => {
		const out = "t/fail.test.ts:\nerror: expect(received).toBe(expected)\n\n(fail) outer > inner > breaks [0.10ms]\nerror: boom\n      at <anonymous> (/x/t/fail.test.ts:4:46)\n(fail) throws [0.08ms]\n\n 1 pass\n 2 fail\n 1 expect() calls\nRan 3 tests across 1 file. [3.00ms]\n";
		expect(parseUnits(out)).toMatchObject({ units: 3, passed: 1, failed: 2, failedNames: ["outer > inner > breaks", "throws"] });
	});
	test("a parallel run (`2x PARALLEL`) and zero tests", () => {
		expect(parseUnits("bun test v1.4.3 (c6da4a4d3) 2x PARALLEL\n\n 4 pass\n 1 skip\n 2 fail\nRan 8 tests across 2 files. [11.00ms]\n")?.units).toBe(6);
		expect(parseUnits("bun test v1.4.3 (c6da4a4d3)\n\n 0 pass\n 0 fail\nRan 0 tests across 1 file. [2.00ms]\n")).toMatchObject({ units: 0, failedNames: [] });
	});
	test("coloured output: the escapes are stripped, and a failing test is marked ✗", () => {
		const out = "\x1b[0m\x1b[31m✗\x1b[0m\x1b[0m\x1b[1m throws\x1b[0m \x1b[0m\x1b[2m[0.09ms\x1b[0m\x1b[2m]\x1b[0m\n\n\x1b[0m\x1b[32m 1 pass\x1b[0m\n\x1b[0m\x1b[31m 2 fail\x1b[0m\n 1 expect() calls\nRan 3 tests across 1 file. \x1b[0m\x1b[2m[\x1b[1m4.00ms\x1b[0m\x1b[2m]\x1b[0m\n";
		expect(parseUnits(out)).toMatchObject({ units: 3, passed: 1, failed: 2, failedNames: ["throws"] });
	});
	test("a line a test printed that looks like a count is not the summary", () => {
		// What the host path hands over: stdout (the tests' own prints) first, then stderr (bun's report).
		const out = " 99 pass\nbun test v1.4.3 (c6da4a4d3)\n\n 3 pass\n 0 fail\nRan 3 tests across 1 file. [3.00ms]\n";
		expect(parseUnits(out)?.units).toBe(3);
	});
	test("two runs in one command are added", () => {
		const out = " 3 pass\n 0 fail\nRan 3 tests across 1 file. [3.00ms]\nbun test v1.4.3\n\n 1 pass\n 2 fail\nRan 3 tests across 1 file. [3.00ms]\n";
		expect(parseUnits(out)).toMatchObject({ units: 6, passed: 4, failed: 2 });
	});
	test("no summary: null", () => {
		expect(parseUnits("everything looks fine\n")).toBeNull();
		expect(parseUnits("")).toBeNull();
		expect(parseUnits("error: regex \"x\" matched 0 tests. Searched 1 file (skipping 5 tests) [3.00ms]\n")).toBeNull();
	});
});
