// What agents and people do with artifacts: make one (built, opened and tried before anyone sees it), ask for a
// connection, use what it shows, open it, go back a version, delete it.
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as C from "../connections/client";
import { change, KINDS, read, type Ask } from "../connections/store";
import { build } from "./base";
import * as H from "./host";
import * as P from "./keys";
import { dataThere, runsThere } from "../share/online";
import * as S from "./store";
import { find } from "../vault/keys";
import { VaultError } from "../vault/store";

type Env = Record<string, string | undefined>;
export interface Maker { runId: string; agentId: string; agent: string; project: string; epoch?: number }
/** A quick change was made from a version that isn't the newest any more, or was stopped. */
export class Moved extends Error {}
/** Told when one got a version, was put on another, deleted, or a small change of it moved on: what is shared follows it (src/share). */
export const watching = new Set<(id: string, env: Env) => void>();
export const told = (id: string, env: Env) => { for (const w of watching) w(id, env); };
export class ArtifactError extends Error { constructor(message: string, readonly hint: string) { super(message); } }

const short = (v: unknown) => { const t = JSON.stringify(v ?? null); return t.length > 3000 ? `${t.slice(0, 3000)}… (${t.length} characters)` : v; };
const making = new Map<string, Promise<unknown>>();
/** One change of a project's artifacts at a time: by name or by id, two makes are of the same one. */
async function alone<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const mine = (making.get(key) ?? Promise.resolve()).then(fn, fn);
	making.set(key, mine.catch(() => {}));
	return mine;
}

export async function make(m: Maker, o: { files: unknown; name?: string; id?: string; note?: string; quick?: { base: number; still: () => boolean }; /** The version its maker last read, or none. */ had?: (id: string) => number }, env: Env = process.env) {
	const files = S.checked(o.files), how = "`capcomd artifact guide` says which files it is made of.";
	if (typeof files === "string") throw new ArtifactError(files, how);
	const text = (p: string) => { const f = files.find((x) => x.path === p); return f ? f.text ?? Buffer.from(f.data!, "base64").toString("utf8") : null; };
	const manifest = text("artifact.json"), app = manifest !== null;
	let name = o.name, needs: string[] = [];
	if (app) {
		let j: { name?: unknown; needs?: unknown };
		try { j = JSON.parse(manifest); } catch (e) { throw new ArtifactError(`artifact.json isn't JSON: ${(e as Error).message}`, how); }
		name ??= typeof j.name === "string" ? j.name : undefined;
		if (j.needs !== undefined && (typeof j.needs !== "object" || j.needs === null || Array.isArray(j.needs))) throw new ArtifactError("needs is an object: {\"zoho\": true, \"data\": true}", how);
		for (const [k, v] of Object.entries(j.needs ?? {})) if (v && ((v === "key") === P.taken(k) || k === "caller")) throw new ArtifactError(v === "key" ? `"${k}" can't be the name of a key here` : `capcomd has no connection "${k}"`, v === "key" ? `Write "${k}": true, or have the key saved under another name.` : `It has: ${Object.keys(KINDS).join(", ")}. For a key the person saved, write "${k}": "key".`);
		needs = Object.entries(j.needs ?? {}).filter(([, v]) => v).map(([k]) => k);
		for (const f of ["actions.ts", "page.tsx"]) if (text(f) === null) throw new ArtifactError(`${f} is missing`, how);
	} else {
		if (text("page.html") === null) throw new ArtifactError("page.html is missing", how);
		name ??= /<title>([^<]+)<\/title>/i.exec(text("page.html")!)?.[1];
	}
	name = name?.replace(/\s+/g, " ").trim();
	if (!name || name.length > 60) throw new ArtifactError("it needs a name of at most 60 characters", "Two or three plain words a person will look for: \"Open deals\".");
	for (const n of needs) {
		if (n === "data" || n === "web" || !Object.hasOwn(KINDS, n)) continue; // a key is checked below, against the page it is for
		// A quick change can't ask for more than the page already has, and a new look doesn't wait for a sign-in.
		if (!o.quick && !allowed(n, m.project, env)) throw new ArtifactError(`this project can't read ${KINDS[n]!.name} yet`, `Ask first: capcomd artifact connect ${n} --why "…", then end your turn.`);
	}
	return alone(m.project, async () => {
		const every = S.list(env).filter((a) => a.project === m.project), mine = every.filter((a) => !a.deletedAt), old = o.id ? mine.find((a) => a.id === o.id) : mine.find((a) => a.versions.some((v) => v.runId === m.runId) && a.name.toLowerCase() === name!.toLowerCase());
		if (o.id && !old && every.some((a) => a.id === o.id)) throw new ArtifactError("the user deleted that one", "Only they can put it back. Make a new one if they asked for it.");
		if (o.quick && old?.current !== o.quick.base) throw new Moved();
		// By id or by name, and once it is its turn: a copy from before the person's own changes must not undo them.
		if (old && o.had) {
			const own = Math.max(o.had(old.id), ...old.versions.filter((v) => v.agentId === m.agentId && !v.quick).map((v) => v.n)), since = old.versions.filter((v) => v.quick && v.n > own && v.n <= old.current);
			if (since.length) throw new ArtifactError(`the person changed it since you last had it: ${since.map((v) => v.note).join(" · ")}`, `Read it again (capcomd artifact get ${old.id}) and make your change on those files, so theirs stay.`);
		}
		if (o.id && !old) throw new ArtifactError(`this project has no artifact ${o.id}`, "capcomd artifact list shows them.");
		const mark = { id: old?.id ?? null, made: !!old, project: m.project, name: old?.name ?? name!, runId: m.runId, agentId: m.agentId }, had = o.quick ? old!.versions.find((v) => v.n === o.quick!.base)!.needs : [];
		for (const k of needs) {
			if (o.quick && !had.includes(k)) throw new ArtifactError(`a small change can't make it read ${P.nameOf(k, env)}`, "Whoever made it asks for that.");
			if (o.quick || P.taken(k) || P.allowed(mark, k, env)) continue;
			try { if (find(k, m.project, env).id !== k) throw new ArtifactError(`this project has no key "${k}"`, "capcomd vault list shows their names: write one of those."); } catch (e) { throw e instanceof VaultError ? new ArtifactError(e.message, e.hint) : e; }
			throw new ArtifactError(`nobody let ${mark.name} read with the ${P.nameOf(k, env)} key yet`, `Ask first: capcomd artifact connect ${k} --page ${old ? old.id : JSON.stringify(name)} --why "…", then end your turn.`);
		}
		const id = old?.id ?? S.newId(), n = Math.max(0, ...(old?.versions.map((v) => v.n) ?? [])) + 1, dir = S.versionDir(id, n, env), now = new Date().toISOString();
		const before = old ? S.drawn(id, env) : null;
		const undo = async () => { await H.close(id, n); if (old) { rmSync(dir, { recursive: true, force: true }); S.setDrawn(id, before!, env); } else S.remove(id, env); };
		S.writeSource(join(dir, "source"), files);
		// The door knows an artifact by its record: a new one gets it now, with no version in it until this one works.
		if (!old) S.save({ id, name: name!, project: m.project, runId: m.runId, agentId: m.agentId, createdAt: now, current: 0, versions: [], off: [] }, env);
		try {
			let shows: Record<string, unknown> = {}, actions: unknown[] = [];
			if (app) {
				const b = await build(join(dir, "source"), join(dir, "out"), env);
				if (!b.ok) throw new ArtifactError(`it doesn't build:\n${b.error}`, "Fix that and make it again. Nobody saw this one.");
				const caller = { kind: "agent" as const, name: m.agent }, l = await H.use(id, n, "@list", null, caller, env), v = await H.use(id, n, "@views", null, caller, env);
				const failed = "error" in l ? l.error : "error" in v ? v.error : null;
				if (failed) throw new ArtifactError(`it doesn't run: ${failed}`, "Fix that and make it again. Nobody saw this one.");
				actions = (l as { value: unknown[] }).value;
				const all = (v as { value: Record<string, { value: unknown; error?: string }> }).value, bad = Object.entries(all).filter(([, x]) => x.error);
				// Asked for on the page, a new look doesn't wait for a service that is away.
				if (bad.length && !o.quick) throw new ArtifactError(bad.map(([k, x]) => `${k}: ${x.error}`).join("\n"), "Try the tool by itself with capcomd artifact read, fix the view and make it again. Nobody saw this one.");
				shows = Object.fromEntries(Object.entries(all).map(([k, x]) => [k, short(x.value)]));
			}
			const page = await H.look(id, n, env);
			// React draws around a part that threw, and says so only in what the process prints.
			const threw = /Error in renderToReadableStream[\s\S]*?\n(\w*[Ee]rror: [^\n]*)/.exec(page.errors)?.[1];
			if (page.status !== 200 || threw) throw new ArtifactError(`its page doesn't draw: ${threw ?? `${page.status} ${page.errors.slice(-1500)}`}`, "Fix page.tsx and make it again. Nobody saw this one.");
			// One was stopped, or the person went to another version meanwhile.
			if (o.quick && (!o.quick.still() || S.get(id, env)!.current !== o.quick.base)) throw new Moved();
			const a = S.get(id, env)!;
			a.versions.push({ n, at: now, kind: app ? "app" : "page", needs, runId: m.runId, agentId: m.agentId, note: o.note?.slice(0, 200) ?? null, ...(m.epoch === undefined ? {} : { epoch: m.epoch }), ...(app ? { does: doing(actions) } : {}), ...(o.quick ? { quick: true as const } : {}) });
			a.current = n; a.name = name!; a.runId = m.runId; a.agentId = m.agentId;
			if (!old) P.bind({ ...mark, id }, env);
			S.save(a, env);
			if (!app) S.setDrawn(id, { at: now, fresh: null, problem: null }, env);
			told(id, env);
			// The version before stays up until nobody has it open (host.ts): a page still showing it can go on.
			return { id, name: a.name, version: n, ...(app ? { shows, actions } : {}), hint: "It's in the thread as a card and in the project's sidebar. Check what it shows against what was asked, then tell the person in a sentence what they'll see. Don't give an address." };
		} catch (e) { await undo(); throw e; }
	});
}

export const allowed = (connection: string, project: string, env: Env = process.env) => { const c = read(env).connections[connection]; return !!c?.connectedAt && !c.signedOut && c.projects.includes(project); };

/** An agent asks a person to let the project read through a connection. */
export function ask(m: Maker, connection: string, why: string, env: Env = process.env): { allowed: true } | { asked: string } {
	if (!Object.hasOwn(KINDS, connection)) throw new ArtifactError(`capcomd has no connection "${connection}"`, `It has: ${Object.keys(KINDS).join(", ")}.`);
	if (allowed(connection, m.project, env)) return { allowed: true };
	return change((f) => {
		const open = f.asks.find((a) => a.agentId === m.agentId && a.runId === m.runId && a.connection === connection && a.state === "asked");
		if (open) return { asked: open.id };
		const a: Ask = { id: `cna-${randomBytes(6).toString("hex")}`, connection, runId: m.runId, agentId: m.agentId, project: m.project, why: why.slice(0, 300), at: new Date().toISOString(), state: "asked" };
		f.asks.push(a);
		return { asked: a.id };
	}, env);
}
type Tell = (runId: string, agentId: string, body: string, key: string) => Promise<unknown>;
/** A person decided. Allowing signs in first when it has to; the agent goes on once it worked. */
export async function decide(id: string, allow: boolean, o: { url?: string; tell: Tell }, env: Env = process.env): Promise<{ invalid: string } | { missing: true } | { ok: true }> {
	const a = read(env).asks.find((x) => x.id === id);
	if (!a) return { missing: true };
	if (a.state !== "asked") return { ok: true };
	const kind = KINDS[a.connection]!, settle = async (state: "allowed" | "declined") => {
		const first = change((f) => { const x = f.asks.find((y) => y.id === id)!; if (x.state !== "asked") return false; x.state = state; const c = f.connections[a.connection]; if (state === "allowed" && c && !c.projects.includes(a.project)) c.projects.push(a.project); return true; }, env);
		if (first) await o.tell(a.runId, a.agentId, state === "allowed" ? `The user connected ${kind.name}: this project may read it. Go on. \`capcomd artifact read ${a.connection}\` lists what it can read.` : `The user didn't connect ${kind.name}. Don't ask again: say what you can do without it, or stop.`, `connection:${id}`);
	};
	if (!allow) { C.cancel(a.connection); await settle("declined"); return { ok: true }; }
	const c = read(env).connections[a.connection];
	if (c?.connectedAt && !c.signedOut && !o.url) { await settle("allowed"); return { ok: true }; }
	const r = await C.begin(a.connection, { url: o.url, connected: () => settle("allowed") }, env);
	return "invalid" in r ? r : { ok: true };
}

/** Try a tool of a connection, or list those that read. */
export async function readFrom(project: string, connection: string, tool: string | undefined, args: unknown, env: Env = process.env) {
	if (!Object.hasOwn(KINDS, connection)) throw new ArtifactError(`capcomd has no connection "${connection}"`, `It has: ${Object.keys(KINDS).join(", ")}.`);
	if (!allowed(connection, project, env)) throw new ArtifactError(`this project can't read ${KINDS[connection]!.name} yet`, `capcomd artifact connect ${connection} --why "…", then end your turn.`);
	return tool ? { value: await C.call(connection, tool, (args ?? {}) as Record<string, unknown>, env) } : { tools: await C.readTools(connection, env) };
}

const doing = (all: unknown[]) => (all as Array<{ name?: unknown; kind?: unknown; about?: unknown }>).filter((x) => x.kind === "action" && typeof x.name === "string").slice(0, 50).map((x) => ({ name: String(x.name).slice(0, 80), about: String(x.about ?? x.name).replace(/\s+/g, " ").slice(0, 120) }));
export interface ArtifactView {
	id: string; name: string; project: string; runId: string; agentId: string; createdAt: string; changedAt: string; version: number; kind: S.ArtifactKind;
	versions: Array<{ n: number; at: string; note: string | null; runId: string }>;
	uses: Array<{ id: string; name: string; on: boolean; change: boolean }>; does: Array<{ name: string; about: string }>; lists: boolean; online: boolean; keeps: number;
	fresh: string | null; problem: S.Drawn["problem"];
	seen: { version: number; at: string } | null; deletedAt: string | null;
}
export function shown(a: S.Artifact, env: Env = process.env): ArtifactView {
	const v = a.versions.find((x) => x.n === a.current)!, d = S.drawn(a.id, env), lent = P.lent(a.id, v.needs, env);
	return {
		id: a.id, name: a.name, project: a.project, runId: a.runId, agentId: a.agentId, createdAt: a.createdAt, changedAt: v.at, version: a.current, kind: v.kind,
		versions: a.versions.map(({ n, at, note, runId }) => ({ n, at, note, runId })).reverse(),
		uses: v.needs.filter((n) => n !== "data" && n !== "web").map((n) => ({ id: n, name: KINDS[n]?.name ?? P.nameOf(n, env), on: !a.off.includes(n), change: lent.some((k) => k.id === n && k.change) })), does: v.does ?? [], lists: v.needs.includes("data"), online: runsThere(a, a.current), keeps: v.needs.includes("data") ? S.keptCount(a.id, env) : 0,
		fresh: d.fresh, problem: d.problem, seen: a.seen ?? null, deletedAt: a.deletedAt ?? null,
	};
}
export const all = (env: Env = process.env, list = S.list(env)) => list.filter((a) => a.current > 0 && !a.deletedAt).map((a) => shown(a, env));
const KEPT_MS = 30 * 24 * 3600_000;
/** What a person deleted and can still put back, the last one first. What is past its 30 days goes for good here. */
export function deleted(env: Env = process.env, list = S.list(env)): ArtifactView[] {
	const gone = list.filter((a) => a.current > 0 && a.deletedAt);
	for (const a of gone) if (Date.now() - Date.parse(a.deletedAt!) > KEPT_MS) S.remove(a.id, env);
	return gone.filter((a) => S.get(a.id, env)).map((a) => shown(a, env)).sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!));
}
export function update(id: string, o: { version?: number; off?: string[]; clear?: boolean }, env: Env = process.env): ArtifactView | null | string {
	const a = S.get(id, env);
	if (!a?.current || a.deletedAt) return null;
	if (o.version !== undefined) { if (!a.versions.some((v) => v.n === o.version)) return `it has no version ${o.version}`; a.current = o.version; }
	if (o.off) a.off = o.off.filter((x) => Object.hasOwn(KINDS, x) || (x !== "data" && a.versions.some((v) => v.needs.includes(x))));
	if (o.clear && dataThere(id, env)) return "what it keeps is online while it’s shared: stop sharing it first";
	if (o.clear) { S.unkeep(id, "data", null, env); S.listsOf(id, env).clear(); }
	S.save(a, env);
	told(id, env);
	return shown(a, env);
}
/** Delete it: nobody can open it, and it can be put back for 30 days. */
export async function drop(id: string, env: Env = process.env): Promise<boolean> {
	const a = S.get(id, env);
	return !a?.current || a.deletedAt ? false : alone(a.project, async () => {
		if (!S.get(id, env)) return false;
		await H.close(id);
		// Read after the close: one more look at it may have been written meanwhile.
		S.save({ ...S.get(id, env)!, deletedAt: new Date().toISOString() }, env);
		told(id, env);
		return true;
	});
}
export async function restore(id: string, env: Env = process.env): Promise<ArtifactView | null> {
	const a = S.get(id, env);
	return !a?.current ? null : alone(a.project, async () => {
		const now = S.get(id, env);
		if (!now) return null;
		const { deletedAt: _, ...back } = now;
		S.save(back, env);
		return shown(back, env);
	});
}
/** An address to open it at, good while it stays open. `seen`: a person has it in front of them. */
export async function address(id: string, n?: number, o: { seen?: boolean; brief?: boolean } = {}, env: Env = process.env): Promise<string | null> {
	const a = S.get(id, env), v = a?.deletedAt ? undefined : a?.versions.find((x) => x.n === (n ?? a.current));
	if (!v) return null;
	const { url } = await H.opened(id, v.n, env, o.brief), now = S.get(id, env);
	// An earlier version looked at again doesn't make the newest one unseen.
	if (o.seen && now) {
		const version = Math.max(v.n, now.seen?.version ?? 0);
		if (now.seen?.version !== version || Date.now() - Date.parse(now.seen.at) > 60_000) S.save({ ...now, seen: { version, at: new Date().toISOString() } }, env);
	}
	return url;
}
export const asksOf = (runId: string, env: Env = process.env) => read(env).asks.filter((a) => a.runId === runId).map((a) => ({ ...a, connection: C.view(a.connection, env) }));
