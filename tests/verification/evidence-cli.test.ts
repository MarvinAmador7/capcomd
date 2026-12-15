// WP-05, the pilot cut (docs/specs/verification-layer/work-packages/wave-1.md): `capcomd evidence list|show|cat|add`
// (evidence-store.md §7). Rows 4 and 5 of the package's acceptance test and its reviewer check (list and show print
// under 60 lines), on the real CLI: each case runs `bun src/cli/index.ts evidence …` with its own temporary
// CAPCOMD_HOME, whose store the test seeds and the command reads with --local (no engine, no daemon); the last block
// runs the same commands against a daemon, their default.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { loadClients } from "../../src/api/clients";
import { harnessApp } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";
import { capcomd } from "../helpers/engine";
import { privateHarnessSocket } from "../helpers/harness-socket";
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
/** The fixture is this computer's store: these cases read it with --local (the daemon's store is the last block's). */
const cli = (...args: string[]) => capcomd(["evidence", ...args, "--local"], { CAPCOMD_HOME: home });
/** The line --local prints on stderr, naming the store it read. */
const localStore = () => `evidence: local store ${join(home, "state", "evidence")} (--local)\n`;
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
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: localStore() });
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

	test("with no daemon running and no --local, it says so and how to go on, and reads nothing", async () => {
		const r = await capcomd(["evidence", "list", RUN], { CAPCOMD_HOME: home });
		expect(r.code).toBe(4);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain("daemon");
		expect(r.stderr).toContain("--local");
	});

	test("no run, or an unknown subcommand, is a usage error", async () => {
		expect((await cli("list")).code).toBe(2);
		expect((await cli("frobnicate")).code).toBe(2);
	});
});

describe("capcomd evidence show", () => {
	test("prints the record, its outcome line and its excerpt, under 60 lines", async () => {
		const r = await cli("show", failed);
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: localStore() });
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
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: localStore() });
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
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: localStore() });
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

// The default: the daemon's routes. A daemon in this process (the harness app on a private socket, its own store),
// named in the listing the CLI looks for (`<home>/state/plugins.json`), and a local store at the CLI's own state dir
// that holds other records, so each case shows which one it read.
describe("capcomd evidence through the daemon", () => {
	const DRUN = "run-daemon-1", DADD = "run-daemon-add", EMPTY = "run-daemon-empty";
	const BINARY = new Uint8Array([0, 1, 2, 98, 105, 110]);
	let dhome: string, sock: string, server: ReturnType<typeof Bun.serve> | undefined;
	let daemonStore: EvidenceStore, ownStore: EvidenceStore;
	/** A record only the daemon's store has, and one only the local store has (same run, same artifacts). */
	let theirs: string, mine: string;
	const dcli = (...args: string[]) => capcomd(["evidence", ...args], { CAPCOMD_HOME: dhome });
	const daemonLine = () => `evidence: from the daemon at ${sock}\n`;
	const localLine = () => `evidence: local store ${join(dhome, "state", "evidence")} (--local)\n`;

	beforeAll(async () => {
		dhome = mkdtempSync(join(tmpdir(), "capcomd-evidence-daemon-"));
		daemonStore = openStore(join(dhome, "daemon-state"));
		ownStore = openStore(join(dhome, "state"));
		const seed = async (s: EvidenceStore, summary: string) => {
			const w = evidenceWriter(s, { runId: DRUN, vfyId: "vfy-d", verifier: { name: "command", version: "1", kind: "command" }, subject, environment: { envId: "env-1", place: "host", checkout: "worktree" } });
			const text = await w.artifact("grep.txt", ["a.b one", "A.B two", "axb three", "(a+)+$ written out"].join("\n") + "\n", "text/plain");
			const bin = await w.artifact("blob.bin", BINARY, "application/octet-stream");
			return w.record(draft({ summary, artifacts: [text, bin] }));
		};
		theirs = await seed(daemonStore, "only the daemon's store has this");
		mine = await seed(ownStore, "only the local store has this");
		const run = (id: string) => ({ id, projectId: null, label: "demo", state: "running", goal: null, repo: "/r", createdAt: "2026-12-08T07:00:00.000Z" });
		const app = harnessApp({
			source: memorySource({ runs: [DRUN, DADD, EMPTY].map(run), agents: { [DRUN]: [], [DADD]: [], [EMPTY]: [] } }),
			clients: () => loadClients(join(dhome, "harness-clients.json")), state: harnessState(null), evidence: daemonStore,
		});
		sock = privateHarnessSocket();
		server = Bun.serve({ unix: sock, fetch: (req) => app.fetch(req) });
		mkdirSync(join(dhome, "state"), { recursive: true });
		writeFileSync(join(dhome, "state", "plugins.json"), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), plugins: [], socket: sock }));
	});
	afterAll(() => {
		server?.stop(true);
		if (sock) rmSync(dirname(sock), { recursive: true, force: true });
		if (dhome) rmSync(dhome, { recursive: true, force: true });
	});

	test("list reads the daemon's store and names it on stderr; --local reads this computer's", async () => {
		const r = await dcli("list", DRUN);
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: daemonLine() });
		expect(lines(r.stdout)[0]).toStartWith(theirs);
		expect(r.stdout).not.toContain(mine);
		expect(lines(r.stdout).at(-1)).toStartWith("1 of 1. ");
		const l = await dcli("list", DRUN, "--local");
		expect({ code: l.code, stderr: l.stderr }).toEqual({ code: 0, stderr: localLine() });
		expect(lines(l.stdout)[0]).toStartWith(mine);
		expect(l.stdout).not.toContain(theirs);
		// stdout stays the envelope alone.
		const j = await dcli("list", DRUN, "--json");
		expect(j.stderr).toBe(daemonLine());
		expect(JSON.parse(j.stdout)).toMatchObject({ schema: "relay.v1", ok: true, runId: DRUN, total: 1, next: null });
		expect(JSON.parse(j.stdout).records.map((x: any) => x.evidenceId)).toEqual([theirs]);
		expect(lines((await dcli("list", EMPTY)).stdout)).toEqual([`No evidence for ${EMPTY}.`]);
		expect((await dcli("list", "run-nowhere")).code).toBe(3);
	});

	test("show and cat read the record from the daemon, in the run --run-id names", async () => {
		const r = await dcli("show", theirs, "--run-id", DRUN);
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: daemonLine() });
		expect(r.stdout).toContain("only the daemon's store has this");
		expect(r.stdout).toContain(`capcomd evidence cat ${theirs} grep.txt --run-id ${DRUN}`);
		expect(JSON.parse((await dcli("show", theirs, "--run-id", DRUN, "--json")).stdout)).toMatchObject({ ok: true, record: daemonStore.getRecord(DRUN, theirs) as any });
		const noRun = await dcli("show", theirs);
		expect(noRun.code).toBe(2);
		expect(noRun.stderr).toContain("--run-id");
		expect((await dcli("show", mine, "--run-id", DRUN)).code).toBe(3);
		expect((await dcli("show", mine, "--local")).code).toBe(0);
		const c = await dcli("cat", theirs, "--run-id", DRUN, "--lines", "2:3");
		expect({ code: c.code, stderr: c.stderr, out: lines(c.stdout) }).toEqual({ code: 0, stderr: daemonLine(), out: ["A.B two", "axb three"] });
		expect(lines((await dcli("cat", theirs, "--run-id", DRUN, "--tail", "1")).stdout)).toEqual(["(a+)+$ written out"]);
		// A binary artifact: its bytes on stdout, and nothing else there.
		const b = await dcli("cat", theirs, "blob.bin", "--run-id", DRUN);
		expect({ code: b.code, stderr: b.stderr, out: b.stdout }).toEqual({ code: 0, stderr: daemonLine(), out: new TextDecoder().decode(BINARY) });
		expect((await dcli("cat", theirs, "nonesuch.txt", "--run-id", DRUN)).code).toBe(3);
	});

	test("cat --grep is a fixed string matched without regard to case; with --local it is a regular expression", async () => {
		const fixed = await dcli("cat", theirs, "--run-id", DRUN, "--grep", "A.B");
		expect({ code: fixed.code, out: lines(fixed.stdout) }).toEqual({ code: 0, out: ["a.b one", "A.B two"] });
		const paren = await dcli("cat", theirs, "--run-id", DRUN, "--grep", "(");
		expect({ code: paren.code, out: lines(paren.stdout) }).toEqual({ code: 0, out: ["(a+)+$ written out"] });
		const re = await dcli("cat", mine, "--local", "--grep", "A.B");
		expect({ code: re.code, stderr: re.stderr, out: lines(re.stdout) }).toEqual({ code: 0, stderr: localLine(), out: ["A.B two"] });
		expect((await dcli("cat", mine, "--local", "--grep", "(")).code).toBe(2);
	});

	test("add stores the exhibit in the daemon's store, not this computer's", async () => {
		const file = join(dhome, "out.log");
		writeFileSync(file, "ran it by hand\nok\n");
		const r = await dcli("add", file, "--run-id", DADD, "--summary", "the output of my own run", "--json");
		expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: daemonLine() });
		const id = JSON.parse(r.stdout).evidenceId as string;
		expect(daemonStore.getRecord(DADD, id)).toMatchObject({ origin: "agent", verifier: { name: "exhibit" }, summary: "the output of my own run" });
		expect(ownStore.listRecords(DADD)).toEqual([]);
		expect(lines((await dcli("cat", id, "--run-id", DADD)).stdout)).toEqual(["ran it by hand", "ok"]);
	});
});
