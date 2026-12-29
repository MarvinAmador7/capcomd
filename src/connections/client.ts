// Signing in to a connection and calling its tools. Reading is all it does: a tool that says it changes things, or doesn't
// say and isn't named like a read, is refused here, whoever asks.
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { VERSION } from "../utils/self";
import { address, change, KINDS, read, type Saved } from "./store";

type Env = Record<string, string | undefined>;
export class ConnectionError extends Error { constructor(message: string, readonly code: "signin" | "refused" | "failed" | "away") { super(message); } }

const WRITES = new Set("create update delete insert upsert add remove send set convert merge upload write edit modify assign move clone restore archive cancel approve reject post put patch enable disable publish import run trigger execute exec call invoke purge wipe drop overwrite replace merge dedupe sync clear reset revoke grant transfer share submit start stop close mark log email mail notify and then or url http https api webhook proxy".split(" "));
const READS = new Set("get list search query fetch read find describe count lookup view show coql".split(" "));
/** Whether a tool only reads: what its server says, or (it said nothing) a name that starts by reading and does nothing
 * after. The name is the weaker half: whose server it is was checked before (store.ts). */
export function readsOnly(t: Pick<Tool, "name" | "annotations">): boolean {
	const a = t.annotations;
	if (a?.destructiveHint === true && a.readOnlyHint !== true) return false;
	if (typeof a?.readOnlyHint === "boolean") return a.readOnlyHint;
	const words = t.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
	return words.some((w) => READS.has(w)) && !words.some((w) => WRITES.has(w));
}

/** What a service or its library said, without its address: Zoho's is a key. */
function clean(text: string, url: string): string {
	let u: URL;
	try { u = new URL(url); } catch { return text; }
	const parts = [url, u.href, u.host + u.pathname, u.pathname, u.search, ...u.pathname.split("/"), ...u.searchParams.values()].flatMap((p) => [p, encodeURIComponent(p), decode(p)]);
	for (const p of [...new Set(parts)].filter((p) => p.length > 5).sort((a, b) => b.length - a.length)) text = text.replaceAll(p, "…");
	return text;
}
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** Why it didn't answer, in our words: what the other end said may carry its address. */
function silence(e: unknown): string {
	const code = Number((e as { code?: unknown })?.code);
	return code >= 400 && code < 600 ? ` (it answered ${code})` : /timed? ?out/i.test(String((e as Error)?.message)) ? " in time" : "";
}

interface SignIn { state: string; /** Opens the sign-in page: its own address names the connection's. */ door: string; verifier: string; url: string; opened?: URL; redirect: string; client?: Saved["client"]; tokens?: Saved["tokens"]; server?: ReturnType<typeof Bun.serve>; transport?: StreamableHTTPClientTransport; error?: string; timer?: ReturnType<typeof setTimeout>; done?: () => void }
const signIns = new Map<string, SignIn>();
const open = new Map<string, Promise<{ client: Client; tools: Tool[] }>>();

const metadata = (redirect: string) => ({ client_name: "capcomd", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" });
/** The sign-in a saved connection already has: refreshed when it can be, never started over behind the person's back. */
function savedSignIn(id: string, env: Env): OAuthClientProvider {
	const now = () => read(env).connections[id];
	return {
		redirectUrl: "http://127.0.0.1/connected", clientMetadata: metadata("http://127.0.0.1/connected"),
		clientInformation: () => now()?.client, tokens: () => now()?.tokens,
		saveTokens: (tokens) => change((f) => { const c = f.connections[id]; if (c) { c.tokens = tokens; delete c.signedOut; } }, env),
		redirectToAuthorization: () => { throw new ConnectionError("signed out", "signin"); },
		saveCodeVerifier: () => {}, codeVerifier: () => "",
	};
}
async function connect(url: string, authProvider: OAuthClientProvider) {
	const client = new Client({ name: "capcomd", version: VERSION }), transport = new StreamableHTTPClientTransport(new URL(url), { authProvider });
	await client.connect(transport);
	const tools: Tool[] = [];
	for (let cursor: string | undefined; ;) {
		const page = await client.listTools(cursor ? { cursor } : {});
		tools.push(...page.tools);
		if (!(cursor = page.nextCursor) || tools.length > 2000) break;
	}
	return { client, tools };
}
const signedOut = (id: string, env: Env) => { open.delete(id); change((f) => { const c = f.connections[id]; if (c) c.signedOut = true; }, env); return new ConnectionError(`${KINDS[id]!.name} signed you out`, "signin"); };
/** It has to be signed in to again: no sign-in, or one that can't be refreshed. */
const gone = (e: unknown) => e instanceof UnauthorizedError || e instanceof OAuthError || (e as ConnectionError)?.code === "signin";
async function live(id: string, env: Env) {
	const c = read(env).connections[id];
	if (!c?.connectedAt) throw new ConnectionError(`${KINDS[id]?.name ?? id} isn't connected`, "signin");
	let p = open.get(id);
	if (!p) { p = connect(c.url, savedSignIn(id, env)); open.set(id, p); p.catch(() => open.delete(id)); }
	try { return await p; } catch (e) {
		if (gone(e)) throw signedOut(id, env);
		throw new ConnectionError(`${KINDS[id]!.name} didn't answer${silence(e)}`, "away");
	}
}

/** The tools that read, for whoever writes the artifact. */
export const readTools = async (id: string, env: Env = process.env) => (await live(id, env)).tools.filter(readsOnly).map((t) => ({ name: t.name, about: t.description ?? "", input: t.inputSchema }));

export async function call(id: string, tool: string, args: Record<string, unknown>, env: Env = process.env): Promise<unknown> {
	for (let again = false; ; again = true) {
		const { client, tools } = await live(id, env), t = tools.find((x) => x.name === tool);
		if (!t) throw new ConnectionError(`${KINDS[id]!.name} has no tool "${tool}"`, "refused");
		if (!readsOnly(t)) throw new ConnectionError(`"${tool}" changes things in ${KINDS[id]!.name}, and this may only read`, "refused");
		let r: Awaited<ReturnType<Client["callTool"]>>;
		try { r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 45_000 }); } catch (e) {
			if (gone(e)) throw signedOut(id, env);
			// The session ended on its side: once more, with a new one.
			open.delete(id); client.close().catch(() => {});
			if (!again) continue;
			throw new ConnectionError(`${KINDS[id]!.name} didn't answer${silence(e)}`, "away");
		}
		const text = (Array.isArray(r.content) ? r.content : []).map((c: any) => (c.type === "text" ? c.text : "")).join("\n");
		if (r.isError) throw new ConnectionError(`${KINDS[id]!.name}: ${clean(text, read(env).connections[id]?.url ?? "").slice(0, 1000) || "refused"}`, "failed");
		if (r.structuredContent) return r.structuredContent;
		try { return JSON.parse(text); } catch { return text; }
	}
}

export interface ConnectionView { id: string; name: string; reads: string; where: string; state: "off" | "waiting" | "on" | "signed-out"; /** Its address is known: connecting asks for nothing. */ known: boolean; signinUrl?: string; error?: string; projects: string[]; connectedAt?: string }
export function view(id: string, env: Env = process.env): ConnectionView {
	const k = KINDS[id]!, c = read(env).connections[id], s = signIns.get(id);
	return {
		id, name: k.name, reads: k.reads, where: k.where, known: !!c?.url, projects: c?.projects ?? [],
		state: s && !s.error ? "waiting" : c?.signedOut ? "signed-out" : c?.connectedAt ? "on" : "off",
		...(s?.opened && !s.error ? { signinUrl: `${new URL(s.redirect).origin}/signin?k=${s.door}` } : {}), ...(s?.error ? { error: s.error } : {}), ...(c?.connectedAt ? { connectedAt: c.connectedAt } : {}),
	};
}
function finish(id: string, s: SignIn, error?: string) {
	clearTimeout(s.timer); setTimeout(() => s.server?.stop(true), 500);
	if (signIns.get(id) !== s) return;
	if (error) s.error = error; else signIns.delete(id);
}
const page = (title: string, words: string) => new Response(`<!doctype html><meta charset=utf-8><title>capcomd</title><style>body{font:16px system-ui;background:#262627;color:#f4f4f6;display:grid;place-content:center;height:100vh;margin:0;text-align:center}p{color:#c2c2ca}</style><h2>${title}</h2><p>${words}</p>`, { headers: { "content-type": "text/html; charset=utf-8" } });

/** Start signing in: with the address a person gave, or the one already known. `connected` runs once it worked. */
export async function begin(id: string, o: { url?: string; connected?: () => unknown } = {}, env: Env = process.env): Promise<ConnectionView | { invalid: string }> {
	const kind = KINDS[id]!, known = read(env).connections[id]?.url, given = o.url ? address(kind, o.url, env) : known ? { url: known } : { error: kind.where };
	if ("error" in given) return { invalid: given.error };
	cancel(id);
	const s: SignIn = { state: randomBytes(24).toString("base64url"), door: randomBytes(24).toString("base64url"), verifier: "", url: given.url, redirect: "" };
	signIns.set(id, s);
	const keep = async (made: { client: Client; tools: Tool[] }) => {
		if (signIns.get(id) !== s) { made.client.close().catch(() => {}); return; }
		// Its own copy answers from here on, refreshing its sign-in as it needs to.
		made.client.close().catch(() => {}); open.delete(id);
		change((f) => { f.connections[id] = { url: s.url, client: s.client, tokens: s.tokens, connectedAt: new Date().toISOString(), projects: f.connections[id]?.projects ?? [] }; }, env);
		finish(id, s);
		await o.connected?.();
	};
	const provider: OAuthClientProvider = {
		get redirectUrl() { return s.redirect; }, get clientMetadata() { return metadata(s.redirect); }, state: () => s.state,
		clientInformation: () => s.client, saveClientInformation: (c) => { s.client = c; },
		tokens: () => s.tokens, saveTokens: (t) => { s.tokens = t; },
		redirectToAuthorization: (u) => { s.opened = u; }, saveCodeVerifier: (v) => { s.verifier = v; }, codeVerifier: () => s.verifier,
	};
	s.server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
		const u = new URL(r.url), code = u.searchParams.get("code");
		if (u.pathname === "/signin" && u.searchParams.get("k") === s.door && s.opened) return new Response(null, { status: 302, headers: { location: s.opened.toString(), "referrer-policy": "no-referrer" } });
		if (u.pathname !== "/connected" || u.searchParams.get("state") !== s.state) return new Response("not found", { status: 404 });
		if (!code) { finish(id, s, `${kind.name} didn’t let capcomd in.`); return page(`${kind.name} said no`, "You can close this page."); }
		try {
			await s.transport!.finishAuth(code);
			await keep(await connect(s.url, provider));
			return page(`${kind.name} is connected`, "You can close this page and go back to capcomd.");
		} catch (e) {
			finish(id, s, `${kind.name} didn’t finish signing in${silence(e)}.`);
			return page("That didn’t work", "Go back to capcomd and try again.");
		}
	} });
	s.redirect = `http://127.0.0.1:${s.server.port}/connected`;
	s.timer = setTimeout(() => finish(id, s, "Nobody signed in. Try again."), 10 * 60_000);
	const client = new Client({ name: "capcomd", version: VERSION });
	s.transport = new StreamableHTTPClientTransport(new URL(s.url), { authProvider: provider });
	try {
		await client.connect(s.transport);
		// Its address was all it asked for.
		client.close().catch(() => {});
		await keep(await connect(s.url, provider));
	} catch (e) {
		if (!(e instanceof UnauthorizedError) || !s.opened) finish(id, s, `${kind.name} didn’t answer at that link${silence(e)}.`);
		else if (s.opened.protocol !== "https:" && s.opened.hostname !== "127.0.0.1") finish(id, s, `${kind.name}’s sign-in page isn’t safe to open.`);
	}
	return view(id, env);
}
export function cancel(id: string) { const s = signIns.get(id); if (s) { finish(id, s); signIns.delete(id); } }
/** Disconnect: its sign-in and address are forgotten here. */
export function forget(id: string, env: Env = process.env) { cancel(id); open.get(id)?.then((o) => o.client.close()).catch(() => {}); open.delete(id); change((f) => { delete f.connections[id]; }, env); }
