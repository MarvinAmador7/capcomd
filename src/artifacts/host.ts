// Opening an artifact on this Mac. Each open version has an address of its own on 127.0.0.1 with a key in it, so one
// artifact can't read another and nothing else on the machine finds it. A live one runs in a process of its own that can
// write nothing, read nothing of the user's and reach nothing but the door below: the door has the sign-ins, and lets
// through what a person allowed.
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { call, ConnectionError } from "../connections/client";
import { KINDS, read } from "../connections/store";
import { artifactsDir, bun, runnerOf } from "./base";
import { fence } from "./fence";
import { fetched, KeyError, through } from "./keys";
import * as S from "./store";
import { Away, dataThere, person } from "../share/online";

type Env = Record<string, string | undefined>;
export interface Caller { kind: "person" | "agent"; name: string }
interface Open { id: string; n: number; key: string; url: string; front: ReturnType<typeof Bun.serve>; child?: ReturnType<typeof bun>; socket?: string; dir?: string; used: number; busy: number; /** Opened only for a look: it closes soon after. */ brief: boolean; errors: string; /** It ended by itself. */ over: boolean }

const open = new Map<string, Promise<Open>>();
const byKey = new Map<string, Open>();
const IDLE_MS = 15 * 60_000, BRIEF_MS = 20_000;
let door: ReturnType<typeof Bun.serve> | null = null, sweep: ReturnType<typeof setInterval> | null = null;

// The page gets what it needs from its own address and nowhere else: what it shows can't be sent away.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const guarded = (r: Response) => {
	const h = new Headers(r.headers);
	h.set("content-security-policy", CSP); h.set("x-content-type-options", "nosniff"); h.set("referrer-policy", "no-referrer"); h.set("cache-control", "no-store"); h.set("cross-origin-resource-policy", "same-origin");
	return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
};

async function throughDoor(r: Request, env: Env): Promise<Response> {
	const o = byKey.get(r.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
	if (!o) return Response.json({ error: "not an open artifact" }, { status: 401 });
	const [, what = "", method = ""] = new URL(r.url).pathname.split("/").map(decodeURIComponent);
	const args = (await r.json().catch(() => [])) as unknown[], a = S.get(o.id, env);
	const no = (error: string, code: string, status = 403) => Response.json({ error, code }, { status });
	if (!a) return no("it was deleted", "gone", 404);
	const needs = a.versions.find((v) => v.n === o.n)?.needs ?? S.pendingNeeds(o.id, o.n, env);
	try {
		if (what === "@page") {
			const space = `last:${o.n}`;
			if (method === "keep") { S.keep(o.id, space, String(args[0]), { value: args[1], at: new Date().toISOString() }, env); return Response.json({ value: true }); }
			if (method === "last") { const v = S.kept(o.id, space, String(args[0]), env) as { value: unknown } | null; return Response.json({ value: v ? { value: v.value } : null }); }
			if (method === "drawn") {
				const bad = Object.values((args[0] ?? {}) as Record<string, { error: string; code?: string; missing?: boolean }>), now = new Date().toISOString();
				const first = bad.find((b) => b.code === "signin") ?? bad.find((b) => b.code === "away") ?? bad.find((b) => b.missing) ?? bad[0];
				// Failing, it is as old as the oldest thing it still shows.
				const old = Object.keys((args[0] ?? {}) as object).flatMap((k) => (S.kept(o.id, `last:${o.n}`, k, env) as { at?: string } | null)?.at ?? []).sort()[0] ?? null;
				S.keep(o.id, `last:${o.n}`, "@drawn", { bad: !!first }, env);
				// One drawn for the people it is shared with, older or built again, says nothing of the one opened here.
				if (o.n >= a.current && o.n < 1_000_000) S.setDrawn(o.id, { at: now, fresh: first ? old : now, problem: first ? { code: first.code === "signin" || first.code === "away" ? first.code : "broken", message: String(first.error).slice(0, 400), missing: bad.some((b) => b.missing) } : null }, env);
				return Response.json({ value: true });
			}
			return no("no such thing", "refused", 404);
		}
		if (what === "@web") return Response.json({ value: await fetched(o.id, needs, (args[0] ?? {}) as object, env) });
		if (!needs.includes(what) || what === "web") return no(`${what} isn't in what it needs (artifact.json)`, "refused");
		if (what === "data") {
			const there = dataThere(o.id, env);
			if (there) return Response.json({ value: await there(method, args) });
			if (method === "get") return Response.json({ value: S.kept(o.id, "data", String(args[0]), env) });
			if (method === "put") { S.keep(o.id, "data", args[0] as string, args[1], env); return Response.json({ value: true }); }
			if (method === "delete") { S.unkeep(o.id, "data", String(args[0]), env); return Response.json({ value: true }); }
			if (method === "list") { const [list, does, by, ...rest] = args as [string, string, string, ...unknown[]]; return Response.json({ value: S.listsOf(o.id, env).do(String(does), String(by ?? ""), [list, ...rest]) ?? null }); }
			return no("data has get, put, delete and list", "refused");
		}
		if (!Object.hasOwn(KINDS, what)) return Response.json({ value: await through(o.id, what, method, args, env) });
		if (a.off.includes(what)) return no(`${KINDS[what]!.name} is turned off for ${a.name}`, "refused");
		if (!read(env).connections[what]?.projects.includes(a.project)) return no(`nobody let this project read ${KINDS[what]!.name}`, "signin");
		return Response.json({ value: await call(what, method, (args[0] ?? {}) as Record<string, unknown>, env) });
	} catch (e) { return no(String((e as Error).message), e instanceof ConnectionError || e instanceof KeyError || e instanceof Away ? e.code : "failed", 400); }
}

async function start(id: string, n: number, env: Env): Promise<Open> {
	door ??= Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 60, fetch: (r) => throughDoor(r, env) });
	const key = randomBytes(24).toString("base64url"), root = S.versionDir(id, n, env), out = join(root, "out"), built = existsSync(join(out, "server/server.js"));
	const o: Open = { id, n, key, url: "", front: null as never, used: Date.now(), busy: 0, brief: true, errors: "", over: false };
	byKey.set(key, o);
	if (built) {
		const runner = runnerOf(out);
		const dir = (o.dir = mkdtempSync(join(tmpdir(), "cap-art-")));
		o.socket = join(dir, "s");
		const wrap = fence({ reads: [out, runner], writes: [dir], port: door.port!, listens: dir });
		const child = (o.child = bun([runner], {
			cwd: dir, tied: true, wrap,
			env: { HOME: dir, TMPDIR: dir, NODE_ENV: "production", ARTIFACT_OUT: out, ARTIFACT_SOCKET: o.socket, DOOR: `http://127.0.0.1:${door.port}`, DOOR_TOKEN: key },
		}));
		(async () => { for await (const b of child.stderr as unknown as AsyncIterable<Uint8Array>) o.errors = (o.errors + new TextDecoder().decode(b)).slice(-4000); })().catch(() => {});
		child.exited.then(() => { o.over = true; close(id, n); });
		const ready = (child.stdout as ReadableStream<Uint8Array>).getReader();
		const first = await Promise.race([ready.read(), Bun.sleep(15_000).then(() => null)]);
		if (!first?.value) { child.kill("SIGKILL"); byKey.delete(key); await Bun.sleep(50); rmSync(dir, { recursive: true, force: true }); throw new Error(`it didn't start: ${o.errors.slice(-1500) || "no answer"}`); }
	}
	const cookie = `cap_${id.slice(4)}_${n}`;
	o.front = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 120, async fetch(r) {
		const u = new URL(r.url), at = `127.0.0.1:${o.front.port}`;
		if (r.headers.get("host") !== at) return new Response("not found", { status: 404 });
		if (u.searchParams.get("k") === key) return new Response(null, { status: 302, headers: { location: "/", "set-cookie": `${cookie}=${key}; Path=/; HttpOnly; SameSite=Strict` } });
		if (!(r.headers.get("cookie") ?? "").split(/;\s*/).includes(`${cookie}=${key}`)) return new Response("Open it from capcomd.", { status: 403 });
		if (r.method !== "GET" && r.method !== "HEAD" && r.headers.get("origin") !== `http://${at}`) return new Response("not found", { status: 404 });
		o.used = Date.now();
		if (!o.socket) return guarded(await plain(join(root, "source"), u.pathname));
		// An action somebody pressed. Who pressed is said here, whatever the page says.
		const act = /^\/actions\/([A-Za-z_$][\w$]*)$/.exec(u.pathname)?.[1];
		if (act && r.method === "POST") {
			const input = ((await r.json().catch(() => null)) as { input?: unknown } | null)?.input;
			const a = await use(id, n, act, input, { kind: "person", name: person() }, env);
			return guarded(Response.json(a, { status: "error" in a ? 400 : 200 }));
		}
		if (u.pathname.startsWith("/actions/")) return new Response("not found", { status: 404 });
		o.busy++;
		try {
			const h = new Headers(r.headers); h.delete("cookie"); h.delete("x-capcomd"); h.set("x-door", key);
			return guarded(await fetch(`http://${at}${u.pathname}${u.search}`, { unix: o.socket, method: r.method, headers: h, redirect: "manual", ...(r.body ? { body: await r.arrayBuffer() } : {}) } as RequestInit));
		} catch { return new Response("It stopped. Open it again.", { status: 502 }); } finally { o.busy--; }
	} });
	o.url = `http://127.0.0.1:${o.front.port}/?k=${key}`;
	sweep ??= setInterval(() => { for (const p of open.values()) p.then((x) => { if (!x.busy && Date.now() - x.used > (x.brief ? BRIEF_MS : IDLE_MS)) close(x.id, x.n); }).catch(() => {}); }, 20_000);
	sweep.unref?.();
	return o;
}
async function plain(dir: string, path: string): Promise<Response> {
	let rel = ""; try { rel = decodeURIComponent(path).slice(1); } catch { /* below */ }
	if (path !== "/" && (!rel || rel.split("/").some((p) => p.startsWith(".") || !p))) return new Response("not found", { status: 404 });
	const f = Bun.file(join(dir, rel || "page.html"));
	if (!(await f.exists())) return new Response("not found", { status: 404 });
	return new Response(f, { headers: extname(rel || ".html") === ".html" ? { "content-type": "text/html; charset=utf-8" } : {} });
}

const at = (id: string, n: number) => `${artifactsDir()}|${id}|${n}`;
export function opened(id: string, n: number, env: Env = process.env, brief = false): Promise<Open> {
	const k = at(id, n);
	let p = open.get(k);
	if (!p) { p = start(id, n, env); open.set(k, p); p.catch(() => open.delete(k)); }
	return p.then((o) => { o.used = Date.now(); if (!brief) o.brief = false; return o; });
}
/** Ask a live artifact for its views (`@views`), its actions (`@list`) or one of them, as an agent does. */
export async function use(id: string, n: number, name: string, input: unknown, caller: Caller, env: Env = process.env): Promise<{ value: unknown } | { error: string; code?: string }> {
	const o = await opened(id, n, env);
	if (!o.socket) return { error: "it's a page with no actions" };
	o.busy++;
	try {
		const r = await fetch(`http://127.0.0.1/actions/${encodeURIComponent(name)}`, { unix: o.socket, method: "POST", headers: { "x-capcomd": o.key, "x-door": o.key, "content-type": "application/json" }, body: JSON.stringify({ input, caller }), signal: AbortSignal.timeout(90_000) } as RequestInit);
		const text = await r.text();
		let a: { value: unknown } | { error: string; code?: string };
		try { a = JSON.parse(text); } catch { a = { error: `${text.slice(0, 500)} ${o.errors.slice(-1500)}`.trim() }; }
		if (!name.startsWith("@") && S.get(id, env)?.current) {
			const did = { by: caller.name, action: name, input, error: "error" in a ? a.error.slice(0, 400) : null }, there = dataThere(id, env);
			if (there) await there("did", [did]).catch(() => {}); else S.listsOf(id, env).did(did);
		}
		return a;
	} catch (e) { return { error: `${(e as Error).message} ${o.errors.slice(-1500)}`.trim() }; } finally { o.busy--; }
}
/** What it looks like to a browser: its status and the start of its page. */
export async function look(id: string, n: number, env: Env = process.env): Promise<{ status: number; html: string; errors: string }> {
	const o = await opened(id, n, env), at = `http://127.0.0.1:${o.front.port}/`;
	const r = await fetch(at, { headers: { cookie: `cap_${id.slice(4)}_${n}=${o.key}` } });
	const html = await r.text();
	await Bun.sleep(o.socket ? 60 : 0); // what it printed while drawing
	return { status: r.status, html, errors: o.errors };
}
export async function close(id: string, n?: number) {
	for (const [k, p] of open) {
		if (!k.includes(`|${id}|`) || (n !== undefined && !k.endsWith(`|${n}`))) continue;
		open.delete(k);
		await p.then((o) => { byKey.delete(o.key); o.front?.stop(true); if (!o.over) o.child?.kill(); if (o.dir) rmSync(o.dir, { recursive: true, force: true }); }).catch(() => {});
	}
}
process.on("exit", () => { for (const o of byKey.values()) { try { o.child?.kill("SIGKILL"); } catch { /* gone */ } if (o.dir) rmSync(o.dir, { recursive: true, force: true }); } });
