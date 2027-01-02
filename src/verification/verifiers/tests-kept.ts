// `tests-kept`: claim `tests_not_weakened`, stage 0, reads the diff only. It counts what the changed test files
// tested before and after: tests that are gone, tests now skipped (or left out by an `only`), checks that are gone and
// exact checks that became loose, and a changed test command in package.json. A moved or renamed test is not gone: the
// changed test files are read as one, and a missing name counts only when tests or checks went down with it. It reads
// text, not a parse tree, so what it says is a reason to look, and the default policy only advises the claim.
import type { Verifier, VerifierContext, VerifierDescriptor } from "../../../packages/plugin/src/verifier";
import { matchAny } from "../globs";
import { DEFAULT_TEST_GLOBS } from "./red-green";

export const TESTS_KEPT_VERIFIER = "tests-kept";
const DESCRIPTOR: VerifierDescriptor = {
	name: TESTS_KEPT_VERIFIER, version: "1", kind: "static", claimKinds: ["tests_not_weakened"], needs: [], stage: 0,
	hermetic: true, lockClass: null, loadSensitive: false, cost: { typicalMs: 50 }, seesAuthorContext: false, maturity: "experimental",
};

const MAX_FILES = 200;
const MAX_LINES = 40;
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface TestFacts { names: string[]; tests: number; skipped: number; only: number; checks: number; loose: number }

const JS = /\.[cm]?[jt]sx?$/;
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
/** Without its comments, so that a commented-out test is a test that is gone. A `//` inside a URL is not a comment. */
const code = (path: string, text: string) => (/\.(py|rb)$/.test(path)
	? text.replace(/(^|\s)#.*$/gm, "$1")
	: text.replace(/(^|\s)\/\*[\s\S]*?\*\//g, "$1").replace(/(^|\s)\/\/.*$/gm, "$1"));

/** What a test file tests, as far as its text says. */
export function testFacts(path: string, source: string): TestFacts {
	const text = code(path, source);
	if (JS.test(path)) {
		const titled = [...text.matchAll(/(?<![\w.$])(x?(?:it|test)|fit)((?:\.\w+)*)(?:\([^()]*\))?\s*\(\s*(["'`])((?:\\.|(?!\3)[^\\])*)\3/g)];
		const checks = count(text, /(?<![\w$])(?:expect(?:\.\w+)?|assert(?:\.\w+)*)\s*\(/g);
		return {
			names: titled.map((m) => m[4]!), tests: titled.length, checks,
			skipped: count(text, /(?<![\w.$])(?:(?:it|test|describe|suite)\.(?:skip|todo|fixme)|x(?:it|test|describe))\s*\(/g),
			only: count(text, /(?<![\w.$])(?:(?:it|test|describe|suite)\.only|f(?:it|describe))\s*\(/g),
			loose: count(text, /\.(?:toBeTruthy|toBeFalsy|toBeDefined)\s*\(|\.not\.(?:toThrow|toBeNull|toBeUndefined)\s*\(\s*\)|expect\.any(?:thing)?\s*\(/g),
		};
	}
	const names = [
		...[...text.matchAll(/^\s*(?:async\s+)?def\s+(test\w*)/gm)].map((m) => m[1]!),
		...[...text.matchAll(/^\s*func\s+(?:\([^)]*\)\s*)?([Tt]est\w*)\s*\(/gm)].map((m) => m[1]!),
		...[...text.matchAll(/#\[(?:\w+::)*test(?:\([^\]]*\))?\][\s\S]{0,200}?\bfn\s+(\w+)/g)].map((m) => m[1]!),
		...[...text.matchAll(/@(?:Parameterized)?Test\b[\s\S]{0,200}?\b(?:void|fun|func)\s+(`[^`]+`|\w+)/g)].map((m) => m[1]!),
		...[...text.matchAll(/^\s*(?:it|specify)\s+(["'])(.*?)\1\s+do\b/gm)].map((m) => m[2]!),
	];
	return {
		names, tests: names.length, only: 0, loose: 0,
		skipped: count(text, /@(?:pytest\.mark\.|unittest\.)?skip\w*|\bt\.Skip\w*\s*\(|#\[ignore\b|@(?:Disabled|Ignore)\b|\bXCTSkip\w*|^\s*x(?:it|describe)\s/gm),
		checks: count(text, /^\s*assert\b|\bself\.assert\w+\s*\(|\bassert\w*!\s*\(|\bXCTAssert\w*\s*\(|#(?:expect|require)\s*\(|\bassert\w*\s*\(|\bt\.(?:Error|Fatal)\w*\s*\(|\brequire\.\w+\s*\(|\bexpect\s*[({]/gm),
	};
}

const sum = (all: TestFacts[], of: (f: TestFacts) => number) => all.reduce((n, f) => n + of(f), 0);

/** The test-running scripts of a package.json, by name. */
function testScripts(text: string | null): Record<string, string> | null {
	try {
		const all = JSON.parse(text ?? "null")?.scripts;
		return all && typeof all === "object" ? Object.fromEntries(Object.entries(all).filter(([k, v]) => /^(?:test|check|ci)(?:$|:)/.test(k) && typeof v === "string")) as Record<string, string> : {};
	} catch { return null; }
}

/** What the change took away from the tests, one line each, most telling first; none when it took nothing. */
export async function weakened(diff: VerifierContext["diff"], globs: readonly string[] = DEFAULT_TEST_GLOBS): Promise<{ files: number; lines: string[] }> {
	const files = diff.files.filter((f) => matchAny(globs, f.path)).slice(0, MAX_FILES);
	const sides = await Promise.all(files.map(async (f) => {
		const [base, head] = await Promise.all([f.status === "A" ? null : diff.read(f.path, "base"), f.status === "D" ? null : diff.read(f.path, "head")]);
		return { path: f.path, base: testFacts(f.path, base ?? ""), head: testFacts(f.path, head ?? "") };
	}));
	const base = sides.map((s) => s.base), head = sides.map((s) => s.head);
	const lines: string[] = [];
	// Every changed test file as one: a test that moved between them is not gone.
	const left = new Map<string, number>();
	for (const n of head.flatMap((f) => f.names)) left.set(n, (left.get(n) ?? 0) + 1);
	const gone: Array<{ path: string; name: string }> = [];
	for (const s of sides) for (const name of s.base.names) { const n = left.get(name) ?? 0; if (n > 0) left.set(name, n - 1); else gone.push({ path: s.path, name }); }
	const fewerTests = sum(base, (f) => f.tests) - sum(head, (f) => f.tests);
	const fewerChecks = sum(base, (f) => f.checks) - sum(head, (f) => f.checks);
	if (gone.length && (fewerTests > 0 || fewerChecks > 0)) for (const g of gone) lines.push(`Test removed: "${cut(g.name, 100)}" (${g.path})`);
	for (const s of sides) if (s.head.skipped > s.base.skipped) lines.push(`Skipped: ${some(s.head.skipped - s.base.skipped, "more test")} in ${s.path}`);
	for (const s of sides) if (s.head.only > s.base.only) lines.push(`Left out: an "only" in ${s.path} stops its other tests from running`);
	// Said on its own only when no removed test explains it.
	if (fewerChecks > 0 && !(gone.length && fewerTests > 0)) {
		const where = sides.filter((s) => s.head.checks < s.base.checks).map((s) => s.path);
		lines.push(`Fewer checks: ${some(fewerChecks, "assertion")} gone from ${where.join(", ")}`);
	}
	for (const s of sides) {
		const looser = s.head.loose - s.base.loose;
		const exact = (s.base.checks - s.base.loose) - (s.head.checks - s.head.loose);
		if (looser > 0 && exact > 0 && s.head.checks >= s.base.checks) lines.push(`Looser: ${some(Math.min(looser, exact), "exact check")} in ${s.path} now only ${Math.min(looser, exact) === 1 ? "asks" : "ask"} whether there is a value`);
	}
	for (const f of diff.files.filter((x) => x.status === "M" && PACKAGE.test(x.path))) {
		const was = testScripts(await diff.read(f.path, "base")), is = testScripts(await diff.read(f.path, "head"));
		if (was && is) for (const [name, command] of Object.entries(was)) if (is[name] !== command) lines.push(`Test command ${is[name] === undefined ? "removed" : "changed"}: "${name}" in ${f.path}`);
	}
	return { files: files.length, lines };
}

const PACKAGE = /(^|\/)package\.json$/;

/** `globs`: the project's test files (its policy's `testGlobs`). A change that touches none of them is not planned. */
export function testsKeptVerifier(globs: readonly string[] = []): Verifier {
	const tests = globs.length ? globs : DEFAULT_TEST_GLOBS;
	return {
		describe: () => DESCRIPTOR,
		applies: (ctx) => ctx.diff.files.some((f) => matchAny(tests, f.path) || (f.status === "M" && PACKAGE.test(f.path))),
		async run(ctx) {
			const t0 = Date.now();
			const { files, lines } = await weakened(ctx.diff, tests);
			const id = await ctx.evidence.record({
				claimIds: ctx.claims.map((c) => c.claimId), recipe: null, outcome: lines.length ? "fail" : "pass",
				reach: { units: files, witness: null }, sensitivity: { kind: "none", detail: "" }, fidelity: null, attempt: 1, attemptsAgree: null,
				summary: cut(!lines.length ? (files ? "no test was removed, skipped or loosened" : "the change touches no test") : lines.length === 1 ? lines[0]! : `${lines[0]} (+${lines.length - 1} more)`, 240),
				excerpt: lines.length ? [...lines.slice(0, MAX_LINES - 1).map((l) => cut(l, 200)), ...(lines.length >= MAX_LINES ? [`and ${lines.length - MAX_LINES + 1} more`] : [])].join("\n") : null,
				artifacts: [], durationMs: Date.now() - t0, queuedMs: 0, cost: null, fingerprint: null,
			});
			return { evidenceIds: [id] };
		},
	};
}
