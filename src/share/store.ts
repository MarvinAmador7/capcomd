// What is shared, on this Mac: <home>/shares/<artifact>.json for each page (0600: it holds what lets the Mac in over there)
// and asks.json for what agents asked. Written whole and moved into place, so a stop in the middle leaves the last one.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeFile, withProcessHome } from "../utils/home";
import { isArtifact } from "../artifacts/store";
import { alone } from "../vault/store";
import type { Drawing } from "./draw";
import type { Access, Asked, Env, HostError, Part, Placed, Rules, TalkAsk, TalkState, Updates } from "./types";

export interface Said { from: "visitor" | "owner" | "agent"; name: string; email?: string; text: string; at: string }
export interface Talk {
	id: string; part: Part | null; state: TalkState; messages: Said[];
	/** When it last moved. */
	at: string;
	changeId: string | null;
	agent: { name: string; face: string | null } | null;
	/** Its change is made, in this version: done once the people have that version. */
	made?: { says: string; version: number };
	/** Somebody wrote more while an agent was on it: the person hasn't read that yet. */
	more?: true;
	ask?: TalkAsk | null;
	closedBy?: string | null;
	/** The version it was when the agent was asked. */
	asked?: number;
	/** What came of it, oldest first: the version each change is in, and the one before it. */
	changes?: Array<{ version: number; was: number | null; at: string }>;
}
export interface Problem { code: HostError["code"]; message: string }
export interface Who { access: Access; people: string[] }
export interface Kept extends Who {
	artifactId: string; at: string; updates: Updates;
	/** It is being taken away, and never comes back. */
	stopping?: true;
	/** Nobody can open it any more (stopping). */
	closed?: true;
	problem: Problem | null;
	placed: Placed | null;
	/** Whom the host lets in, and whom the page over there does. */
	told: Who | null; pushed: Who | null;
	/** Which program is over there (sync.ts `edition`): an older one is replaced. */
	program?: string;
	seq: number;
	/** The version they should see, and the one they do. */
	want: number; version: number | null;
	/** What was last sent, to send only what changed. */
	mark: string | null; sentAt: string | null;
	/** Services these people were shown, and those the person kept to themselves. */
	shown: string[]; kept: string[];
	cursor: number; opens: number; openedAt: string | null; seen: Record<string, string>;
	/** Who has it open, as of the last news. */
	here: { at: number; who: string[] };
	talks: Talk[];
	/** Its app runs over there: which version of it, with what. */
	app?: { version: number; mark: string };
	/** What it keeps is there too (`moved`), or on its way: `seed` names that move. */
	data?: { seed: string; moved: boolean };
	/** The copy of that on this Mac: as of which change there, and when it was made. */
	copied?: { changed: number; at: number };
	/** Who may do what, and what the page over there was told of it. */
	rules?: Rules; toldRules?: string;
	/** What people want to do that waits for a yes, and what kept it from being drawn. */
	asked?: Asked[]; trouble?: { code: string; says: string } | null;
	/** Goes up when a talk changes, and what the page over there has. */
	talked: number; toldTalks: number;
}
export interface Ask extends Who { /** Not to share it: who may do what in it. */ rules?: Rules; id: string; artifactId: string; runId: string; agentId: string; project: string; why: string; at: string; state: "asked" | "allowed" | "declined" }

const dir = (env: Env) => homeFile("shares", withProcessHome(env));
const file = (id: string, env: Env) => { if (!isArtifact(id)) throw new Error("no such artifact"); return join(dir(env), `${id}.json`); };
const json = <T>(p: string): T | null => { try { return JSON.parse(readFileSync(p, "utf8")) as T; } catch { return null; } };
function put(p: string, v: unknown, env: Env) {
	mkdirSync(dir(env), { recursive: true, mode: 0o700 });
	const t = `${p}.${process.pid}.tmp`;
	writeFileSync(t, JSON.stringify(v, null, 1), { mode: 0o600 }); renameSync(t, p);
}
export const get = (id: string, env: Env = process.env) => (isArtifact(id) ? json<Kept>(file(id, env)) : null);
export const save = (k: Kept, env: Env = process.env) => put(file(k.artifactId, env), k, env);
const beside = (id: string, what: "page" | "files", env: Env) => file(id, env).replace(/json$/, `${what}.json`);
export const drop = (id: string, env: Env = process.env) => { for (const p of [beside(id, "page", env), beside(id, "files", env), file(id, env)]) rmSync(p, { force: true }); };
/** The page as it was last sent. `sameFiles`: only its values are new, and its files are there already. */
export function savePage(id: string, { files, ...d }: Drawing, env: Env, sameFiles = false) {
	if (!sameFiles) put(beside(id, "files", env), { n: d.n, files }, env);
	put(beside(id, "page", env), d, env);
}
export function page(id: string, env: Env): Drawing | null {
	const d = json<Omit<Drawing, "files">>(beside(id, "page", env)), f = json<{ n: number; files: Drawing["files"] }>(beside(id, "files", env));
	return d && f?.n === d.n ? { ...d, files: f.files } : null;
}
/** Read, change and write in one step (nothing awaits between them). undefined: it isn't shared any more. */
export function change(id: string, fn: (k: Kept) => void, env: Env = process.env): Kept | undefined {
	const k = get(id, env);
	if (!k) return undefined;
	const was = JSON.stringify(k);
	fn(k);
	if (JSON.stringify(k) !== was) save(k, env);
	return k;
}
export function list(env: Env = process.env): Kept[] {
	const d = dir(env);
	return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json") && isArtifact(n.slice(0, -5))).flatMap((n) => get(n.slice(0, -5), env) ?? []).sort((a, b) => a.at.localeCompare(b.at)) : [];
}
export const asks = (env: Env = process.env): Ask[] => json<Ask[]>(join(dir(env), "asks.json")) ?? [];
export function changeAsks<T>(fn: (all: Ask[]) => T, env: Env = process.env): T {
	return alone(() => {
		const all = asks(env), out = fn(all);
		put(join(dir(env), "asks.json"), all.slice(-200), env);
		return out;
	}, env);
}
