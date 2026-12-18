import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { BunRecipe } from "../../src/verification/policy-types";
import { retireProgress, runManaged, type ManagedCheck } from "../../src/verification/bun-recovery";
import { stateDir } from "../../src/utils/home";
import { observeFile, type Runner } from "../../src/verification/bun-runner";

const recipe: BunRecipe = { version: 1, independentFiles: true, environment: "fixture", files: [{ path: "a.test.ts", cases: [["outer", "a"]] }] };

test("reject unsafe file selections, empty lists and ambiguous manifests before running", () => {
	expect(BunRecipe.safeParse(recipe).success).toBe(true);
	const file = recipe.files[0]!;
	for (const files of [[], [file, file], [{ ...file, cases: [] }], [{ ...file, cases: [["a"], ["a"]] }],
		...["../a.test.ts", "/a.test.ts", "a.test.ts && true", "src/*.test.ts", "src/../a.test.ts"].map(path => [{ ...file, path }])])
		expect(BunRecipe.safeParse({ ...recipe, files }).success).toBe(false);
});

async function fixture(body: string, fn: (c: ManagedCheck, runner: Runner) => Promise<void>) {
	const cwd = mkdtempSync(join(tmpdir(), "g3-"));
	const c: ManagedCheck = { recipe, runId: randomUUID(), vfyId: randomUUID(), check: "unit", commit: "a", target: "b", tree: "c" };
	try {
		writeFileSync(join(cwd, "a.test.ts"), `import { describe, test, expect } from "bun:test";
import { appendFileSync } from "node:fs";
appendFileSync("seen", "x"); describe("outer", () => { ${body} });`);
		await fn(c, { cwd, tmp: cwd, bun: process.execPath, env: { HOME: cwd, PATH: process.env.PATH! } });
	} finally {
		retireProgress(c.runId, c.vfyId);
		rmSync(cwd, { recursive: true, force: true });
	}
}

test("a failing file stays failed on resume, a changed input or damaged checkpoint holds", async () => {
	await fixture('test("a", () => expect(0).toBe(1));', async (check, runner) => {
		const run = async (c = check) => (await runManaged(c, runner, 0)).report;
		expect((await run()).status).toBe("fail");
		expect((await run()).files[0]).toMatchObject({ status: "fail", resumed: true });
		for (const changed of [{ target: "moved" }, { tree: "moved" }, { commit: "moved" }, { recipe: { ...recipe, environment: "new" } }])
			expect((await run({ ...check, ...changed })).status).toBe("hold");
		const key = createHash("sha256").update(JSON.stringify([check.runId, check.vfyId])).digest("hex");
		const marker = join(stateDir(), "bun-progress", key, "0");
		writeFileSync(marker, readFileSync(marker, "utf8").replaceAll("fail", "pass"));
		expect((await run()).status).toBe("hold");
		expect(readFileSync(join(runner.cwd, "seen"), "utf8")).toBe("x");
	});
});

test("a real Bun timeout leaves a named unanswered case", async () => {
	await fixture('test("a", async () => { await Bun.sleep(200); }, 5);', async (_, runner) => {
		const { result } = await observeFile(recipe.files[0]!, runner, 0);
		expect(result).toMatchObject({ status: "hold", cases: [{ name: ["outer", "a"], status: "timeout" }] });
		expect(readdirSync(runner.cwd).some(name => name.startsWith("bun-observe-"))).toBe(false);
	});
});

test("fast processes drain final inspector events for both passing and failing assertions", async () => {
	await fixture('test("a", () => expect(process.env.BUN_CASE_ACTUAL).toBe("ok"));', async (_, runner) => {
		for (const actual of ["ok", "wrong", "ok", "wrong", "ok", "wrong", "ok", "wrong"]) {
			const { result } = await observeFile(recipe.files[0]!, { ...runner, env: { ...runner.env, BUN_CASE_ACTUAL: actual } }, 0);
			const status = actual === "ok" ? "pass" : "fail";
			expect(result).toMatchObject({ status, teardown: true, cases: [{ name: ["outer", "a"], status }] });
		}
	});
}, 20_000);
