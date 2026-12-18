// The evidence store (docs/specs/verification-layer/evidence-store.md §2-6): under the daemon's state directory,
//   <state>/evidence/blobs/sha256/<2 hex>/<64 hex>   artifact bytes, written once, addressed by their digest
//   <state>/evidence/runs/<runId>/records.ndjson     one Evidence record per line, append-only
//   <state>/evidence/runs/<runId>/index.json         derived (ids by claim and by verification); safe to delete
//   <state>/evidence/key                             32 random bytes, mode 0600: the seal key
// Opening a store and reading from it write nothing; the directories and the key are made by the first write.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "fs";
import { join } from "path";
import type { z } from "zod";
import { redactShapes } from "../agents/redact";
import { Evidence as EvidenceSchema, EVIDENCE_EXCERPT_MAX_BYTES, EVIDENCE_EXCERPT_MAX_LINES, type ArtifactRef as ArtifactRefSchema } from "../api/contract";
import { stripAnsi } from "../auth/interactive";
import { storeLimits, type StoreLimits } from "./store-limits";

export type Evidence = z.infer<typeof EvidenceSchema>;
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

/** `code`: artifact_too_large, too_many_artifacts, verification_full, run_full, invalid_result (a record the contract
 *  refuses), invalid_digest, invalid_run, invalid_grep (a `regex` grep that is not one), bad_key. */
export class EvidenceStoreError extends Error {
	constructor(readonly code: string, message: string) { super(message); this.name = "EvidenceStoreError"; }
}

/** What a `grep` of readArtifact is: a fixed string, matched without regard to case, or a regular expression. */
export type GrepMatch = "fixed" | "regex";

/** Lines of a text artifact, numbered from 1. `total`: the artifact's lines; `matched`: how many the request selects;
 *  `truncated`: more were selected than one read returns. */
export interface ArtifactSlice { lines: Array<{ n: number; text: string }>; total: number; matched: number; truncated: boolean }
/** `bytes` and `blobs`: the artifacts on disk; `runs`: runs with records; `oldest`: the day of the oldest run's first record. */
export interface StoreUsage { bytes: number; blobs: number; runs: number; oldest: string | null }
/** `removed`: blobs deleted; `runs`: the ended runs that lost a blob, oldest first. */
export interface SweepResult { removed: number; freedBytes: number; runs: string[] }
export interface EvidenceStore {
	/** `<state>/evidence`. */
	readonly dir: string;
	readonly limits: StoreLimits;
	/** Stores the bytes once. Text has its ANSI escapes stripped and its secrets redacted first, and over the bound is
	 *  cut to its head and tail (`kept: "head_tail"`, `bytes` the size before the cut); binary over the bound is refused
	 *  (`artifact_too_large`). */
	putArtifact(name: string, data: Uint8Array | string, mediaType: string): ArtifactRef;
	/** Validates (the contract's Evidence), redacts, gives the record its id and seal and appends it. */
	putRecord(record: Omit<Evidence, "evidenceId" | "seal">): Evidence;
	getRecord(runId: string, evidenceId: string): Evidence | null;
	/** In the order written. */
	listRecords(runId: string, filter?: { vfyId?: string; claimId?: string; outcome?: Evidence["outcome"] }): Evidence[];
	/** A slice of a text artifact, at most `limits.readMaxLines` lines: the lines matching `grep`, or the last `tail`,
	 *  or `lines` from line `from`. null when the blob is not there (never stored, or swept). `match` says what `grep`
	 *  is: a fixed string found in a line without regard to case (`fixed`, the default: what the daemon's route runs,
	 *  where a caller's regular expression could backtrack over 8 MiB), or a regular expression (`regex`). */
	readArtifact(digest: string, o: { from?: number; lines?: number; grep?: string; tail?: number; match?: GrepMatch }): ArtifactSlice | null;
	readBlob(digest: string): Uint8Array | null;
	/** A blob's size on disk; 0 when it is not there. */
	blobBytes(digest: string): number;
	/** HMAC-SHA256, with the store's key, of the record's canonical JSON without `seal`. */
	seal(record: Omit<Evidence, "seal"> & { seal?: string }): string;
	/** The record is as it was written: its id is its content's and its seal this store's. */
	verifySeal(record: Evidence): boolean;
	/** Domain-separated authentication of in-progress runner checkpoints. */
	checkpointSeal(payload: string): string;
	/** Over `limits.storeBytes`: deletes blobs that only runs ended more than `limits.retentionDays` ago refer to (and
	 *  blobs that old in no record), oldest run first, until under the bound. `endedAt` says when a run ended (ms), null
	 *  while it has not or is unknown: such a run's blobs are never deleted. Records are never deleted. */
	sweep(now: number, endedAt?: (runId: string) => number | null): SweepResult;
	usage(): StoreUsage;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TEXT_TYPE = /^text\/|^application\/(json|x-ndjson|xml|yaml|x-yaml|javascript)\b|\+(json|xml)\b/i;
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
/** JSON with every object's keys sorted, so the same record is always the same bytes. */
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const deep = (v: unknown, f: (s: string) => string): any => typeof v === "string" ? f(v) : Array.isArray(v) ? v.map((x) => deep(x, f)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, f)])) : v;
const textLines = (text: string) => { const lines = text.split(/\r?\n/); if (lines.at(-1) === "") lines.pop(); return lines; };
/** Digests an artifact was stored under and no record names yet, by store directory: a sweep leaves them. */
const unrecorded = new Map<string, Set<string>>();

export function openStore(stateDir: string, o: { limits?: Partial<StoreLimits>; redact?: (text: string) => string } = {}): EvidenceStore {
	const dir = join(stateDir, "evidence");
	const limits = { ...storeLimits(), ...o.limits };
	const redact = o.redact ?? ((s: string) => redactShapes(s));
	const pinned = unrecorded.get(dir) ?? unrecorded.set(dir, new Set()).get(dir)!;
	const blobPath = (digest: string) => {
		if (!DIGEST.test(digest)) throw new EvidenceStoreError("invalid_digest", "an artifact's digest is sha256:<64 hex>");
		return join(dir, "blobs", "sha256", digest.slice(7, 9), digest.slice(7));
	};
	const runDir = (runId: string) => {
		if (!SAFE_NAME.test(runId)) throw new EvidenceStoreError("invalid_run", "a run id is letters, digits, dots, dashes and underscores");
		return join(dir, "runs", runId);
	};
	const key = (create: boolean): Buffer | null => {
		const path = join(dir, "key");
		if (!existsSync(path)) {
			if (!create) return null;
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			try { writeFileSync(path, randomBytes(32), { mode: 0o600, flag: "wx" }); } catch (e: any) { if (e?.code !== "EEXIST") throw e; }
		}
		const k = readFileSync(path);
		if (k.length !== 32) throw new EvidenceStoreError("bad_key", `${path} is not a 32-byte key`);
		return k;
	};
	const idOf = (record: Record<string, unknown>) => { const { evidenceId: _i, seal: _s, ...rest } = record; return `evd-${sha256(canonical(rest)).slice(0, 16)}`; };
	const sealWith = (k: Buffer, record: Record<string, unknown>) => { const { seal: _s, ...rest } = record; return createHmac("sha256", k).update(canonical(rest)).digest("hex"); };
	const runIds = () => { try { return readdirSync(join(dir, "runs")).filter((r) => SAFE_NAME.test(r) && existsSync(join(dir, "runs", r, "records.ndjson"))); } catch { return []; } };
	const blobs = () => {
		const out: Array<{ digest: string; path: string; bytes: number; mtimeMs: number }> = [];
		const root = join(dir, "blobs", "sha256");
		let prefixes: string[] = [];
		try { prefixes = readdirSync(root); } catch { return out; }
		for (const p of prefixes) for (const f of readdirSync(join(root, p))) {
			if (!/^[0-9a-f]{64}$/.test(f)) continue; // a write in progress
			const st = statSync(join(root, p, f));
			out.push({ digest: `sha256:${f}`, path: join(root, p, f), bytes: st.size, mtimeMs: st.mtimeMs });
		}
		return out;
	};
	const writeAtomic = (path: string, data: Uint8Array | string) => { const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`; writeFileSync(tmp, data, { mode: 0o600 }); renameSync(tmp, path); };

	const store: EvidenceStore = {
		dir, limits,
		putArtifact(name, data, mediaType) {
			let bytes: Buffer, original: number, kept: ArtifactRef["kept"] = "full";
			if (typeof data === "string" || TEXT_TYPE.test(mediaType)) {
				bytes = Buffer.from(redact(stripAnsi(typeof data === "string" ? data : new TextDecoder().decode(data))));
				original = bytes.length;
				if (original > limits.artifactBytes) {
					// Its first and last bytes, cut between characters, with one line between them saying what is gone.
					let head = Math.min(limits.textHeadBytes, Math.floor(limits.artifactBytes / 4));
					let tail = original - Math.min(limits.textTailBytes, limits.artifactBytes - head);
					while (head > 0 && (bytes[head]! & 0xc0) === 0x80) head--;
					while (tail < original && (bytes[tail]! & 0xc0) === 0x80) tail++;
					const line = `${head > 0 && bytes[head - 1] !== 0x0a ? "\n" : ""}… ${tail - head} bytes elided …\n`;
					bytes = Buffer.concat([bytes.subarray(0, head), Buffer.from(line), bytes.subarray(tail)]);
					kept = "head_tail";
				}
			} else {
				bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
				original = bytes.length;
				if (original > limits.artifactBytes) throw new EvidenceStoreError("artifact_too_large", `${name} is ${original} bytes: a binary artifact is at most ${limits.artifactBytes}`);
			}
			const digest = `sha256:${sha256(bytes)}`;
			const path = blobPath(digest);
			pinned.add(digest);
			if (existsSync(path)) { try { const now = new Date(); utimesSync(path, now, now); } catch { /* still there, or the write below would have run */ } }
			else { mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 }); writeAtomic(path, bytes); }
			return { name, digest, bytes: original, mediaType, kept };
		},
		putRecord(record) {
			if (Array.isArray(record.artifacts) && record.artifacts.length > limits.artifactsPerRecord) throw new EvidenceStoreError("too_many_artifacts", `a record has at most ${limits.artifactsPerRecord} artifacts: this one has ${record.artifacts.length}`);
			// The id and the seal are the store's: placeholders of their final length, so the contract's size check is the real one.
			const parsed = EvidenceSchema.safeParse({ ...deep(record, redact), evidenceId: `evd-${"0".repeat(16)}`, seal: "0".repeat(64) });
			if (!parsed.success) throw new EvidenceStoreError("invalid_result", `the evidence record is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "record"}: ${i.message}`).join("; ")}`);
			const folder = runDir(parsed.data.runId);
			const k = key(true)!;
			const withId = { ...parsed.data, evidenceId: idOf(parsed.data) };
			const sealed: Evidence = { ...withId, seal: sealWith(k, withId) };
			mkdirSync(folder, { recursive: true, mode: 0o700 });
			appendFileSync(join(folder, "records.ndjson"), `${JSON.stringify(sealed)}\n`, { mode: 0o600 });
			for (const a of sealed.artifacts) pinned.delete(a.digest);
			// The index is derived: rebuilt from the records when it is missing or unreadable.
			let index: { byClaim: Record<string, string[]>; byVerification: Record<string, string[]> } | null = null;
			try { const v = JSON.parse(readFileSync(join(folder, "index.json"), "utf8")); if (v?.byClaim && v?.byVerification) index = v; } catch { /* rebuilt */ }
			const add = (r: Evidence) => {
				for (const c of r.claimIds) (index!.byClaim[c] ??= []).push(r.evidenceId);
				if (r.vfyId !== null) (index!.byVerification[r.vfyId] ??= []).push(r.evidenceId);
			};
			if (index) add(sealed); else { index = { byClaim: {}, byVerification: {} }; store.listRecords(sealed.runId).forEach(add); }
			writeAtomic(join(folder, "index.json"), JSON.stringify(index));
			return sealed;
		},
		getRecord: (runId, evidenceId) => store.listRecords(runId).find((r) => r.evidenceId === evidenceId) ?? null,
		listRecords(runId, filter = {}) {
			let text: string;
			try { text = readFileSync(join(runDir(runId), "records.ndjson"), "utf8"); } catch (e) { if (e instanceof EvidenceStoreError) throw e; return []; }
			const out: Evidence[] = [];
			for (const line of text.split("\n")) {
				if (!line) continue;
				let r: Evidence;
				try { r = JSON.parse(line); } catch { continue; } // a line cut by a crash
				if (!r || typeof r !== "object" || !Array.isArray(r.claimIds) || !Array.isArray(r.artifacts)) continue;
				if (filter.vfyId !== undefined && r.vfyId !== filter.vfyId) continue;
				if (filter.claimId !== undefined && !r.claimIds.includes(filter.claimId)) continue;
				if (filter.outcome !== undefined && r.outcome !== filter.outcome) continue;
				out.push(r);
			}
			return out;
		},
		readBlob(digest) { try { return readFileSync(blobPath(digest)); } catch (e) { if (e instanceof EvidenceStoreError) throw e; return null; } },
		blobBytes(digest) { try { return statSync(blobPath(digest)).size; } catch (e) { if (e instanceof EvidenceStoreError) throw e; return 0; } },
		readArtifact(digest, o) {
			const blob = store.readBlob(digest);
			if (!blob) return null;
			const all = textLines(new TextDecoder().decode(blob)).map((text, i) => ({ n: i + 1, text }));
			const max = limits.readMaxLines;
			const count = (v: number | undefined, d: number) => (typeof v === "number" && v >= 1 ? Math.floor(v) : d);
			let picked = all;
			if (o.grep !== undefined) {
				let hit: (text: string) => boolean;
				if (o.match === "regex") {
					let re: RegExp;
					try { re = new RegExp(o.grep); } catch { throw new EvidenceStoreError("invalid_grep", `not a regular expression: ${o.grep.slice(0, 80)}`); }
					hit = (text) => re.test(text);
				} else { const needle = o.grep.toLowerCase(); hit = (text) => text.toLowerCase().includes(needle); }
				const from = count(o.from, 1);
				picked = all.filter((l) => l.n >= from && hit(l.text));
			} else if (o.tail !== undefined) picked = all.slice(-count(o.tail, max));
			else if (o.from !== undefined || o.lines !== undefined) { const from = count(o.from, 1); picked = all.slice(from - 1, from - 1 + count(o.lines, max)); }
			const lines = o.grep === undefined && o.tail !== undefined ? picked.slice(-max) : picked.slice(0, max);
			return { lines, total: all.length, matched: picked.length, truncated: picked.length > lines.length };
		},
		seal: (record) => sealWith(key(true)!, record),
		checkpointSeal: payload => createHmac("sha256", key(true)!).update("bun-checkpoint-v1\0").update(payload).digest("hex"),
		verifySeal(record) {
			try {
				const k = key(false);
				if (!k || typeof record?.seal !== "string" || record.evidenceId !== idOf(record)) return false;
				const want = Buffer.from(sealWith(k, record)), got = Buffer.from(record.seal);
				return want.length === got.length && timingSafeEqual(want, got);
			} catch { return false; }
		},
		sweep(now, endedAt = () => null) {
			const result: SweepResult = { removed: 0, freedBytes: 0, runs: [] };
			const onDisk = new Map(blobs().map((b) => [b.digest, b]));
			let total = 0;
			for (const b of onDisk.values()) total += b.bytes;
			if (total <= limits.storeBytes) return result;
			const cutoff = now - limits.retentionDays * DAY_MS;
			const refs = new Map(runIds().map((r) => [r, new Set(store.listRecords(r).flatMap((e) => e.artifacts.map((a) => a.digest)))] as const));
			const old = [...refs.keys()].map((r) => ({ run: r, at: endedAt(r) })).filter((x): x is { run: string; at: number } => typeof x.at === "number" && x.at < cutoff).sort((a, b) => a.at - b.at);
			const isOld = new Set(old.map((x) => x.run));
			// What a sweep never touches: blobs of a run that has not ended that long ago, and ones no record names yet.
			const keep = new Set(pinned);
			for (const [run, digests] of refs) if (!isOld.has(run)) for (const d of digests) keep.add(d);
			const remove = (digest: string) => {
				const b = onDisk.get(digest);
				if (!b || keep.has(digest)) return false;
				rmSync(b.path, { force: true });
				onDisk.delete(digest);
				total -= b.bytes; result.removed++; result.freedBytes += b.bytes;
				return true;
			};
			// First what no record names and is older than the retention (an artifact whose record was never written).
			const named = new Set([...refs.values()].flatMap((s) => [...s]));
			for (const b of [...onDisk.values()].filter((x) => !named.has(x.digest) && x.mtimeMs < cutoff).sort((a, c) => a.mtimeMs - c.mtimeMs)) {
				if (total <= limits.storeBytes) return result;
				remove(b.digest);
			}
			// Then the ended runs, oldest first; a blob a later one of them names too goes with that one.
			for (let i = 0; i < old.length && total > limits.storeBytes; i++) {
				const later = new Set(old.slice(i + 1).flatMap((x) => [...refs.get(x.run)!]));
				let any = false;
				for (const d of refs.get(old[i]!.run)!) {
					if (total <= limits.storeBytes) break;
					if (!later.has(d) && remove(d)) any = true;
				}
				if (any) result.runs.push(old[i]!.run);
			}
			return result;
		},
		usage() {
			const all = blobs();
			const runs = runIds();
			let oldest: string | null = null;
			for (const r of runs) {
				// The first record's start: enough of the file to hold its `startedAt`, not the whole file.
				const buf = Buffer.alloc(64 * 1024);
				const fd = openSync(join(dir, "runs", r, "records.ndjson"), "r");
				let head: string;
				try { head = buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, 0)); } finally { closeSync(fd); }
				const day = /"startedAt":"(\d{4}-\d{2}-\d{2})/.exec(head.split("\n")[0]!)?.[1];
				if (day && (oldest === null || day < oldest)) oldest = day;
			}
			return { bytes: all.reduce((n, b) => n + b.bytes, 0), blobs: all.length, runs: runs.length, oldest };
		},
	};
	return store;
}

/** The built-in failure pattern (evidence-store.md §4). */
export const FAILURE_PATTERN = /(^|\s)(error|Error|FAIL|failed|✗|not ok|panic|Traceback)\b/;
const EXCERPT_LINE_CHARS = 200;

/**
 * What a reader is shown of a text output, at most 40 lines of at most 200 characters (and the contract's 8 KB): the
 * first line matching the failure pattern with the 5 lines before it and the 14 after, then `…`, then the last 15
 * lines; when nothing matches, the last 30 lines. ANSI escapes are stripped.
 */
export function excerptOf(text: string, pattern: RegExp = FAILURE_PATTERN): string {
	const lines = textLines(stripAnsi(text));
	const re = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")); // no position kept between lines
	const at = lines.findIndex((l) => re.test(l));
	let picked: string[];
	if (at < 0) picked = lines.slice(-30);
	else {
		const end = Math.min(lines.length, at + 15);
		const tail = Math.max(end, lines.length - 15);
		picked = [...lines.slice(Math.max(0, at - 5), end), ...(tail > end ? ["…"] : []), ...lines.slice(tail)];
	}
	picked = picked.slice(0, EVIDENCE_EXCERPT_MAX_LINES);
	for (let chars = EXCERPT_LINE_CHARS; ; chars = Math.floor(chars * 0.8)) {
		const out = picked.map((l) => (l.length > chars ? [...l].slice(0, chars).join("") : l)).join("\n");
		if (Buffer.byteLength(out) <= EVIDENCE_EXCERPT_MAX_BYTES || chars <= 1) return out;
	}
}

/** The storage report's line (`capcomd doctor`): "evidence: 412 MB in 1,930 blobs, 38 runs; oldest 2026-11-21". */
export function formatUsage(u: StoreUsage): string {
	const units = ["B", "KB", "MB", "GB", "TB"];
	let v = u.bytes, i = 0;
	while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
	const size = `${i === 0 ? v : v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
	const n = (count: number, word: string) => `${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;
	return `evidence: ${size} in ${n(u.blobs, "blob")}, ${n(u.runs, "run")}${u.oldest ? `; oldest ${u.oldest}` : ""}`;
}
