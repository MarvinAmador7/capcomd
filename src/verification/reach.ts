// How much work a check's output says it did (docs/specs/verification-layer/model.md §6). One runner is known: bun
// test, whose report ends with a summary of one count per line (" 3 pass", " 1 skip", " 0 fail", " 1 expect() calls",
// "Ran 5 tests across 1 file. [13.00ms]"), coloured on a terminal, and names each failing test on a line of its own
// ("(fail) outer > inner > name [0.10ms]"; "✗ name [0.10ms]" when coloured). Read from bun 1.4.3's output; an output
// with no such summary is not counted (null), never guessed.
import { stripAnsi } from "../auth/interactive";

/** `units`: tests executed (passed and failed; skipped and todo tests did not run). `failedNames`: the failing tests, as
 *  the runner names them. Several runs in one output are added. */
export interface Units { units: number; passed: number; failed: number; failedNames: string[]; runner: "bun" }

const PASS = /^\s*(\d+) pass$/;
const FAIL = /^\s*(\d+) fail$/;
/** Any line of the summary's counts ("1 skip", "1 todo", "2 expect() calls", "1 snapshots, …"). */
const COUNT = /^\s*\d+ \S/;
const FAILED = /^(?:\(fail\)|✗) (.+?)(?: \[\d+(?:\.\d+)?m?s\])?$/;

/**
 * The summary is a "N pass" line with a "N fail" line among the count lines right after it: a lone "N pass" a test
 * printed is not one. What it cannot tell: a test that prints the whole summary itself, or a "(fail) name" line (the
 * tests' prints and the runner's report are one text here).
 */
export function parseUnits(output: string): Units | null {
	const lines = stripAnsi(output).split(/\r?\n/);
	let passed = 0, failed = 0, found = false;
	for (let i = 0; i < lines.length; i++) {
		const pass = PASS.exec(lines[i]!);
		if (!pass) continue;
		for (let j = i + 1; j < lines.length && COUNT.test(lines[j]!); j++) {
			const fail = FAIL.exec(lines[j]!);
			if (!fail) continue;
			passed += Number(pass[1]); failed += Number(fail[1]); found = true;
			i = j;
			break;
		}
	}
	if (!found) return null;
	const failedNames = lines.map((l) => FAILED.exec(l)?.[1]).filter((n): n is string => !!n);
	return { units: passed + failed, passed, failed, failedNames, runner: "bun" };
}

/** One failing test: its name as the runner gives it; `firstLine`: for a timeout, bun's marker ("this test timed out
 *  after 20000ms."), else the first error line bun printed before its "(fail)" line ("" when none); `ms`: how long it
 *  ran, as printed; `file`: the test file, as bun names it in the header it prints before that file's failures
 *  ("tests/a.test.ts", relative to where bun ran), null when none was printed before it. */
export interface TestFailure { name: string; file: string | null; firstLine: string; timedOut: boolean; ms?: number }
/** Every failing test of a bun test run (complete, in the order printed) and why the run failed: `timeout` when every
 *  failing test failed by its own time limit (or a hook's) and nothing else failed; `failure` otherwise. `failed`: bun's
 *  count; `errors`: its count of errors outside any test; `parallel`: a `--parallel` run, where bun prints a test's error
 *  text out of step with its "(fail)" line, so a non-timeout's `firstLine` is only the nearest error before it;
 *  `timedOutFiles`: the distinct files of the tests that timed out, in the order printed; `filesKnown`: every test that
 *  timed out has its file. */
export interface FailureReport {
	cause: "timeout" | "failure"; failed: number; errors: number; parallel: boolean; failures: TestFailure[]; timedOutFiles: string[]; filesKnown: boolean;
}

/** The line bun prints right after the "(fail)" line of a test that ran out of time (bun 1.4.3). */
const TIMED_OUT = /^ {2}\^ (this test timed out after \d+ms\.|a beforeEach\/afterEach hook timed out for this test\.)$/;
/** How bun begins an error it prints: "error: …", a bare "error" (a thrown non-Error), "TypeError: …". */
const ERROR = /^(?:error|[A-Z]\w*(?:Error|Exception))(?::|$)/;
const ERRORS = /^\s*(\d+) errors?$/;
/** bun's line before it lists the failing tests again, at the end of a run of several files. */
const RECAP = /^\d+ tests? failed:$/;
const LIST = /^\d+ tests? (?:failed|skipped|todo):$/;
const RAN = /^Ran \d+ tests? across \d+ files?\./;
/** `bun run`'s own last line when the script it ran exited nonzero. */
const SCRIPT_EXIT = /^error: script ".*" exited with code \d+$/;
/** Bun prefixes file headers with ::group:: on GitHub Actions. Only the path belongs in a retry. */
const FILE = /^(?:::group::)?(\S.*\.(?:test|spec|_test|_spec)\.[cm]?[jt]sx?):$/;
const DURATION = /\[(\d+(?:\.\d+)?)(m?s)\]$/;

/**
 * The failing tests of a bun test run, or null when nothing says any failed (no summary: an output cut before it, or
 * not bun's; or 0 fail and no errors). The failing tests are the ones bun lists again at the end of a run of several
 * files ("19 tests failed:", then each "(fail)" line), else every "(fail)" line. A timeout only when all of these hold,
 * else a failure: each of them has bun's timeout marker on the next line; they are exactly as many as bun counted; no error
 * line anywhere (an assertion's or a throw's, wherever a parallel run printed it), no error outside a test; nothing but
 * `bun run`'s exit line after the last summary.
 * What it can tell: a test cannot add lines that make a real failure a timeout (its assertion's error line stays, and
 * a forged "(fail)" pair is one more than bun counted). What it cannot: whether a timed-out test would have passed or
 * hangs for a reason in the change (a deadlock is a timeout here too); a command that ran after the tests, failed and
 * printed nothing at all. Unmatched inline failures are retained even if a later list omits them.
 */
export function failureReport(output: string): FailureReport | null {
	const units = parseUnits(output);
	if (!units) return null;
	const lines = stripAnsi(output).split(/\r?\n/);
	const failures: TestFailure[] = [];
	// `unhandled`: the dashed lines left to pass of an "# Unhandled error" block (its error is no test's own).
	// `recap`: where in `failures` bun's own list at the end begins (-1: none).
	let counted = 0, blocks = 0, errorLines = 0, lastRan = -1, blockError = "", unhandled = 0, recap = -1;
	let file: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const e = ERRORS.exec(line);
		if (e) counted += Number(e[1]);
		if (RAN.test(line)) lastRan = i;
		if (/^# Unhandled error/.test(line)) { blocks++; unhandled = 2; continue; }
		if (unhandled && /^-+$/.test(line)) { unhandled--; continue; }
		const header = FILE.exec(line);
		if (header) { file = header[1]!; blockError = ""; }
		// bun's lists at the end ("12 tests skipped:", "2 tests failed:") name no file.
		if (LIST.test(line)) file = null;
		if (RECAP.test(line)) { recap = failures.length; blockError = ""; continue; }
		if (ERROR.test(line) && !SCRIPT_EXIT.test(line)) { errorLines++; if (!blockError && !unhandled) blockError = line.trim(); continue; }
		const failed = FAILED.exec(line);
		if (!failed) continue;
		const d = DURATION.exec(line);
		const ms = d ? Number(d[1]) * (d[2] === "s" ? 1000 : 1) : undefined;
		const marker = TIMED_OUT.exec(lines[i + 1] ?? "");
		failures.push({ name: failed[1]!, file, firstLine: marker ? marker[1]! : blockError, timedOut: !!marker, ...(ms !== undefined ? { ms } : {}) });
		blockError = "";
		if (marker) i++;
	}
	// With bun's list at the end, it is the failing tests; each takes its file (and a non-timeout its first line) from
	// where it was printed before, one for one (tests of one name in several files are told apart only by count).
	if (recap >= 0) {
		const inline = failures.splice(0, recap);
		for (const f of failures) {
			const at = inline.findIndex((x) => x.name === f.name && x.timedOut === f.timedOut);
			const was = at < 0 ? undefined : inline.splice(at, 1)[0]!;
			f.file = was?.file ?? null;
			if (!f.timedOut) f.firstLine = was?.firstLine ?? "";
		}
		// A partial or fabricated recap cannot erase a counterexample, including a failure in an earlier suite.
		failures.unshift(...inline);
	}
	const late = failures.filter((f) => f.timedOut);
	const timedOutFiles = [...new Set(late.map((f) => f.file).filter((f): f is string => !!f))];
	const errors = Math.max(counted, blocks);
	if (units.failed === 0 && errors === 0) return null;
	const after = lastRan < 0 ? [] : lines.slice(lastRan + 1).filter((l) => l.trim() && !SCRIPT_EXIT.test(l.trim()));
	const timeout = units.failed > 0 && failures.length === units.failed && failures.every((f) => f.timedOut) && errorLines === 0 && errors === 0 && after.length === 0;
	return { cause: timeout ? "timeout" : "failure", failed: units.failed, errors, parallel: /^bun test .*\d+x PARALLEL/m.test(stripAnsi(output)), failures, timedOutFiles, filesKnown: late.every((f) => f.file !== null) };
}
