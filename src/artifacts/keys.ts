// Pages that read a service with a key the person saved (src/vault). A person lets each page use each key. What they said is
// kept here, apart from the page's own files, and read again for every request, so taking it back counts at once. The page
// names an address, host.ts passes it on, and only the answer goes back: it never has the key, and it can only read.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { KINDS } from "../connections/store";
import { homeFile, withProcessHome } from "../utils/home";
import { prepare, send, type Answer } from "../vault/call";
import { find, usable } from "../vault/keys";
import * as V from "../vault/store";
import { artifactsDir } from "./base";
import * as S from "./store";

type Env = Record<string, string | undefined>;
export type Tell = (runId: string, agentId: string, body: string, key: string) => Promise<unknown>;
export class KeyError extends V.VaultError { constructor(message: string, readonly code: "signin" | "away" | "refused" | "failed", hint = "") { super(message, hint); } }

/** Who asked, and for which page. Until it is made, a page is its name and the agent that asked, in that thread. */
interface Page { project: string; page: string; artifactId: string | null; runId: string; agentId: string }
interface Of { key: string; keyName: string; /** When that key was saved: another one under the same name is another key. */ saved: string }
interface Grant extends Page, Of { at: string }
export interface KeyAsk extends Page { id: string; key: string; keyName: string; why: string; at: string; state: "asked" | "allowed" | "declined" }
interface File { grants: Grant[]; asks: Array<KeyAsk & Of> }

const path = (env: Env) => homeFile("artifact-keys.json", withProcessHome(env));
function read(env: Env): File {
	const p = path(env);
	if (!existsSync(p)) return { grants: [], asks: [] };
	try { const f = JSON.parse(readFileSync(p, "utf8")) as File; if (Array.isArray(f.grants) && Array.isArray(f.asks)) return f; } catch { /* below */ }
	throw new V.VaultError("what pages may read can't be read: artifact-keys.json is damaged", "The person can remove it and allow the pages again.");
}
const MONTH = 30 * 86_400_000;
const change = <T>(fn: (f: File) => T, env: Env): T => V.alone(() => {
	const f = read(env), out = fn(f), old = Date.now() - MONTH, over = f.asks.filter((a) => a.state !== "asked").slice(-200);
	f.asks = f.asks.filter((a) => (a.state === "asked" ? Date.parse(a.at) > old : over.includes(a)));
	f.grants = f.grants.filter((g) => (g.artifactId ? S.get(g.artifactId, env) : Date.parse(g.at) > old));
	V.write(path(env), JSON.stringify(f, null, 1));
	return out;
}, env);

const plain = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A name a page can't use for a key: it already means something else there. */
export const taken = (id: string) => id === "data" || id === "caller" || Object.hasOwn(KINDS, id);
export function nameOf(id: string, env: Env = process.env): string {
	try { return V.read(env).keys.find((k) => k.id === id)?.name ?? read(env).grants.find((g) => g.key === id)?.keyName ?? id; } catch { return id; }
}

/** `made`: false while its first version is still being tried. Only then can it take what its maker asked for by name. */
export interface For { id: string | null; made: boolean; project: string; name: string; runId: string; agentId: string }
const pending = (p: Page, a: For) => !a.made && p.artifactId === null && p.project === a.project && p.runId === a.runId && p.agentId === a.agentId && same(p.page, a.name);
export function allowed(a: For, key: string, env: Env = process.env): boolean {
	const k = usable(a.project, env).find((x) => x.id === key);
	return !!k && !taken(key) && read(env).grants.some((g) => g.key === key && g.saved === k.createdAt && g.project === a.project && (g.artifactId ? g.artifactId === a.id : pending(g, a)));
}
/** A page was made for the first time: what was asked for by its name is this one's from now on, and no other's. */
export function bind(a: For & { id: string }, env: Env = process.env): void {
	const has = (f: File) => [...f.grants, ...f.asks].filter((p) => pending(p, a));
	if (has(read(env)).length) change((f) => { for (const p of has(f)) p.artifactId = a.id; }, env);
}

const shown = ({ id, key, keyName, page, artifactId, runId, agentId, project, why, at, state }: KeyAsk): KeyAsk => ({ id, key, keyName, page, artifactId, runId, agentId, project, why, at, state });
export const keyAsks = (env: Env = process.env): KeyAsk[] => { try { return read(env).asks.map(shown); } catch { return []; } };

/** An agent asks a person to let a page read with a key. The page is one of the project's, or the one it is about to make. */
export function ask(m: { runId: string; agentId: string; project: string }, w: { key: string; page?: unknown; why?: unknown }, env: Env = process.env): { allowed: true; key: string } | { asked: string; key: string } {
	const k = find(w.key, m.project, env), how = `capcomd artifact connect ${k.id} --page "<the page's name>" --why "<what it shows with it>"`;
	if (taken(k.id)) throw new V.VaultError(`a page can't use a key called ${k.id}`, "Ask the person to save it under another name.");
	if (!k.sites.length) throw new V.VaultError(`the ${k.name} key is only for commands`, `Ask for a site first: capcomd vault ask ${k.id} --site <host> --why "…", then end your turn.`);
	const given = plain(w.page, 200), why = plain(w.why, 300);
	if (!given || given.length > 60) throw new V.VaultError("which page?", `Its name, at most 60 characters, or its id: ${how}`);
	if (!why) throw new V.VaultError("say why, for the person", how);
	const every = S.list(env).filter((a) => a.project === m.project && a.current > 0 && !a.deletedAt);
	const old = S.isArtifact(given) ? every.find((a) => a.id === given) : every.find((a) => same(a.name, given) && a.versions.some((v) => v.runId === m.runId));
	if (!old && S.isArtifact(given)) throw new V.VaultError(`this project has no artifact ${given}`, "capcomd artifact list shows them.");
	const other = old ? undefined : every.find((a) => same(a.name, given));
	if (other) throw new V.VaultError(`this project already has a page called ${other.name}`, `To change that one: --page ${other.id}. For a new one, choose another name.`);
	const page: Page = { project: m.project, page: old?.name ?? given, artifactId: old?.id ?? null, runId: m.runId, agentId: m.agentId };
	if (allowed({ id: page.artifactId, made: !!old, project: m.project, name: page.page, runId: m.runId, agentId: m.agentId }, k.id, env)) return { allowed: true, key: k.id };
	return change((f) => {
		const mine = f.asks.filter((a) => a.runId === m.runId && a.agentId === m.agentId && a.state === "asked");
		const open = mine.find((a) => a.key === k.id && a.saved === k.createdAt && a.artifactId === page.artifactId && a.page === page.page);
		if (open) return { asked: open.id, key: k.id };
		if (mine.length >= 10) throw new V.VaultError("10 things you asked for are still waiting", "End your turn: the person answers those first.");
		const a = { id: `aka-${randomBytes(6).toString("hex")}`, key: k.id, keyName: k.name, saved: k.createdAt, ...page, why, at: new Date().toISOString(), state: "asked" as const };
		f.asks.push(a);
		return { asked: a.id, key: k.id };
	}, env);
}
/** A person answered. The agent hears it as a message, which starts its next turn. Null: there is no such request. */
export async function decideKey(askId: string, allow: boolean, tell: Tell, env: Env = process.env): Promise<KeyAsk | null> {
	const r = change((f) => {
		const a = f.asks.find((x) => x.id === askId);
		if (!a) return null;
		if (a.state !== "asked") return { ask: shown(a), says: null };
		const says = (state: "allowed" | "declined", text: string) => { a.state = state; return { ask: shown(a), says: text }; };
		if (!allow) return says("declined", `The user didn't let “${a.page}” read with the ${a.keyName} key. Don't ask again: say what you can do without it, or stop.`);
		// They allow what the card said: that key, and that page under that name.
		if (!usable(a.project, env).some((k) => k.id === a.key && k.createdAt === a.saved)) return says("declined", `The ${a.keyName} key was removed or replaced by another since you asked. If you still need it: capcomd vault list, then ask again.`);
		const at = a.artifactId ? S.get(a.artifactId, env) : null;
		if (a.artifactId && (!at || at.deletedAt || at.name !== a.page)) return says("declined", `“${a.page}” was deleted or renamed since you asked, so nothing was allowed. If you still need it, ask again.`);
		const { project, page, artifactId, runId, agentId, key, keyName, saved } = a;
		f.grants.push({ project, page, artifactId, runId, agentId, key, keyName, saved, at: new Date().toISOString() });
		return says("allowed", `The user let “${page}” read with the ${keyName} key. Go on: put "${key}": "key" in needs. \`capcomd artifact read ${key} <url>\` tries a request.`);
	}, env);
	if (r?.says) await tell(r.ask.runId, r.ask.agentId, r.says, `artifact-key:${askId}`);
	return r?.ask ?? null;
}

const ONLY = "A page only reads, with GET or HEAD. A service whose reads need POST isn't supported.";
/** What a request may say, from a page or an agent trying one. */
export function wanted(method: string, url: unknown, o: unknown): { method: string; url: string; headers?: Record<string, string>; auth?: string } {
	if (method !== "get" && method !== "head") throw new KeyError(`it can't ${method.slice(0, 20)}: ${ONLY}`, "refused", "It has get and head.");
	const { headers, auth, ...more } = (o ?? {}) as Record<string, any>;
	if (Object.keys(more).length) throw new KeyError(`${Object.keys(more)[0]!.slice(0, 40)} can't be set. ${ONLY}`, "refused", "Beside the address there are headers and auth.");
	return { method: method.toUpperCase(), url: String(url ?? ""), headers, auth };
}
/** An answer as a view gets it: JSON read, or its text. Anything but a good one is an error, so the page keeps what it had. */
export function got(a: Answer, name: string, host: string, method: string): unknown {
	if (a.status === 401) throw new KeyError(`${host} refused the ${name} key`, "signin", `If the request is right (also --args '{"auth": …}'): capcomd vault ask <key> --again --why "<what stopped>", then end your turn.`);
	if (a.status === 429 || a.status >= 500) throw new KeyError(`${host} can't answer now (${a.status})`, "away", "Try again in a moment.");
	if (a.status >= 300 && a.status < 400) throw new KeyError(`${host} sent it to another address${a.headers.location ? `, ${a.headers.location.slice(0, 200)}` : ""}: that isn't followed`, "failed", "Use the last address, if it is on one of the key's sites.");
	if (a.status >= 400) throw new KeyError(`${host} answered ${a.status}${a.body ? `: ${a.body.slice(0, 300)}` : ""}`, "failed", "Check the address and what the key may read.");
	if (method === "HEAD") return { status: a.status, headers: a.headers };
	if (a.cut) throw new KeyError(`the answer from ${host} can't be used: ${a.cut}`, "failed", "Ask for fewer records or fields, in several requests if it takes them.");
	if (a.data) throw new KeyError(`the answer from ${host} isn't text`, "failed", "A page reads JSON or text.");
	if (!/\bjson\b/i.test(a.headers["content-type"] ?? "")) return a.body ?? "";
	try { return a.body ? JSON.parse(a.body) : null; } catch { throw new KeyError(`the answer from ${host} isn't the JSON it says it is`, "failed"); }
}

/** The key, if this page may read with it at this moment. */
function may(id: string, key: string, env: Env) {
	const a = S.get(id, env), name = nameOf(key, env);
	if (!a || a.deletedAt) throw new KeyError("it was deleted", "refused");
	if (a.off.includes(key)) throw new KeyError(`${name} is turned off for ${a.name}`, "refused");
	const k = usable(a.project, env).find((x) => x.id === key);
	if (!k) throw new KeyError(`the ${name} key was removed, or this project may not use it any more`, "signin");
	if (!allowed({ ...a, made: a.current > 0 }, key, env)) throw new KeyError(`nobody let ${a.name} read with the ${name} key`, "signin");
	return { a, k };
}
/** What an open page asks for (host.ts). */
export async function through(id: string, key: string, method: string, args: unknown[], env: Env = process.env): Promise<unknown> {
	const { a, k } = may(id, key, env), r = prepare(wanted(method, args[0], args[1]), k.sites), host = r.url.hostname, value = V.unseal(k, env);
	if (!/^[\x21-\x7e]+$/.test(value)) throw new KeyError(`the ${k.name} key can't go in a request`, "failed");
	const answer = await send(r, value, k.name, { timeoutMs: 30_000 }).catch((e: Error) => { throw new KeyError(e.message, /private network|came packed/.test(e.message) ? "failed" : "away"); });
	used(a, k, `${r.method} ${host}`, answer.status, env);
	may(id, key, env); // taken back while it was under way
	return got(answer, k.name, host, r.method);
}

/** An open page reads again and again: its uses are written down together, at most once a minute, or when the service changes its mind about the key. */
const uses = new Map<string, { n: number; at: number }>();
function used(a: S.Artifact, k: V.Key, what: string, status: number, env: Env) {
	const at = `${artifactsDir(env)} ${a.id} ${k.id}`, u = uses.get(at) ?? { n: 0, at: 0 }, now = Date.now(), turned = k.refusedAt ? status < 400 : status === 401;
	uses.set(at, u); u.n++;
	if (now - u.at < 60_000 && !turned) return;
	const last = { at: new Date(now).toISOString(), by: a.name, runId: a.runId };
	try {
		V.change((f) => { const x = f.keys.find((y) => y.id === k.id && y.createdAt === k.createdAt); if (!x) return; x.uses += u.n; x.last = last; if (status === 401) x.refusedAt ??= last.at; else if (status < 400) x.refusedAt = null; }, env);
		V.log({ at: last.at, request: `page ${a.id} ${now}`, step: "end", key: k.id, project: a.project, runId: a.runId, agentId: a.agentId, by: a.name, what: `${what}${u.n > 1 ? ` (${u.n} times)` : ""}`, status }, env);
		u.n = 0; u.at = now;
	} catch { /* busy: counted with the next one */ }
}
