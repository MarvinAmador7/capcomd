// A small Cloudflare that remembers: the parts of its REST API sharing uses, answering as its docs say, and strict where
// they are silent. For tests: `process.env.CAPCOMD_TEST_CLOUDFLARE = fake.url`, and `pace.wait = 1` to not wait between tries.
import { randomBytes, randomUUID } from "node:crypto";

export const PERMISSIONS = ["workers", "access", "service_tokens", "access_org", "account"] as const;
export type Permission = (typeof PERMISSIONS)[number];
/** status 0: the line goes dead. `done`: it happens, and only the answer is lost. */
export interface Failure { status: number; done?: boolean; retryAfter?: number; code?: number; message?: string }
export interface Seen { n: number; method: string; path: string; status: number }
export interface FakeWorker { id: string; name: string; subdomain: { enabled: boolean; previews_enabled: boolean }; tag: string | null; uploads: number; script: null | { main: string; parts: Record<string, { type: string; text: string }>; bindings: Array<Record<string, string>>; date: string } }
export interface FakeApp { id: string; name: string; aud: string; domain: string; destinations: Array<Record<string, string>>; policies: any[]; [k: string]: unknown }
export interface FakePass { id: string; name: string; client_id: string; secret: string }
export interface Options {
	key?: string; accounts?: Array<{ id: string; name: string }>; permissions?: Permission[];
	/** Zero Trust is on. */
	access?: boolean; pin?: boolean; subdomain?: string | null;
	fail?: (call: { n: number; method: string; path: string }) => Failure | undefined;
}
export interface State {
	key: string; accounts: Array<{ id: string; name: string }>; permissions: Set<Permission>; access: boolean; team: string; subdomain: string | null;
	idps: Array<{ id: string; name: string; type: string }>; workers: Map<string, FakeWorker>; apps: Map<string, FakeApp>; passes: Map<string, FakePass>;
	calls: Seen[]; fail: Options["fail"];
	/** Runs after every call: look at the account between any two of them. */
	after: ((call: Seen) => void) | undefined;
	/** What somebody going to a page's address meets. page: the program answers. */
	visit(name: string, who?: { email?: string; pass?: { id: string; secret: string } | null }): "nothing" | "sign-in" | "page";
}
class No extends Error { constructor(readonly status: number, readonly code: number, message: string) { super(message); } }
const hex = (n: number) => randomBytes(n / 2).toString("hex");

export function startFakeCloudflare(o: Options = {}): { url: string; state: State; stop: () => void } {
	const st: State = {
		key: o.key ?? `cfat_${hex(40)}`, accounts: o.accounts ?? [{ id: hex(32), name: "Atlas" }], permissions: new Set(o.permissions ?? PERMISSIONS), access: o.access ?? true,
		team: "atlas.cloudflareaccess.com", subdomain: o.subdomain === undefined ? "atlas" : o.subdomain,
		idps: [{ id: randomUUID(), name: "Cloudflare", type: "cloudflare" }, ...(o.pin ?? true ? [{ id: randomUUID(), name: "PIN", type: "onetimepin" }] : [])],
		workers: new Map(), apps: new Map(), passes: new Map(), calls: [], fail: o.fail, after: undefined,
		visit(name, who = {}) {
			const w = [...st.workers.values()].find((x) => x.name === name);
			if (!w?.subdomain.enabled || !w.script) return "nothing";
			const app = [...st.apps.values()].find((a) => a.destinations.some((d) => d.worker_id === w.id || d.uri === `${name}.${st.subdomain}.workers.dev`));
			if (!app) return "page";
			const pass = who.pass && [...st.passes.values()].find((p) => p.client_id === who.pass!.id && p.secret === who.pass!.secret);
			return app.policies.some((p) => p.include.some((i: any) => (p.decision === "non_identity" ? pass && i.service_token?.token_id === pass.id : i.everyone || (who.email && i.email?.email === who.email)))) ? "page" : "sign-in";
		},
	};
	const worker = (k: string) => st.workers.get(k) ?? [...st.workers.values()].find((w) => w.name === k);
	const there = <T>(x: T | undefined | null, code = 11021, what = "not found"): T => { if (!x) throw new No(404, code, what); return x; };
	const shown = (w: FakeWorker) => ({ id: w.id, name: w.name, subdomain: { ...w.subdomain } });

	const appFrom = (b: any, had?: FakeApp): FakeApp => {
		if (b.type !== "self_hosted" || !b.domain || !b.name) throw new No(400, 12130, "access.api.error.invalid_request: type, name and domain are required");
		const uris = (b.destinations ?? []).filter((d: any) => d.type === "public").map((d: any) => d.uri);
		if (!uris.includes(b.domain)) throw new No(400, 12130, "access.api.error.invalid_request: domain must be one of the destinations");
		if ([...st.apps.values()].some((a) => a !== had && a.domain === b.domain)) throw new No(409, 11010, "access.api.error.application_already_exists");
		for (const d of b.destinations) if (d.type === "worker" && !st.workers.has(d.worker_id)) throw new No(400, 12130, "access.api.error.invalid_request: no such worker");
		for (const i of b.allowed_idps ?? []) if (!st.idps.some((x) => x.id === i)) throw new No(400, 12130, "access.api.error.invalid_request: no such identity provider");
		const order = new Set<number>();
		const policies = (b.policies ?? []).map((p: any) => {
			if (!p.name || !["allow", "deny", "non_identity", "bypass"].includes(p.decision) || !p.include?.length || order.has(p.precedence)) throw new No(400, 12130, "access.api.error.invalid_request: policy");
			order.add(p.precedence);
			if (p.id && !had?.policies.some((x) => x.id === p.id)) throw new No(400, 12130, "access.api.error.invalid_request: no such policy");
			for (const i of p.include) if (i.service_token && !st.passes.has(i.service_token.token_id)) throw new No(400, 12130, "access.api.error.invalid_request: no such service token");
			return { exclude: [], require: [], ...structuredClone(p), id: p.id ?? randomUUID() };
		});
		return { ...structuredClone(b), id: had?.id ?? randomUUID(), aud: had?.aud ?? hex(64), policies };
	};

	async function answer(method: string, parts: string[], q: URLSearchParams, req: Request): Promise<unknown> {
		const need = (p: Permission) => { if (!st.permissions.has(p)) throw new No(403, 10000, "Authentication error"); };
		const zero = () => { if (!st.access) throw new No(403, 9999, "access.api.error.not_enabled: Access is not enabled. Visit the Access dashboard to enable it."); };
		const json = () => req.json() as Promise<any>;
		if (parts[0] !== "accounts") throw new No(404, 7003, "No route for the URI");
		if (parts.length === 1) return st.permissions.has("account") ? st.accounts : [];
		if (!st.accounts.some((a) => a.id === parts[1])) throw new No(403, 10000, "Authentication error");
		const [area, kind, id, last] = parts.slice(2);
		if (area === "workers") {
			need("workers");
			if (kind === "subdomain" && method === "GET") return { subdomain: there(st.subdomain, 10007, "workers.dev subdomain not found") };
			if (kind === "subdomain" && method === "PUT") { if (st.subdomain) throw new No(409, 10036, "Account already has an associated subdomain"); return { subdomain: (st.subdomain = (await json()).subdomain) }; }
			if (kind === "scripts" && !id && method === "GET") return [...st.workers.values()].filter((w) => w.script).map((w) => ({ id: w.name, ...(w.tag ? { migration_tag: w.tag } : {}) }));
			if (kind === "scripts" && id && method === "PUT") {
				// Read as sent: Bun's own reader guesses each part's type from its file name.
				const line = /^multipart\/form-data; boundary=(\S+)$/.exec(req.headers.get("content-type") ?? "")?.[1], files: NonNullable<FakeWorker["script"]>["parts"] = {};
				let meta: any = null;
				for (const part of line ? (await req.text()).split(`--${line}`).slice(1, -1) : []) {
					const cut = part.indexOf("\r\n\r\n"), head = part.slice(0, cut), text = part.slice(cut + 4, -2), type = /^Content-Type: (.+)$/m.exec(head)?.[1]?.trim() ?? "", file = /; filename="([^"]+)"/.exec(head)?.[1];
					if (/ name="metadata"/.test(head)) meta = JSON.parse(text); else if (file) files[file] = { type, text };
				}
				if (!meta) throw new No(400, 10026, "Could not parse request body");
				if (files[meta.main_module]?.type !== "application/javascript+module") throw new No(400, 10021, "main_module must name an uploaded module");
				const w = worker(id), tag = w?.tag ?? null, m = meta.migrations;
				if (m && (m.old_tag ?? "") !== (tag ?? "")) throw new No(412, 10079, "migration tag precondition failed");
				for (const b of meta.bindings) if (b.type === "durable_object_namespace" && !tag && !m?.new_sqlite_classes?.includes(b.class_name)) throw new No(400, 10061, `no such class ${b.class_name}`);
				for (const b of meta.bindings) if (b.type === "service" && (!worker(b.service)?.script || (b.entrypoint && !Object.values(worker(b.service)!.script!.parts).some((p) => p.text.includes(`export const ${b.entrypoint} `))))) throw new No(400, 10143, `Could not resolve service binding '${b.name}'`);
				const x = w ?? { id: hex(32), name: id, subdomain: { enabled: false, previews_enabled: false }, tag, uploads: 0, script: null };
				Object.assign(x, { tag: m?.new_tag ?? tag, uploads: x.uploads + 1, script: { main: meta.main_module, parts: files, bindings: meta.bindings, date: meta.compatibility_date, flags: meta.compatibility_flags ?? [] } });
				st.workers.set(x.id, x);
				return { id, migration_tag: x.tag };
			}
			if (kind === "workers" && !id && method === "POST") {
				const b = await json();
				if (worker(b.name)) throw new No(409, 10040, "a Worker with this name already exists");
				if (st.workers.size >= 100) throw new No(403, 10037, "You have reached the limit of Workers");
				const w: FakeWorker = { id: hex(32), name: b.name, subdomain: { enabled: !!b.subdomain?.enabled, previews_enabled: b.subdomain?.previews_enabled ?? !!b.subdomain?.enabled }, tag: null, uploads: 0, script: null };
				st.workers.set(w.id, w);
				return shown(w);
			}
			if (kind === "workers" && id) {
				const w = there(worker(id), 10007, "Worker not found");
				if (method === "GET") return shown(w);
				if (method === "PATCH") { Object.assign(w.subdomain, (await json()).subdomain); return shown(w); }
				if (method === "DELETE") { st.workers.delete(w.id); return null; }
			}
		}
		if (area === "access") {
			if (kind === "organizations" && method === "GET") { need("access_org"); zero(); return { name: "Atlas", auth_domain: st.team }; }
			if (kind === "identity_providers") {
				need("access_org"); zero();
				if (method === "GET") return st.idps;
				if (method === "POST") { const b = await json(); if (b.type === "onetimepin" && st.idps.some((i) => i.type === b.type)) throw new No(409, 11010, "already exists"); const i = { id: randomUUID(), name: b.name, type: b.type }; st.idps.push(i); return i; }
				if (method === "DELETE") { there(st.idps.find((i) => i.id === id)); st.idps = st.idps.filter((i) => i.id !== id); return { id }; }
			}
			if (kind === "service_tokens") {
				need("service_tokens"); zero();
				const told = (p: FakePass) => ({ id: p.id, name: p.name, client_id: p.client_id }), secret = () => `cfast_${hex(48)}`;
				if (method === "GET" && !id) return [...st.passes.values()].filter((p) => !q.get("name") || p.name.includes(q.get("name")!)).map(told);
				if (method === "POST" && !id) { const p = { id: randomUUID(), name: (await json()).name, client_id: `${hex(32)}.access`, secret: secret() }; st.passes.set(p.id, p); return { ...told(p), client_secret: p.secret }; }
				const p = there(st.passes.get(id!));
				if (method === "GET") return told(p);
				if (method === "POST" && last === "rotate") { p.secret = secret(); return { ...told(p), client_secret: p.secret }; }
				if (method === "DELETE") {
					if ([...st.apps.values()].some((a) => JSON.stringify(a.policies).includes(p.id))) throw new No(400, 12130, "the service token is used by a policy");
					st.passes.delete(p.id); return told(p);
				}
			}
			if (kind === "apps") {
				need("access"); zero();
				if (method === "GET" && !id) return [...st.apps.values()].filter((a) => !q.get("name") || a.name.includes(q.get("name")!));
				if (method === "POST" && !id) { const a = appFrom(await json()); st.apps.set(a.id, a); return st.apps.get(a.id); }
				const a = there(st.apps.get(id!));
				if (method === "GET") return last === "policies" ? a.policies : a;
				if (method === "PUT" && !last) { const b = appFrom(await json(), a); st.apps.set(b.id, b); return st.apps.get(b.id); }
				if (method === "DELETE") { st.apps.delete(a.id); return { id: a.id }; }
			}
		}
		throw new No(404, 7003, "No route for the URI");
	}

	let n = 0;
	const said = (status: number, result: unknown, errors: Array<{ code: number; message: string }> = [], headers: Record<string, string> = {}) => Response.json({ success: status < 400, errors, messages: [], result }, { status, headers });
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0, idleTimeout: 0,
		async fetch(req) {
			const u = new URL(req.url), at = u.pathname.replace(/^\/client\/v4\//, ""), call = { n: ++n, method: req.method, path: at.replace(/^accounts\/[^/]+\//, "") }, bad = st.fail?.(call);
			let r: Response;
			const run = async () => {
				if (req.headers.get("authorization") !== `Bearer ${st.key}`) return said(401, null, [{ code: 1000, message: "Invalid API Token" }]);
				try { const v = await answer(req.method, at.split("/"), u.searchParams, req); return said(200, v); } catch (e) { return e instanceof No ? said(e.status, null, [{ code: e.code, message: e.message }]) : said(500, null, [{ code: 1, message: String(e) }]); }
			};
			if (!bad || bad.done) r = await run(); else { await req.arrayBuffer(); r = said(500, null); }
			if (bad) r = bad.status ? said(bad.status, null, [{ code: bad.code ?? (bad.status === 429 ? 971 : 10013), message: bad.message ?? "it went wrong" }], bad.retryAfter === undefined ? {} : { "retry-after": String(bad.retryAfter) }) : new Response("", { status: 200 });
			const seen = { ...call, status: bad?.status ?? r.status };
			st.calls.push(seen);
			st.after?.(seen);
			return r;
		},
	});
	return { url: `http://127.0.0.1:${server.port}`, state: st, stop: () => void server.stop(true) };
}
