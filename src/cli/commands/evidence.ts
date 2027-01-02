// `capcomd evidence list|show|cat|add` and what the evidence routes (src/api/server.ts) share with it.
// The command asks the running daemon's routes (the
// store it reads is `<state>/evidence` of the daemon's home); `--local` reads and writes the store at this process's
// own state dir (src/utils/home.ts stateDir) instead. Either way one line on stderr says which store it used.
import { existsSync, readdirSync, readFileSync } from "fs";
import { basename, join } from "path";
import type { z } from "zod";
import { EVIDENCE_FIELDS, EVIDENCE_GREP_MAX_CHARS, EVIDENCE_PAGE_MAX, EVIDENCE_SLICE_MAX_LINES, EvidenceId, EvidenceSliceQuery, ExhibitBody } from "../../api/contract";
import type { ClientScope } from "../../api/clients";
import { EXIT, RelayError } from "../../core/errors";
import type { PluginsSnapshot } from "../../plugins/snapshot";
import { stateDir } from "../../utils/home";
import { strengthsOf } from "../../verification/fold";
import { EvidenceStoreError, excerptOf, openStore, type ArtifactRef, type ArtifactSlice, type Evidence, type EvidenceStore, type GrepMatch } from "../../verification/store";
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

/** What a caller asked of an artifact, within what it may ask (the contract's EvidenceSliceQuery: at most
 *  EVIDENCE_SLICE_MAX_LINES lines, a pattern of at most EVIDENCE_GREP_MAX_CHARS characters): `invalid_slice` outside it. */
export function sliceQuery(asked: Record<string, unknown>): z.infer<typeof EvidenceSliceQuery> {
	const q = EvidenceSliceQuery.safeParse(asked);
	if (!q.success) throw new EvidenceStoreError("invalid_slice", `${q.error.issues[0]!.path.join(".") || "slice"}: from, lines and tail are whole numbers from 1 (lines and tail at most ${EVIDENCE_SLICE_MAX_LINES}), grep a pattern of 1 to ${EVIDENCE_GREP_MAX_CHARS} characters`);
	if (q.data.tail !== undefined && (q.data.grep !== undefined || q.data.from !== undefined || q.data.lines !== undefined)) throw new EvidenceStoreError("invalid_slice", "tail goes alone: not with grep, from or lines");
	if (q.data.grep !== undefined && q.data.lines !== undefined) throw new EvidenceStoreError("invalid_slice", "grep goes with from, not with lines");
	return q.data;
}

/** A slice of a text artifact, within what a caller may ask (sliceQuery). `match`: what `grep` is, a fixed string
 *  matched without regard to case (the daemon's route) or a regular expression (`--local`: the store's
 *  `invalid_grep` for one that is not). null when the bytes are not there. */
export function artifactSlice(store: EvidenceStore, artifact: ArtifactRef, asked: Record<string, unknown>, match: GrepMatch): ArtifactSlice | null {
	return store.readArtifact(artifact.digest, { ...sliceQuery(asked), match });
}

/** Stores an exhibit (evidence-store.md §7): one artifact and a record of it. The record is an agent's, whoever asks:
 *  the kernel's writer sets `origin`, and nothing ran, so its outcome is not_run (not_applicable), with no reach, no
 *  sensitivity and no verification. The store's errors pass through (artifact_too_large, run_full, invalid_result). */
export async function addExhibit(store: EvidenceStore, runId: string, body: z.infer<typeof ExhibitBody>, agentId?: string): Promise<Evidence> {
	const w = evidenceWriter(store, {
		runId, vfyId: null, verifier: { name: "exhibit", version: "1", kind: "exhibit" }, ...(agentId ? { agentId } : {}),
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

/** A page of a run's records as `list` prints it; `limit` 0 is every record. */
type Page = { records: Array<Partial<Evidence>>; total: number; next: string | null };
type ListQuery = { vfyId?: string; claimId?: string; outcome?: "fail"; limit: number; cursor?: string; excerpt: boolean };
/**
 * Where the records are: the running daemon's routes, or (`--local`) the store at this process's state dir. `where`
 * is the stderr line that says which. `again`: what a printed command adds to reach the same record the same way.
 */
interface Source {
	readonly local: boolean;
	readonly where: string;
	again(runId: string): string;
	list(runId: string, q: ListQuery): Promise<Page>;
	/** The record `evidenceId` names, in `runId` (the daemon needs it; the local store finds the run when absent). */
	record(evidenceId: string, runId: string | undefined): Promise<Evidence | null>;
	/** A text artifact's slice (a query sliceQuery accepts); null when its bytes are gone. */
	slice(r: Evidence, a: ArtifactRef, q: Record<string, unknown>): Promise<ArtifactSlice | null>;
	bytes(r: Evidence, a: ArtifactRef): Promise<Uint8Array | null>;
	add(runId: string, body: z.infer<typeof ExhibitBody>): Promise<Evidence>;
}

function localSource(store: EvidenceStore): Source {
	return {
		local: true, where: `evidence: local store ${store.dir} (--local)`,
		again: (runId) => ` --run-id ${runId} --local`,
		async list(runId, q) {
			let all: Evidence[] = [];
			try { all = store.listRecords(runId, { ...(q.vfyId ? { vfyId: q.vfyId } : {}), ...(q.claimId ? { claimId: q.claimId } : {}), ...(q.outcome ? { outcome: q.outcome } : {}) }); } catch (e) { refused(e); }
			try { return evidencePage(all, { ...(q.excerpt ? { fields: EVIDENCE_FIELDS } : {}), ...(q.limit > 0 ? { limit: q.limit } : {}), ...(q.cursor ? { cursor: q.cursor } : {}) }); } catch (e) { return refused(e); }
		},
		async record(id, runId) { return findRecord(store, id, runId); },
		async slice(_r, a, q) { try { return artifactSlice(store, a, q, "regex"); } catch (e) { return refused(e); } },
		async bytes(_r, a) { return store.readBlob(a.digest); },
		async add(runId, body) { return addExhibit(store, runId, body).catch(refused); },
	};
}

const START = "Start the daemon (capcomd serve, or capcomd service install) and retry, or pass --local to read and write the evidence store on this computer directly.";
/** The daemon's answer as the CLI's error: what was asked is wrong (400, 422: usage), the store is full (409, 413), or it
 *  refused the call. A 404 is the caller's to say. */
const refusedBy = (status: number, body: Record<string, unknown>): never => {
	const message = typeof body.message === "string" ? body.message : `HTTP ${status}`;
	if (status === 400 || status === 422) throw new RelayError("usage", message, HINT);
	if (status === 404) throw new RelayError("not_found", message, "List a run's records: capcomd evidence list <runId>");
	if (status === 409 || status === 413) throw new RelayError("conflict", message, HINT);
	throw new RelayError("run_failed", `the daemon refused the call (HTTP ${status}): ${message}`, "Retry; if it keeps failing, see the daemon's log.");
};

/** The running daemon's routes (src/cli/daemon.ts callDaemon, one token per call). */
function daemonSource(daemon: PluginsSnapshot, socket: string): Source {
	const enc = encodeURIComponent;
	const call = async (method: "GET" | "POST", path: string, scope: ClientScope, body?: unknown) => {
		const { callDaemon } = await import("../daemon");
		const ask = () => callDaemon(method, path, { scope, snapshot: daemon, ...(body !== undefined ? { body } : {}) });
		let r = await ask();
		// Another process rewrote the clients file between this one's write and the daemon's read: a new token is.
		if (r.kind === "answered" && r.status === 401) r = await ask();
		if (r.kind === "none") throw new RelayError("engine_unreachable", "No capcomd daemon is running: capcomd evidence reads the daemon's evidence store.", START);
		if (r.kind === "unreachable") throw new RelayError("engine_unreachable", `The daemon (pid ${r.pid}) didn't answer: ${r.reason}`, START);
		return r;
	};
	const artifactPath = (r: Evidence, a: ArtifactRef) => `/v1/runs/${enc(r.runId)}/evidence/${enc(r.evidenceId)}/artifacts/${enc(a.name)}`;
	return {
		local: false, where: `evidence: from the daemon at ${socket}`,
		again: (runId) => ` --run-id ${runId}`,
		async list(runId, q) {
			const records: Page["records"] = [];
			let cursor = q.cursor, total = 0, next: string | null = null;
			// The route returns at most EVIDENCE_PAGE_MAX a page: a longer list (or all of it, limit 0) is several.
			do {
				const take = q.limit > 0 ? Math.min(EVIDENCE_PAGE_MAX, q.limit - records.length) : EVIDENCE_PAGE_MAX;
				const params = new URLSearchParams({ ...(q.vfyId ? { vfyId: q.vfyId } : {}), ...(q.claimId ? { claimId: q.claimId } : {}), ...(q.outcome ? { outcome: q.outcome } : {}), limit: String(take), ...(cursor ? { cursor } : {}) });
				const r = await call("GET", `/v1/runs/${enc(runId)}/evidence?${params}`, "read");
				if (r.status === 404) throw new RelayError("not_found", `The daemon has no run ${runId}`, "Check the run's id: capcomd status <runId>");
				if (r.status !== 200) refusedBy(r.status, r.body);
				const page = r.body as unknown as Page;
				records.push(...page.records);
				total = page.total; next = page.next; cursor = next ?? undefined;
			} while (next !== null && (q.limit === 0 || records.length < q.limit));
			return { records, total, next };
		},
		async record(id, runId) {
			if (!EvidenceId.safeParse(id).success || runId === undefined) return null;
			const r = await call("GET", `/v1/runs/${enc(runId)}/evidence/${enc(id)}`, "read");
			if (r.status === 404) return null;
			if (r.status !== 200) refusedBy(r.status, r.body);
			return r.body as unknown as Evidence;
		},
		async slice(r, a, q) {
			const params = new URLSearchParams(Object.entries(sliceQuery(q)).map(([k, v]): [string, string] => [k, String(v)]));
			const got = await call("GET", `${artifactPath(r, a)}?${params}`, "read");
			if (got.status === 404) return null;
			if (got.status !== 200) refusedBy(got.status, got.body);
			const { lines, total, matched, truncated } = got.body as unknown as ArtifactSlice;
			return { lines, total, matched, truncated };
		},
		// A binary artifact's bytes: callDaemon reads JSON, so this one call is made here, the same way.
		async bytes(r, a) {
			const C = await import("../../api/clients");
			const made = C.oneCallClient("capcomd CLI (one call)", ["read"]);
			try {
				let res: Response;
				try { res = await fetch(`http://localhost${artifactPath(r, a)}`, { unix: socket, signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${made.token}` } } as RequestInit); } catch (e) {
					throw new RelayError("engine_unreachable", `The daemon (pid ${daemon.pid}) didn't answer: ${socket} (${(e as { code?: string }).code ?? (e as Error).name})`, START);
				}
				if (res.status === 404) return null;
				if (res.status !== 200) refusedBy(res.status, (await res.json().catch(() => ({}))) as Record<string, unknown>);
				return new Uint8Array(await res.arrayBuffer());
			} finally {
				try { made.remove(); } catch { /* its token ends with this process */ }
			}
		},
		async add(runId, body) {
			const r = await call("POST", `/v1/runs/${enc(runId)}/evidence`, "steer", body);
			if (r.status === 404) throw new RelayError("not_found", `The daemon has no run ${runId}`, "Check the run's id: capcomd status <runId>");
			if (r.status !== 201) refusedBy(r.status, r.body);
			return r.body as unknown as Evidence;
		},
	};
}

/** The source this command uses, said on stderr (stdout stays the output: text, --json or an artifact's bytes). */
async function openSource(local: boolean): Promise<Source> {
	let source: Source;
	if (local) source = localSource(evidenceStore());
	else {
		const daemon = (await import("../../plugins/snapshot")).readSnapshot();
		if (!daemon) throw new RelayError("engine_unreachable", "No capcomd daemon is running: capcomd evidence reads the daemon's evidence store.", START);
		const socket = typeof daemon.socket === "string" && daemon.socket ? daemon.socket : await (await import("./serve")).harnessSocket();
		source = daemonSource(daemon, socket);
	}
	console.error(source.where);
	return source;
}

/** The run `show` and `cat` read a record of: --run-id, which the daemon's routes need (the local store finds it). */
const runOf = (c: Cmd, how: string): string | undefined => {
	const runId = c.values["run-id"] as string | undefined;
	if (runId === undefined && !c.values.local) usage(`--run-id required (the daemon finds a record in its run; --local looks in every run): ${how}`);
	return runId;
};
const recordOr404 = async (source: Source, id: string, runId: string | undefined): Promise<Evidence> =>
	(await source.record(id, runId)) ?? (() => { throw new RelayError("not_found", `No evidence record ${id}${runId ? ` in ${runId}` : ""}`, "List a run's records: capcomd evidence list <runId>"); })();

async function list(open: () => Promise<Source>, { positionals, values, json }: Cmd): Promise<number> {
	const runId = positionals[2] ?? usage("runId required: capcomd evidence list <runId>");
	const limit = count(values.limit, "--limit") ?? LIST_DEFAULT;
	const filter = { ...(values.vfy ? { vfyId: values.vfy as string } : {}), ...(values.claim ? { claimId: values.claim as string } : {}), ...(values.failed ? { outcome: "fail" as const } : {}) };
	const cursor = values.cursor as string | undefined;
	const source = await open();
	const page = await source.list(runId, { ...filter, limit, ...(cursor ? { cursor } : {}), excerpt: !json });
	if (json) { out({ runId, ...page }); return EXIT.ok; }
	if (!page.total) { console.log(`No evidence for ${runId}${Object.keys(filter).length ? " matches" : ""}.`); return EXIT.ok; }
	for (const line of table(page.records.map((r) => evidenceColumns(r as Evidence)))) console.log(line);
	console.log(`${page.records.length} of ${page.total}. Narrow with --failed, --claim, --vfy.${page.next ? ` Next: --cursor ${page.next}. All: --limit 0.` : ""} Full record: capcomd evidence show <id>${source.again(runId)}`);
	return EXIT.ok;
}

async function show(open: () => Promise<Source>, c: Cmd): Promise<number> {
	const how = "capcomd evidence show <evidenceId> --run-id <runId>";
	const id = c.positionals[2] ?? usage(`evidenceId required: ${how}`);
	const runId = runOf(c, how);
	const source = await open();
	const r = await recordOr404(source, id, runId);
	if (c.json) { out({ record: r }); return EXIT.ok; }
	const again = source.again(r.runId);
	const [, outcome, third, verifier, , took] = evidenceColumns(r);
	const lines = [
		[r.evidenceId, outcome, third, verifier, took].filter(Boolean).join("  "),
		`run ${r.runId} · ${r.vfyId ? `vfy ${r.vfyId}` : "no verification"} · origin ${r.origin} · attempt ${r.attempt}${r.attemptsAgree === false ? " (attempts disagree)" : ""} · ${r.startedAt}`,
		`summary: ${cut(r.summary, 240)}`,
		...(r.claimIds.length ? [`claims: ${cut(r.claimIds.join(", "), 200)}`] : []),
		...(r.subject.tree ? [`tree ${r.subject.tree.slice(0, 12)} · commit ${r.subject.commit.slice(0, 12)} · env ${r.environment.envId} (${r.environment.place}, ${r.environment.checkout})`] : []),
		...(r.recipe ? [`recipe: ${cut(r.recipe.command, 200)}  (cwd ${r.recipe.cwd}, timeout ${seconds(r.recipe.timeoutMs)})`] : []),
		...(r.reach ? [`reach: ${r.reach.units} units${r.reach.witness ? ` · ${cut(r.reach.witness, 120)}` : ""}`] : []),
		...(r.sensitivity.kind !== "none" ? [`sensitivity: ${r.sensitivity.kind}${r.sensitivity.detail ? ` · ${cut(r.sensitivity.detail, 120)}` : ""}`] : []),
		...(r.artifacts.length ? ["artifacts:", ...r.artifacts.slice(0, 8).map((a) => `  ${a.name}  ${a.mediaType}  ${size(a.bytes)}${a.kept === "head_tail" ? " (head and tail kept)" : ""}  capcomd evidence cat ${r.evidenceId} ${a.name}${again}`), ...(r.artifacts.length > 8 ? [`  … ${r.artifacts.length - 8} more: --json`] : [])] : []),
	];
	if (r.excerpt !== null) {
		lines.push("excerpt:");
		// The excerpt is at most 40 lines; what would take the output over its budget is left to `cat`.
		let bytes = Buffer.byteLength(lines.join("\n"));
		const excerpt = r.excerpt.split("\n");
		const fits = excerpt.findIndex((l) => (bytes += Buffer.byteLength(l) + 1) > SHOW_MAX_BYTES - 120);
		lines.push(...(fits < 0 ? excerpt : [...excerpt.slice(0, fits), `… ${excerpt.length - fits} more lines: capcomd evidence show ${r.evidenceId}${again} --json${r.artifacts[0] ? `, or capcomd evidence cat ${r.evidenceId}${again}` : ""}`]));
	}
	console.log(lines.join("\n"));
	return EXIT.ok;
}

async function cat(open: () => Promise<Source>, c: Cmd): Promise<number> {
	const { positionals, values } = c;
	const how = "capcomd evidence cat <evidenceId> [<artifact>] --run-id <runId> [--lines 120:180 | --grep <text> | --tail 60] (--grep: a fixed string, any case; with --local, a regular expression)";
	const id = positionals[2] ?? usage(`evidenceId required: ${how}`);
	const runId = runOf(c, how);
	const source = await open();
	const r = await recordOr404(source, id, runId);
	const again = source.again(r.runId);
	const name = positionals[3];
	const artifact = name === undefined ? r.artifacts[0] : r.artifacts.find((a) => a.name === name);
	if (!artifact) throw new RelayError("not_found", name === undefined ? `${r.evidenceId} has no artifact` : `${r.evidenceId} has no artifact named ${name}`, r.artifacts.length ? `It has: ${r.artifacts.map((a) => a.name).join(", ")}` : `Its record: capcomd evidence show ${r.evidenceId}${again}`);
	const gone = () => new RelayError("not_found", `${artifact.name}'s bytes are no longer stored (the store's sweep removes old runs' artifacts)`, `Its record: capcomd evidence show ${r.evidenceId}${again}`);
	if (!isTextArtifact(artifact)) {
		const bytes = (await source.bytes(r, artifact)) ?? (() => { throw gone(); })();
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
	// What may be asked is checked here first, in either mode: the same one-line refusal.
	try { sliceQuery(asked); } catch (e) { refused(e); }
	const slice = await source.slice(r, artifact, asked);
	if (!slice) throw gone();
	if (slice.lines.length) console.log(slice.lines.map((l) => l.text).join("\n"));
	const last = slice.lines.at(-1)?.n ?? 0;
	if (plain && last < slice.total) console.log(`${slice.lines.length} of ${slice.total} lines. Next: --lines ${last + 1}:${Math.min(slice.total, last + CAT_DEFAULT_LINES)}. Or --grep <text>, --tail N.`);
	else if (slice.truncated) console.log(`${slice.lines.length} of ${slice.matched} matching lines (one read returns at most ${EVIDENCE_SLICE_MAX_LINES}). Narrow the pattern, or read a range with --lines.`);
	return EXIT.ok;
}

/** An image's media type, from its first bytes (never its name). */
export function imageType(b: Uint8Array): string | null {
	const at = (i: number, s: string) => [...s].every((c, n) => b[i + n] === c.charCodeAt(0));
	if (b[0] === 0x89 && at(1, "PNG")) return "image/png";
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	if (at(0, "GIF8")) return "image/gif";
	return at(0, "RIFF") && at(8, "WEBP") ? "image/webp" : null;
}

async function add(open: () => Promise<Source>, { positionals, values, json }: Cmd): Promise<number> {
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
		...(text !== null ? { mediaType: "text/plain", text } : { mediaType: imageType(bytes) ?? "application/octet-stream", data: Buffer.from(bytes).toString("base64") }),
	});
	if (!body.success) usage(`${body.error.issues[0]!.path.join(".") || "exhibit"}: ${body.error.issues[0]!.message} (${how})`);
	const source = await open();
	const record = await source.add(runId, body.data);
	if (json) out({ runId, evidenceId: record.evidenceId, record });
	else console.log(`${record.evidenceId}  stored as an exhibit of ${runId}: ${record.artifacts[0]!.name} (${size(record.artifacts[0]!.bytes)}). Show it: capcomd evidence show ${record.evidenceId}${source.again(runId)}`);
	return EXIT.ok;
}

/** `capcomd evidence`: the daemon's store, or with --local this computer's. Each subcommand checks what it was given
 *  before it opens either. */
export const evidenceCommand: KernelCommand = async (c) => {
	let opened: Promise<Source> | undefined;
	const open = () => (opened ??= openSource(!!c.values.local));
	switch (c.positionals[1]) {
		case "list": return list(open, c);
		case "show": return show(open, c);
		case "cat": return cat(open, c);
		case "add": return add(open, c);
		default: return usage("capcomd evidence list <runId> | show <evidenceId> --run-id <runId> | cat <evidenceId> [<artifact>] --run-id <runId> | add <file|-> --run-id <runId> --summary <text> [--local]");
	}
};
