// WP-04 (docs/specs/verification-layer/work-packages/wave-1.md): the evidence store. Records and artifacts can be
// written, sealed, bounded, read back and swept (evidence-store.md §2-6). Everything is written under one temporary
// CAPCOMD_HOME, removed in teardown.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Evidence as EvidenceSchema } from "../../src/api/contract";
import { stateDir } from "../../src/utils/home";
import { excerptOf, formatUsage, openStore, type EvidenceStore } from "../../src/verification/store";
import { DEFAULT_LIMITS, storeLimits } from "../../src/verification/store-limits";
import { evidenceWriter, fingerprintOf, originOf, type EvidenceDraft, type WriterContext } from "../../src/verification/writer";

const MiB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-08T12:00:00.000Z");

let home: string;
let savedHome: string | undefined;
let n = 0;
let store: EvidenceStore;
let dir: string;

beforeAll(() => {
	savedHome = process.env.CAPCOMD_HOME;
	home = mkdtempSync(join(tmpdir(), "capcomd-evidence-"));
	process.env.CAPCOMD_HOME = home;
});
afterAll(() => {
	if (savedHome === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = savedHome;
	rmSync(home, { recursive: true, force: true });
});
// A fresh store per test, so the file can run in any order.
beforeEach(() => {
	dir = join(stateDir(), `case-${++n}`);
	store = openStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const subject = { tree: "a".repeat(40), commit: "b".repeat(40), baseTree: "c".repeat(40), targetSha: "d".repeat(40) };
const context = (over: Partial<WriterContext> = {}): WriterContext => ({
	runId: "run-1", vfyId: "vfy-1",
	verifier: { name: "command", version: "1", kind: "command" },
	subject,
	environment: { envId: "env-1", place: "host", checkout: "worktree" },
	now: () => NOW,
	...over,
});
const draft = (over: Partial<EvidenceDraft> = {}): EvidenceDraft => ({
	claimIds: ["clm-0123456789abcdef"],
	recipe: { command: "bun test tests/x.test.ts", cwd: ".", tree: subject.tree, envKeys: ["PATH"], timeoutMs: 60_000 },
	outcome: "pass",
	reach: { units: 3, witness: "3 pass" },
	sensitivity: { kind: "none", detail: "" },
	fidelity: null,
	attempt: 1, attemptsAgree: null,
	summary: "bun test tests/x.test.ts: 3 pass, 0 fail",
	excerpt: "3 pass\n0 fail",
	artifacts: [],
	durationMs: 1200, queuedMs: 0,
	cost: null,
	fingerprint: null,
	...over,
});
const blobFiles = (): string[] => {
	const root = join(dir, "evidence", "blobs", "sha256");
	return existsSync(root) ? readdirSync(root).flatMap((p) => readdirSync(join(root, p)).map((f) => join(root, p, f))) : [];
};
const blobPath = (digest: string) => join(dir, "evidence", "blobs", "sha256", digest.slice(7, 9), digest.slice(7));
const code = (fn: () => unknown): string => { try { fn(); } catch (e: any) { return String(e?.code ?? e?.message); } return "no error"; };
const rejection = async (p: Promise<unknown>): Promise<string> => { try { await p; } catch (e: any) { return String(e?.code ?? e?.message); } return "no error"; };

describe("artifacts", () => {
	test("row 1: the same bytes put twice are one blob", () => {
		const a = store.putArtifact("output.txt", "3 pass\n0 fail\n", "text/plain");
		const b = store.putArtifact("again.txt", "3 pass\n0 fail\n", "text/plain");
		expect(a.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(b.digest).toBe(a.digest);
		expect(blobFiles().length).toBe(1);
		expect(a).toEqual({ name: "output.txt", digest: a.digest, bytes: 14, mediaType: "text/plain", kept: "full" });
		expect(readFileSync(blobPath(a.digest), "utf8")).toBe("3 pass\n0 fail\n");
	});

	test("row 2: a 10 MiB text artifact is kept as its first 1 MiB, one elision line and its last 3 MiB", () => {
		// 16-byte lines, each with its number, so the head and the tail are known exactly.
		const lines = (10 * MiB) / 16;
		const text = Array.from({ length: lines }, (_, i) => `line ${String(i).padStart(10, "0")}\n`).join("");
		expect(Buffer.byteLength(text)).toBe(10 * MiB);
		const ref = store.putArtifact("output.txt", text, "text/plain");
		expect(ref.kept).toBe("head_tail");
		expect(ref.bytes).toBe(10 * MiB); // the original size
		const stored = readFileSync(blobPath(ref.digest), "utf8");
		const elision = `… ${6 * MiB} bytes elided …\n`;
		expect(stored.length).toBe(4 * MiB + elision.length);
		expect(stored.slice(0, MiB)).toBe(text.slice(0, MiB));
		expect(stored.slice(MiB, MiB + elision.length)).toBe(elision);
		expect(stored.slice(MiB + elision.length)).toBe(text.slice(7 * MiB));
		// At the bound it is kept whole.
		const whole = store.putArtifact("whole.txt", text.slice(0, 8 * MiB), "text/plain");
		expect(whole).toMatchObject({ kept: "full", bytes: 8 * MiB });
	});

	test("row 3: a 9 MiB binary artifact is refused", () => {
		const big = new Uint8Array(9 * MiB).fill(7);
		expect(code(() => store.putArtifact("screen.png", big, "image/png"))).toBe("artifact_too_large");
		expect(blobFiles().length).toBe(0);
		// A small one is stored byte for byte.
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x1b, 0x5b, 0x33, 0x31, 0x6d, 0x00]);
		const ref = store.putArtifact("screen.png", bytes, "image/png");
		expect(ref).toMatchObject({ bytes: 10, kept: "full" });
		expect(new Uint8Array(readFileSync(blobPath(ref.digest)))).toEqual(bytes);
	});

	test("row 5: ANSI escapes are stripped and a secret's shape is not in the stored blob", () => {
		const secret = `sk-ant-${"A1b2C3d4".repeat(4)}`;
		const ref = store.putArtifact("output.txt", `\x1b[31merror\x1b[0m: boom\nANTHROPIC_API_KEY=${secret}\n\x1b[2Kdone\n`, "text/plain");
		const stored = readFileSync(blobPath(ref.digest), "utf8");
		expect(stored).not.toContain("\x1b");
		expect(stored).toContain("error: boom\n");
		expect(stored).toContain("done\n");
		expect(stored).not.toContain(secret);
		expect(stored).not.toContain("A1b2C3d4");
		// The excerpt strips them too.
		expect(excerptOf("\x1b[31merror\x1b[0m: boom\n")).toBe("error: boom");
	});

	test("a grep is a fixed string matched without regard to case, unless it asks for a regular expression", () => {
		const ref = store.putArtifact("grep.txt", "a.b one\nA.B two\naxb three\n(a+)+$ written out\n", "text/plain");
		const n = (o: Parameters<EvidenceStore["readArtifact"]>[1]) => store.readArtifact(ref.digest, o)!.lines.map((l) => l.n);
		expect(n({ grep: "A.B" })).toEqual([1, 2]);
		expect(n({ grep: "A.B", match: "fixed" })).toEqual([1, 2]);
		expect(n({ grep: "(" })).toEqual([4]);
		expect(n({ grep: "(a+)+$", from: 2 })).toEqual([4]);
		// A regular expression, as it is written: case counts, a dot is any character.
		expect(n({ grep: "A.B", match: "regex" })).toEqual([2]);
		expect(n({ grep: "^a.b", match: "regex" })).toEqual([1, 3]);
	});

	test("row 9: a grep over an artifact returns at most 400 lines", () => {
		const text = Array.from({ length: 5000 }, (_, i) => (i % 2 ? `warn ${i + 1}` : `ok ${i + 1}`)).join("\n") + "\n";
		const ref = store.putArtifact("output.txt", text, "text/plain");
		const hit = store.readArtifact(ref.digest, { grep: "^warn", match: "regex" })!;
		expect(hit.lines.length).toBe(400);
		expect(hit.lines[0]).toEqual({ n: 2, text: "warn 2" });
		expect(hit.lines.every((l) => l.text.startsWith("warn"))).toBe(true);
		expect(hit).toMatchObject({ total: 5000, matched: 2500, truncated: true });
		// from/lines, tail, and the default are bounded the same way.
		expect(store.readArtifact(ref.digest, { from: 120, lines: 3 })!.lines).toEqual([{ n: 120, text: "warn 120" }, { n: 121, text: "ok 121" }, { n: 122, text: "warn 122" }]);
		expect(store.readArtifact(ref.digest, { from: 1, lines: 4000 })!.lines.length).toBe(400);
		expect(store.readArtifact(ref.digest, { tail: 2 })!.lines).toEqual([{ n: 4999, text: "ok 4999" }, { n: 5000, text: "warn 5000" }]);
		expect(store.readArtifact(ref.digest, { tail: 4000 })!.lines.length).toBe(400);
		expect(store.readArtifact(ref.digest, {})!.lines.length).toBe(400);
		expect(code(() => store.readArtifact(ref.digest, { grep: "(", match: "regex" }))).toBe("invalid_grep");
		// An unknown digest reads as null; one that is not a digest never becomes a path.
		expect(store.readArtifact(`sha256:${"0".repeat(64)}`, {})).toBeNull();
		expect(code(() => store.readArtifact("sha256:../../key", {}))).toBe("invalid_digest");
	});
});

describe("excerpts", () => {
	test("row 4: the first failure with its context and the end of the output, in at most 40 lines", () => {
		const out = Array.from({ length: 5000 }, (_, i) => (i + 1 === 1200 ? "error: boom" : `line ${i + 1}`));
		const excerpt = excerptOf(out.join("\n") + "\n").split("\n");
		expect(excerpt.length).toBeLessThanOrEqual(40);
		expect(excerpt).toContain("error: boom");
		for (let i = 1195; i <= 1199; i++) expect(excerpt).toContain(`line ${i}`);
		expect(excerpt.indexOf("line 1195")).toBe(0);
		expect(excerpt.indexOf("error: boom")).toBe(5);
		expect(excerpt).toContain("line 1214"); // 14 lines after it
		expect(excerpt).not.toContain("line 1215");
		expect(excerpt).toContain("…");
		expect(excerpt.at(-1)).toBe("line 5000");
		expect(excerpt.slice(-15)[0]).toBe("line 4986");

		// Nothing matches: the last 30 lines.
		const quiet = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`);
		const tail = excerptOf(quiet.join("\n")).split("\n");
		expect(tail.length).toBe(30);
		expect(tail[0]).toBe("line 4971");
		expect(tail.at(-1)).toBe("line 5000");
	});

	test("a verifier's own pattern, long lines, and a failure near the end", () => {
		const out = Array.from({ length: 100 }, (_, i) => (i + 1 === 50 ? "MISMATCH here" : `line ${i + 1}`)).join("\n");
		expect(excerptOf(out, /MISMATCH/).split("\n")[5]).toBe("MISMATCH here");
		// A line is cut at 200 characters; the whole excerpt passes the record's own limits.
		const wide = Array.from({ length: 100 }, (_, i) => (i === 10 ? `error: ${"é".repeat(600)}` : "é".repeat(600))).join("\n");
		const cut = excerptOf(wide);
		expect(cut.split("\n").every((l) => [...l].length <= 200)).toBe(true);
		expect(cut.split("\n").length).toBeLessThanOrEqual(40);
		expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(8192);
		// The failure's window reaches the tail: no line twice.
		const near = Array.from({ length: 100 }, (_, i) => (i + 1 === 90 ? "error: late" : `line ${i + 1}`));
		const late = excerptOf(near.join("\n")).split("\n");
		expect(new Set(late).size).toBe(late.length);
		expect(late.at(-1)).toBe("line 100");
		expect(late).toContain("error: late");
	});
});

describe("records", () => {
	test("row 6: a record over 4 KB without its excerpt is rejected; the writer overwrites a caller's origin", async () => {
		const w = evidenceWriter(store, context());
		const big = draft({ excerpt: null, examined: Array.from({ length: 200 }, (_, i) => `src/some/long/path/file-${i}.ts`) });
		expect(await rejection(w.record(big))).toBe("invalid_result");
		expect(store.listRecords("run-1")).toEqual([]);
		// The excerpt does not count: 6 KB of it on a small record is stored.
		const excerpt = Array.from({ length: 40 }, () => "x".repeat(150)).join("\n");
		const id = await w.record(draft({ excerpt }));
		expect(store.getRecord("run-1", id)!.excerpt).toBe(excerpt);
		expect(await rejection(w.record(draft({ excerpt: "x".repeat(8193) })))).toBe("invalid_result");
		expect(await rejection(w.record(draft({ outcome: "inconclusive" })))).toBe("invalid_result");

		// What the kernel fills is the kernel's, whatever the caller passed.
		const forged = { ...draft({ summary: "an exhibit" }), origin: "runner", verifier: { name: "command", version: "9" }, runId: "run-other", vfyId: "vfy-other", subject: { ...subject, tree: "e".repeat(40) }, environment: { envId: "env-x", place: "boxd", checkout: "clone" }, startedAt: "1999-01-01T00:00:00.000Z", evidenceId: "evd-forged", seal: "0".repeat(64) };
		const exhibits = evidenceWriter(store, context({ verifier: { name: "exhibit", version: "1", kind: "exhibit" } }));
		const forgedId = await exhibits.record(forged as unknown as EvidenceDraft);
		const stored = store.getRecord("run-1", forgedId)!;
		expect(stored.origin).toBe("agent");
		expect(stored).toMatchObject({ runId: "run-1", vfyId: "vfy-1", verifier: { name: "exhibit", version: "1" }, subject, environment: { envId: "env-1", place: "host", checkout: "worktree" } });
		expect(stored.startedAt).toBe(new Date(NOW - 1200).toISOString());
		expect(stored.evidenceId).toMatch(/^evd-[0-9a-f]{16}$/);
		expect(store.getRecord("run-other", forgedId)).toBeNull();
		expect(EvidenceSchema.safeParse(stored).success).toBe(true);
		expect(Object.keys(stored)).not.toContain("kind");

		// origin follows the verifier's kind (verifier-interface.md §3).
		expect(["static", "command", "contrast", "artifact", "monitor"].map((k) => originOf(k as any))).toEqual(["runner", "runner", "runner", "runner", "runner"]);
		expect([originOf("judge"), originOf("person"), originOf("service"), originOf("exhibit")]).toEqual(["judge", "person", "service", "agent"]);
		const judged = await evidenceWriter(store, context({ verifier: { name: "judge", version: "1", kind: "judge" } })).record(draft({ recipe: null }));
		expect(store.getRecord("run-1", judged)!.origin).toBe("judge");
	});

	test("records are listed in the order written, by verification, claim and outcome; the fingerprint is filled", async () => {
		const w = evidenceWriter(store, context());
		const a = await w.record(draft());
		const b = await w.record(draft({ outcome: "fail", summary: "1 fail", claimIds: ["clm-ffffffffffffffff"] }));
		const c = await evidenceWriter(store, context({ vfyId: "vfy-2" })).record(draft({ attempt: 2 }));
		expect(store.listRecords("run-1").map((r) => r.evidenceId)).toEqual([a, b, c]);
		expect(store.listRecords("run-1", { vfyId: "vfy-2" }).map((r) => r.evidenceId)).toEqual([c]);
		expect(store.listRecords("run-1", { claimId: "clm-ffffffffffffffff" }).map((r) => r.evidenceId)).toEqual([b]);
		expect(store.listRecords("run-1", { outcome: "fail" }).map((r) => r.evidenceId)).toEqual([b]);
		expect(store.listRecords("run-none")).toEqual([]);
		expect(code(() => store.listRecords("../run-1"))).toBe("invalid_run");
		// §6: the same tree, recipe, verifier and place give the same fingerprint; another place does not.
		const first = store.getRecord("run-1", a)!;
		expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/);
		expect(first.fingerprint).toBe(fingerprintOf({ subject, recipe: draft().recipe!, verifier: { name: "command", version: "1" }, environment: { envId: "env-1" } }));
		expect(store.getRecord("run-1", c)!.fingerprint).toBe(first.fingerprint);
		expect(fingerprintOf({ subject, recipe: draft().recipe!, verifier: { name: "command", version: "1" }, environment: { envId: "env-2" } })).not.toBe(first.fingerprint);
		// index.json is derived: deleting it loses nothing.
		const index = join(dir, "evidence", "runs", "run-1", "index.json");
		expect(JSON.parse(readFileSync(index, "utf8"))).toMatchObject({ byVerification: { "vfy-1": [a, b], "vfy-2": [c] }, byClaim: { "clm-ffffffffffffffff": [b] } });
		rmSync(index);
		expect(store.listRecords("run-1").length).toBe(3);
	});

	test("a secret's shape in a record is redacted before it is sealed", async () => {
		const secret = `ghp_${"a1B2".repeat(8)}`;
		const id = await evidenceWriter(store, context()).record(draft({ summary: `pushed with ${secret}`, excerpt: `token ${secret}` }));
		const text = readFileSync(join(dir, "evidence", "runs", "run-1", "records.ndjson"), "utf8");
		expect(text).not.toContain(secret);
		expect(store.verifySeal(store.getRecord("run-1", id)!)).toBe(true);
	});

	test("row 7: the seal holds for a stored record and breaks when one byte of records.ndjson changes", async () => {
		const w = evidenceWriter(store, context());
		const id = await w.record(draft({ summary: "3 pass, 0 fail" }));
		const record = store.getRecord("run-1", id)!;
		expect(record.seal).toMatch(/^[0-9a-f]{64}$/);
		expect(store.seal(record)).toBe(record.seal);
		expect(store.verifySeal(record)).toBe(true);
		// Reviewer check: the key is 32 bytes, readable by the owner only.
		const key = join(dir, "evidence", "key");
		expect(statSync(key).size).toBe(32);
		expect(statSync(key).mode & 0o777).toBe(0o600);
		// A second store on the same directory reads the same key.
		expect(openStore(dir).verifySeal(record)).toBe(true);

		const file = join(dir, "evidence", "runs", "run-1", "records.ndjson");
		const text = readFileSync(file, "utf8");
		expect(text.split("\n").filter(Boolean).length).toBe(1);
		const at = text.indexOf("3 pass, 0 fail");
		writeFileSync(file, `${text.slice(0, at)}4${text.slice(at + 1)}`);
		const changed = store.getRecord("run-1", id)!;
		expect(changed.summary).toBe("4 pass, 0 fail");
		expect(store.verifySeal(changed)).toBe(false);
		// A seal made with another key does not verify either.
		const other = openStore(join(dir, "other"));
		expect(other.verifySeal(record)).toBe(false);
	});
});

describe("bounds", () => {
	test("row 8: a sweep over the bound removes the oldest ended run's blobs and keeps one a newer run still uses", async () => {
		const small = openStore(dir, { limits: { storeBytes: 1024 } });
		const put = async (runId: string, names: Array<[string, number]>) => {
			const w = evidenceWriter(small, context({ runId }));
			const artifacts = names.map(([ch, size]) => small.putArtifact(`${ch}.txt`, ch.repeat(size), "text/plain"));
			await w.record(draft({ artifacts }));
			return artifacts;
		};
		const [a, shared] = await put("run-old", [["a", 800], ["s", 200]]);
		const [b] = await put("run-mid", [["b", 300]]);
		const [c] = await put("run-new", [["c", 100], ["s", 200]]);
		const [d] = await put("run-live", [["d", 50]]);
		expect(small.usage()).toMatchObject({ bytes: 1450, blobs: 5, runs: 4 });
		const ended: Record<string, number> = { "run-old": NOW - 30 * DAY, "run-mid": NOW - 20 * DAY, "run-new": NOW - 1 * DAY };
		const endedAt = (runId: string) => ended[runId] ?? null;

		// Nothing is known to have ended: nothing is removed, whatever the bound.
		expect(small.sweep(NOW).removed).toBe(0);
		expect(blobFiles().length).toBe(5);

		const swept = small.sweep(NOW, endedAt);
		expect(swept).toMatchObject({ removed: 1, freedBytes: 800, runs: ["run-old"] });
		expect(existsSync(blobPath(a!.digest))).toBe(false);
		expect(existsSync(blobPath(shared!.digest))).toBe(true); // run-new still refers to it
		expect(existsSync(blobPath(b!.digest))).toBe(true); // under the bound after the oldest: the sweep stopped
		expect(existsSync(blobPath(c!.digest))).toBe(true);
		expect(existsSync(blobPath(d!.digest))).toBe(true);
		// The records stay, and a swept artifact reads as gone.
		expect(small.listRecords("run-old").length).toBe(1);
		expect(small.readArtifact(a!.digest, {})).toBeNull();
		expect(small.usage()).toMatchObject({ bytes: 650, blobs: 4, runs: 4 });

		// A run that ended inside the 14 days, or has not ended, is never swept, however small the bound.
		const tiny = openStore(dir, { limits: { storeBytes: 1 } });
		expect(tiny.sweep(NOW, endedAt)).toMatchObject({ removed: 1, runs: ["run-mid"] });
		expect(existsSync(blobPath(b!.digest))).toBe(false);
		for (const kept of [shared, c, d]) expect(existsSync(blobPath(kept!.digest))).toBe(true);
		// Under the bound nothing is removed, however old.
		expect(openStore(dir).sweep(NOW + 365 * DAY, (r) => endedAt(r) ?? NOW)).toMatchObject({ removed: 0 });
	});

	test("the 17th artifact of a record is refused; a full verification refuses artifacts and still takes records", async () => {
		const w = evidenceWriter(store, context());
		const refs = Array.from({ length: 17 }, (_, i) => store.putArtifact(`o-${i}.txt`, `out ${i}\n`, "text/plain"));
		expect(await rejection(w.record(draft({ artifacts: refs })))).toBe("too_many_artifacts");
		await w.record(draft({ artifacts: refs.slice(0, 16) }));

		const tight = openStore(dir, { limits: { verificationBytes: 1000, runBytes: 1500 } });
		const v1 = evidenceWriter(tight, context({ runId: "run-2", vfyId: "vfy-1" }));
		const first = await v1.artifact("a.txt", "a".repeat(900), "text/plain");
		await v1.record(draft({ artifacts: [first] }));
		expect(await rejection(v1.artifact("b.txt", "b".repeat(200), "text/plain"))).toBe("verification_full");
		const id = await v1.record(draft({ outcome: "inconclusive", cause: "verifier_error", summary: "b.txt: 200 bytes over the verification's bound" }));
		expect(tight.getRecord("run-2", id)!.cause).toBe("verifier_error");
		// Another verification of the run has its own bound, inside the run's.
		const v2 = evidenceWriter(tight, context({ runId: "run-2", vfyId: "vfy-2" }));
		const second = await v2.artifact("c.txt", "c".repeat(500), "text/plain");
		await v2.record(draft({ artifacts: [second] }));
		expect(await rejection(v2.artifact("d.txt", "d".repeat(200), "text/plain"))).toBe("run_full");
	});

	test("the limits: the spec's defaults, and evidence.* of the user config over them", () => {
		expect(DEFAULT_LIMITS).toMatchObject({ artifactBytes: 8 * MiB, textHeadBytes: MiB, textTailBytes: 3 * MiB, artifactsPerRecord: 16, verificationBytes: 64 * MiB, runBytes: 256 * MiB, storeBytes: 2048 * MiB, retentionDays: 14, readMaxLines: 400 });
		expect(storeLimits({})).toEqual(DEFAULT_LIMITS);
		expect(storeLimits({ evidence: { storeBytes: 1024 * MiB, retentionDays: 7 } })).toEqual({ ...DEFAULT_LIMITS, storeBytes: 1024 * MiB, retentionDays: 7 });
		// A value that is not a positive number is ignored.
		expect(storeLimits({ evidence: { storeBytes: -1, runBytes: "big", artifactBytes: 0 } })).toEqual(DEFAULT_LIMITS);
		// With no argument: the user config under CAPCOMD_HOME (this test's).
		writeFileSync(join(home, "config.json"), JSON.stringify({ evidence: { retentionDays: 3 } }));
		try { expect(storeLimits().retentionDays).toBe(3); } finally { rmSync(join(home, "config.json")); }
		expect(storeLimits().retentionDays).toBe(14);
	});

	test("usage: one line for capcomd doctor; opening and reading a store writes nothing", async () => {
		expect(existsSync(dir)).toBe(false);
		expect(store.usage()).toEqual({ bytes: 0, blobs: 0, runs: 0, oldest: null });
		expect(formatUsage(store.usage())).toBe("evidence: 0 B in 0 blobs, 0 runs");
		expect(store.listRecords("run-1")).toEqual([]);
		expect(store.sweep(NOW).removed).toBe(0);
		expect(existsSync(dir)).toBe(false);
		const ref = store.putArtifact("o.txt", "x".repeat(2048), "text/plain");
		await evidenceWriter(store, context()).record(draft({ artifacts: [ref] }));
		expect(store.usage()).toEqual({ bytes: 2048, blobs: 1, runs: 1, oldest: new Date(NOW - 1200).toISOString().slice(0, 10) });
		expect(formatUsage(store.usage())).toBe(`evidence: 2.0 KB in 1 blob, 1 run; oldest ${new Date(NOW - 1200).toISOString().slice(0, 10)}`);
		expect(formatUsage({ bytes: 412 * MiB, blobs: 1930, runs: 38, oldest: "2026-11-21" })).toBe("evidence: 412 MB in 1,930 blobs, 38 runs; oldest 2026-11-21");
		// Everything written is under this test's CAPCOMD_HOME.
		expect(dir.startsWith(join(home, "state"))).toBe(true);
	});
});
