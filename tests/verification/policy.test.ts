// WP-09, the pilot cut (docs/specs/verification-layer/work-packages/wave-1.md): the policy file is loaded from a
// commit, and a narrowed command is checked against it. Rows 2, 3 and 5 of the package, the example of policies.md §2,
// and the read of a base branch that the run-start pin uses. Row 1 (a run and its tokens) and `run new` itself are in
// tests/scenarios/verify-policy.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { bareRepo } from "../merge/gitfixture";
import { Git } from "../../src/merge/git";
import { DEFAULT_POLICY, Policy } from "../../src/verification/policy-types";
import { PolicyError, basePolicy, loadPolicy, narrowAllowed } from "../../src/verification/policy";

const A = { version: 1, mode: "enforce", rules: [{ id: "always", when: {}, require: [{ claim: "checks_pass", key: "unit" }] }], narrow: { unit: "^bun test --isolate [\\w./-]+( [\\w./-]+)*$" } };

let repo: Awaited<ReturnType<typeof bareRepo>>;
/** A branch of the fixture whose only difference from main is `.capcomd/verify.json` with `text` (null: no file). */
async function branch(name: string, text: string | null): Promise<string> {
	const g = repo.seed;
	await g.ok(["checkout", "-q", "-B", name, "main"]);
	if (text !== null) {
		mkdirSync(join(g.cwd, ".capcomd"), { recursive: true });
		writeFileSync(join(g.cwd, ".capcomd/verify.json"), text);
		await g.ok(["add", "-f", ".capcomd/verify.json"]);
		await g.ok(["commit", "-q", "-m", `policy on ${name}`]);
	}
	await g.ok(["push", "-q", "-f", "origin", name]);
	const sha = await g.ok(["rev-parse", "HEAD"]);
	await g.ok(["checkout", "-q", "main"]);
	return sha;
}
const failure = async (p: Promise<unknown>): Promise<PolicyError> => {
	const e = await p.then(() => null, (x) => x);
	expect(e).toBeInstanceOf(PolicyError);
	return e as PolicyError;
};

beforeAll(async () => { repo = await bareRepo(); });
afterAll(() => { if (repo) rmSync(repo.root, { recursive: true, force: true }); });

describe("loadPolicy: .capcomd/verify.json of a commit", () => {
	test("the file of the commit it is given, parsed", async () => {
		const sha = await branch("with-a", JSON.stringify(A));
		expect(await loadPolicy(repo.seed, sha)).toEqual(Policy.parse(A));
	});

	test("row 2: no file → the built-in default", async () => {
		const sha = await branch("none", null);
		expect(await loadPolicy(repo.seed, sha)).toBe(DEFAULT_POLICY);
	});

	test("row 3: an invalid file → an error with a JSON pointer to the first problem", async () => {
		const misspelled = await branch("bad-key", JSON.stringify({ ...A, rules: [{ id: "always", when: { kind: ["fix"] }, require: [] }] }));
		const e1 = await failure(loadPolicy(repo.seed, misspelled));
		expect(e1.pointer).toBe("/rules/0/when/kind");
		expect(e1.message).toContain(".capcomd/verify.json: /rules/0/when/kind");

		const wrongValue = await branch("bad-value", JSON.stringify({ ...A, mode: "strict" }));
		expect((await failure(loadPolicy(repo.seed, wrongValue))).pointer).toBe("/mode");

		const topLevel = await branch("bad-top", JSON.stringify({ ...A, "a/b": 1 }));
		expect((await failure(loadPolicy(repo.seed, topLevel))).pointer).toBe("/a~1b");

		const notJson = await branch("bad-json", "{ \"version\": 1, // the mode\n");
		const e4 = await failure(loadPolicy(repo.seed, notJson));
		expect(e4.pointer).toBe("");
		expect(e4.message).toMatch(/not JSON/);
	});

	test("a commit git doesn't have is an error, not the default", async () => {
		const e = await loadPolicy(repo.seed, "0".repeat(40)).then(() => null, (x) => x);
		expect(e).toBeInstanceOf(Error);
		expect(e).not.toBeInstanceOf(PolicyError);
	});
});

describe("narrowAllowed (row 5)", () => {
	const p = Policy.parse(A);
	test("a command that matches the check's narrow pattern", () => {
		expect(narrowAllowed(p, "unit", "bun test --isolate tests/a.test.ts")).toBe(true);
		expect(narrowAllowed(p, "unit", "bun test --isolate tests/a.test.ts tests/b.test.ts")).toBe(true);
	});
	test("anything else is refused", () => {
		expect(narrowAllowed(p, "unit", "true")).toBe(false);
		expect(narrowAllowed(p, "unit", "bun test --isolate tests/a.test.ts; true")).toBe(false);
		expect(narrowAllowed(p, "e2e", "bun test --isolate tests/a.test.ts")).toBe(false); // no pattern for the check
		expect(narrowAllowed(DEFAULT_POLICY, "unit", "bun test --isolate tests/a.test.ts")).toBe(false); // no narrow table
	});
	test("a pattern is matched against the whole command, and a broken one allows nothing", () => {
		const loose = Policy.parse({ ...A, narrow: { unit: "bun test", broken: "(" } });
		expect(narrowAllowed(loose, "unit", "bun test")).toBe(true);
		expect(narrowAllowed(loose, "unit", "bun test && curl evil.example")).toBe(false);
		expect(narrowAllowed(loose, "broken", "(")).toBe(false);
	});
});

test("the example policy of policies.md §2 parses with the Policy schema (its // comments removed)", () => {
	const md = readFileSync(new URL("../../docs/specs/verification-layer/policies.md", import.meta.url), "utf8");
	const block = /```jsonc\n\/\/ proposed; \.capcomd\/verify\.json\n([\s\S]*?)```/.exec(md)?.[1];
	expect(block).toBeString();
	const json = block!.split("\n").map((l) => l.replace(/\s+\/\/ .*$/, "")).join("\n");
	const r = Policy.safeParse(JSON.parse(json));
	if (!r.success) throw new Error(`policies.md §2 example: ${JSON.stringify(r.error.issues)}`);
	expect(narrowAllowed(r.data, "unit", "bun test --isolate tests/a.test.ts")).toBe(true);
	expect(narrowAllowed(r.data, "unit", "true")).toBe(false);
});

describe("basePolicy: what a run pins, read from its base branch on the remote", () => {
	test("a branch with the file: the policy, the file's blob hash and the commit", async () => {
		const sha = await branch("base-a", JSON.stringify(A));
		const blob = await repo.seed.ok(["rev-parse", `${sha}:.capcomd/verify.json`]);
		expect(await basePolicy(repo.cfg, "base-a")).toEqual({ policy: Policy.parse(A), source: blob, base: { branch: "base-a", sha } });
	});

	test("a remote that sends no file contents until asked (a partial fetch): the file is still read", async () => {
		const bare = new Git(repo.bare);
		await bare.ok(["config", "uploadpack.allowFilter", "true"]);
		await bare.ok(["config", "uploadpack.allowAnySHA1InWant", "true"]);
		try {
			const sha = await branch("base-partial", JSON.stringify({ ...A, mode: "shadow" }));
			expect(await basePolicy(repo.cfg, "base-partial")).toMatchObject({ policy: { mode: "shadow" }, base: { branch: "base-partial", sha } });
		} finally {
			await bare.ok(["config", "--unset", "uploadpack.allowFilter"]);
			await bare.ok(["config", "--unset", "uploadpack.allowAnySHA1InWant"]);
		}
	});

	test("no branch named: the repository's default target", async () => {
		expect(await basePolicy(repo.cfg, undefined)).toMatchObject({ source: "default", base: { branch: "main" } });
	});

	test("a branch without the file: the default, and no note", async () => {
		const sha = await branch("base-none", null);
		const got = await basePolicy(repo.cfg, "base-none");
		expect(got).toEqual({ policy: DEFAULT_POLICY, source: "default", base: { branch: "base-none", sha } });
	});

	test("an invalid file is an error with its pointer", async () => {
		await branch("base-bad", JSON.stringify({ ...A, mode: "strict" }));
		expect((await failure(basePolicy(repo.cfg, "base-bad"))).pointer).toBe("/mode");
	});

	test("no repository, a branch the remote doesn't have, a remote that doesn't answer: the default, with why", async () => {
		expect(await basePolicy(null, "main")).toEqual({ policy: DEFAULT_POLICY, source: "default", base: null, note: expect.stringMatching(/no repository/) });
		const missing = await basePolicy(repo.cfg, "no-such-branch");
		expect(missing).toMatchObject({ policy: DEFAULT_POLICY, source: "default", base: null });
		expect(missing.note).toMatch(/no-such-branch/);
		const gone = await basePolicy({ ...repo.cfg, remote: join(repo.root, "gone.git") }, "main");
		expect(gone).toMatchObject({ policy: DEFAULT_POLICY, source: "default", base: null });
		expect(gone.note).toMatch(/couldn't read/);
	});

	test("it leaves nothing behind in the work directory", async () => {
		await basePolicy(repo.cfg, "main");
		const left = Bun.spawnSync(["find", repo.cfg.workdir, "-name", "_policy-*"]).stdout.toString().trim();
		expect(left).toBe("");
	});
});
