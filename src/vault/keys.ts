// Giving, asking for, widening and taking back keys (store.ts keeps them, call.ts uses them).
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { alone, change, read, seal, unseal, VaultError, type Ask, type AskKind, type Env, type Key, type Who } from "./store";

export const idOf = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-key$/, "").slice(0, 40);
/** Its name without the word every card adds. */
const called = (name: string) => name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim().replace(/\s+(api )?key$/i, "").slice(0, 40);
/** An agent writes "resend"; the person reads Resend. */
const KNOWN: Record<string, string> = { github: "GitHub", gitlab: "GitLab", openai: "OpenAI", sendgrid: "SendGrid", openrouter: "OpenRouter", paypal: "PayPal", aws: "AWS" };
const written = (name: string) => KNOWN[name] ?? (/^[a-z]/.test(name) && name === name.toLowerCase() ? name[0]!.toUpperCase() + name.slice(1) : name);
const line = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

/** A site a key may go to: one public host name, in plain letters so it reads as what it is. */
export function site(text: string): string {
	const s = String(text).trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
	if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(s) || isIP(s) || /\.(local|localhost|internal|lan|home|arpa)$/.test(s))
		throw new VaultError(`"${line(text, 80)}" isn't a site a key can go to`, "Name the exact host its requests go to, such as api.resend.com: no path, port or *.");
	return s;
}
function sites(list: unknown, needed: boolean): string[] {
	const all = [...new Set(([] as unknown[]).concat(list ?? []).map(String).filter(Boolean).map(site))].sort();
	if (needed && !all.length) throw new VaultError("a key needs the site it is for", "Add --site api.example.com: the exact host its requests go to.");
	if (all.length > 8) throw new VaultError("a key goes to at most 8 sites", "Ask for the ones this needs now.");
	return all;
}
/** What a person pasted, as it is sent. Lines only make sense in one a command reads. */
export function value(text: string, readable: boolean): string {
	const v = text.trim();
	if (v.length < 8) throw new VaultError("That’s too short to be a key.", "Paste the whole key.");
	if (v.length > 16_000) throw new VaultError("That’s too long to be a key.", "Paste only the key.");
	if (!readable && !/^[\x21-\x7e]+$/.test(v)) throw new VaultError("That doesn’t look like a key: it has spaces or other characters a key can’t have.", "Paste only the key.");
	return v;
}
const mayUse = (k: Key, project: string) => k.projects === null || k.projects.includes(project);
const stamp = () => new Date().toISOString();

export interface Given { name: string; does?: string; sites?: unknown; projects: string[] | null; readable?: boolean; value: string; by?: Key["by"] }
/** Save a new key. */
export function add(g: Given, env: Env = process.env): Key {
	const name = written(called(g.name)), id = idOf(name), readable = g.readable === true;
	if (!id) throw new VaultError("the key needs a name", "Name the service it is for, such as Resend.");
	const reach = { sites: sites(g.sites, !readable), projects: g.projects, readable }, v = value(g.value, readable);
	return alone(() => {
		if (read(env).keys.some((k) => k.id === id)) throw new VaultError(`There’s already a ${name} key.`, "Replace it, or give this one another name.");
		const k: Key = { id, name, does: line(g.does, 80), ...reach, by: g.by ?? null, createdAt: stamp(), changedAt: stamp(), uses: 0, last: null, refusedAt: null, sealed: seal(id, reach, v, env) };
		change((f) => { f.keys.push(k); }, env);
		return k;
	}, env);
}
export interface Patch { value?: string; sites?: string[]; projects?: string[] | null; readable?: boolean }
/** Change a key. Its value is sealed again with what it may do now. Null: there is none. A person's value never goes into
 *  a key an agent made (`own`: that agent is changing it): the agent chose where that one goes. */
export function update(id: string, p: Patch, env: Env = process.env, own = false): Key | null {
	return alone(() => {
		const k = read(env).keys.find((x) => x.id === id);
		if (!k) return null;
		if (p.value !== undefined && k.by && !own) throw theirs(k);
		const readable = p.readable ?? k.readable, reach = { sites: p.sites ? sites(p.sites, !readable) : k.sites, projects: p.projects === undefined ? k.projects : p.projects, readable };
		const v = p.value === undefined ? unseal(k, env) : value(p.value, readable);
		const next: Key = { ...k, ...reach, changedAt: stamp(), sealed: seal(id, reach, v, env), ...(p.value === undefined ? {} : { refusedAt: null }) };
		change((f) => { f.keys[f.keys.findIndex((x) => x.id === id)] = next; }, env);
		return next;
	}, env);
}
const theirs = (k: Key) => new VaultError(`${k.by!.name} made the ${k.name} key and chose where it goes. Remove it in Settings, Keys, then save yours.`, "");
export const forget = (id: string, env: Env = process.env): boolean => change((f) => { const n = f.keys.length; f.keys = f.keys.filter((k) => k.id !== id); return f.keys.length < n; }, env);

/** The keys a project's agents may use. */
export const usable = (project: string, env: Env = process.env) => read(env).keys.filter((k) => mayUse(k, project));
export function find(name: string, project: string, env: Env = process.env): Key {
	const id = idOf(called(String(name))), k = usable(project, env).find((x) => x.id === id);
	if (!k) throw new VaultError(`this project has no key "${line(name, 40)}"`, `capcomd vault list shows what it has. To ask the person for one: capcomd vault ask ${id || "<name>"} --site <host> --does "<what it does>" --why "<what for>", then end your turn.`);
	return k;
}

export interface Wanted { name: string; does?: string; sites?: unknown; readable?: boolean; why?: string; again?: boolean }
/** An agent asks for a key, for more than it may do, or for a new value of one that stopped working. */
export function ask(m: { runId: string; agentId: string; project: string }, w: Wanted, env: Env = process.env): { allowed: true; key: string } | { asked: string; key: string } {
	const name = written(called(String(w.name ?? ""))), id = idOf(name), readable = w.readable === true, why = line(w.why, 300);
	if (!id) throw new VaultError("which key?", 'capcomd vault ask <name> --site <host> --does "<what it does>" --why "<what for>"');
	if (!why) throw new VaultError("say why, for the person", 'Add --why "<what you will do with it>".');
	const k = read(env).keys.find((x) => x.id === id), want = sites(w.sites, !readable && !k);
	const more = want.filter((s) => !k?.sites.includes(s));
	if (k && mayUse(k, m.project) && !more.length && (!readable || k.readable) && !w.again) return { allowed: true, key: id };
	const kind: AskKind = !k ? "new" : w.again && mayUse(k, m.project) ? "replace" : "widen";
	if (k && kind === "replace") {
		if (more.length || (readable && !k.readable)) throw new VaultError("a new value and more use for a key are asked for one at a time", "Ask with --again alone, then for the rest.");
		if (k.by) throw new VaultError(`${k.by.name} made the ${k.name} key, so the person doesn't have a new one`, "Create one at the service and keep it with capcomd vault save.");
	}
	// What the person sees is what they allow: an ask never changes once it is made. Asking for something else is another.
	const asks = kind === "replace" ? { sites: k!.sites, readable: k!.readable } : { sites: more, readable: readable && !k?.readable };
	return change((f) => {
		const mine = f.asks.filter((a) => a.runId === m.runId && a.agentId === m.agentId && a.state === "asked"), open = mine.find((a) => a.key === id);
		if (open && open.kind === kind && open.readable === asks.readable && open.sites.join() === asks.sites.join()) return { asked: open.id, key: id };
		if (open) f.asks.splice(f.asks.indexOf(open), 1);
		else if (mine.length >= 10) throw new VaultError("10 keys you asked for are still waiting", "End your turn: the person answers those first.");
		const a: Ask = { id: ticket(), kind, key: id, name: k?.name ?? name, does: k?.does || line(w.does, 80), ...asks, why, runId: m.runId, agentId: m.agentId, project: m.project, at: stamp(), state: "asked" };
		f.asks.push(a);
		return { asked: a.id, key: id };
	}, env);
}
const ticket = () => `vka-${randomBytes(6).toString("hex")}`;
export type Tell = (runId: string, agentId: string, body: string, key: string) => Promise<unknown>;
const given = (a: Ask) => `The user ${a.kind === "widen" ? "allowed more for" : "saved"} the ${a.name} key${a.sites.length ? ` for ${a.sites.join(", ")}` : ""}. You can use it as ${a.key} (capcomd vault call${a.readable ? " or run" : ""}); you never see it. Go on.`;
/** A key was given, or may do more: whoever else was waiting for just that has it now, so a person is asked once. */
export async function settle(key: string, fresh: boolean, tell: Tell, env: Env = process.env): Promise<void> {
	const had = change((f) => {
		const k = f.keys.find((x) => x.id === key);
		const all = !k ? [] : f.asks.filter((a) => a.state === "asked" && a.key === key && (a.kind !== "replace" || fresh) && mayUse(k, a.project) && a.sites.every((s) => k.sites.includes(s)) && (!a.readable || k.readable));
		for (const a of all) a.state = "allowed";
		return all.map((a) => ({ ...a }));
	}, env);
	for (const a of had) await tell(a.runId, a.agentId, given(a), `vault:${a.id}`);
}
/** A person answered. The agent hears it as a message, which starts its next turn. */
export async function decide(id: string, o: { allow: boolean; value?: string; everywhere?: boolean; tell: Tell }, env: Env = process.env): Promise<{ missing: true } | { ok: true }> {
	const a = read(env).asks.find((x) => x.id === id);
	if (!a) return { missing: true };
	if (a.state !== "asked") return { ok: true };
	if (o.allow) {
		const k = read(env).keys.find((x) => x.id === a.key);
		if (a.kind !== "widen" && o.value === undefined) throw new VaultError("Paste the key.", "");
		if (a.kind === "widen") {
			if (!k) { await decline(a, `The ${a.name} key was removed. If you still need it, ask for it as a new one.`, o.tell, env); return { ok: true }; }
			update(a.key, { sites: [...new Set([...k.sites, ...a.sites])], projects: mayUse(k, a.project) ? k.projects : [...k.projects!, a.project], readable: k.readable || a.readable }, env);
		} else if (a.kind === "replace" && k) update(a.key, { value: o.value! }, env);
		else if (k) {
			if (k.by) throw theirs(k); // the card stays: it can be saved once that one is gone
			// One came to be since the card was drawn. The pasted key isn't put into it: it may go where the card didn't say.
			await settle(a.key, false, o.tell, env);
			change((f) => { const x = f.asks.find((y) => y.id === id); if (x?.state === "asked") Object.assign(x, { id: ticket(), kind: "widen", sites: a.sites.filter((s) => !k.sites.includes(s)), readable: a.readable && !k.readable }); }, env);
			throw new VaultError(`There’s a ${k.name} key already, so this one wasn’t saved.`, "");
		} else add({ name: a.name, does: a.does, sites: a.sites, projects: o.everywhere && a.kind === "new" ? null : [a.project], readable: a.readable, value: o.value! }, env);
	}
	if (!o.allow) { await decline(a, `The user didn't give the ${a.name} key. Don't ask again: say what you can do without it, or stop.`, o.tell, env); return { ok: true }; }
	if (answered(a.id, "allowed", env)) {
		await o.tell(a.runId, a.agentId, given(a), `vault:${id}`);
		await settle(a.key, o.value !== undefined, o.tell, env);
	}
	return { ok: true };
}
/** Whether this answer was the first. */
const answered = (id: string, state: "allowed" | "declined", env: Env) => change((f) => { const x = f.asks.find((y) => y.id === id); if (x?.state !== "asked") return false; x.state = state; return true; }, env);
async function decline(a: Ask, says: string, tell: Tell, env: Env) { if (answered(a.id, "declined", env)) await tell(a.runId, a.agentId, says, `vault:${a.id}`); }
/** An agent keeps a key it created. It never takes the place of one a person gave. */
export function keep(who: Who, project: string, w: { name: string; does?: string; sites?: unknown; readable?: boolean; value: string }, env: Env = process.env): Key {
	return alone(() => {
		const id = idOf(called(w.name)), had = read(env).keys.find((k) => k.id === id);
		if (!had) return add({ ...w, projects: [project], by: { ...who, project } }, env);
		if (had.by?.project !== project || had.projects?.length !== 1 || had.projects[0] !== project) throw new VaultError(`there is already a ${had.name} key, and it isn't yours to change`, "Save this one under another name.");
		return update(id, { value: w.value }, env, true)!;
	}, env);
}

/** A key as anyone but the daemon sees it. */
export const view = ({ sealed: _, ...k }: Key) => k;
