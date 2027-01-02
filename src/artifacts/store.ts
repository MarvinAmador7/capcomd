// Artifacts: something an agent made to be opened and used. A folder of a few files, in numbered versions, that belongs to
// a project: <home>/artifacts/<id>/{record.json, state.json, data.sqlite, v/<n>/{source,out}}. What it keeps (data.sqlite)
// is its own and outlives its versions.
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { artifactsDir } from "./base";
import { lists, type Lists } from "./lists.js";

type Env = Record<string, string | undefined>;
/** page: plain files. app: built, with live data or actions. */
export type ArtifactKind = "page" | "app";
export interface Version { n: number; at: string; kind: ArtifactKind; needs: string[]; runId: string; agentId: string; note: string | null; /** The turn it was made in. */ epoch?: number; /** What people can do in it. */ does?: Array<{ name: string; about: string }>; /** A small change asked for on the page itself (quick.ts), not its agent's own. */ quick?: true }
export interface Artifact { id: string; name: string; project: string; runId: string; agentId: string; createdAt: string; current: number; versions: Version[]; /** Connections a person turned off for it. */ off: string[]; /** The version a person last had open, and when. */ seen?: { version: number; at: string }; /** A person deleted it: it can be put back for a while. */ deletedAt?: string }
/** Did this agent make one, or a version of one, in this turn? */
export const madeBy = (runId: string, agentId: string, epoch: number, env?: Env) => list(env).some((a) => a.versions.some((v) => v.runId === runId && v.agentId === agentId && v.epoch === epoch));
/** What happened the last time it was drawn. */
export interface Drawn { at: string | null; /** When everything on it was last read. */ fresh: string | null; problem: { code: "signin" | "away" | "broken"; message: string; missing: boolean } | null }

const ID = /^art-[a-z0-9]{12}$/;
export const isArtifact = (id: string) => ID.test(id);
export const homeOf = (id: string, env: Env = process.env) => { if (!ID.test(id)) throw new Error("no such artifact"); return join(artifactsDir(env), id); };
export const versionDir = (id: string, n: number, env: Env = process.env) => join(homeOf(id, env), "v", String(n));
const json = <T>(p: string): T | null => { try { return JSON.parse(readFileSync(p, "utf8")) as T; } catch { return null; } };
function put(p: string, v: unknown) { mkdirSync(dirname(p), { recursive: true, mode: 0o700 }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(v, null, 1), { mode: 0o600 }); renameSync(t, p); }

export const get = (id: string, env: Env = process.env) => (ID.test(id) ? json<Artifact>(join(homeOf(id, env), "record.json")) : null);
export const save = (a: Artifact, env: Env = process.env) => put(join(homeOf(a.id, env), "record.json"), a);
export const drawn = (id: string, env: Env = process.env): Drawn => json<Drawn>(join(homeOf(id, env), "state.json")) ?? { at: null, fresh: null, problem: null };
export const setDrawn = (id: string, d: Drawn, env: Env = process.env) => put(join(homeOf(id, env), "state.json"), d);
export function list(env: Env = process.env): Artifact[] {
	const dir = artifactsDir(env);
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((n) => ID.test(n)).flatMap((n) => get(n, env) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export const newId = () => `art-${randomBytes(9).toString("hex").slice(0, 12)}`;

const FILES_MAX = 60, BYTES_MAX = 4 * 1024 * 1024;
export interface SourceFile { path: string; text?: string; data?: string }
/** The files an agent sent, checked: a flat, small folder of its own. */
export function checked(files: unknown): SourceFile[] | string {
	if (!Array.isArray(files) || !files.length) return "it needs files: page.html for a page, or artifact.json, actions.ts and page.tsx for one with live data";
	if (files.length > FILES_MAX) return `at most ${FILES_MAX} files`;
	const seen = new Set<string>();
	let bytes = 0;
	for (const f of files as SourceFile[]) {
		if (typeof f?.path !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.\/-]{0,200}$/.test(f.path) || normalize(f.path) !== f.path || f.path.split("/").some((p) => p.startsWith(".") || p === "node_modules")) return `${JSON.stringify(f?.path)} isn't a file name it can have`;
		if (seen.has(f.path.toLowerCase())) return `${f.path} is there twice`;
		seen.add(f.path.toLowerCase());
		if (typeof f.text !== "string" && typeof f.data !== "string") return `${f.path} has no text`;
		bytes += (f.text ?? f.data)!.length;
	}
	return bytes > BYTES_MAX ? "it's over 4 MB: use smaller pictures" : files as SourceFile[];
}
export function readSource(dir: string): SourceFile[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => {
		const p = join(f.parentPath, f.name), bytes = readFileSync(p), path = p.slice(dir.length + 1);
		return bytes.includes(0) ? { path, data: bytes.toString("base64") } : { path, text: bytes.toString("utf8") };
	});
}
export function writeSource(dir: string, files: SourceFile[]) {
	rmSync(dir, { recursive: true, force: true });
	for (const f of files) { const p = join(dir, f.path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, f.text ?? Buffer.from(f.data!, "base64")); }
}

/** What an artifact keeps: names and values, its own. */
const dbs = new Map<string, Database>();
function db(id: string, env: Env): Database {
	const p = join(homeOf(id, env), "data.sqlite");
	let d = dbs.get(p);
	if (!d) { d = new Database(p, { create: true }); d.run("PRAGMA journal_mode = WAL"); d.run("CREATE TABLE IF NOT EXISTS kv (space TEXT, k TEXT, v TEXT, PRIMARY KEY (space, k))"); dbs.set(p, d); }
	return d;
}
export function keep(id: string, space: string, k: string, v: unknown, env: Env = process.env) {
	const text = JSON.stringify(v ?? null);
	if (typeof k !== "string" || !k || k.length > 200) throw new Error("a name is 1 to 200 characters");
	if (text.length > 2 * 1024 * 1024) throw new Error(`"${k}" is over 2 MB`);
	const d = db(id, env), all = (d.query("SELECT sum(length(v)) AS n FROM kv WHERE space = ?").get(space) as { n: number | null }).n ?? 0;
	if (all + text.length > 50 * 1024 * 1024) throw new Error("it already keeps 50 MB");
	d.query("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)").run(space, k, text);
}
export const kept = (id: string, space: string, k: string, env: Env = process.env): unknown => { const r = db(id, env).query("SELECT v FROM kv WHERE space = ? AND k = ?").get(space, String(k)) as { v: string } | null; return r ? JSON.parse(r.v) : null; };
export const unkeep = (id: string, space: string, k: string | null, env: Env = process.env) => { k === null ? db(id, env).query("DELETE FROM kv WHERE space = ?").run(space) : db(id, env).query("DELETE FROM kv WHERE space = ? AND k = ?").run(space, k); };
const tables = new WeakMap<Database, Lists>();
/** Its lists: rows that sort, filter and search. */
export function listsOf(id: string, env: Env = process.env): Lists {
	const d = db(id, env);
	let l = tables.get(d);
	if (!l) {
		// A change inside a change is part of it, as in the keeper of a shared one.
		const sql = (q: string, ...w: any[]) => d.query(q).all(...w) as any[];
		l = lists({ sql, size: () => { const n = (k: string) => Number(Object.values(d.query(`PRAGMA ${k}`).get() as object)[0]); return (n("page_count") - n("freelist_count")) * n("page_size"); }, together: (fn) => (d.inTransaction ? fn() : d.transaction(fn)()) });
		tables.set(d, l);
	}
	return l;
}
export const keptCount = (id: string, env: Env = process.env) => (existsSync(join(homeOf(id, env), "data.sqlite")) ? (db(id, env).query("SELECT count(*) AS n FROM kv WHERE space = 'data'").get() as { n: number }).n + listsOf(id, env).total() : 0);
export function remove(id: string, env: Env = process.env) { const p = join(homeOf(id, env), "data.sqlite"); dbs.get(p)?.close(); dbs.delete(p); rmSync(homeOf(id, env), { recursive: true, force: true }); }

/** What a version that is still being checked says it needs (its own file: it has no record yet). */
export function needsOf(dir: string): string[] | null { const m = json<{ needs?: Record<string, unknown> }>(join(dir, "artifact.json")); return m ? Object.keys(m.needs ?? {}).filter((k) => m.needs![k]) : null; }
export const pendingNeeds = (id: string, n: number, env: Env = process.env): string[] => needsOf(join(versionDir(id, n, env), "source")) ?? [];
