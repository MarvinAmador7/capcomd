// WP-05, the pilot cut (docs/specs/verification-layer/work-packages/wave-1.md): `capcomd evidence list|show|cat|add`
// (evidence-store.md §7). Rows 4 and 5 of the package's acceptance test and its reviewer check (list and show print
// under 60 lines), on the real CLI: each case runs `bun src/cli/index.ts evidence …` with its own temporary
// CAPCOMD_HOME, whose store the test seeds. No engine and no daemon: the command reads the store.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { capcomd } from "../helpers/engine";
import { openStore, type EvidenceStore } from "../../src/verification/store";
import { evidenceWriter, type EvidenceDraft } from "../../src/verification/writer";

const RUN = "run-cli-1";
/** The run `add` writes to: the fixture above stays as it was seeded, whatever order the tests run in. */
const ADDED = "run-cli-add";
let home: string;
let savedHome: string | undefined;
let store: EvidenceStore;
/** The fixture's records, in the order written: 30 of one verification, the last a failure with two artifacts. */
const ids: string[] = [];
let failed: string;

const subject = { tree: "a".repeat(40), commit: "b".repeat(40), baseTree: "c".repeat(40), targetSha: "d".repeat(40) };
const draft = (over: Partial<EvidenceDraft> = {}): EvidenceDraft => ({
	claimIds: ["clm-0123456789abcdef"], recipe: { command: "bun test tests/x.test.ts", cwd: ".", tree: subject.tree, envKeys: ["PATH"], timeoutMs: 60_000 },
	outcome: "pass", reach: { units: 3, witness: "3 pass" }, sensitivity: { kind: "none", detail: "" },
	fidelity: null, attempt: 1, attemptsAgree: null, summary: "3 pass, 0 fail", excerpt: "3 pass\n0 fail", artifacts: [], durationMs: 1900, queuedMs: 0, cost: null, fingerprint: null,
	...over,
});
const cli = (...args: string[]) => capcomd(["evidence", ...args], { CAPCOMD_HOME: home });
const lines = (text: string) => text.replace(/\n$/, "").split("\n");

beforeAll(async () => {
	savedHome = process.env.CAPCOMD_HOME;
	home = mkdtempSync(join(tmpdir(), "capcomd-evidence-cli-"));
	process.env.CAPCOMD_HOME = home;
	// Where a CLI given this CAPCOMD_HOME keeps its state (src/utils/home.ts stateDir).
	store = openStore(join(home, "state"));
	const w = evidenceWriter(store, { runId: RUN, vfyId: "vfy-1", verifier: { name: "command", version: "1", kind: "command" }, subject, environment: { envId: "env-1", place: "host", checkout: "worktree" } });
	for (let i = 1; i <= 29; i++) ids.push(await w.record(draft({ attempt: i, summary: `attempt ${i}: 3 pass, 0 fail` })));
	const output = await w.artifact("output.txt", Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join("\n") + "\n", "text/plain");
	const junit = await w.artifact("junit.xml", "<testsuite/>\n", "application/xml");
	failed = await w.record(draft({
		attempt: 30, outcome: "fail", reach: { units: 1412, witness: "1,411 pass, 1 fail" }, summary: "1,411 pass, 1 fail: tests/x.test.ts > adds",
		excerpt: Array.from({ length: 40 }, (_, i) => (i === 5 ? "error: expected 3, got 4" : `excerpt line ${i + 1}`)).join("\n"), artifacts: [output, junit],
	}));
	ids.push(failed);
});
afterAll(() => {
	if (savedHome === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = savedHome;
	rmSync(home, { recursive: true, force: true });
});

describe("capcomd evidence list", () => {
	test("row 4: on a run with 30 records it prints 20 lines and the footer with the count", async () => {
		const r = await cli("list", RUN);
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: "" });
		const out = lines(r.stdout);
		expect(out.length).toBe(21);
		// One line per record, newest first.
		expect(out.slice(0, 20).map((l) => l.split(/\s+/)[0])).toEqual([...ids].reverse().slice(0, 20));
		expect(out[0]).toMatch(new RegExp(`^${failed}\\s+fail\\s.*\\bcommand\\b.*\\b1\\.9s\\b.*1,411 pass, 1 fail`));
		expect(out[1]).toMatch(/^evd-[0-9a-f]{16}\s+pass\s+R\s+command\b.*attempt 29: 3 pass, 0 fail$/);
		expect(out[20]).toStartWith("20 of 30. ");
		expect(out[20]).toContain("--failed");
		expect(out[20]).toContain("capcomd evidence show <id>");
		// The reviewer check: under 60 lines.
		expect(out.length).toBeLessThan(60);
	});

	test("--failed, --vfy, --claim and --limit narrow it; a short list has the count and no more", async () => {
		const r = await cli("list", RUN, "--failed");
		expect(r.code).toBe(0);
		expect(lines(r.stdout).length).toBe(2);
		expect(lines(r.stdout)[0]).toStartWith(failed);
		expect(lines(r.stdout)[1]).toStartWith("1 of 1. ");
		expect(lines((await cli("list", RUN, "--limit", "3")).stdout).at(-1)).toStartWith("3 of 30. ");
		expect(lines((await cli("list", RUN, "--vfy", "vfy-other")).stdout)).toEqual([`No evidence for ${RUN} matches.`]);
		expect(lines((await cli("list", RUN, "--claim", "clm-0123456789abcdef", "--limit", "2")).stdout).at(-1)).toStartWith("2 of 30. ");
		expect(lines((await cli("list", "run-none")).stdout)).toEqual(["No evidence for run-none."]);
	});

	test("--json is one relay.v1 envelope: the records without their excerpts, the count, and where the next page starts", async () => {
		const r = await cli("list", RUN, "--json", "--limit", "2");
		expect(r.code).toBe(0);
		const body = JSON.parse(r.stdout);
		expect(body).toMatchObject({ schema: "relay.v1", ok: true, runId: RUN, total: 30, next: ids[28] });
		expect(body.records.map((x: any) => x.evidenceId)).toEqual([ids[29], ids[28]]);
		expect("excerpt" in body.records[0]).toBe(false);
		const next = JSON.parse((await cli("list", RUN, "--json", "--limit", "2", "--cursor", body.next)).stdout);
		expect(next.records.map((x: any) => x.evidenceId)).toEqual([ids[27], ids[26]]);
	});

	test("no run, or an unknown subcommand, is a usage error", async () => {
		expect((await cli("list")).code).toBe(2);
		expect((await cli("frobnicate")).code).toBe(2);
	});
});

describe("capcomd evidence show", () => {
	test("prints the record, its outcome line and its excerpt, under 60 lines", async () => {
		const r = await cli("show", failed);
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: "" });
		const out = lines(r.stdout);
		expect(out.length).toBeLessThan(60);
		expect(Buffer.byteLength(r.stdout)).toBeLessThan(6 * 1024);
		expect(out[0]).toMatch(new RegExp(`^${failed}\\s+fail\\b.*\\bcommand\\b`));
		expect(r.stdout).toContain(RUN);
		expect(r.stdout).toContain("vfy-1");
		expect(r.stdout).toContain("origin runner");
		expect(r.stdout).toContain("1,411 pass, 1 fail: tests/x.test.ts > adds");
		expect(r.stdout).toContain("bun test tests/x.test.ts");
		expect(r.stdout).toContain("error: expected 3, got 4");
		expect(r.stdout).toContain("excerpt line 40");
		// Each artifact, and the command that reads it.
		expect(r.stdout).toContain(`capcomd evidence cat ${failed} output.txt`);
		expect(r.stdout).toContain("junit.xml");
	});

	test("--run-id narrows where it looks; --json is the record; an unknown id exits 3", async () => {
		expect((await cli("show", failed, "--run-id", RUN)).code).toBe(0);
		expect((await cli("show", failed, "--run-id", "run-other")).code).toBe(3);
		const body = JSON.parse((await cli("show", failed, "--json")).stdout);
		expect(body).toMatchObject({ schema: "relay.v1", ok: true, record: store.getRecord(RUN, failed) as any });
		const none = await cli("show", "evd-0000000000000000", "--json");
		expect(none.code).toBe(3);
		expect(JSON.parse(none.stdout).error.code).toBe("not_found");
	});
});

describe("capcomd evidence cat", () => {
	test("row 5: --lines 120:180 prints 61 lines", async () => {
		const r = await cli("cat", failed, "--lines", "120:180");
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: "" });
		const out = lines(r.stdout);
		expect(out.length).toBe(61);
		expect(out[0]).toBe("line 120");
		expect(out[60]).toBe("line 180");
	});

	test("--tail, --grep and a named artifact; with no slice asked, the first 200 lines and where the rest is", async () => {
		expect(lines((await cli("cat", failed, "--tail", "3")).stdout)).toEqual(["line 298", "line 299", "line 300"]);
		expect(lines((await cli("cat", failed, "output.txt", "--grep", "^line 29\\d$")).stdout)).toEqual(Array.from({ length: 10 }, (_, i) => `line ${290 + i}`));
		expect(lines((await cli("cat", failed, "junit.xml")).stdout)).toEqual(["<testsuite/>"]);
		const whole = lines((await cli("cat", failed)).stdout);
		expect(whole.length).toBe(201);
		expect(whole[199]).toBe("line 200");
		expect(whole[200]).toStartWith("200 of 300 lines. ");
		expect(whole[200]).toContain("--lines 201:");
	});

	test("what can be asked is bounded and said in one line: 400 lines, a pattern of at most 200 characters", async () => {
		for (const args of [["--lines", "1:500"], ["--tail", "401"], ["--lines", "180:120"], ["--lines", "x"], ["--grep", "a".repeat(201)], ["--grep", "("], ["--lines", "1:2", "--tail", "3"]]) {
			const r = await cli("cat", failed, ...args);
			expect([args.join(" "), r.code]).toEqual([args.join(" "), 2]);
		}
		expect((await cli("cat", failed, "nonesuch.txt")).code).toBe(3);
		expect((await cli("cat", "evd-0000000000000000")).code).toBe(3);
	});
});

describe("capcomd evidence add", () => {
	test("stores a file as an exhibit of the run: an agent's record, whatever the caller is", async () => {
		const file = join(home, "out.log");
		writeFileSync(file, "ran it by hand\nok\n");
		const r = await cli("add", file, "--run-id", ADDED, "--summary", "the output of my own run", "--claim", "clm-0123456789abcdef", "--json");
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: "" });
		const body = JSON.parse(r.stdout);
		expect(body).toMatchObject({ schema: "relay.v1", ok: true, runId: ADDED });
		const stored = store.getRecord(ADDED, body.evidenceId)!;
		expect(stored).toMatchObject({ origin: "agent", verifier: { name: "exhibit" }, vfyId: null, claimIds: ["clm-0123456789abcdef"], summary: "the output of my own run" });
		expect(stored.artifacts.map((a) => a.name)).toEqual(["out.log"]);
		expect(store.verifySeal(stored)).toBe(true);
		expect(lines((await cli("cat", body.evidenceId)).stdout)).toEqual(["ran it by hand", "ok"]);
		const named = await cli("add", file, "--run-id", ADDED, "--summary", "again", "--name", "mine.txt");
		expect(named.code).toBe(0);
		expect(named.stdout).toMatch(/^evd-[0-9a-f]{16} /);
		// The newest record of the run is the exhibit, listed as one.
		expect(lines((await cli("list", ADDED, "--limit", "1")).stdout)[0]).toMatch(/^evd-[0-9a-f]{16}\s+not_run\s.*\bexhibit\b.*again$/);
	});

	test("no summary, no run or no file is a usage error, and nothing is stored", async () => {
		const before = store.listRecords(ADDED).length;
		const file = join(home, "out2.log");
		writeFileSync(file, "x\n");
		expect((await cli("add", file, "--run-id", ADDED)).code).toBe(2);
		expect((await cli("add", file, "--summary", "s")).code).toBe(2);
		expect((await cli("add", "--run-id", ADDED, "--summary", "s")).code).toBe(2);
		expect((await cli("add", join(home, "nonesuch.log"), "--run-id", ADDED, "--summary", "s")).code).toBe(3);
		expect(store.listRecords(ADDED).length).toBe(before);
	});
});
