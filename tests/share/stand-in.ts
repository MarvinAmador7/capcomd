// Cloudflare for trying sharing on one machine: the made-up API, and the pages put in it at addresses a browser can open,
// each served by the real program as it was uploaded. For the desktop tests and by hand:
//   bun tests/share/stand-in.ts 28350            then, for the daemon:
//   CAPCOMD_TEST_CLOUDFLARE=http://127.0.0.1:28350 BUN_OPTIONS="--preload=<repo>/tests/share/stand-in-route.ts"
// http://<page>.localhost:28350/?as=ana@atlas.co opens a page as Ana signed in with Cloudflare; ?as= signs out.
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloudflare, type FakeWorker } from "./fake-cloudflare";

const port = Number(process.argv[2] ?? 28350), key = process.argv[3] ?? "cfat_made-up-key-for-trying", root = mkdtempSync(join(tmpdir(), "capcomd-share-standin-"));
const cf = startFakeCloudflare({ key }), real = globalThis.fetch, b64 = (v: string | ArrayBuffer) => Buffer.from(v as string).toString("base64url");
const rsa = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const keys = (await crypto.subtle.generateKey(rsa, true, ["sign", "verify"])) as CryptoKeyPair, jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
// The program asks its account's sign-in for its public keys.
globalThis.fetch = (async (i: any, o?: any) => (new URL(new Request(i, o).url).hostname === cf.state.team ? Response.json({ keys: [{ ...jwk, kid: "k1" }] }) : real(i, o))) as typeof fetch;

const up = new Map<string, { n: number; page: Promise<{ mod: any; page: any }> }>(), stores = new Map<string, Database>();
/** The program as last uploaded; what it stored outlives a new upload. */
function running(w: FakeWorker) {
	const had = up.get(w.id);
	if (had?.n === w.uploads) return had.page;
	const page = (async () => {
		const dir = join(root, w.id, String(w.uploads)), d = stores.get(w.id) ?? new Database(":memory:");
		stores.set(w.id, d); mkdirSync(dir, { recursive: true });
		for (const [name, p] of Object.entries(w.script!.parts)) writeFileSync(join(dir, name), p.text);
		const mod = await import(join(dir, w.script!.main));
		const sql = { exec: (q: string, ...v: any[]) => { const rows = d.query(q).all(...v.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))) as any[]; return { toArray: () => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, x]) => [k, x instanceof Uint8Array ? x.slice().buffer : x]))) }; } };
		return { mod, page: new mod.Page({ storage: { sql, transactionSync: (f: () => unknown) => d.transaction(f)() } }) };
	})();
	up.set(w.id, { n: w.uploads, page });
	return page;
}
const plain = (text: string, status: number) => new Response(`<!doctype html><meta name=viewport content="width=device-width"><body style="font:15px system-ui;padding:40px">${text}`, { status, headers: { "content-type": "text/html; charset=utf-8" } });
async function edge(r: Request, name: string): Promise<Response> {
	const u = new URL(r.url), from = `${name}.${cf.state.subdomain}.workers.dev`;
	if (u.searchParams.has("as")) return new Response(null, { status: 302, headers: { location: "/", "set-cookie": `as=${encodeURIComponent(u.searchParams.get("as")!)}; Path=/; HttpOnly; SameSite=Lax` } });
	const email = decodeURIComponent(/(?:^|;\s*)as=([^;]*)/.exec(r.headers.get("cookie") ?? "")?.[1] ?? ""), id = r.headers.get("cf-access-client-id"), secret = r.headers.get("cf-access-client-secret");
	const meets = cf.state.visit(name, { email, pass: id && secret ? { id, secret } : null });
	if (meets === "nothing") return plain("Nothing is at this address.", 404);
	if (meets === "sign-in") return plain(`<form><b>Stand-in for Cloudflare’s sign-in</b><p><input name=as type=email placeholder="Email" aria-label="Email" autofocus> <button>Sign in</button></form>`, 200);
	const w = [...cf.state.workers.values()].find((x) => x.name === name)!, { mod, page } = await running(w), set = (n: string) => w.script!.bindings.find((b: any) => b.name === n)?.text;
	const h = new Headers(r.headers); h.delete("host"); h.delete("cf-access-jwt-assertion");
	if (h.get("origin") === `http://${r.headers.get("host")}`) h.set("origin", `https://${from}`);
	if (email && set("AUD")) {
		const now = Math.floor(Date.now() / 1000), t = `${b64('{"alg":"RS256","kid":"k1"}')}.${b64(JSON.stringify({ iss: `https://${cf.state.team}`, aud: [set("AUD")], iat: now, nbf: now, exp: now + 600, email }))}`;
		h.set("cf-access-jwt-assertion", `${t}.${b64(await crypto.subtle.sign(rsa.name, keys.privateKey, Buffer.from(t)))}`);
	}
	return mod.default.fetch(new Request(`https://${from}${u.pathname}${u.search}`, { method: r.method, headers: h, ...(r.body ? { body: await r.arrayBuffer() } : {}), redirect: "manual" }), { SECRET: set("SECRET"), TEAM: set("TEAM"), AUD: set("AUD"), PAGE: { idFromName: (n: string) => n, get: () => page } });
}
const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 60, async fetch(r) {
	const u = new URL(r.url), host = (r.headers.get("x-stand-in-host") ?? r.headers.get("host") ?? "").split(":")[0]!, name = /^([\w-]+)\.(?:localhost|[\w-]+\.workers\.dev)$/.exec(host)?.[1];
	if (name) return edge(r, name);
	if (u.pathname.startsWith("/client/")) return real(cf.url + u.pathname + u.search, { method: r.method, headers: r.headers, ...(r.body ? { body: await r.arrayBuffer() } : {}) });
	const on = [...cf.state.workers.values()].filter((w) => w.subdomain.enabled).map((w) => `<li><a href="http://${w.name}.localhost:${port}/">${w.name}</a>`);
	return u.pathname === "/" ? plain(on.length ? `<ul>${on.join("")}</ul>` : "Nothing is shared.", 200) : new Response("not found", { status: 404 });
} });
const over = () => { server.stop(true); cf.stop(); rmSync(root, { recursive: true, force: true }); process.exit(0); };
process.on("SIGTERM", over); process.on("SIGINT", over);
console.log(`ready ${server.port}`);
