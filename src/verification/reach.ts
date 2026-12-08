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
