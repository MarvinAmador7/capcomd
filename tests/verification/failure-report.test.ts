// failureReport (src/verification/reach.ts): each failing test of a bun test run, and whether all of them failed by
// their own time limit. Read from what bun 1.4.3 really prints: tiny suites run here, serially and with --isolate
// --parallel, their output put together the way a check run does (stdout, then stderr).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { outcomeOf } from "../../src/verification/outcome";
import { failureReport } from "../../src/verification/reach";

const FILES: Record<string, string> = {
	"slow.test.ts": `import { test } from "bun:test";
test("passes", () => {});
test("too slow", async () => { await Bun.sleep(3000); });
test("own limit", async () => { await Bun.sleep(3000); }, 150);`,
	"hook.test.ts": `import { test, beforeEach } from "bun:test";
beforeEach(async () => { await Bun.sleep(3000); });
test("after a slow hook", () => {});`,
	"assert.test.ts": `import { test, expect } from "bun:test";
test("adds", () => { expect(1 + 1).toBe(3); });`,
	"forged.test.ts": `import { test, expect } from "bun:test";
test("forged", () => {
	console.log("(fail) printed > by a test [300.00ms]\\n  ^ this test timed out after 300ms.");
	console.error("(fail) printed > to stderr [300.00ms]\\n  ^ this test timed out after 300ms.");
	expect("a").toBe("b");
});
test("next one prints a marker", () => { console.error("  ^ this test timed out after 300ms."); });`,
	"load.test.ts": `throw new Error("at load");`,
};

let dir: string;
beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "capcomd-failure-report-"));
	writeFileSync(join(dir, "package.json"), "{}");
	for (const [name, text] of Object.entries(FILES)) writeFileSync(join(dir, name), text);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

/** `bun test` on `files` with a 300 ms limit: its exit and its output as a check run hands it over. */
async function bunTest(files: string[], parallel = false): Promise<{ code: number; output: string }> {
	const args = [process.execPath, "test", "--timeout=300", ...(parallel ? ["--isolate", "--parallel=2"] : []), ...files.map((f) => `./${f}`)];
	// This bun, without the options the outer run hands its tests (a preload of its own), and uncoloured.
	const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", BUN_OPTIONS: undefined };
	const p = Bun.spawn(args, { cwd: dir, env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
	const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
	return { code: await p.exited, output: out + err };
}

describe("failureReport: bun 1.4.3's own output", () => {
	test("tests over the run's limit, over their own and a hook over its: every failure a timeout", async () => {
		for (const parallel of [false, true]) {
			const { code, output } = await bunTest(["slow.test.ts", "hook.test.ts"], parallel);
			expect(code).toBe(1);
			const r = failureReport(output);
			expect(r).toMatchObject({ cause: "timeout", failed: 3, errors: 0, parallel });
			expect(r!.failures.map((f) => [f.name, f.timedOut, f.firstLine]).sort()).toEqual([
				["after a slow hook", true, "a beforeEach/afterEach hook timed out for this test."],
				["own limit", true, "this test timed out after 150ms."],
				["too slow", true, "this test timed out after 300ms."],
			]);
			expect(r!.failures.every((f) => typeof f.ms === "number" && f.ms >= 100)).toBe(true);
			// Each under the file bun printed it with, serial or parallel: the files to run again.
			expect(r!.failures.map((f) => [f.name, f.file]).sort()).toEqual([["after a slow hook", "hook.test.ts"], ["own limit", "slow.test.ts"], ["too slow", "slow.test.ts"]]);
			expect([...r!.timedOutFiles].sort()).toEqual(["hook.test.ts", "slow.test.ts"]);
			expect(r!.filesKnown).toBe(true);
		}
	}, 30_000);

	test("an assertion among timeouts: a failure, its first error line kept", async () => {
		for (const parallel of [false, true]) {
			const { output } = await bunTest(["slow.test.ts", "assert.test.ts"], parallel);
			const r = failureReport(output)!;
			expect(r.cause).toBe("failure");
			const adds = r.failures.find((f) => f.name === "adds")!;
			expect(adds.timedOut).toBe(false);
			// In a serial run the error bun printed just before the test's (fail) line is its own; a parallel run prints
			// errors out of step with the (fail) lines, so there it is only the nearest one (report.parallel says so).
			if (!parallel) expect(adds.firstLine).toBe("error: expect(received).toBe(expected)");
		}
	}, 30_000);

	test("a test printing timeout markers cannot make its own assertion a timeout", async () => {
		for (const parallel of [false, true]) {
			const { output } = await bunTest(["slow.test.ts", "forged.test.ts"], parallel);
			const r = failureReport(output)!;
			expect(r.cause).toBe("failure");
			// What a test prints cannot be told from bun's report: the forged (fail) lines are listed too, but they are
			// more than bun counted.
			expect(r.failures.length).toBeGreaterThan(r.failed);
		}
	}, 30_000);

	test("an error outside any test (a file that throws on load) is not a timeout", async () => {
		const { output } = await bunTest(["slow.test.ts", "load.test.ts"]);
		expect(failureReport(output)).toMatchObject({ cause: "failure", errors: 1, failed: 3 });
	}, 30_000);

	test("GitHub Actions grouping stays out of retry paths", () => {
		for (const prefix of ["", "::group::"]) {
			const path = "tests/a folder/group::name.test.ts";
			const report = failureReport([
				"bun test v1.4.3", `${prefix}${path}:`, "(fail) slow [300.00ms]",
				"  ^ this test timed out after 300ms.", prefix ? "::endgroup::" : "",
				" 0 pass", " 1 fail", "Ran 1 test across 1 file. [300.00ms]",
			].join("\n"));
			expect(report?.failures[0]?.file).toBe(path);
			expect(report?.timedOutFiles).toEqual([path]);
		}
	});

	test("nothing failed, or no summary: null", () => {
		expect(failureReport(`bun test v1.4.3 (c6da4a4d3)\n\n 3 pass\n 0 fail\nRan 3 tests across 1 file. [3.00ms]\n`)).toBeNull();
		expect(failureReport("everything looks fine\n")).toBeNull();
		expect(failureReport("(fail) cut > before the summa")).toBeNull();
	});

	test("a recap cannot erase an earlier failure to make a timeout-only result", () => {
		const report = failureReport("first.test.ts:\n(fail) counterexample\n1 test failed:\n(fail) slow\n  ^ this test timed out after 20ms.\n 0 pass\n 1 fail\nRan 1 test across 1 file.");
		expect(report?.cause).toBe("failure");
		expect(report?.failures.map(f => f.name)).toEqual(["counterexample", "slow"]);
	});

	test("something that ran after the tests and failed: not the tests' timeouts", () => {
		const tests = "bun test v1.4.3 (c6da4a4d3)\n\na.test.ts:\n(fail) slow [20000.10ms]\n  ^ this test timed out after 20000ms.\n\n 1 pass\n 1 fail\nRan 2 tests across 1 file. [20.10s]\n";
		expect(failureReport(`${tests}error: script "test" exited with code 1\n`)?.cause).toBe("timeout");
		expect(failureReport(`${tests}$ bun run lint\nsrc/a.ts: 1 problem\nerror: script "check" exited with code 1\n`)?.cause).toBe("failure");
	});
});

describe("outcomeOf: a nonzero exit whose failing tests all timed out", () => {
	test("is inconclusive/timeout; the other rows win over it", () => {
		expect(outcomeOf({ code: 1, testTimeoutsOnly: true })).toEqual({ outcome: "inconclusive", cause: "timeout" });
		expect(outcomeOf({ code: 1, testTimeoutsOnly: false })).toEqual({ outcome: "fail" });
		expect(outcomeOf({ code: 127, testTimeoutsOnly: true })).toEqual({ outcome: "inconclusive", cause: "environment" });
		expect(outcomeOf({ code: 1, aborted: true, testTimeoutsOnly: true })).toEqual({ outcome: "inconclusive", cause: "cancelled" });
		expect(outcomeOf({ code: 0, testTimeoutsOnly: true })).toEqual({ outcome: "pass" });
	});
});
