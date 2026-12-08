// WP-11 (docs/specs/verification-layer/work-packages/wave-1.md), rows 1 to 6: the `red-green` verifier. A test is shown
// to fail on the base with the change's test files and to pass on the change; one that passes without the change fails
// the claim. Host mode, nothing faked below the verifier: a temporary git repository whose base has `add()` returning
// `a - b`, the change put on its target by WP-46's `integrate`, each run made by WP-46's `runCheck` in that worktree
// through the pipeline's `worktreeWorkspace` (which switches it to the overlay for the red run, and back), the tests
// run by the real `bun test`, the record written through WP-04's store and writer under one temporary directory.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { bareRepo, withoutEngine } from "../merge/gitfixture";
import { taskBranch } from "../../src/merge/config";
import { integrate, releaseWorktree, runCheck } from "../../src/merge/direct";
import { hostGit } from "../../src/merge/host-git";
import type { Claim } from "../../packages/plugin/src/shapes";
import type { VerifierContext } from "../../packages/plugin/src/verifier";
import { strengthsOf } from "../../src/verification/fold";
import { overlayCommit } from "../../src/verification/overlay";
import { gitDiff, worktreeWorkspace } from "../../src/verification/pipeline";
import { runVerifierSafely } from "../../src/verification/registry";
import { openStore, type Evidence, type EvidenceStore } from "../../src/verification/store";
import { evidenceWriter } from "../../src/verification/writer";
import { allowedCheck, redGreenVerifier } from "../../src/verification/verifiers/red-green";

type Repo = Awaited<ReturnType<typeof bareRepo>>;
type Files = Record<string, string | null>;

/** A runner that prints what bun test prints, for the red set's arithmetic: `old > always broken` fails on both trees;
 *  `add > adds` (when `$1` is `both`) fails only without the fix. It exits 0 with the fix, whatever it printed. */
const FAKE_SH = `echo "(fail) old > always broken [0.10ms]"
if grep -q "a + b" add.ts; then echo " 1 pass"; echo " 1 fail"; echo "Ran 2 tests across 1 file. [1.00ms]"; exit 0; fi
[ "$1" = both ] && echo "(fail) add > adds [0.10ms]"
echo " 0 pass"; echo " 2 fail"; echo "Ran 2 tests across 1 file. [1.00ms]"; exit 1
`;
/** `sh t.sh <test file>`: the rows that are not about bun's own output "run" a test file without starting bun (this
 *  file is in test:fast, beside tests that are timed): a test of `add(2, 3)` passes when add.ts adds, one that expects
 *  `true` always passes, and what it prints is what bun test prints. Rows 1, 2 and 3 run the real `bun test`. */
const T_SH = `f=$1
[ -f "$f" ] || { echo "error: no test file $f"; echo " 0 pass"; echo " 1 fail"; echo "Ran 1 tests across 1 file. [1.00ms]"; exit 1; }
if grep -q "expect(true)" "$f" || grep -q "a + b" add.ts; then echo " 1 pass"; echo " 0 fail"; echo "Ran 1 tests across 1 file. [1.00ms]"; exit 0; fi
echo "error: expect(received).toBe(expected)"; echo "(fail) add > adds [0.10ms]"; echo " 0 pass"; echo " 1 fail"; echo "Ran 1 tests across 1 file. [1.00ms]"; exit 1
`;
/** The base: `add()` is wrong, and there is no test of it (`old.test.ts` is another test, which one change deletes). */
const BASE: Files = {
	"add.ts": "export const add = (a: number, b: number) => a - b;\n",
	"notes.txt": "base\n",
	"old.test.ts": `import { expect, test } from "bun:test";\ntest("is old", () => { expect(true).toBe(true); });\n`,
	"t.sh": T_SH,
	// A runner whose output is not parsed: the exit code is all it says.
	"quiet.sh": "sh t.sh add.test.ts >/dev/null 2>&1\n",
	// Row 6: what a file the fix changes (and that is no test) says during the run.
	"probe.sh": 'echo "notes: $(cat notes.txt)"\nsh t.sh add.test.ts\n',
	"fake.sh": FAKE_SH,
	// Row 4: a program that is there only with the fix: without it the shell answers 127.
	"needs.sh": "if [ -f helper.txt ]; then echo ok; else capcomd-no-such-helper; fi\n",
};
const FIX: Files = { "add.ts": "export const add = (a: number, b: number) => a + b;\n", "notes.txt": "fixed\n", "helper.txt": "here\n" };
const REAL_TEST = `import { describe, expect, test } from "bun:test";\nimport { add } from "./add";\ndescribe("add", () => { test("adds", () => { expect(add(2, 3)).toBe(5); }); });\n`;
const TRUE_TEST = `import { expect, test } from "bun:test";\ntest("is true", () => { expect(true).toBe(true); });\n`;
/** The operator's checks, by name. `unit` may be narrowed to test files (the policy's `narrow`). */
const CHECKS: Record<string, string> = { unit: "bun test", t: "sh t.sh", quiet: "sh quiet.sh", probe: "sh probe.sh", fake: "sh fake.sh", needs: "sh needs.sh", missing: "capcomd-no-such-tool add.test.ts" };
const POLICY = { testGlobs: ["**/*.test.ts"], protected: [], narrow: { unit: "bun test [\\w./-]+", t: "sh t\\.sh [\\w./-]+", fake: "sh fake\\.sh \\w+" } };

withoutEngine();
const saved = { checks: process.env.CAPCOMD_CHECKS, bunOptions: process.env.BUN_OPTIONS };
const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
let tmp: string;
// The checks run on this host whatever sandbox the shell that runs the tests names. BUN_OPTIONS: `bun test --isolate`
// hands its own flags to its children in it, and a check's `bun test <file>` then answers `Script not found "test"`.
beforeAll(() => { process.env.CAPCOMD_CHECKS = "host"; delete process.env.BUN_OPTIONS; tmp = mkdtempSync(join(tmpdir(), "capcomd-red-green-")); });
afterAll(() => { restore("CAPCOMD_CHECKS", saved.checks); restore("BUN_OPTIONS", saved.bunOptions); rmSync(tmp, { recursive: true, force: true }); });

let n = 0;
let store: EvidenceStore;
/** One repository for the file, with the base on its main: each case pushes its change as a branch of its own and is
 *  integrated in a worktree of its own, in the one clone (`RUN`'s) the cases share. */
let repo: Repo;
const RUN = "rg";
let held: string[] = [];
let outputFiles: string[] = [];
beforeAll(async () => {
	repo = await bareRepo();
	await commit(repo, BASE, "the base");
	await repo.seed.ok(["push", "-q", "origin", "HEAD:main"]);
}, 60_000);
afterAll(() => { if (repo) rmSync(repo.root, { recursive: true, force: true }); });
// A fresh store per test, so the file can run in any order.
beforeEach(() => { store = openStore(join(tmp, `case-${++n}`)); });
afterEach(async () => {
	try { for (const w of held) await releaseWorktree(w); }
	finally {
		for (const f of outputFiles) rmSync(f, { force: true });
		held = []; outputFiles = [];
	}
});

async function commit(r: Repo, files: Files, message: string) {
	for (const [path, text] of Object.entries(files)) {
		const file = join(r.seed.cwd, path);
		if (text === null) rmSync(file, { force: true });
		else { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
	}
	await r.seed.ok(["add", "-A"]);
	await r.seed.ok(["commit", "-q", "-m", message]);
}

/** The change `change` on the base, put on the target in a worktree, with a workspace over it. `id` names the case:
 *  its branch, and a file of its own in the change, so no two cases have the same tree (a pass one case's run left in
 *  the clone is never another's). */
async function integrated(id: string, change: Files, o: { failRun?: (nth: number) => boolean } = {}) {
	const r = repo, runId = RUN;
	const req = { runId, taskId: id, branch: taskBranch(runId, id), target: "main" };
	await r.seed.ok(["checkout", "-q", "-f", "-B", `change-${id}`, "main"]);
	await commit(r, { ...change, "case.txt": `${id}\n` }, `the change of ${id}`);
	await r.seed.ok(["push", "-q", "-f", "origin", `HEAD:refs/heads/${req.branch}`]);
	await r.seed.ok(["checkout", "-q", "-f", "main"]);
	const i = await integrate(r.cfg, req, `${runId}-merge`);
	if (!i.ok) throw new Error(`integrate: ${JSON.stringify(i)}`);
	held.push(i.worktree);
	const git = hostGit(i.worktree);
	const treeOf = async (sha: string) => (await git.ok(["rev-parse", `${sha}^{tree}`])).trim();
	const subject = { tree: i.tree, commit: i.taskSha, baseTree: await treeOf(i.targetSha), targetSha: i.targetSha };
	/** Each run: the command, and the tree the worktree was at. */
	const ran: Array<{ command: string; tree: string }> = [];
	const workspace = worktreeWorkspace(i, subject, store, async (command) => {
		ran.push({ command, tree: await treeOf("HEAD") });
		if (o.failRun?.(ran.length)) throw new Error("the checks sandbox went away");
		const result = await runCheck(i.worktree, { ...req, testCommand: command });
		let whole = result.output;
		if (result.outputFile) { outputFiles.push(result.outputFile); whole = readFileSync(result.outputFile, "utf8"); }
		return { ...result, whole };
	}, git);
	return { r, i, git, subject, ran, workspace, treeOf, diff: await gitDiff(git, i.targetSha, i.sha) };
}

/** A `fails_without_change` claim with `command` verified on `change`: the records it left. */
async function verified(id: string, change: Files, command: string, o: { params?: Record<string, unknown>; failRun?: (nth: number) => boolean } = {}) {
	const runId = RUN;
	const w = await integrated(id, change, o);
	const claim: Claim = { claimId: "clm-red", kind: "fails_without_change", key: "", statement: "the change's tests fail without the change", origin: "task", madeBy: null, params: { command, ...o.params } };
	const verifier = redGreenVerifier({ checks: () => CHECKS, output: (ref) => { const b = store.readBlob(ref.digest); return b ? Buffer.from(b).toString("utf8") : null; } });
	const d = verifier.describe();
	const ctx: VerifierContext = {
		runId, vfyId: "vfy-1", subject: w.subject, claims: [claim], task: null, acceptance: null, diff: w.diff, policy: POLICY, workspace: w.workspace,
		evidence: evidenceWriter(store, { runId, vfyId: "vfy-1", verifier: { name: d.name, version: d.version, kind: d.kind }, subject: w.subject, environment: { envId: "unprobed", place: "host", checkout: "worktree" } }),
		prior: [], signal: new AbortController().signal, deadline: new Date(Date.now() + 60_000).toISOString(), heartbeat: () => {},
	};
	expect(verifier.applies(ctx)).toBe(true);
	const { evidenceIds } = await runVerifierSafely(verifier, ctx);
	const records = store.listRecords(runId);
	// Whatever happened, the worktree is the verification's own tree again, and nothing of the overlay is left.
	expect((await w.git.ok(["rev-parse", "HEAD"])).trim()).toBe(w.i.sha);
	expect((await w.git.ok(["status", "--porcelain"])).trim()).toBe("");
	const gitDir = (await w.git.ok(["rev-parse", "--absolute-git-dir"])).trim();
	expect(readdirSync(gitDir).filter((f) => f.startsWith("capcomd-overlay"))).toEqual([]);
	return { ...w, record: records[0]!, records, evidenceIds };
}
const text = (e: Evidence, name: string) => Buffer.from(store.readBlob(e.artifacts.find((a) => a.name === name)!.digest)!).toString("utf8");
const strengths = (e: Evidence) => strengthsOf(e, { authors: [], authorFamilies: [], sameFamilyOk: false }, "fails_without_change");

describe("red-green verifier: the change's tests fail without the change", () => {
	test("it is the kernel's `red-green` verifier for fails_without_change: contrast, stage 2", () => {
		const d = redGreenVerifier({ checks: () => CHECKS, output: () => null }).describe();
		expect(d).toMatchObject({ name: "red-green", kind: "contrast", claimKinds: ["fails_without_change"], stage: 2, needs: ["git", "exec"] });
	});

	test("1. a real fix with a real test: pass, sensitivity red_green naming the test, two artifacts (red, green)", async () => {
		const { record, records, evidenceIds, ran, subject, treeOf, i } = await verified("rg-real", { ...FIX, "add.test.ts": REAL_TEST }, "bun test add.test.ts");
		expect(records.length).toBe(1);
		expect(evidenceIds).toEqual([record.evidenceId]);
		expect(record).toMatchObject({ outcome: "pass", origin: "runner", claimIds: ["clm-red"], verifier: { name: "red-green" }, sensitivity: { kind: "red_green" } });
		expect(record.cause).toBeUndefined();
		expect(record.sensitivity.detail).toContain("1 red on base+tests, green on the change");
		expect(record.sensitivity.detail).toContain("add > adds");
		expect(record.artifacts.map((a) => a.name).sort()).toEqual(["green.txt", "red.txt"]);
		expect(text(record, "red.txt")).toContain("(fail) add > adds");
		expect(text(record, "green.txt")).toContain("1 pass");
		// The record's recipe is the red run's: the base with the change's test files on it.
		expect(record.recipe).toEqual({ command: "bun test add.test.ts", cwd: ".", tree: subject.baseTree!, overlay: { fromTree: subject.tree, paths: ["add.test.ts"] }, envKeys: [], timeoutMs: 0 });
		expect(record.excerpt).toContain("(fail) add > adds");
		expect(strengths(record)).toEqual(["reproduced", "discriminating"]);
		expect(store.verifySeal(record)).toBe(true);
		// Green first, on the verification's own tree; then red, on another one (so a pass kept for the first is not
		// reused for the second: the two runs have the same command).
		expect(ran.map((x) => x.command)).toEqual(["bun test add.test.ts", "bun test add.test.ts"]);
		expect(ran[0]!.tree).toBe(subject.tree);
		expect(ran[1]!.tree).not.toBe(subject.tree);
		expect(ran[1]!.tree).not.toBe(subject.baseTree);
		expect(ran[1]!.tree).toBe((await overlayCommit(hostGit(i.worktree), i.targetSha, { fromTree: subject.tree, paths: ["add.test.ts"] })).tree);
		expect(await treeOf("HEAD")).toBe(subject.tree);
	}, 60_000);

	test("1b. the same with a runner whose output is not parsed: pass, sensitivity none, `red by exit code only`", async () => {
		const { record } = await verified("rg-quiet", { ...FIX, "add.test.ts": REAL_TEST }, "sh quiet.sh");
		expect(record).toMatchObject({ outcome: "pass", sensitivity: { kind: "none", detail: "red by exit code only" }, reach: null });
		expect(record.artifacts.map((a) => a.name).sort()).toEqual(["green.txt", "red.txt"]);
		// Neither reproduced nor discriminating: a rule that requires one stays open.
		expect(strengths(record)).toEqual([]);
	}, 60_000);

	test("1b. a test that fails on the base and still fails on the change is not in the red set", async () => {
		const { record } = await verified("rg-set", { ...FIX, "add.test.ts": REAL_TEST }, "sh fake.sh both");
		expect(record).toMatchObject({ outcome: "pass", sensitivity: { kind: "red_green" }, reach: { units: 1 } });
		expect(record.sensitivity.detail).toContain("1 red on base+tests, green on the change: add > adds");
		expect(record.sensitivity.detail).not.toContain("always broken");
	}, 60_000);

	test("1b. only tests that still fail on the change are red: fail, `red for a reason the change does not fix`", async () => {
		const { record } = await verified("rg-same", { ...FIX, "add.test.ts": REAL_TEST }, "sh fake.sh");
		expect(record).toMatchObject({ outcome: "fail", sensitivity: { kind: "none" } });
		expect(record.summary).toContain("red for a reason the change does not fix");
	}, 60_000);

	test("2. a real fix with a test that asserts true: fail, `passes without the change`", async () => {
		const { record, ran } = await verified("rg-true", { ...FIX, "add.test.ts": TRUE_TEST }, "bun test add.test.ts");
		expect(record).toMatchObject({ outcome: "fail", sensitivity: { kind: "none" } });
		expect(record.cause).toBeUndefined();
		expect(record.summary).toContain("passes without the change");
		expect(ran.length).toBe(2);
		expect(record.artifacts.map((a) => a.name).sort()).toEqual(["green.txt", "red.txt"]);
	}, 60_000);

	test("3. no fix with a real test: fail, `not green on the change`, and no red run", async () => {
		const { record, ran } = await verified("rg-nofix", { "add.test.ts": REAL_TEST }, "bun test add.test.ts");
		expect(record).toMatchObject({ outcome: "fail" });
		expect(record.summary).toContain("not green on the change");
		expect(ran.length).toBe(1);
		expect(record.artifacts.map((a) => a.name)).toEqual(["green.txt"]);
		expect(record.excerpt).toContain("(fail) add > adds");
	}, 60_000);

	test("4. the runner missing on the change: inconclusive/environment, never a fail", async () => {
		const { record, ran } = await verified("rg-missing", { ...FIX, "add.test.ts": REAL_TEST }, "capcomd-no-such-tool add.test.ts");
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "environment" });
		expect(record.summary).toContain("on the change");
		expect(ran.length).toBe(1);
	}, 60_000);

	test("4. a program missing in the red run only (exit 127): inconclusive/environment, not `red`", async () => {
		const { record, ran } = await verified("rg-127", { ...FIX, "add.test.ts": REAL_TEST }, "sh needs.sh");
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "environment", sensitivity: { kind: "none" } });
		expect(record.summary).toContain("on the base with the change's tests");
		expect(ran.length).toBe(2);
		expect(text(record, "red.txt")).toContain("capcomd-no-such-helper");
	}, 60_000);

	test("5. `rm -rf /` is not a check nor an allowed narrowing of one: refused before anything runs", async () => {
		const { record, records, ran } = await verified("rg-refused", { ...FIX, "add.test.ts": REAL_TEST }, "rm -rf /");
		expect(ran).toEqual([]);
		expect(records.length).toBe(1);
		expect(record).toMatchObject({ outcome: "not_run", cause: "skipped_by_policy", recipe: null, artifacts: [] });
		expect(record.summary).toContain("not one of the run's checks or an allowed narrowing of one");
		// A check verbatim, or a command the check's `narrow` pattern matches whole: nothing else.
		expect(allowedCheck(POLICY, CHECKS, "bun test")).toBe("unit");
		expect(allowedCheck(POLICY, CHECKS, "bun test tests/add.test.ts")).toBe("unit");
		expect(allowedCheck(POLICY, CHECKS, "sh quiet.sh")).toBe("quiet");
		expect(allowedCheck(POLICY, CHECKS, "rm -rf /")).toBeNull();
		expect(allowedCheck(POLICY, CHECKS, "bun test add.test.ts; rm -rf /")).toBeNull();
		expect(allowedCheck(POLICY, CHECKS, "bun test add.test.ts && sh quiet.sh")).toBeNull();
		expect(allowedCheck({}, CHECKS, "bun test add.test.ts")).toBeNull();
		// A pattern for a check the run does not have allows nothing.
		expect(allowedCheck({ narrow: { other: ".*" } }, CHECKS, "rm -rf /")).toBeNull();
	}, 60_000);

	test("6. the overlay copies only testPaths: a file the fix changes that is no test has its base content in the red run", async () => {
		const { record, subject } = await verified("rg-overlay", { ...FIX, "add.test.ts": REAL_TEST }, "sh probe.sh");
		expect(record).toMatchObject({ outcome: "pass", sensitivity: { kind: "red_green" } });
		expect(record.recipe?.overlay).toEqual({ fromTree: subject.tree, paths: ["add.test.ts"] });
		expect(text(record, "red.txt")).toContain("notes: base");
		expect(text(record, "red.txt")).not.toContain("notes: fixed");
		expect(text(record, "green.txt")).toContain("notes: fixed");
	}, 60_000);

	test("6. the overlay tree: the base's files, the change's test files, and a test the change deleted is gone", async () => {
		const w = await integrated("rg-tree", { ...FIX, "add.test.ts": REAL_TEST, "old.test.ts": null });
		const { commit: sha, tree } = await overlayCommit(w.git, w.i.targetSha, { fromTree: w.subject.tree, paths: ["add.test.ts", "old.test.ts"] });
		expect(await w.treeOf(sha)).toBe(tree);
		const show = async (path: string) => (await w.git.run(["show", `${sha}:${path}`])).stdout;
		expect(await show("add.test.ts")).toBe(REAL_TEST);
		expect(await show("add.ts")).toBe(BASE["add.ts"]!);
		expect(await show("notes.txt")).toBe("base\n");
		const names = (await w.git.ok(["ls-tree", "-r", "--name-only", sha])).split("\n").filter(Boolean);
		expect(names).not.toContain("old.test.ts");
		expect(names).not.toContain("helper.txt");
		// Made without touching the checkout.
		expect((await w.git.ok(["rev-parse", "HEAD"])).trim()).toBe(w.i.sha);
		expect((await w.git.ok(["status", "--porcelain"])).trim()).toBe("");
	}, 60_000);

	test("testPaths default to the test files the change adds or modifies; a change with none says so and runs no red", async () => {
		const { record, ran } = await verified("rg-notest", FIX, "sh fake.sh both");
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "vacuous" });
		expect(record.summary).toContain("adds or modifies no test file");
		expect(ran).toEqual([]);
		// Named in the claim, they are what is overlaid.
		const named = await verified("rg-named", { ...FIX, "checks/add_test.ts": REAL_TEST.replace("./add", "../add") }, "sh t.sh checks/add_test.ts", { params: { testPaths: ["checks/add_test.ts"] } });
		expect(named.record).toMatchObject({ outcome: "pass", sensitivity: { kind: "red_green" }, recipe: { overlay: { paths: ["checks/add_test.ts"] } } });
	}, 60_000);

	test("the red run's machinery failing: inconclusive/infrastructure, and the worktree is the change's again", async () => {
		const { record, ran } = await verified("rg-broken", { ...FIX, "add.test.ts": REAL_TEST }, "sh t.sh add.test.ts", { failRun: (nth) => nth === 2 });
		expect(ran.length).toBe(2);
		expect(record).toMatchObject({ outcome: "inconclusive", cause: "infrastructure" });
		expect(record.summary).toContain("the checks sandbox went away");
	}, 60_000);
});
