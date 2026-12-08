// `capcomd evidence list|show|cat|add` and what the evidence routes (src/api/server.ts) share with it (WP-05, the
// pilot cut; docs/specs/verification-layer/evidence-store.md §7). The command reads the store on this computer, the
// one the daemon's routes read: `<state>/evidence` (src/utils/home.ts stateDir).
import { existsSync, readdirSync, readFileSync } from "fs";
import { basename, join } from "path";
import type { z } from "zod";
import { EVIDENCE_FIELDS, EVIDENCE_GREP_MAX_CHARS, EVIDENCE_SLICE_MAX_LINES, EvidenceId, EvidenceSliceQuery, ExhibitBody } from "../../api/contract";
import { EXIT, RelayError } from "../../core/errors";
import { stateDir } from "../../utils/home";
import { strengthsOf } from "../../verification/fold";
import { EvidenceStoreError, excerptOf, openStore, type ArtifactRef, type ArtifactSlice, type Evidence, type EvidenceStore } from "../../verification/store";
import { evidenceWriter } from "../../verification/writer";
import { out, usage, type Cmd, type KernelCommand } from "../groups/common";

/** The store the daemon's routes and the CLI both read. */
export function evidenceStore(): EvidenceStore { return openStore(stateDir()); }

/** What the store keeps as text (src/verification/store.ts TEXT_TYPE, which it does not export): served as lines. */
const TEXT_TYPE = /^text\/|^application\/(json|x-ndjson|xml|yaml|x-yaml|javascript)\b|\+(json|xml)\b/i;
export const isTextArtifact = (a: Pick<ArtifactRef, "mediaType">) => TEXT_TYPE.test(a.mediaType);

/** One page of a run's records (given in the order written), newest first: `fields` of each (default: all but the
 *  excerpt), at most `limit`, from after the record `cursor` names. `invalid_cursor` for one that is not in the list. */
export function evidencePage(records: Evidence[], q: { fields?: string[]; limit?: number; cursor?: string }): { records: Array<Partial<Evidence>>; total: number; next: string | null } {
	const newest = [...records].reverse();
	const at = q.cursor === undefined ? -1 : newest.findIndex((r) => r.evidenceId === q.cursor);
	if (q.cursor !== undefined && at < 0) throw new EvidenceStoreError("invalid_cursor", `no record ${q.cursor} among these: a cursor is the previous page's \`next\`, with the same filters`);
	const page = newest.slice(at + 1, at + 1 + (q.limit ?? newest.length));
	const fields = q.fields ?? EVIDENCE_FIELDS.filter((f) => f !== "excerpt");
	const row = (r: Evidence) => Object.fromEntries(fields.filter((f) => f in r).map((f) => [f, (r as Record<string, unknown>)[f]])) as Partial<Evidence>;
	return { records: page.map(row), total: newest.length, next: at + 1 + page.length < newest.length ? page.at(-1)!.evidenceId : null };
}

/** A slice of a text artifact, within what a caller may ask for (the contract's EvidenceSliceQuery: at most
 *  EVIDENCE_SLICE_MAX_LINES lines, a pattern of at most EVIDENCE_GREP_MAX_CHARS characters): `invalid_slice` outside it,
 *  the store's `invalid_grep` for a pattern that is not a regular expression. null when the bytes are not there. */
export function artifactSlice(store: EvidenceStore, artifact: ArtifactRef, asked: Record<string, unknown>): ArtifactSlice | null {
	const q = EvidenceSliceQuery.safeParse(asked);
	if (!q.success) throw new EvidenceStoreError("invalid_slice", `${q.error.issues[0]!.path.join(".") || "slice"}: from, lines and tail are whole numbers from 1 (lines and tail at most ${EVIDENCE_SLICE_MAX_LINES}), grep a pattern of 1 to ${EVIDENCE_GREP_MAX_CHARS} characters`);
	if (q.data.tail !== undefined && (q.data.grep !== undefined || q.data.from !== undefined || q.data.lines !== undefined)) throw new EvidenceStoreError("invalid_slice", "tail goes alone: not with grep, from or lines");
	if (q.data.grep !== undefined && q.data.lines !== undefined) throw new EvidenceStoreError("invalid_slice", "grep goes with from, not with lines");
	return store.readArtifact(artifact.digest, q.data);
}

/** Stores an exhibit (evidence-store.md §7): one artifact and a record of it. The record is an agent's, whoever asks:
 *  the kernel's writer sets `origin`, and nothing ran, so its outcome is not_run (not_applicable), with no reach, no
 *  sensitivity and no verification. The store's errors pass through (artifact_too_large, run_full, invalid_result). */
export async function addExhibit(store: EvidenceStore, runId: string, body: z.infer<typeof ExhibitBody>): Promise<Evidence> {
	const w = evidenceWriter(store, {
		runId, vfyId: null, verifier: { name: "exhibit", version: "1", kind: "exhibit" },
		// An exhibit names no tree and no place: the body says neither, and nothing was run.
		subject: { tree: "", commit: "", baseTree: null, targetSha: null }, environment: { envId: "none", place: "none", checkout: "none" },
	});
	const data = body.text ?? new Uint8Array(Buffer.from(body.data ?? "", "base64"));
	const ref = await w.artifact(body.name, data, body.mediaType);
	const text = typeof data === "string" ? data : isTextArtifact(ref) ? new TextDecoder().decode(data) : null;
	const id = await w.record({
		claimIds: body.claimIds ?? [], recipe: null, outcome: "not_run", cause: "not_applicable", reach: null, sensitivity: { kind: "none", detail: "" },
		fidelity: null, attempt: 1, attemptsAgree: null, summary: body.summary, excerpt: text === null ? null : excerptOf(text), artifacts: [ref],
		durationMs: 0, queuedMs: 0, cost: null, fingerprint: null,
	});
	return store.getRecord(runId, id)!;
}

/** The record `evidenceId` names: in `runId`, or in whichever run of the store has it. */
export function findRecord(store: EvidenceStore, evidenceId: string, runId?: string): Evidence | null {
	if (!EvidenceId.safeParse(evidenceId).success) return null;
	let runs = runId === undefined ? [] : [runId];
	if (runId === undefined) try { runs = readdirSync(join(store.dir, "runs")); } catch { /* no store yet */ }
	for (const r of runs) {
		try { const found = store.getRecord(r, evidenceId); if (found) return found; } catch { /* not a run's folder */ }
	}
	return null;
}

const OUTCOME: Record<Evidence["outcome"], string> = { pass: "pass", fail: "fail", inconclusive: "incon", not_run: "not_run" };
const seconds = (ms: number) => { const s = ms / 1000; return `${s >= 10 || Number.isInteger(s) ? Math.round(s) : s.toFixed(1)}s`; };
const cut = (text: string, max: number) => { const one = text.replace(/\s+/g, " ").trim(); return [...one].length > max ? `${[...one].slice(0, max - 1).join("")}…` : one; };
const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
/**
 * A record's columns in `list`: id, outcome, the strengths as letters (R reproduced, D discriminating) or the cause of
 * a non-pass, verifier, claim, duration, summary (at most 120 characters). The strengths are the ones the record alone
 * shows: `independent` needs the run's authors, so it is never printed here.
 */
export function evidenceColumns(r: Evidence): string[] {
	const letters = strengthsOf(r as Parameters<typeof strengthsOf>[0], { authors: [], authorFamilies: [], sameFamilyOk: false }).filter((s) => s !== "independent").map((s) => s[0]!.toUpperCase()).join("");
	const claim = r.claimIds.length ? `${r.claimIds[0]}${r.claimIds.length > 1 ? `+${r.claimIds.length - 1}` : ""}` : "-";
	return [r.evidenceId, OUTCOME[r.outcome] ?? r.outcome, r.outcome === "pass" ? letters : (r.cause ?? ""), r.verifier.name, claim, seconds(r.durationMs), cut(r.summary, 120)];
}
/** Rows as lines, each column as wide as its widest value (the last one as long as it is). */
const table = (rows: string[][]) => rows.map((row) => row.map((c, i) => (i === row.length - 1 ? c : c.padEnd(Math.max(...rows.map((x) => x[i]!.length))))).join("  ").trimEnd());

const LIST_DEFAULT = 20;
const CAT_DEFAULT_LINES = 200;
/** `evidence show` is a summary command: at most this many bytes (agent-tooling-and-tokens.md §2). */
const SHOW_MAX_BYTES = 6000;
const HINT = "Run `capcomd evidence --help` for usage.";
const count = (v: unknown, flag: string): number | undefined => {
	if (v === undefined) return undefined;
	if (!/^\d+$/.test(String(v))) usage(`${flag} takes a whole number: ${v}`);
	return Number(v);
};
/** A store's refusal as the CLI's error: what was asked is wrong (usage), or the store is full (conflict). */
const refused = (e: unknown): never => {
	if (e instanceof EvidenceStoreError) throw new RelayError(e.code.startsWith("invalid") ? "usage" : "conflict", e.message, HINT);
	throw e;
};
const recordOr404 = (store: EvidenceStore, id: string | undefined, runId: string | undefined, how: string): Evidence => {
	if (!id) usage(`evidenceId required: ${how}`);
	return findRecord(store, id, runId) ?? (() => { throw new RelayError("not_found", `No evidence record ${id}${runId ? ` in ${runId}` : ""}`, "List a run's records: capcomd evidence list <runId>"); })();
};

function list(store: EvidenceStore, { positionals, values, json }: Cmd): number {
	const runId = positionals[2] ?? usage("runId required: capcomd evidence list <runId>");
	const limit = count(values.limit, "--limit") ?? LIST_DEFAULT;
	const filter = { ...(values.vfy ? { vfyId: values.vfy as string } : {}), ...(values.claim ? { claimId: values.claim as string } : {}), ...(values.failed ? { outcome: "fail" as const } : {}) };
	let all: Evidence[] = [];
	try { all = store.listRecords(runId, filter); } catch (e) { refused(e); }
	const cursor = values.cursor as string | undefined;
	const of = (fields?: string[]) => { try { return evidencePage(all, { ...(fields ? { fields } : {}), ...(limit > 0 ? { limit } : {}), ...(cursor ? { cursor } : {}) }); } catch (e) { return refused(e); } };
	if (json) { out({ runId, ...of() }); return EXIT.ok; }
	const page = of(EVIDENCE_FIELDS);
	if (!page.total) { console.log(`No evidence for ${runId}${Object.keys(filter).length ? " matches" : ""}.`); return EXIT.ok; }
	for (const line of table(page.records.map((r) => evidenceColumns(r as Evidence)))) console.log(line);
	console.log(`${page.records.length} of ${page.total}. Narrow with --failed, --claim, --vfy.${page.next ? ` Next: --cursor ${page.next}. All: --limit 0.` : ""} Full record: capcomd evidence show <id>`);
	return EXIT.ok;
}

function show(store: EvidenceStore, { positionals, values, json }: Cmd): number {
	const r = recordOr404(store, positionals[2], values["run-id"] as string | undefined, "capcomd evidence show <evidenceId>");
	if (json) { out({ record: r }); return EXIT.ok; }
	const [id, outcome, third, verifier, , took] = evidenceColumns(r);
	const lines = [
		[id, outcome, third, verifier, took].filter(Boolean).join("  "),
		`run ${r.runId} · ${r.vfyId ? `vfy ${r.vfyId}` : "no verification"} · origin ${r.origin} · attempt ${r.attempt}${r.attemptsAgree === false ? " (attempts disagree)" : ""} · ${r.startedAt}`,
		`summary: ${cut(r.summary, 240)}`,
		...(r.claimIds.length ? [`claims: ${cut(r.claimIds.join(", "), 200)}`] : []),
		...(r.subject.tree ? [`tree ${r.subject.tree.slice(0, 12)} · commit ${r.subject.commit.slice(0, 12)} · env ${r.environment.envId} (${r.environment.place}, ${r.environment.checkout})`] : []),
		...(r.recipe ? [`recipe: ${cut(r.recipe.command, 200)}  (cwd ${r.recipe.cwd}, timeout ${seconds(r.recipe.timeoutMs)})`] : []),
		...(r.reach ? [`reach: ${r.reach.units} units${r.reach.witness ? ` · ${cut(r.reach.witness, 120)}` : ""}`] : []),
		...(r.sensitivity.kind !== "none" ? [`sensitivity: ${r.sensitivity.kind}${r.sensitivity.detail ? ` · ${cut(r.sensitivity.detail, 120)}` : ""}`] : []),
		...(r.artifacts.length ? ["artifacts:", ...r.artifacts.slice(0, 8).map((a) => `  ${a.name}  ${a.mediaType}  ${size(a.bytes)}${a.kept === "head_tail" ? " (head and tail kept)" : ""}  capcomd evidence cat ${r.evidenceId} ${a.name}`), ...(r.artifacts.length > 8 ? [`  … ${r.artifacts.length - 8} more: --json`] : [])] : []),
	];
	if (r.excerpt !== null) {
		lines.push("excerpt:");
		// The excerpt is at most 40 lines; what would take the output over its budget is left to `cat`.
		let bytes = Buffer.byteLength(lines.join("\n"));
		const excerpt = r.excerpt.split("\n");
		const fits = excerpt.findIndex((l) => (bytes += Buffer.byteLength(l) + 1) > SHOW_MAX_BYTES - 120);
		lines.push(...(fits < 0 ? excerpt : [...excerpt.slice(0, fits), `… ${excerpt.length - fits} more lines: capcomd evidence show ${r.evidenceId} --json${r.artifacts[0] ? `, or capcomd evidence cat ${r.evidenceId}` : ""}`]));
	}
	console.log(lines.join("\n"));
	return EXIT.ok;
}

function cat(store: EvidenceStore, { positionals, values }: Cmd): number {
	const how = "capcomd evidence cat <evidenceId> [<artifact>] [--lines 120:180 | --grep <re> | --tail 60]";
	const r = recordOr404(store, positionals[2], values["run-id"] as string | undefined, how);
	const name = positionals[3];
	const artifact = name === undefined ? r.artifacts[0] : r.artifacts.find((a) => a.name === name);
	if (!artifact) throw new RelayError("not_found", name === undefined ? `${r.evidenceId} has no artifact` : `${r.evidenceId} has no artifact named ${name}`, r.artifacts.length ? `It has: ${r.artifacts.map((a) => a.name).join(", ")}` : `Its record: capcomd evidence show ${r.evidenceId}`);
	const gone = () => new RelayError("not_found", `${artifact.name}'s bytes are no longer stored (the store's sweep removes old runs' artifacts)`, `Its record: capcomd evidence show ${r.evidenceId}`);
	if (!isTextArtifact(artifact)) {
		const bytes = store.readBlob(artifact.digest) ?? (() => { throw gone(); })();
		process.stdout.write(bytes);
		return EXIT.ok;
	}
	if ([values.lines, values.grep, values.tail].filter((v) => v !== undefined).length > 1) usage(`one of --lines, --grep and --tail: ${how}`);
	const range = values.lines === undefined ? null : /^(\d+):(\d+)$/.exec(values.lines as string) ?? usage(`--lines takes first:last, e.g. 120:180 (at most ${EVIDENCE_SLICE_MAX_LINES} lines): ${values.lines}`);
	if (range && Number(range[2]) < Number(range[1])) usage(`--lines takes first:last, the last not before the first: ${values.lines}`);
	const plain = values.lines === undefined && values.grep === undefined && values.tail === undefined;
	const asked = range ? { from: Number(range[1]), lines: Number(range[2]) - Number(range[1]) + 1 }
		: values.grep !== undefined ? { grep: values.grep }
		: values.tail !== undefined ? { tail: values.tail }
		: { lines: CAT_DEFAULT_LINES };
	let slice: ArtifactSlice | null = null;
	try { slice = artifactSlice(store, artifact, asked); } catch (e) { refused(e); }
	if (!slice) throw gone();
	if (slice.lines.length) console.log(slice.lines.map((l) => l.text).join("\n"));
	const last = slice.lines.at(-1)?.n ?? 0;
	if (plain && last < slice.total) console.log(`${slice.lines.length} of ${slice.total} lines. Next: --lines ${last + 1}:${Math.min(slice.total, last + CAT_DEFAULT_LINES)}. Or --grep <re>, --tail N.`);
	else if (slice.truncated) console.log(`${slice.lines.length} of ${slice.matched} matching lines (one read returns at most ${EVIDENCE_SLICE_MAX_LINES}). Narrow the pattern, or read a range with --lines.`);
	return EXIT.ok;
}

async function add(store: EvidenceStore, { positionals, values, json }: Cmd): Promise<number> {
	const how = "capcomd evidence add <file|-> --run-id <runId> --summary <text> [--claim <id>] [--name <n>]";
	const file = positionals[2] ?? usage(`a file (or - for stdin) required: ${how}`);
	const runId = (values["run-id"] as string | undefined) ?? usage(`--run-id required: ${how}`);
	if (typeof values.summary !== "string") usage(`--summary required: ${how}`);
	if (file !== "-" && !existsSync(file)) throw new RelayError("not_found", `No file ${file}`, HINT);
	const bytes = file === "-" ? new Uint8Array(await Bun.stdin.arrayBuffer()) : new Uint8Array(readFileSync(file));
	// Text when it reads as text: stored with its secrets redacted, and served as lines.
	let text: string | null = null;
	try { if (!bytes.includes(0)) text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
	const body = ExhibitBody.safeParse({
		name: (values.name as string | undefined) ?? (file === "-" ? "stdin.txt" : basename(file)), summary: values.summary,
		...(values.claim ? { claimIds: [values.claim as string] } : {}),
		...(text !== null ? { mediaType: "text/plain", text } : { mediaType: "application/octet-stream", data: Buffer.from(bytes).toString("base64") }),
	});
	if (!body.success) usage(`${body.error.issues[0]!.path.join(".") || "exhibit"}: ${body.error.issues[0]!.message} (${how})`);
	const record = await addExhibit(store, runId, body.data).catch(refused);
	if (json) out({ runId, evidenceId: record.evidenceId, record });
	else console.log(`${record.evidenceId}  stored as an exhibit of ${runId}: ${record.artifacts[0]!.name} (${size(record.artifacts[0]!.bytes)}). Show it: capcomd evidence show ${record.evidenceId}`);
	return EXIT.ok;
}

/** `capcomd evidence` */
export const evidenceCommand: KernelCommand = async (c) => {
	const store = evidenceStore();
	switch (c.positionals[1]) {
		case "list": return list(store, c);
		case "show": return show(store, c);
		case "cat": return cat(store, c);
		case "add": return add(store, c);
		default: return usage("capcomd evidence list <runId> | show <evidenceId> | cat <evidenceId> [<artifact>] | add <file|-> --run-id <runId> --summary <text>");
	}
};
