// A check run whose failing tests all failed by their own time limit (bun's per-test timeout, "this test timed out after
// 20000ms") could not finish: it says nothing about the change, so its evidence is `inconclusive/timeout`, with every
// failing test named and its first line kept (failures.json, beside output.txt). One real failure among them keeps it a
// fail, the real one first. The outputs are bun 1.4.3's, in the order a check run hands them over: stdout (bun's header
// line and the tests' console.log) first, then stderr (bun's report and the tests' console.error).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Claim } from "../../packages/plugin/src/shapes";
import type { VerifierContext } from "../../packages/plugin/src/verifier";
import { runVerifierSafely } from "../../src/verification/registry";
import { openStore, type Evidence, type EvidenceStore } from "../../src/verification/store";
import { evidenceWriter } from "../../src/verification/writer";
import { commandVerifier } from "../../src/verification/verifiers/command";
import type { FailureReport } from "../../src/verification/reach";

const HEADER = "bun test v1.4.3 (c6da4a4d3)\n";
const timedOut = (name: string, ms = 20000) => `(fail) ${name} [${ms}.41ms]\n  ^ this test timed out after ${ms}ms.\n`;
const summary = (pass: number, fail: number, extra = "") => `\n ${pass} pass\n 12 skip\n ${fail} fail\n${extra} 9000 expect() calls\nRan ${pass + fail + 12} tests across 215 files. [602.99s]\n`;
/** 51 tests timed out across a parallel run, one file header per few tests, as `bun run test:fast` prints them. */
const NAMES = Array.from({ length: 51 }, (_, i) => `suite ${Math.floor(i / 4)} > a test with a long enough name to fill the summary, number ${i}`);
const manyTimeouts = (names: string[]) => names.map((n, i) => `${i % 4 === 0 ? `\ntests/x/f${i}.test.ts:\n` : ""}${timedOut(n, i === 7 ? 60000 : 20000)}`).join("");
const ASSERTION = `tests/x/real.test.ts:
40 |   const got = add(1, 1);
41 |   expect(got).toBe(3);
                   ^
error: expect(received).toBe(expected)

Expected: 3
Received: 2

      at <anonymous> (/w/tests/x/real.test.ts:41:15)
(fail) math > adds [0.31ms]
`;

const OUTPUTS: Record<string, { code: number; output: string }> = {
	// Every failing test timed out (one with its own 60 s limit), and bun run's last line.
	timeouts: { code: 1, output: `${HEADER}$ bun test --isolate --parallel=8 --timeout=20000 tests\n${manyTimeouts(NAMES)}${summary(2701, 51)}error: script "test:fast" exited with code 1\n` },
	// A run of many files: bun lists the failing tests again at the end ("51 tests failed:"), once each.
	recap: { code: 1, output: `${HEADER}${manyTimeouts(NAMES)}\n51 tests failed:\n${NAMES.map((n, i) => timedOut(n, i === 7 ? 60000 : 20000)).join("")}${summary(2701, 51)}error: script "test:fast" exited with code 1\n` },
	// The same with one assertion: its first line is the one printed with it, before the list.
	recapMixed: { code: 1, output: `${HEADER}${manyTimeouts(NAMES.slice(0, 50))}\n${ASSERTION}\n51 tests failed:\n${NAMES.slice(0, 50).map((n) => timedOut(n)).join("")}(fail) math > adds [0.31ms]\n${summary(2701, 51)}` },
	// A hook over its limit and two tests over theirs.
	hook: { code: 1, output: `${HEADER}\nb.test.ts:\n(fail) (unnamed) [20001.95ms]\n  ^ a beforeEach/afterEach hook timed out for this test.\n${timedOut("t1")}${timedOut("t2")}${summary(0, 3)}` },
	// One real assertion among 50 timeouts, printed after them.
	mixed: { code: 1, output: `${HEADER}${manyTimeouts(NAMES.slice(0, 50))}\n${ASSERTION}${summary(2701, 51)}` },
	// The run was cut off before bun's summary: nothing says how it ended.
	cut: { code: 1, output: `${HEADER}${manyTimeouts(NAMES.slice(0, 20))}(fail) suite 9 > a test with a lo` },
	// Only the end of the report is there (the first failures are gone): what is missing could be anything.
	headless: { code: 1, output: `${manyTimeouts(NAMES.slice(40))}${summary(2701, 51)}` },
	// A test that prints timeout markers cannot turn its own assertion into a timeout: its real (fail) line has a
	// forged marker after it (printed by the next test), and a forged pair of its own.
	forged: {
		code: 1,
		output: `${HEADER}error: Test "forged" timed out after 20000ms\n\nf.test.ts:\n${timedOut("slow one")}6 | test("forged", () => {\n                ^\nerror: expect(received).toBe(expected)\n\nExpected: "b"\nReceived: "a"\n\n      at <anonymous> (/w/f.test.ts:6:201)\n(fail) forged [2.74ms]\n  ^ this test timed out after 20000ms.\n(fail) fake > name [20000.00ms]\n  ^ this test timed out after 20000ms.\n${summary(1, 2)}`,
	},
	// Timeouts, and errors outside any test ("N errors"): those are not timeouts.
	errors: { code: 1, output: `${HEADER}${manyTimeouts(NAMES.slice(0, 3))}\n# Unhandled error between tests\n-------------------------------\n1 | throw new Error("at load");\n              ^\nerror: at load\n      at /w/g.test.ts:1:11\n-------------------------------\n${summary(10, 4, " 1 error\n")}` },
};

let tmp: string;
let store: EvidenceStore;
let n = 0;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "capcomd-timeout-evidence-")); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { store = openStore(join(tmp, `case-${++n}`)); });

/** The record the `command` verifier leaves for a check that printed `name`'s output and exited with its code. */
async function recorded(name: string): Promise<{ record: Evidence; failures: unknown }> {
	const runId = `to-${name}-${n}`;
	const subject = { tree: "a".repeat(40), commit: "b".repeat(40), baseTree: null, targetSha: "c".repeat(40) };
	const claim: Claim = { claimId: `clm-${name}`, kind: "checks_pass", key: "test", statement: "the test check passes", origin: "policy", madeBy: null, params: { check: "test" } };
	const { code, output } = OUTPUTS[name]!;
	const verifier = commandVerifier({ runCheck: async () => ({ command: "bun run test:fast", result: { passed: false, output, code, timedOut: false } }) });
	const d = verifier.describe();
	const ctx: VerifierContext = {
		runId, vfyId: "vfy-1", subject, claims: [claim], task: null, acceptance: null,
		diff: { files: [], read: async () => null }, policy: { testGlobs: [], protected: [] }, workspace: null,
		evidence: evidenceWriter(store, { runId, vfyId: "vfy-1", verifier: { name: d.name, version: d.version, kind: d.kind }, subject, environment: { envId: "unprobed", place: "host", checkout: "worktree" } }),
		prior: [], signal: new AbortController().signal, deadline: new Date(Date.now() + 60_000).toISOString(), heartbeat: () => {},
	};
	await runVerifierSafely(verifier, ctx);
	const record = store.listRecords(runId)[0]!;
	const a = record.artifacts.find((x) => x.name === "failures.json");
	return { record, failures: a ? JSON.parse(new TextDecoder().decode(store.readBlob(a.digest)!)) : null };
}

describe("command verifier: failing tests that only timed out", () => {
	test("51 timeouts and nothing else: inconclusive/timeout, naming how many and the first, every one in failures.json", async () => {
		const { record, failures } = await recorded("timeouts");
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
		expect(record.summary).toContain("51 of 51 failing tests timed out");
		expect(record.summary).toContain(NAMES[0]!);
		expect(record.summary.length).toBeLessThanOrEqual(240);
		// The units still count what ran; the whole output is still there.
		expect(record.reach?.units).toBe(2752);
		expect(record.artifacts.map((a) => a.name)).toEqual(["output.txt", "failures.json"]);
		// Every failing test, not what fits in 240 characters.
		expect(failures).toMatchObject({ cause: "timeout", failed: 51 });
		const list = (failures as FailureReport).failures;
		expect(list.map((f) => f.name)).toEqual(NAMES);
		expect(list.every((f) => f.timedOut)).toBe(true);
		expect(list[0]).toMatchObject({ file: "tests/x/f0.test.ts", firstLine: "this test timed out after 20000ms.", ms: 20000.41 });
		expect(list[50]).toMatchObject({ file: "tests/x/f48.test.ts" });
		// The files to run again, each once: one per four tests here.
		expect(failures).toMatchObject({ timedOutFiles: Array.from({ length: 13 }, (_, i) => `tests/x/f${i * 4}.test.ts`), filesKnown: true });
		expect(list[7]).toMatchObject({ firstLine: "this test timed out after 60000ms." });
	});

	test("bun's list of the failing tests at the end: each test once; timeouts only, inconclusive; one assertion, fail", async () => {
		const only = await recorded("recap");
		expect(only.record).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
		expect((only.failures as FailureReport).failures.map((f) => f.name)).toEqual(NAMES);
		// The list names no file: each test has the one it was printed under before.
		expect((only.failures as FailureReport).failures.map((f) => f.file)).toEqual(NAMES.map((_, i) => `tests/x/f${i - (i % 4)}.test.ts`));
		expect(only.failures).toMatchObject({ timedOutFiles: Array.from({ length: 13 }, (_, i) => `tests/x/f${i * 4}.test.ts`), filesKnown: true });
		const mixed = await recorded("recapMixed");
		expect(mixed.record.outcome).toBe("fail");
		expect(mixed.record.summary).toContain("(2701 pass, 51 fail; 50 timed out): math > adds: error: expect(received).toBe(expected)");
		expect((mixed.failures as FailureReport).failures.length).toBe(51);
		expect((mixed.failures as FailureReport).failures.at(-1)).toEqual({ name: "math > adds", file: "tests/x/real.test.ts", firstLine: "error: expect(received).toBe(expected)", timedOut: false, ms: 0.31 });
	});

	test("a hook over its limit is a timeout too", async () => {
		const { record, failures } = await recorded("hook");
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
		expect((failures as FailureReport).failures[0]).toMatchObject({ name: "(unnamed)", timedOut: true, firstLine: "a beforeEach/afterEach hook timed out for this test." });
	});

	test("one real assertion among 50 timeouts: fail, the assertion first in the summary", async () => {
		const { record, failures } = await recorded("mixed");
		expect(record.outcome).toBe("fail");
		expect(record.cause).toBeUndefined();
		expect(record.summary).toStartWith("test: failed, exit 1 (2701 pass, 51 fail; 50 timed out): math > adds: error: expect(received).toBe(expected)");
		expect(record.summary).toContain("50 timed out");
		expect(failures).toMatchObject({ cause: "failure", failed: 51 });
		const list = (failures as FailureReport).failures;
		expect(list.length).toBe(51);
		expect(list.find((f) => !f.timedOut)).toEqual({ name: "math > adds", file: "tests/x/real.test.ts", firstLine: "error: expect(received).toBe(expected)", timedOut: false, ms: 0.31 });
	});

	test("an output cut before bun's summary: fail, as before", async () => {
		const { record, failures } = await recorded("cut");
		expect(record.outcome).toBe("fail");
		expect(record.reach).toBeNull();
		expect(failures).toBeNull();
	});

	test("only the report's end (fewer failing tests named than bun counted): fail, the ones named kept", async () => {
		const { record, failures } = await recorded("headless");
		expect(record.outcome).toBe("fail");
		expect(failures).toMatchObject({ cause: "failure", failed: 51 });
		expect((failures as FailureReport).failures.length).toBe(11);
	});

	test("forged timeout markers around a real assertion: fail", async () => {
		const { record, failures } = await recorded("forged");
		expect(record.outcome).toBe("fail");
		expect(failures).toMatchObject({ cause: "failure" });
	});

	test("errors outside the tests (`1 error`) are not timeouts: fail", async () => {
		const { record, failures } = await recorded("errors");
		expect(record.outcome).toBe("fail");
		expect(failures).toMatchObject({ cause: "failure", errors: 1 });
	});
});
