// Pages in the person's own Cloudflare: one small program each, and for named people Cloudflare's sign-in in front of it.
// Everything made is named capcomd-<artifact id>. Whoever may open a page changes while its address is off: close, change,
// open. The program checks the sign-in again by itself, so neither is alone in keeping people out.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { homeFile, withProcessHome } from "../utils/home";
import { alone, seal, unseal, type Key } from "../vault/store";
import { call, denied, Form, look, make, missing, plain, Refusal, SIGNIN_OFF, signinOff, type Conn } from "./cloudflare-api";
import { HostError, WORKER_PREFIX, type Access, type Env, type HostStatus, type Lent, type Made, type Placed, type ShareHost } from "./types";
import { APP, appProgram, program, SETTINGS } from "./worker/index";

// ---- The key, and what it must be able to do.

/** An account's own key: it reaches one account, and lasts when a person leaves. The form opens filled in. */
const PERMISSIONS = [
	{ key: "workers_scripts", type: "edit" }, // put the page's program up, turn its address on and off, take it away
	{ key: "access", type: "edit" }, // who may open the page: the sign-in in front of it, and its rules
	{ key: "access_service_token", type: "edit" }, // this Mac's own way through that sign-in
	{ key: "access_acct", type: "edit" }, // see whether sign-in is on, and add codes by email when they are missing
	{ key: "account_settings", type: "read" }, // see which account the key is for
];
const keyUrl = `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${encodeURIComponent(JSON.stringify(PERMISSIONS))}&name=${encodeURIComponent("capcomd sharing")}`;
const signinUrl = "https://one.dash.cloudflare.com/";

interface Saved { format: 1; account: { id: string; name: string }; sealed: Key["sealed"]; signin: boolean; problem: string | null }
const path = (env: Env) => homeFile("share-host.json", withProcessHome(env));
/** Sealed for Cloudflare alone, and kept out of vault.json: agents can't list, ask for or use it. */
const SEAL = { id: "share-host-cloudflare", name: "Cloudflare", sites: ["api.cloudflare.com"], projects: [] as string[], readable: false };
function read(env: Env): Saved | null {
	if (!existsSync(path(env))) return null;
	try { const s = JSON.parse(readFileSync(path(env), "utf8")) as Saved; return s.format === 1 ? s : null; } catch { return null; }
}
function write(s: Saved, env: Env) {
	const p = path(env), tmp = `${p}.${process.pid}.tmp`;
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(tmp, JSON.stringify(s, null, 1), { mode: 0o600 });
	renameSync(tmp, p);
}
const note = (env: Env, o: Partial<Saved>) => { const s = read(env); if (s && Object.entries(o).some(([k, v]) => s[k as keyof Saved] !== v)) write({ ...s, ...o }, env); };
function conn(env: Env): Conn {
	const s = read(env);
	if (!s) throw new HostError("Connect your Cloudflare account first.", "key");
	try { return { key: unseal({ ...SEAL, sealed: s.sealed } as Key, env), account: s.account.id, env }; } catch { throw new HostError("The Cloudflare key saved on this Mac can't be opened any more. Connect Cloudflare again.", "key"); }
}
/** Every use of the saved key: refusals become plain sentences, and a key that stopped working shows in the status. */
async function using<T>(env: Env, fn: (c: Conn) => Promise<T>): Promise<T> {
	try {
		const out = await fn(conn(env));
		note(env, { problem: null });
		return out;
	} catch (e) {
		const no = plain(e);
		if (no.code === "key") note(env, { problem: no.message });
		if (no.code === "signin") note(env, { signin: false });
		throw no;
	}
}
function status(env: Env): HostStatus {
	const s = read(env), state = !s || s.problem ? "off" : s.signin ? "on" : "needs-signin";
	return { id: "cloudflare", name: "Cloudflare", state, account: s?.account.name ?? null, keyUrl, signinUrl: state === "needs-signin" ? signinUrl : null, problem: s?.problem ?? (state === "needs-signin" ? SIGNIN_OFF : null) };
}

/** What the key can't do, in the words of Cloudflare's own form. Reading proves nothing about changing, so each is asked to delete something that can't exist: "not there" is a yes. A muddled answer isn't a no: sharing finds out. */
async function lacks(c: Conn): Promise<string[]> {
	const may = async (name: string, method: "GET" | "DELETE", at: string) => { try { await call(c, method, at); } catch (e) { if (denied(e)) return name; if (!missing(e) && !signinOff(e) && (!(e instanceof Refusal) || !e.status || e.status === 429)) throw e; } return null; };
	const all = await Promise.all([
		may("Workers Scripts: Edit", "DELETE", `workers/workers/${WORKER_PREFIX}none-${randomBytes(12).toString("hex")}`),
		may("Access: Apps and Policies: Edit", "DELETE", `access/apps/${randomUUID()}`),
		may("Access: Service Tokens: Edit", "DELETE", `access/service_tokens/${randomUUID()}`),
		may("Access: Organizations, Identity Providers, and Groups: Edit", "DELETE", `access/identity_providers/${randomUUID()}`),
	]);
	return all.filter((n) => n !== null);
}
/** The sign-in's domain and its codes by email, which are added when missing. null: sign-in is off. */
async function signin(c: Conn): Promise<{ team: string; pin: string } | null> {
	type Idp = { id: string; type: string };
	const pin = async () => (await call<Idp[] | null>(c, "GET", "access/identity_providers?per_page=1000"))?.find((i) => i.type === "onetimepin") ?? null;
	try {
		const org = await look<{ auth_domain?: string }>(c, "access/organizations");
		if (!org?.auth_domain) return null;
		const idp = (await pin()) ?? (await make(() => call<Idp>(c, "POST", "access/identity_providers", { name: "One-time PIN login", type: "onetimepin", config: {} }, true), pin));
		return { team: org.auth_domain, pin: idp.id };
	} catch (e) { if (signinOff(e)) return null; throw e; }
}
async function examine(c: Conn): Promise<boolean> {
	const no = await lacks(c);
	if (no.length) throw new HostError(`The key is missing ${no.length > 1 ? "permissions" : "a permission"}: ${no.join("; ")}. Make a new key with ${no.length > 1 ? "them" : "it"}, or add ${no.length > 1 ? "them" : "it"} to this one in Cloudflare.`, "key");
	return !!(await signin(c));
}

// ---- A page.

interface Worker { id: string; name: string; subdomain?: { enabled?: boolean; previews_enabled?: boolean } }
interface Policy { id?: string; name: string; decision: string; include: Array<Record<string, Record<string, unknown>>>; exclude?: unknown[]; require?: unknown[]; precedence?: number }
interface App { id: string; name: string; aud: string; destinations?: Array<{ type: string; uri?: string; worker_id?: string; overrides?: unknown[] }>; policies?: Policy[] }
interface Pass { id: string; name: string; client_id: string; client_secret?: string }
const APPS = "access/apps", PASSES = "access/service_tokens";

/** Everything in the account with exactly this name, which only capcomd gives. */
const named = async <T extends { name: string }>(c: Conn, kind: string, name: string): Promise<T[]> => {
	try { return ((await call<T[] | null>(c, "GET", `${kind}?name=${encodeURIComponent(name)}&per_page=1000`)) ?? []).filter((x) => x.name === name); } catch (e) { if (signinOff(e) || missing(e)) return []; throw e; }
};
/** The one written down, or one a crash kept from being written down. */
const find = async <T extends { id: string; name: string }>(c: Conn, kind: string, name: string, id: string | null | undefined): Promise<T | null> =>
	(id ? await look<T>(c, `${kind}/${id}`).catch((e) => { if (signinOff(e)) return null; throw e; }) : null) ?? (await named<T>(c, kind, name))[0] ?? null;

/** Turn its address on or off. Addresses of older versions stay off: nothing would stand in front of them. */
async function address(c: Conn, w: Worker, on: boolean) {
	const got = await call<Worker>(c, "PATCH", `workers/workers/${w.id}`, { subdomain: { enabled: on, previews_enabled: false } });
	if (got.subdomain?.enabled !== on || got.subdomain.previews_enabled) throw new HostError(on ? "Cloudflare didn't open the page as asked. Try again." : "Cloudflare didn't close the page as asked. Try again.", "failed");
}
async function subdomain(c: Conn): Promise<string> {
	const get = () => look<{ subdomain?: string }>(c, "workers/subdomain");
	// The account's own name can hold a person's email, and this is seen in every link.
	const s = (await get())?.subdomain || (await make(() => call<{ subdomain?: string }>(c, "PUT", "workers/subdomain", { subdomain: `pages-${randomBytes(4).toString("hex")}` }, true), get)).subdomain;
	if (!s || !/^[a-z0-9-]+$/.test(s)) throw new HostError("Cloudflare gave this account no address for pages. Choose one under Workers & Pages there, then try again.", "failed");
	return s;
}
/** `beside`: the app's own program, which is up already, and what the page's keeps for it. */
async function upload(c: Conn, name: string, secret: string, gate: { team: string; aud: string } | null, beside: { turn: string; keys: Lent[] } | null) {
	const p = program(), object = p.durableObject;
	const form = (fresh: boolean) => new Form({
		main_module: p.main, compatibility_date: p.compatibilityDate,
		bindings: [
			{ type: "durable_object_namespace", name: object.binding, class_name: object.className },
			{ type: "secret_text", name: SETTINGS.secret, text: secret },
			...(gate ? [{ type: "plain_text", name: SETTINGS.team, text: gate.team }, { type: "plain_text", name: SETTINGS.aud, text: gate.aud }] : []),
			...(beside ? [{ type: "service", name: APP.app, service: appName(name) }, { type: "secret_text", name: APP.appToken, text: beside.turn }, { type: "secret_text", name: APP.keys, text: JSON.stringify(beside.keys) }] : []),
		],
		...(fresh ? { migrations: { new_tag: object.migrationTag, new_sqlite_classes: [object.className] } } : {}),
	}, p.modules);
	for (let n = 1; ; n++) {
		// Its storage is made once: asking again is refused, and an upload whose answer was lost may have made it.
		const tag = (await call<Array<{ id: string; migration_tag?: string }>>(c, "GET", "workers/scripts")).find((s) => s.id === name)?.migration_tag;
		if (tag && tag !== object.migrationTag) throw new HostError("This page was put up by a newer capcomd. Update capcomd, then try again.", "failed");
		try { return await call(c, "PUT", `workers/scripts/${name}`, form(!tag), true); } catch (e) { if (!(e instanceof Refusal) || !e.unsure || n >= 3) throw e; }
	}
}

const appName = (name: string) => `${name}-app`;
/** A new program in the account, without an address. */
async function bare(c: Conn, name: string, before: () => void): Promise<Worker> {
	const byName = () => look<Worker>(c, `workers/workers/${name}`), w = await byName();
	if (w) return w;
	before();
	return make(() => call<Worker>(c, "POST", "workers/workers", { name, subdomain: { enabled: false, previews_enabled: false }, logpush: false, observability: { enabled: false }, tags: [], tail_consumers: [] }, true), byName);
}
const beside = (p: Placed, keys: Lent[]) => (p.turn && p.made.some((m) => m.kind === "app" && m.id) ? { turn: p.turn, keys } : null);

const lower = (people: string[]) => [...new Set(people.map((e) => e.trim().toLowerCase()))].filter(Boolean).sort();
const rules = (name: string, pass: string, people: string[], had: Policy[] = []): Policy[] => {
	const one = (n: string, o: Omit<Policy, "name" | "id">) => { const id = had.find((p) => p.name === n)?.id; return { ...(id ? { id } : {}), name: n, ...o }; };
	return [
		one(`${name} this Mac`, { decision: "non_identity", precedence: 1, include: [{ service_token: { token_id: pass } }] }),
		...(people.length ? [one(`${name} people`, { decision: "allow", precedence: 2, include: people.map((email) => ({ email: { email } })) })] : []),
	];
};
const guards = (a: App | null, w: Worker) => !!a?.destinations?.some((d) => d.type === "worker" && d.worker_id === w.id && !d.overrides?.length);
/** Whether Cloudflare kept exactly the rules asked for: nothing opens on trust. */
function kept(a: App, w: Worker, asked: Policy[]) {
	const flat = (p: Policy) => JSON.stringify([p.name, p.decision, p.include.map((i) => (i.email ? `email ${String(i.email.email).toLowerCase()}` : i.service_token ? `pass ${i.service_token.token_id}` : JSON.stringify(i))).sort()]);
	return !!a.aud && guards(a, w) && JSON.stringify((a.policies ?? []).map(flat).sort()) === JSON.stringify(asked.map(flat).sort());
}

async function settle(c: Conn, name: string, access: Access, emails: string[], had: Placed | null, always: boolean, wrote: (p: Placed) => void, keys: Lent[]): Promise<Placed> {
	if (!/^capcomd-[a-z0-9-]{1,50}$/.test(name) || name.endsWith("-") || (had && had.worker !== name)) throw new HostError("This page can't be shared under its name.", "failed");
	const people = access === "people", list = lower(emails), gate = people ? await signin(c) : null;
	if (people && !gate) throw new HostError(SIGNIN_OFF, "signin");
	const p: Placed = had ? structuredClone(had) : { url: "", worker: name, secret: randomBytes(32).toString("base64url"), pass: null, made: [] };
	const say = () => wrote(structuredClone(p)), id = (kind: Made["kind"]) => p.made.find((m) => m.kind === kind)?.id;
	const put = (kind: Made["kind"], to: string | null) => {
		const m = p.made.find((x) => x.kind === kind);
		if (m) m.id = to; else p.made.push({ kind, id: to, name, at: new Date().toISOString() });
		say();
	};
	const host = `${name}.${await subdomain(c)}.workers.dev`;
	p.url = `https://${host}`;

	const w = await bare(c, name, () => put("worker", null));
	put("worker", w.id);
	let app = await find<App>(c, APPS, name, id("access-app")), pass = await find<Pass>(c, PASSES, name, id("service-token"));
	// Off means new, or a change that stopped halfway: then the program may not match who may open it.
	let open = !!w.subdomain?.enabled;
	if (open && (people ? !guards(app, w) : app || pass)) { await address(c, w, false); open = false; }

	if (people) {
		if (!pass) {
			p.pass = null;
			put("service-token", null);
			pass = await make(() => call<Pass>(c, "POST", PASSES, { name, duration: "forever" }, true), async () => (await named<Pass>(c, PASSES, name))[0] ?? null);
		}
		if (pass.client_secret) p.pass = { id: pass.client_id, secret: pass.client_secret };
		else if (p.pass?.id !== pass.client_id) {
			// It is told once. One whose answer was lost gets a new secret.
			p.pass = null;
			put("service-token", pass.id);
			const r = await call<Pass>(c, "POST", `${PASSES}/${pass.id}/rotate`, {});
			p.pass = { id: r.client_id, secret: r.client_secret! };
		}
		put("service-token", pass.id);

		const asked = rules(name, pass.id, list, app?.policies), body = {
			type: "self_hosted", name, domain: host, app_launcher_visible: false, allowed_idps: [gate!.pin], session_duration: "168h",
			// The address, and the program itself however it is reached.
			destinations: [{ type: "public", uri: host }, { type: "worker", worker_id: w.id }], policies: asked,
		};
		const was = app?.aud;
		if (!app) {
			put("access-app", null);
			app = await make(() => call<App>(c, "POST", APPS, body, true), async () => (await named<App>(c, APPS, name))[0] ?? null);
		} else app = await call<App>(c, "PUT", `${APPS}/${app.id}`, body);
		put("access-app", app.id);
		if (!app.policies) app.policies = (await call<Policy[] | null>(c, "GET", `${APPS}/${app.id}/policies`)) ?? [];
		if (!kept(app, w, asked)) {
			if (open) await address(c, w, false);
			throw new HostError("Cloudflare didn't keep who may open the page as asked, so it stays closed. Try again.", "failed");
		}
		if (always || !open || app.aud !== was) await upload(c, name, p.secret, { team: gate!.team, aud: app.aud }, beside(p, keys));
	} else {
		if (always || !open) await upload(c, name, p.secret, null, beside(p, keys));
		// The app names the pass in its rules, so it goes first.
		if (app) await gone(c, `${APPS}/${app.id}`);
		if (pass) await gone(c, `${PASSES}/${pass.id}`);
		p.pass = null;
		p.made = p.made.filter((m) => m.kind === "worker");
		say();
	}
	await address(c, w, true);
	return p;
}
const gone = async (c: Conn, at: string) => { try { await call(c, "DELETE", at); } catch (e) { if (!missing(e)) throw e; } };

export const cloudflare: ShareHost = {
	status: async (env = process.env) => status(env),
	async connect(given, env = process.env, inUse = () => false) {
		const key = given.trim();
		if (!/^[\x21-\x7e]{20,400}$/.test(key)) throw new HostError("That isn't a Cloudflare key. Copy it again from the page where you made it.", "key");
		const c: Conn = { key, account: "", env };
		try {
			let accounts: Array<{ id: string; name: string }>;
			try { accounts = (await call<typeof accounts | null>(c, "GET", "/accounts?per_page=50")) ?? []; } catch (e) {
				if (denied(e) || (e instanceof Refusal && e.status === 400)) throw new HostError("Cloudflare doesn't accept this key. Copy it again, or make a new one with the link.", "key");
				throw e;
			}
			const [one, ...more] = accounts;
			if (!one) throw new HostError("This key reaches no Cloudflare account. Make a new one with the link, which fills in everything it needs.", "key");
			if (more.length) throw new HostError(`This key reaches ${accounts.length} Cloudflare accounts. Make a new one with the link, for only the account your pages should be in.`, "key");
			const other = () => { const had = read(env)?.account; if (inUse() && had && had.id !== one.id) throw new HostError(`This key is for ${one.name}, and your shared pages are in ${had.name}. Use a key from there, or stop sharing them first.`, "key"); };
			other();
			const on = await examine({ ...c, account: one.id });
			alone(() => { other(); write({ format: 1, account: { id: one.id, name: one.name }, sealed: seal(SEAL.id, SEAL, key, env), signin: on, problem: null }, env); }, env);
			return status(env);
		} catch (e) { throw plain(e); }
	},
	async check(env = process.env) {
		if (read(env)) await using(env, async (c) => note(env, { signin: await examine(c) }));
		return status(env);
	},
	async disconnect(env = process.env) { rmSync(path(env), { force: true }); },
	place: (o, env = process.env) => using(env, (c) => settle(c, `${WORKER_PREFIX}${o.artifactId}`, o.access, o.people, o.had, true, o.wrote, o.keys ?? [])),
	/** `p` itself follows along, also when this throws: keep it either way. */
	allow: (p, access, people, env = process.env, keys = []) => using(env, (c) => settle(c, p.worker, access, people, p, false, (q) => void Object.assign(p, q), keys)),
	app: (p, a, env = process.env) => using(env, async (c) => {
		const name = appName(p.worker), had = p.made.find((m) => m.kind === "app");
		if (!a && !had) return p;
		// The page's program is put up again with or without it, behind the same sign-in as before.
		const people = p.made.some((m) => m.kind === "access-app"), app = people ? await find<App>(c, APPS, p.worker, p.made.find((m) => m.kind === "access-app")!.id) : null, team = people ? (await signin(c))?.team : null;
		if (people && !team) throw new HostError(SIGNIN_OFF, "signin");
		if (people && !app?.aud) throw new HostError("The sign-in in front of the page isn't there any more. Stop sharing it, then share it again.", "failed");
		const front = (b: Parameters<typeof upload>[4]) => upload(c, p.worker, p.secret, people ? { team: team!, aud: app!.aud } : null, b);
		if (!a) {
			await front(null);
			const w = await look<Worker>(c, `workers/workers/${name}`);
			if (w) await gone(c, `workers/workers/${w.id}?force=true`);
			p.made = p.made.filter((m) => m.kind !== "app");
			return p;
		}
		const put = (id: string | null) => { const m = p.made.find((x) => x.kind === "app"); if (m) m.id = id; else p.made.push({ kind: "app", id, name, at: new Date().toISOString() }); };
		p.turn ??= randomBytes(32).toString("base64url");
		const w = await bare(c, name, () => put(null)), own = appProgram(a.out);
		put(w.id);
		if (w.subdomain?.enabled || w.subdomain?.previews_enabled) await address(c, w, false);
		// It goes up twice over the same when an answer is lost: nothing in it is made only once.
		await call(c, "PUT", `workers/scripts/${name}`, new Form({
			main_module: own.main, compatibility_date: own.compatibilityDate, compatibility_flags: own.flags,
			bindings: [
				{ type: "plain_text", name: "DOOR", text: "https://door" }, { type: "secret_text", name: "DOOR_TOKEN", text: p.turn }, { type: "plain_text", name: "NODE_ENV", text: "production" }, { type: "plain_text", name: "VERSION", text: String(a.version) },
				{ type: "service", name: APP.keeper, service: p.worker, entrypoint: APP.entrypoint },
			],
		}, own.modules));
		await front({ turn: p.turn, keys: a.keys });
		return p;
	}),
	there: (p, env = process.env) => using(env, async (c) => !!(await look<Worker>(c, `workers/workers/${p.worker}`))),
	/** `p.made` ends up holding what is left. */
	remove: (p, env = process.env) => using(env, async (c) => {
		if (!p.worker.startsWith(WORKER_PREFIX) || p.worker.length === WORKER_PREFIX.length) throw new HostError("This page can't be taken away by its name.", "failed");
		const left: string[] = [];
		let first: unknown = null;
		const take = async (kind: Made["kind"], words: string, ids: () => Promise<string[]>, at: string) => {
			try {
				for (const id of new Set([...p.made.filter((m) => m.kind === kind && m.id).map((m) => m.id!), ...(await ids())])) await gone(c, `${at}/${id}${kind === "worker" || kind === "app" ? "?force=true" : ""}`);
				p.made = p.made.filter((m) => m.kind !== kind);
				if (kind === "service-token") p.pass = null;
				return true;
			} catch (e) { first ??= e; left.push(words); return false; }
		};
		// The page goes first: while it is up, its sign-in stays in front of it.
		if (await take("worker", "the page", async () => { const w = await look<Worker>(c, `workers/workers/${p.worker}`); return w ? [w.id] : []; }, "workers/workers")) {
			if (p.made.some((m) => m.kind === "app")) await take("app", "the app", async () => { const w = await look<Worker>(c, `workers/workers/${appName(p.worker)}`); return w ? [w.id] : []; }, "workers/workers");
			if (await take("access-app", "its sign-in", async () => (await named<App>(c, APPS, p.worker)).map((a) => a.id), APPS)) p.made = p.made.filter((m) => m.kind !== "access-policy");
			await take("service-token", "this Mac's pass", async () => (await named<Pass>(c, PASSES, p.worker)).map((t) => t.id), PASSES);
		} else left.push(...(p.made.some((m) => m.kind === "app") ? ["the app"] : []), ...(p.made.some((m) => m.kind === "access-app") ? ["its sign-in"] : []), ...(p.made.some((m) => m.kind === "service-token") ? ["this Mac's pass"] : []));
		if (first) { const e = plain(first); throw new HostError(`Not everything is gone from Cloudflare. Still there: ${left.join(", ")}. ${e.message}`, e.code); }
	}),
};
