// The re-run of a check whose failing tests all ran out of time (stage 1 of docs/designs/verification-gate-under-load.md,
// as the owner approved it): each test file whose tests timed out is run again, alone, once, automatically, with the
// check's own runner and flags, in the same place. Pure: which files, what command, and what the second attempt says.
//
// The command comes from the project's own definition of the check, never from its output (which the tests print
// into): the check's `&&` steps, each `bun run <script>` read from the worktree's package.json, down to the one
// `bun test` it runs. That step is run again with every flag it had (its `--timeout` above all: bun's own 5 s default
// would be a new, shorter limit), its path filters replaced by the one file (`./file`, which bun reads as a path, not
// a filter). Anything it cannot read that way is not re-run, and says why: the first attempt's answer stands.
import type { Cause, EvidenceOutcome } from "../../packages/plugin/src/shapes";
import { outcomeOf } from "./outcome";
import { failureReport, parseUnits, type FailureReport } from "./reach";

/** How a re-run's commands are made: `files` with their command each, or why there is none. */
export type RerunPlan = { files: Array<{ file: string; command: string }> } | { refused: string };

/** What the plan needs to know of the worktree: its package.json scripts, and whether a path is a file of the tree
 *  (tracked, so not one a test wrote). `prefix`: run the steps before the test step again (a place that keeps
 *  nothing between runs, a VM); on this Mac the worktree keeps what they did. */
export interface RerunInputs { command: string; report: FailureReport; scripts: Record<string, string>; isTreeFile: (file: string) => boolean; prefix: boolean }

/** A shell word that is an environment assignment ("A=1", "A="). */
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=\S*$/;
/** What the command may hold for its words to be split on spaces faithfully: no quotes, no other shell operators. */
const UNSAFE = /['"`\\|;<>()&\n]/;
/** A test file name, as bun finds them. */
const TEST_FILE = /\.(?:test|spec|_test|_spec)\.[cm]?[jt]sx?$/;
const BUN_TEST = /\bbun\s+test\b/;
const SAFE_PATH = /^[\w@+.-]+(?:\/[\w@+.-]+)*$/;
const MAX_DEPTH = 8;

type Step = { env: string[]; words: string[] };
const show = (s: Step) => [...s.env, ...s.words].join(" ");

/** The check's steps, every `bun run <script>` replaced by its script's steps (their assignments carried in). */
function stepsOf(command: string, scripts: Record<string, string>, env: string[], seen: string[]): Step[] | string {
	if (UNSAFE.test(command.replace(/&&/g, " "))) return `\`${command.trim().slice(0, 120)}\` uses quotes or shell operators other than &&`;
	const out: Step[] = [];
	for (const part of command.split("&&")) {
		const all = part.trim().split(/\s+/).filter(Boolean);
		if (!all.length) return "the check has an empty step";
		let i = 0;
		while (i < all.length && ASSIGN.test(all[i]!)) i++;
		const step = { env: [...env, ...all.slice(0, i)], words: all.slice(i) };
		if (!step.words.length) return "the check has a step that only sets variables";
		const [prog, sub, name, ...rest] = step.words;
		if (prog === "bun" && sub === "run" && name && !rest.length && Object.hasOwn(scripts, name)) {
			if (seen.includes(name) || seen.length >= MAX_DEPTH) return `the script ${name} runs itself`;
			const script = scripts[name]!;
			// A script it cannot split (a subshell, say) stays one step, run as it was: unless it runs bun test itself.
			if (UNSAFE.test(script.replace(/&&/g, " ")) && !BUN_TEST.test(script)) { out.push(step); continue; }
			const inner = stepsOf(script, scripts, step.env, [...seen, name]);
			if (typeof inner === "string") return inner;
			out.push(...inner);
		} else out.push(step);
	}
	return out;
}

/**
 * The command that runs `file` alone as the check ran its tests, or why there is none: the steps before its one `bun
 * test` step (when `prefix`), then that step with its assignments and flags as they are and `./file` for its paths.
 * A word right after a flag without `=` could be that flag's value: such a command is not re-run (`--flag=value` is).
 */
export function rerunCommand(command: string, scripts: Record<string, string>, file: string, prefix: boolean): { command: string; filters: string[] } | { refused: string } {
	const steps = stepsOf(command, scripts, [], []);
	if (typeof steps === "string") return { refused: steps };
	const tests = steps.map((s, i) => (s.words[0] === "bun" && s.words[1] === "test" ? i : -1)).filter((i) => i >= 0);
	if (tests.length !== 1) return { refused: tests.length ? `the check runs bun test ${tests.length} times` : "the check runs no bun test step" };
	const at = tests[0]!;
	const leaf = steps[at]!;
	const flags: string[] = [], filters: string[] = [];
	const args = leaf.words.slice(2);
	for (let i = 0; i < args.length; i++) {
		const w = args[i]!;
		if (w === "--") return { refused: "its bun test step has a `--`" };
		if (w.startsWith("-")) { flags.push(w); continue; }
		const prev = args[i - 1];
		if (prev?.startsWith("-") && !prev.includes("=")) return { refused: `in its bun test step, \`${w}\` could be the value of \`${prev}\` (write it ${prev}=${w})` };
		const path = w.replace(/^\.\//, "").replace(/\/+$/, "");
		if (!SAFE_PATH.test(path)) return { refused: `its bun test step has a path filter that is not a plain path: \`${w}\`` };
		filters.push(path);
	}
	const run = show({ env: leaf.env, words: ["bun", "test", ...flags, `./${file}`] });
	return { command: [...(prefix ? steps.slice(0, at).map(show) : []), run].join(" && "), filters };
}

/** The files to run again and their commands: every timed-out test has its file, each a test file of the tree that the
 *  check's own filters select, and the check's bun test step can be read (rerunCommand). */
export function rerunPlan(i: RerunInputs): RerunPlan {
	const { report } = i;
	if (report.cause !== "timeout") return { refused: "a test failed for another reason than its time limit" };
	if (!report.filesKnown || !report.timedOutFiles.length) return { refused: "bun's report does not name the file of every test that timed out" };
	const files: Array<{ file: string; command: string }> = [];
	for (const file of report.timedOutFiles) {
		const bad = file.startsWith("/") || file.split("/").includes("..") || file.split("/").includes("node_modules") || !SAFE_PATH.test(file) || !TEST_FILE.test(file);
		if (bad || !i.isTreeFile(file)) return { refused: `${file} is not a test file of the tree` };
		const c = rerunCommand(i.command, i.scripts, file, i.prefix);
		if ("refused" in c) return c;
		// bun's filters match a path's text: the file must be one of those the check ran.
		if (c.filters.length && !c.filters.some((f) => file.includes(f))) return { refused: `${file} is not among the paths the check's bun test step runs` };
		files.push({ file, command: c.command });
	}
	return { files };
}

/** One file's re-run, as the check run answered it: `whole` its whole output; `reused`: a pass of this very command on
 *  this tree, kept from before (the check runner's reuse), not run again. `error`: the run's machinery failed. */
export interface FileRun { file: string; command: string; code: number | null; timedOut: boolean; stage?: "setup" | "deps"; whole: string; ms: number; reused?: boolean; error?: string }

/** How one test went in an attempt: a failing test is named by bun; a test of a file that ran and is not named passed. */
export type TestAnswer = "passed" | "failed" | "timed out" | "not run";
export interface RerunTest { name: string; file: string; first: TestAnswer; second: TestAnswer }

/** The second attempt, file by file and as a whole. `tests`: every test named in either attempt for these files, with
 *  how it went in each; `disagreements`: the tests that passed in one attempt and failed in the other (a timeout is no
 *  answer); `agree`: there are none. */
export interface RerunVerdict {
	attempt: 2;
	outcome: EvidenceOutcome; cause?: Cause;
	files: Array<{ file: string; command: string; outcome: EvidenceOutcome; cause?: Cause; code: number | null; passed: number; failed: number; ms: number; reused?: boolean; error?: string }>;
	tests: RerunTest[]; disagreements: string[]; agree: boolean;
	/** The re-run files' reports (bun's failing tests in each), in order. */
	reports: Array<FailureReport | null>;
}

/** What one file's run says, by the same table as the check's first attempt (outcome.ts): exit 0 with tests run is a
 *  pass; failing tests that all ran out of time, `inconclusive/timeout`; any other failure, `fail`. */
function fileOutcome(r: FileRun): { outcome: EvidenceOutcome; cause?: Cause; report: FailureReport | null; passed: number; failed: number } {
	if (r.error) return { outcome: "inconclusive", cause: "infrastructure", report: null, passed: 0, failed: 0 };
	const end = { code: r.code, ...(r.stage ? { stage: r.stage } : {}), timedOut: r.timedOut };
	const ran = outcomeOf(end).outcome;
	const units = ran === "pass" || ran === "fail" ? parseUnits(r.whole) : null;
	const report = ran === "fail" ? failureReport(r.whole) : null;
	let { outcome, cause } = outcomeOf({ ...end, testTimeoutsOnly: report?.cause === "timeout" });
	// A pass that ran no test (or printed no count) shows nothing of the file.
	if (outcome === "pass" && !r.reused && !(units && units.units > 0)) { outcome = "inconclusive"; cause = "vacuous"; }
	return { outcome, ...(cause ? { cause } : {}), report, passed: units?.passed ?? 0, failed: units?.failed ?? 0 };
}

/** The second attempt's verdict: a failure in any file fails it (final); else any file that could not finish leaves it
 *  inconclusive (a timeout again: `timeout`); else every file passed, and so does the check. */
export function rerunVerdict(first: FailureReport, runs: FileRun[]): RerunVerdict {
	const files: RerunVerdict["files"] = [], tests: RerunTest[] = [], reports: Array<FailureReport | null> = [];
	for (const r of runs) {
		const o = fileOutcome(r);
		reports.push(o.report);
		files.push({ file: r.file, command: r.command, outcome: o.outcome, ...(o.cause ? { cause: o.cause } : {}), code: r.code, passed: o.passed, failed: o.failed, ms: r.ms, ...(r.reused ? { reused: true } : {}), ...(r.error ? { error: r.error } : {}) });
		const ran = o.outcome === "pass" || o.outcome === "fail" || (o.outcome === "inconclusive" && o.cause === "timeout" && !r.timedOut);
		const second = (name: string, left: Set<number>): TestAnswer => {
			const at = (o.report?.failures ?? []).findIndex((f, k) => left.has(k) && f.name === name);
			if (at < 0) return ran ? "passed" : "not run";
			left.delete(at);
			return o.report!.failures[at]!.timedOut ? "timed out" : "failed";
		};
		const left = new Set((o.report?.failures ?? []).map((_, k) => k));
		for (const f of first.failures.filter((x) => x.file === r.file)) tests.push({ name: f.name, file: r.file, first: "timed out", second: second(f.name, left) });
		// Failing now and not in the first attempt's failures: that file ran then, so the test passed then.
		for (const k of [...left]) { const f = o.report!.failures[k]!; tests.push({ name: f.name, file: r.file, first: "passed", second: f.timedOut ? "timed out" : "failed" }); }
	}
	const disagreements = tests.filter((t) => (t.first === "passed" && t.second === "failed") || (t.first === "failed" && t.second === "passed")).map((t) => t.name);
	const failed = files.find((f) => f.outcome === "fail");
	const open = files.find((f) => f.outcome !== "pass");
	const outcome: EvidenceOutcome = failed ? "fail" : open ? "inconclusive" : "pass";
	const cause = failed ? undefined : files.some((f) => f.outcome === "inconclusive" && f.cause === "timeout") ? "timeout" : open?.cause;
	return { attempt: 2, outcome, ...(cause ? { cause } : {}), files, tests, disagreements, agree: disagreements.length === 0, reports };
}

/** The second attempt in one line: what was re-run, and how it went. */
export function rerunSaid(v: RerunVerdict): string {
	const n = v.files.length;
	const what = `re-run alone (attempt 2) of the ${n} file${n === 1 ? "" : "s"} whose tests timed out`;
	const differ = v.agree ? "" : `; the attempts disagree on ${v.disagreements.join("; ")}`;
	if (v.outcome === "pass") return `${what}: passed (${v.files.map((f) => `${f.file}: ${f.passed} pass${f.reused ? ", reused" : ""}`).join("; ")})${differ}`;
	if (v.outcome === "fail") {
		const real = v.reports.flatMap((r) => r?.failures.filter((f) => !f.timedOut) ?? []);
		const f = v.files.find((x) => x.outcome === "fail")!;
		return `${what}: failed, ${f.file} exit ${f.code}${real.length ? `: ${real.map((x, i) => (i === 0 && x.firstLine ? `${x.name}: ${x.firstLine}` : x.name)).join("; ")}` : ""}${differ}`;
	}
	const again = v.tests.filter((t) => t.second === "timed out");
	if (v.cause === "timeout") return `${what}: could not finish: ${again.length} timed out again${again.length ? `: ${again.map((t) => t.name).join("; ")}` : ""}${differ}`;
	const f = v.files.find((x) => x.outcome !== "pass")!;
	return `${what}: could not finish: ${f.file}: ${f.error ? `the check could not be run: ${f.error}` : `inconclusive (${f.cause})`}${differ}`;
}

/** A re-run as the check's runner hands it to the `command` verifier: the files it will run again and what runs them
 *  (`run`: their runs, one at a time, and the verdict), or why there is none. */
export type Rerun = { files: string[]; run: () => Promise<RerunRun> } | { refused: string };
export interface RerunRun { verdict: RerunVerdict; runs: FileRun[] }
