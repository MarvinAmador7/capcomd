// The two verifiers that read a change alone: `tests-kept` (tests_not_weakened) and `scope` (scope_respected).
import { describe, expect, test } from "bun:test";
import type { VerifierContext } from "../../packages/plugin/src/verifier";
import { limited, outside, parseOwns, scopeVerifier } from "../../src/verification/verifiers/scope";
import { testFacts, testsKeptVerifier, weakened } from "../../src/verification/verifiers/tests-kept";

type Side = string | null;
/** A change, as [before, after] by path; null: the file isn't there. */
const change = (files: Record<string, [Side, Side]>): VerifierContext["diff"] => ({
	files: Object.entries(files).map(([path, [a, b]]) => ({ path, status: a === null ? "A" as const : b === null ? "D" as const : "M" as const, added: 1, removed: 1 })),
	read: async (path, side) => files[path]?.[side === "base" ? 0 : 1] ?? null,
});
const said = async (files: Record<string, [Side, Side]>) => (await weakened(change(files))).lines;
const T = (name: string, body = "expect(a()).toBe(1);") => `test("${name}", () => { ${body} });\n`;

describe("tests-kept", () => {
	test("says which tests are gone, skipped or left out", async () => {
		expect(await said({ "a.test.ts": [T("adds") + T("subtracts"), T("adds")] })).toEqual(['Test removed: "subtracts" (a.test.ts)']);
		expect(await said({ "a.test.ts": [T("adds"), null] })).toEqual(['Test removed: "adds" (a.test.ts)']);
		expect(await said({ "a.test.ts": [T("adds") + T("subtracts"), `${T("adds")}// ${T("subtracts")}`] })).toEqual(['Test removed: "subtracts" (a.test.ts)']);
		expect(await said({ "a.test.ts": [T("adds"), T("adds").replace("test(", "test.skip(")] })).toEqual(["Skipped: 1 more test in a.test.ts"]);
		expect(await said({ "a.test.ts": [T("adds"), T("adds").replace("test(", "test.only(")] })).toEqual(['Left out: an "only" in a.test.ts stops its other tests from running']);
	});
	test("says when a test asks for less", async () => {
		expect(await said({ "a.test.ts": [T("adds", "expect(a()).toBe(1); expect(b()).toBe(2);"), T("adds")] })).toEqual(["Fewer checks: 1 assertion gone from a.test.ts"]);
		expect(await said({ "a.test.ts": [T("adds"), T("adds", "expect(a()).toBeTruthy();")] })).toEqual(["Looser: 1 exact check in a.test.ts now only asks whether there is a value"]);
		const pkg = (test: string) => JSON.stringify({ scripts: { test, build: "x" } });
		expect(await said({ "package.json": [pkg("bun test"), pkg("bun test || true")] })).toEqual(['Test command changed: "test" in package.json']);
		expect(await said({ "package.json": ['{"scripts":{"build":"x"}}', '{"scripts":{"build":"y"}}'] })).toEqual([]);
	});
	test("a test that moved, was renamed, was added or got stricter is no reason to look", async () => {
		expect(await said({ "a.test.ts": [T("adds"), null], "b/a.test.ts": [null, T("adds")] })).toEqual([]);
		expect(await said({ "a.test.ts": [T("adds"), T("adds two numbers")] })).toEqual([]);
		expect(await said({ "a.test.ts": [T("adds"), T("adds") + T("more")], "src/a.ts": ["1", "2"] })).toEqual([]);
		expect(await said({ "a.test.ts": [T("adds", "expect(a()).toBeTruthy();"), T("adds")] })).toEqual([]);
		expect(await said({ "a.test.ts": [T("gets https://x.dev/a"), T("gets https://x.dev/a")] })).toEqual([]);
	});
	test("reads other languages' tests", () => {
		expect(testFacts("test_a.py", "def test_add():\n    assert add(1, 2) == 3\n# def test_old():\n@pytest.mark.skip\ndef test_b():\n    pass\n")).toMatchObject({ names: ["test_add", "test_b"], skipped: 1, checks: 1 });
		expect(testFacts("a_test.go", "func TestAdd(t *testing.T) {\n\tif add(1, 2) != 3 { t.Fatal(\"no\") }\n}\n")).toMatchObject({ names: ["TestAdd"], checks: 1 });
		expect(testFacts("tests/a.rs", "#[test]\n#[ignore]\nfn adds() { assert_eq!(add(1, 2), 3); }\n")).toMatchObject({ names: ["adds"], skipped: 1, checks: 1 });
		expect(testFacts("tests/ATest.kt", "@Test\nfun `adds two`() { assertEquals(3, add(1, 2)) }\n")).toMatchObject({ names: ["`adds two`"], checks: 1 });
	});
	test("records one answer for its claim", async () => {
		const wrote: any[] = [];
		const ctx = { claims: [{ claimId: "clm-1" }], policy: { testGlobs: [], protected: [] }, diff: change({ "a.test.ts": [T("x") + T("y"), ""] }), evidence: { record: async (e: any) => (wrote.push(e), "evd-1") } } as unknown as VerifierContext;
		await testsKeptVerifier().run(ctx);
		expect(wrote).toHaveLength(1);
		expect(wrote[0]).toMatchObject({ claimIds: ["clm-1"], outcome: "fail", summary: 'Test removed: "x" (a.test.ts) (+1 more)', excerpt: 'Test removed: "x" (a.test.ts)\nTest removed: "y" (a.test.ts)' });
	});
});

describe("scope", () => {
	test("owned files: globs, folders and commas in braces; nothing outside the repository", () => {
		expect(parseOwns("src/{a,b}/**, ./docs/ ,README.md")).toEqual(["src/{a,b}/**", "docs/", "README.md"]);
		for (const bad of ["", [], "/etc/x", "../other", [1], {}]) expect(() => parseOwns(bad)).toThrow(/owns takes/);
	});
	test("what the task doesn't own, or the policy denies, is outside", () => {
		const paths = ["src/a/x.ts", "src/b/y.ts", "docs/deep/z.md", ".github/ci.yml"];
		expect(outside(paths, { owns: ["src/a", "docs/"], deny: [".github/**"] })).toEqual({ denied: [".github/ci.yml"], stray: ["src/b/y.ts"] });
		expect(outside(paths, { allow: ["**"] })).toEqual({ denied: [], stray: [] });
		expect([limited(null, undefined), limited(["a"], undefined), limited(null, { deny: ["b"] })]).toEqual([false, true, true]);
	});
	test("records what strayed", async () => {
		const wrote: any[] = [];
		const run = (owns: string[]) => scopeVerifier(owns).run({ claims: [{ claimId: "clm-1" }], policy: { testGlobs: [], protected: [] }, diff: change({ "src/a.ts": ["1", "2"], "b.ts": ["1", "2"] }), evidence: { record: async (e: any) => (wrote.push(e), "evd-1") } } as unknown as VerifierContext);
		await run(["src/**"]);
		await run(["src/**", "b.ts"]);
		expect(wrote.map((w) => [w.outcome, w.summary])).toEqual([["fail", "Outside its task: b.ts"], ["pass", "stayed within its files"]]);
	});
});
