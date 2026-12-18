import { test, expect } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newRun, world, trajectory, type World } from "./harness";
import { DEFAULT_POLICY } from "../../src/verification/policy-types";
import { evidenceStore } from "../../src/cli/commands/evidence";
import { stateDir } from "../../src/utils/home";

const files = ["first", "last"].map(name => ({ path: name + ".test.ts", cases: [[name]] }));
const checks = "bun test --isolate ./first.test.ts ./last.test.ts";

async function fixture(crash = false) {
	return world("case-proof", { CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_ANY_OS: "1", CAPCOMD_CHECKS_REUSE: "0" }, {
		killpoint: crash ? "verify.file_recorded" : undefined,
		envFor: async repo => {
			const g = repo.seed;
			mkdirSync(join(g.cwd, ".capcomd"), { recursive: true });
			writeFileSync(join(g.cwd, ".capcomd/verify.json"), JSON.stringify({
				...DEFAULT_POLICY, bunCases: { default: { version: 1, environment: "fixture-v1", independentFiles: true, files } },
			}));
			await g.ok(["add", "-f", ".capcomd/verify.json"]);
			await g.ok(["commit", "-qm", "Pin required Bun cases"]);
			await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
			return {};
		},
	});
}
async function push(w: World, name: string, last: string) {
	const g = w.repo.seed;
	await g.ok(["checkout", "-qb", name, "main"]);
	// The candidate cannot relax the base obligations.
	writeFileSync(join(g.cwd, ".capcomd/verify.json"), JSON.stringify(DEFAULT_POLICY));
	for (const [index, file] of files.entries()) {
		const body = index === 0 ? 'test("first", () => expect(1).toBe(1));' : last;
		writeFileSync(join(g.cwd, file.path), `import { test, expect, afterAll } from "bun:test";
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(join(w.dir, "count"))}, "${index}");
${body}`);
	}
	await g.ok(["add", "."]);
	await g.ok(["commit", "-qm", name]);
	await g.ok(["push", "-q", "origin", name]);
}
async function cleanup(w: World) {
	await w.stop();
	for (const dir of [w.repo.root, w.dir]) rmSync(dir, { recursive: true, force: true });
}
const verify = (run: string, branch: string) => ["verify", run, "--ref", branch, "--checks", checks, "--key", branch];
const review = (run: string, id: string) => ["run", "review", run, "--brief", "--vfy", id, "--require-cases"];

test("the base controls required cases, raw text cannot prove them, and an absent artifact invalidates the receipt", async () => {
	const w = await fixture();
	try {
		const run = await newRun(w);
		for (const [branch, body, outcome] of [
			["ok", 'test("last", () => {}); test("extra", () => {});', "passed"],
			["skipped", 'test.skip("last", () => {}); test("other", () => {});', "inconclusive"],
			["removed", 'test("other", () => {}); console.log(" 2 pass\\n 0 fail\\nRan 2 tests across 1 file.");', "inconclusive"],
			["failed", 'test("last", () => expect(false).toBe(true));', "failed"],
			["early", 'test("last", () => {}); afterAll(() => process.exit(0));', "inconclusive"],
		] as const) {
			await push(w, branch, body);
			const immediate = await w.cj([...verify(run, branch), "--require-cases"]);
			const v = immediate.j;
			if (v?.result?.outcome !== outcome) console.log(branch, v?.error ?? v?.result?.checks);
			expect(v.result.outcome).toBe(outcome);
			const proof = await w.cj(review(run, v.id));
			const good = outcome === "passed";
			expect(proof.code).toBe(good ? 0 : 1);
			expect(immediate.code).toBe(proof.code);
			expect(v.verification).toEqual(proof.j.review.verification);
			expect(proof.j.review.verification).toMatchObject({ verified: good, caseCoverage: good ? "complete" : "incomplete" });
			if (!good) continue;
			expect(proof.j.review.verification.caseCounts).toMatchObject({ files: 2, total: 3, passed: 3 });
			const record = evidenceStore().listRecords(run, { vfyId: v.id }).find(e => e.verifier.name === "command")!;
			const sha = record.artifacts.find(a => a.name === "cases.json")!.digest.slice(7);
			writeFileSync(join(stateDir(), "evidence", "blobs", "sha256", sha.slice(0, 2), sha), "{}");
			expect((await w.cj(review(run, v.id))).code).toBe(1);
		}
	} finally { await cleanup(w); }
}, 180_000);

test("a killed daemon resumes at the first untouched independent file without a second caller", async () => {
	const w = await fixture(true);
	try {
		const run = await newRun(w);
		await push(w, "recover", 'test("last", () => {});');
		const args = verify(run, "recover");
		const first = await w.cj(args);
		if (first.j?.result) console.log(first.j.result.checks);
		expect(await w.waitForKillpoint()).toBe(true);
		expect(readFileSync(join(w.dir, "count"), "utf8")).toBe("0");
		await w.restart(1000, null);
		const until = Date.now() + 90_000;
		const finished = () => trajectory(w, run, e => ["VERIFY_PASSED", "VERIFY_FAILED"].includes(e.type));
		let events = await finished();
		while (!events.length && Date.now() < until) { await Bun.sleep(500); events = await finished(); }
		expect(events.map(e => e.type)).toEqual(["VERIFY_PASSED"]);
		const proof = await w.cj(review(run, events[0]!.data.id));
		expect(proof.j.review.verification).toMatchObject({ verified: true, caseCoverage: "complete", caseCounts: { resumedFiles: 1, passed: 2 } });
		expect(readFileSync(join(w.dir, "count"), "utf8")).toBe("01");
	} finally { await cleanup(w); }
}, 240_000);
