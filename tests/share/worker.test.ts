// The program that serves a shared page, run here against a made-up storage and sign-in: who gets in, what the Mac may
// send, and what people may write. How it looks in a browser is not covered here.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { program } from "../../src/share/worker/index";
import type { PagePush, SharedTalk } from "../../src/share/types";

const dir = mkdtempSync(join(tmpdir(), "capcomd-share-worker-")), realFetch = globalThis.fetch;
const TEAM = "atlas.cloudflareaccess.com", AUD = "a".repeat(64), SECRET = "s".repeat(43), AT = "https://capcomd-open-deals.atlas.workers.dev";
const rsa = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const b64 = (v: unknown) => Buffer.from(v instanceof ArrayBuffer ? new Uint8Array(v) : typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
let run: { default: { fetch(r: Request, env: any): Promise<Response> }; Page: new (state: any, env: any) => { fetch(r: Request): Promise<Response> } };
let key: CryptoKeyPair, other: CryptoKeyPair, env: Record<string, any>, db: Database, asked = 0, seq = 0;

/** As much of Cloudflare's storage as it uses. */
const storage = (d: Database) => ({
	sql: { exec: (q: string, ...w: any[]) => { const rows = d.query(q).all(...w.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))) as any[]; return { toArray: () => rows }; } },
	transactionSync: (f: () => unknown) => d.transaction(f)(),
});
const wake = () => { const page = new run.Page({ storage: storage(db) }, env); env.PAGE = { idFromName: (n: string) => n, get: () => page }; };
beforeAll(async () => {
	const p = program();
	for (const m of p.modules) { mkdirSync(dirname(join(dir, m.name)), { recursive: true }); writeFileSync(join(dir, m.name), m.text); }
	run = await import(join(dir, p.main));
	key = (await crypto.subtle.generateKey(rsa, true, ["sign", "verify"])) as CryptoKeyPair; other = (await crypto.subtle.generateKey(rsa, true, ["sign", "verify"])) as CryptoKeyPair;
	const jwk = await crypto.subtle.exportKey("jwk", key.publicKey);
	globalThis.fetch = (async (u: string) => { asked++; if (u !== `https://${TEAM}/cdn-cgi/access/certs`) throw new Error(`asked ${u}`); return Response.json({ keys: [{ ...jwk, kid: "k1" }] }); }) as any;
});
afterAll(() => { globalThis.fetch = realFetch; setSystemTime(); db?.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { setSystemTime(); db?.close(); db = new Database(":memory:"); env = { SECRET, TEAM, AUD }; seq = 0; wake(); });

async function token(email: string | null, more: Record<string, unknown> = {}, o: { head?: object; by?: CryptoKeyPair } = {}) {
	const now = Math.floor(Date.now() / 1000), body = `${b64({ alg: "RS256", kid: "k1", ...o.head })}.${b64({ iss: `https://${TEAM}`, aud: [AUD], iat: now, nbf: now, exp: now + 600, ...(email ? { email } : {}), ...more })}`;
	return `${body}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", (o.by ?? key).privateKey, new TextEncoder().encode(body)))}`;
}
const get = async (path: string, jwt?: string | null, headers: Record<string, string> = {}) => run.default.fetch(new Request(AT + path, { headers: { ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}), ...headers } }), env);
const post = async (path: string, jwt: string | null, body: unknown, headers: Record<string, string> = {}) => run.default.fetch(new Request(AT + path, { method: "POST", headers: { origin: AT, "content-type": "application/json", ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}), ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), env);
const mac = async (method: string, path: string, body?: unknown, secret = SECRET) => { const r = await run.default.fetch(new Request(AT + path, { method, headers: { authorization: `Bearer ${secret}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env); return { status: r.status, body: (await r.json()) as any }; };
const JS = "console.log('page')", sha = createHash("sha256").update(JS).digest("hex");
const page = (o: Partial<PagePush> = {}): PagePush => ({ seq: ++seq, version: 1, name: "Open deals", html: "<!doctype html><html><head><title>Open deals</title></head><body><h1>$61,000</h1></body></html>", files: [{ path: "/assets/a.js", type: "text/javascript", sha256: sha, data: btoa(JS) }], views: { deals: { value: [1] } }, at: new Date().toISOString(), access: "people", people: ["ana@atlas.co", "leo@atlas.co"], owner: "Marv", ...o });
const put = async (o: Partial<PagePush> = {}) => { const r = await mac("PUT", "/_capcomd/page", page(o)); expect(r).toEqual({ status: 200, body: { ok: true } }); };
const refused = async (r: Response) => { const t = await r.text(); expect(r.status).toBe(403); expect(t).toContain("This page isn’t shared with you"); expect(t).not.toContain("61,000"); expect(t).not.toContain("<script"); expect(t).not.toContain("Open deals"); };

test("the program is one module, its visitor's script and one storage class", () => {
	const p = program();
	expect(p.modules.map((m) => [m.name, m.type])).toEqual([...["program.js", "keeper.js", "artifacts/lists.js", "artifacts/standin.js", "vault/spell.js"].map((n) => [n, "application/javascript+module"]), ["visitor.txt", "text/plain"]]);
	expect(run[p.durableObject.className as "Page"]).toBeFunction();
	expect(p.modules.at(-1)!.text.toLowerCase()).not.toContain("</script");
	new Function(p.modules.at(-1)!.text.replace("__ABOUT__", "{}"));
});

test("someone named, signed in, gets the page and its files", async () => {
	await put();
	const ana = await token("Ana@Atlas.co"), r = await get("/", ana), html = await r.text();
	expect(r.status).toBe(200);
	expect(html).toContain("<h1>$61,000</h1>");
	expect(html.indexOf("<script>")).toBe(html.indexOf("<head>") + 6);
	expect(html).toContain('"me":"Ana"');
	expect(html).not.toContain("ana@atlas.co");
	expect(html).not.toContain("leo@");
	expect(html).not.toContain("__ABOUT__");
	expect(r.headers.get("content-security-policy")).toContain("connect-src 'self'");
	expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
	expect(r.headers.get("cache-control")).toBe("no-store");
	const a = await get("/assets/a.js", ana);
	expect([a.status, a.headers.get("content-type"), await a.text()]).toEqual([200, "text/javascript", JS]);
	expect((await get("/assets/a.js", ana, { "if-none-match": a.headers.get("etag")! })).status).toBe(304);
	expect((await get("/assets/b.js", ana)).status).toBe(404);
	expect((await get("/assets/a.js", ana, { "service-worker": "script" })).status).toBe(404);
	expect((await get("/other", ana)).status).toBe(404);
	// Both survive it being put to sleep.
	wake();
	expect(await (await get("/", ana)).text()).toContain("<h1>$61,000</h1>");
	expect(await (await get("/assets/a.js", ana)).text()).toBe(JS);
});

test("everyone else is told the same plain thing", async () => {
	await put();
	const now = Math.floor(Date.now() / 1000), good = await token("ana@atlas.co");
	for (const [why, jwt] of Object.entries({
		"no sign-in": null,
		"not named": await token("eve@atlas.co"),
		"another application": await token("ana@atlas.co", { aud: ["b".repeat(64)] }),
		"no application": await token("ana@atlas.co", { aud: undefined }),
		"another team": await token("ana@atlas.co", { iss: "https://evil.cloudflareaccess.com" }),
		"over": await token("ana@atlas.co", { exp: now - 1 }),
		"no end": await token("ana@atlas.co", { exp: undefined }),
		"not yet": await token("ana@atlas.co", { nbf: now + 300 }),
		"a service, not a person": await token(null, { common_name: "x.access" }),
		"another key": await token("ana@atlas.co", {}, { by: other }),
		"an unknown key": await token("ana@atlas.co", {}, { head: { kid: "k9" } }),
		"unsigned": `${b64({ alg: "none", kid: "k1" })}.${good.split(".")[1]}.`,
		"another way to sign": await token("ana@atlas.co", {}, { head: { alg: "HS256" } }),
		"changed after": `${good.split(".")[0]}.${b64({ ...JSON.parse(atob(good.split(".")[1]!)), email: "leo@atlas.co" })}.${good.split(".")[2]}`,
		"rubbish": "a.b.c",
	})) for (const path of ["/", "/assets/a.js", "/other"]) { const r = await get(path, jwt); if (r.status !== 403) throw new Error(`${why} got ${path}: ${r.status}`); await refused(r); }
	expect((await get("/_capcomd/live", null)).status).toBe(403);
	// Saying who you are yourself changes nothing.
	await refused(await get("/", null, { "x-from-person": "ana%40atlas.co", "x-from-mac": "1", "cf-access-authenticated-user-email": "ana@atlas.co" }));
	expect((await get("/", good)).status).toBe(200);
});

test("nothing is shown when it can't tell", async () => {
	const ana = await token("ana@atlas.co");
	await refused(await get("/", ana)); // no page yet
	await refused(await get("/assets/a.js", ana));
	await put();
	for (const bad of [{ TEAM: undefined }, { AUD: undefined }, { TEAM: "" }, { AUD: "" }, { TEAM: "evil.example/x" }]) { const was = { ...env }; Object.assign(env, bad); await refused(await get("/", ana)); Object.assign(env, was); }
	const now = JSON.parse((db.query("SELECT v FROM facts WHERE k = 'now'").get() as any).v);
	db.query("UPDATE facts SET v = ? WHERE k = 'now'").run(JSON.stringify({ ...now, access: "everyone" }));
	wake();
	await refused(await get("/", ana));
	expect((await get("/_capcomd/live", ana)).status).toBe(403);
});

test("somebody taken off loses it at their next request", async () => {
	await put();
	const ana = await token("ana@atlas.co"), leo = await token("leo@atlas.co");
	expect((await get("/", ana)).status).toBe(200);
	await put({ people: ["leo@atlas.co"], files: [{ path: "/assets/a.js", type: "text/javascript", sha256: sha }] });
	await refused(await get("/", ana));
	await refused(await get("/assets/a.js", ana, { "if-none-match": `"${sha.slice(0, 32)}"` }));
	expect((await get("/_capcomd/live", ana)).status).toBe(403);
	expect((await post("/_capcomd/say", ana, { text: "still here" })).status).toBe(403);
	expect((await get("/", leo)).status).toBe(200);
	expect((await mac("GET", "/_capcomd/news?after=0")).body.people.map((p: any) => p.email)).toEqual(["leo@atlas.co"]);
});

test("for anyone: they look, and that is all", async () => {
	env.TEAM = env.AUD = undefined;
	await put({ access: "anyone", people: [] });
	const r = await get("/"), html = await r.text();
	expect(r.status).toBe(200);
	expect(r.headers.get("x-robots-tag")).toContain("noindex");
	expect(html).toContain('"me":null');
	expect(await (await get("/robots.txt")).text()).toContain("Disallow: /");
	expect((await post("/_capcomd/say", null, { text: "hello" })).status).toBe(403);
	expect((await post("/_capcomd/close", null, { talk: "t1" })).status).toBe(403);
	await mac("PUT", "/_capcomd/talks", { talks: [{ id: "t1", part: null, state: "new", agent: null, messages: [{ from: "visitor", name: "Ana", email: "ana@atlas.co", text: "private", at: "" }] }] });
	const live = (await (await get("/_capcomd/live?seq=1")).json()) as any;
	expect(live).toMatchObject({ seq: 1, version: 1, talks: [] });
	expect(JSON.stringify(live)).not.toContain("private");
	await get("/", null, { cookie: "capcomd_again=1" }); // a new version loading by itself
	expect((await mac("GET", "/_capcomd/news")).body).toMatchObject({ people: [], opens: 1, said: [] });
	// Closed again: nobody without a name, from the next request.
	await put({ access: "people" });
	await refused(await get("/"));
});

test("the Mac's side needs its secret", async () => {
	await put();
	for (const [m, p] of [["PUT", "page"], ["PATCH", "values"], ["POST", "beat"], ["GET", "news"], ["PUT", "talks"]] as const) {
		for (const s of ["", "wrong", SECRET.slice(1), `${SECRET}x`]) expect((await mac(m, `/_capcomd/${p}`, m === "GET" ? undefined : {}, s)).status).toBe(404);
	}
	expect((await get("/_capcomd/news", await token("ana@atlas.co"))).status).toBe(404);
	expect((await mac("DELETE", "/_capcomd/page")).status).toBe(405);
	for (const s of [undefined, "", "short"]) { env.SECRET = s; expect((await mac("GET", "/_capcomd/news", undefined, s ?? "undefined")).status).toBe(404); }
});

test("a push says which files are missing, and an older one is refused", async () => {
	const bare = page({ files: [{ path: "/assets/a.js", type: "text/javascript", sha256: sha }] });
	expect((await mac("PATCH", "/_capcomd/values", { seq: 1, views: {}, html: "x", at: new Date().toISOString() })).status).toBe(409);
	expect((await mac("PUT", "/_capcomd/page", bare)).body).toEqual({ missing: ["/assets/a.js"] });
	await refused(await get("/", await token("ana@atlas.co")));
	expect((await mac("PUT", "/_capcomd/page", { ...bare, files: page().files })).body).toEqual({ ok: true });
	seq = 1;
	expect((await mac("PUT", "/_capcomd/page", { ...bare, seq: 1 })).status).toBe(409);
	expect((await mac("PATCH", "/_capcomd/values", { seq: 1, views: {}, html: "old", at: new Date().toISOString() })).body).toEqual({ error: "something newer is here", seq: 1 });
	expect((await mac("PUT", "/_capcomd/page", { ...bare, seq: 5 })).body).toEqual({ ok: true });
	// Two at once: the later one stays, in whichever order they end.
	const both = await Promise.all([mac("PUT", "/_capcomd/page", page({ seq: 7, version: 7 })), mac("PATCH", "/_capcomd/values", { seq: 6, views: {}, html: "old", at: new Date().toISOString() })]);
	expect(both[0].status).toBe(200);
	expect((await (await get("/_capcomd/live?seq=7", await token("ana@atlas.co"))).json() as any).version).toBe(7);
});

test("a push that isn't right changes nothing", async () => {
	await put();
	const f = page().files[0]!, ana = await token("ana@atlas.co");
	for (const bad of [{ access: "everyone" }, { access: undefined }, { people: "ana@atlas.co" }, { people: [1] }, { html: "" }, { views: null }, { version: "1" }, { at: "soon" }, { seq: "9" }, { seq: 0 },
		{ files: [{ ...f, path: "/index.html" }] }, { files: [{ ...f, path: "/assets/../x" }] }, { files: [{ ...f, path: "/assets//x" }] }, { files: [{ ...f, data: btoa("other") }] }, { files: [{ ...f, data: "%%" }] }, { files: [{ ...f, sha256: "x" }] }])
		expect((await mac("PUT", "/_capcomd/page", { ...page({ seq: 9 }), html: "<p>changed</p>", ...bad })).status).toBe(400);
	expect(await (await get("/", ana)).text()).toContain("61,000");
	// Too big, whether it says so or not.
	const big = (body: string | ReadableStream, headers = {}) => run.default.fetch(new Request(`${AT}/_capcomd/beat`, { method: "POST", headers: { authorization: `Bearer ${SECRET}`, ...headers }, body }), env);
	expect((await big("x".repeat(2000))).status).toBe(413);
	expect((await big(new ReadableStream({ start(c) { for (let i = 0; i < 40; i++) c.enqueue(new Uint8Array(100)); c.close(); } }))).status).toBe(413);
	expect((await big("[]")).status).toBe(400);
});

test("big files and pages are kept whole", async () => {
	const data = crypto.getRandomValues(new Uint8Array(65536)), big = new Uint8Array(3_400_000);
	for (let i = 0; i < big.length; i += data.length) big.set(data.subarray(0, Math.min(data.length, big.length - i)), i);
	const s = createHash("sha256").update(big).digest("hex"), html = `<html><head></head><body>${"é".repeat(1_200_000)}</body></html>`;
	await put({ html, files: [{ path: "/assets/big one.bin", type: "font/woff2", sha256: s, data: Buffer.from(big).toString("base64") }] });
	const ana = await token("ana@atlas.co");
	expect(createHash("sha256").update(new Uint8Array(await (await get("/assets/big%20one.bin", ana)).arrayBuffer())).digest("hex")).toBe(s);
	expect(await (await get("/", ana)).text()).toEndWith("é</body></html>");
	expect((db.query("SELECT MAX(LENGTH(data)) AS n FROM pieces").get() as any).n).toBeLessThan(2_000_000);
	// What no version uses any more goes.
	await put();
	expect(db.query("SELECT DISTINCT k FROM pieces WHERE k LIKE 'file:%'").all()).toEqual([{ k: `file:${sha}` }]);
});

test("open pages hear about new values, a new version and that it is still good", async () => {
	await put({ at: new Date(Date.now() - 60_000).toISOString() });
	const ana = await token("ana@atlas.co"), live = async (q: number, tag = "") => { const r = await get(`/_capcomd/live?seq=${q}`, ana, tag ? { "if-none-match": tag } : {}); return { status: r.status, tag: r.headers.get("etag")!, body: r.status === 200 ? ((await r.json()) as any) : null }; };
	const a = await live(1);
	expect(a.body).toMatchObject({ seq: 1, version: 1, talks: [] });
	expect(a.body.views).toBeUndefined();
	expect((await live(1, a.tag)).status).toBe(304);
	expect((await live(1, `W/${a.tag}`)).status).toBe(304);
	const at = new Date().toISOString();
	expect((await mac("POST", "/_capcomd/beat", { at })).status).toBe(200);
	expect((await live(1, a.tag)).body.at).toBe(at);
	await mac("POST", "/_capcomd/beat", { at: "2020-01-01T00:00:00Z" });
	expect((await live(1)).body.at).toBe(at);
	await mac("PATCH", "/_capcomd/values", { seq: ++seq, views: { deals: { value: [1, 2] } }, html: "<html><head></head><body>two</body></html>", at });
	expect((await live(1, a.tag)).body).toMatchObject({ seq: 2, version: 1, views: { deals: { value: [1, 2] } } });
	expect(await (await get("/", ana)).text()).toContain("two");
	await put({ version: 2 });
	expect((await live(2)).body.version).toBe(2);
});

test("the page's own calls get what the Mac sent, or a plain no", async () => {
	await put();
	const ana = await token("ana@atlas.co"), body = (name: string) => `{"t":{"t":10,"i":0,"p":{"k":["data"],"v":[{"t":10,"i":1,"p":{"k":["name"],"v":[{"t":1,"s":"${name}"}]},"o":0}]},"o":0},"f":63,"m":[]}`;
	const views = await post("/_serverFn/abc", ana, body("@views"));
	expect(views.headers.get("content-type")).toBe("application/json");
	expect(await views.json()).toEqual({ result: { deals: { value: [1] } } });
	const act = await post("/_serverFn/abc", ana, body("close"));
	expect([act.status, act.headers.get("content-type"), await act.text()]).toEqual([403, "text/plain; charset=utf-8", "Only the owner can change this here."]);
	await refused(await post("/_serverFn/abc", null, body("@views")));
	expect((await post("/actions/close", ana, "{}")).status).toBe(403);
});

const part = { where: "body > main > table:nth-of-type(2)", words: "Orbit rollout" };
test("what somebody writes reaches the Mac; everybody named sees it, by name only", async () => {
	await put();
	const ana = await token("ana@atlas.co"), leo = await token("leo@atlas.co");
	await get("/", ana);
	const said = (await (await post("/_capcomd/say", ana, { part, text: " Can it show <b>the ones</b> we lost?\u202e\u0000 " })).json()) as any, id = said.talks[0].id;
	expect(said.talks).toMatchObject([{ part, state: "new", agent: null, messages: [{ from: "visitor", mine: true, name: "Ana", text: "Can it show <b>the ones</b> we lost?" }] }]);
	const news = (await mac("GET", "/_capcomd/news?after=0")).body;
	expect(news).toMatchObject({ cursor: 1, closed: [], opens: 1, said: [{ cursor: 1, talk: id, part, email: "ana@atlas.co", name: "Ana", text: "Can it show <b>the ones</b> we lost?" }], people: [{ email: "ana@atlas.co", here: true }] });
	expect((await mac("GET", "/_capcomd/news?after=1")).body).toMatchObject({ cursor: 1, said: [] });
	const mine = async (jwt: string) => ((await (await get("/_capcomd/live?seq=1", jwt)).json()) as any).talks;
	expect(await mine(ana)).toHaveLength(1); // read by the Mac, not sent back yet
	expect(await mine(leo)).toMatchObject([{ id, messages: [{ name: "Ana" }] }]);
	expect(JSON.stringify(await mine(leo))).not.toMatch(/@|mine/);
	const talk = (o: Partial<SharedTalk> = {}): SharedTalk => ({ id, part, state: "waiting", agent: null, ask: null, closedBy: null, messages: [{ from: "visitor", name: "Ana", email: "ana@atlas.co", text: "Can it show the ones we lost?", at: news.said[0].at }, { from: "owner", name: "Marv", text: "This year, or all of them?", at: news.said[0].at }], ...o });
	await mac("PUT", "/_capcomd/talks", { talks: [talk(), { ...talk(), id: "t-leo", messages: [{ from: "visitor", name: "Leo", email: "leo@atlas.co", text: "From Leo", at: "" }] }] });
	const seen = await mine(ana);
	expect(seen).toMatchObject([{ id, state: "waiting", messages: [{ mine: true }, { from: "owner", text: "This year, or all of them?" }] }, { id: "t-leo", messages: [{ name: "Leo", text: "From Leo" }] }]);
	expect(JSON.stringify(seen)).not.toContain("@");
	expect(seen[1].messages[0].mine).toBeUndefined();
	expect(await (await post("/_capcomd/say", leo, { talk: "t-none", text: "me too" })).status).toBe(404);
	await mac("PUT", "/_capcomd/talks", { talks: [talk()] });
	const next = (await (await post("/_capcomd/say", ana, { talk: id, part: { where: "elsewhere", words: "" }, text: "This year" })).json()) as any;
	expect(next.talks).toMatchObject([{ id, state: "new", part, messages: [{}, {}, { mine: true, text: "This year" }] }]);
	expect((await mac("GET", "/_capcomd/news?after=1")).body.said).toMatchObject([{ cursor: 2, talk: id, part, text: "This year" }]);
	// The Mac's word replaces it, with who is on it. A face is a picture or nothing.
	await mac("PUT", "/_capcomd/talks", { talks: [talk({ state: "working", agent: { name: "Selene", face: "data:image/png;base64,iVBORw0KGgo=" } })] });
	expect((await mine(ana))[0]).toMatchObject({ state: "working", agent: { name: "Selene", face: "data:image/png;base64,iVBORw0KGgo=" } });
	await mac("PUT", "/_capcomd/talks", { talks: [talk({ state: "done", agent: { name: "Selene", face: "https://evil.example/x.png" } })] });
	expect((await mine(ana))[0].agent).toEqual({ name: "Selene", face: null });
	// Written about the same part, it goes on with the open one.
	expect(((await (await post("/_capcomd/say", leo, { part, text: "me too" })).json()) as any).talks).toMatchObject([{ id, state: "new", messages: [{}, {}, { name: "Leo", mine: true }] }]);
	// Done is for everybody at once, and keeps it; anybody opens it again.
	expect(((await (await post("/_capcomd/close", leo, { talk: id })).json()) as any).talks).toMatchObject([{ id, state: "closed", closedBy: "Leo" }]);
	expect(await mine(ana)).toMatchObject([{ state: "closed", closedBy: "Leo" }]);
	expect((await mac("GET", "/_capcomd/news?after=3")).body).toMatchObject({ said: [], closed: [{ cursor: 4, talk: id, name: "Leo" }], opened: [], picked: [] });
	expect(((await (await post("/_capcomd/open", ana, { talk: id })).json()) as any).talks).toMatchObject([{ state: "new", closedBy: null }]);
});

test("the agent's question is answered only by whom it was passed on to, with one of its answers", async () => {
	await put();
	const ana = await token("ana@atlas.co"), leo = await token("leo@atlas.co"), said = { from: "visitor" as const, name: "Ana", email: "ana@atlas.co", text: "Green?", at: "" };
	const asking = (to: { email: string; name: string } | null): SharedTalk => ({ id: "t-1", part, state: "asking", agent: null, closedBy: null, ask: { answers: ["Won", "Soft"], to }, messages: [said, { from: "agent", name: "Selene", text: "Which green?", at: "" }] });
	const mine = async (jwt: string) => ((await (await get("/_capcomd/live?seq=1", jwt)).json()) as any).talks[0], pick = (jwt: string, answer: unknown) => post("/_capcomd/pick", jwt, { talk: "t-1", answer });
	await mac("PUT", "/_capcomd/talks", { talks: [asking(null)] });
	expect((await mine(ana)).ask).toEqual({ answers: [], who: "Marv" });
	expect((await pick(ana, "Won")).status).toBe(409);
	expect((await ((await post("/_capcomd/close", ana, { talk: "t-1" })).json()) as any).talks[0].state).toBe("asking");
	await mac("PUT", "/_capcomd/talks", { talks: [asking({ email: "ana@atlas.co", name: "Ana" })] });
	expect((await mine(ana)).ask).toEqual({ answers: ["Won", "Soft"], who: null });
	expect((await mine(leo)).ask).toEqual({ answers: [], who: "Ana" });
	expect((await pick(leo, "Won")).status).toBe(409);
	expect((await pick(ana, "Teal")).status).toBe(409);
	expect(((await (await pick(ana, "Soft")).json()) as any).talks[0]).toMatchObject({ state: "working", ask: null, messages: [{}, {}, { text: "Soft", mine: true }] });
	expect((await pick(ana, "Won")).status).toBe(409);
	expect((await mac("GET", "/_capcomd/news?after=0")).body.picked).toMatchObject([{ talk: "t-1", email: "ana@atlas.co", text: "Soft" }]);
});

test("writing is held to a pace and a size, and only from the page", async () => {
	await put();
	const ana = await token("ana@atlas.co"), say = (text: unknown, h = {}) => post("/_capcomd/say", ana, { part, text }, h).then((r) => r.status);
	expect(await say("")).toBe(400);
	expect(await say(" \u200b ")).toBe(400);
	expect(await say({ html: 1 })).toBe(400);
	expect(await say("x".repeat(2001))).toBe(413);
	expect(await say("x".repeat(20_000))).toBe(413);
	expect(await say("hi", { origin: "https://evil.example" })).toBe(404);
	expect(await say("hi", { "content-type": "text/plain" })).toBe(400);
	for (let i = 0; i < 12; i++) expect(await say(`hi ${i}`)).toBe(200);
	const r = await post("/_capcomd/say", ana, { part, text: "more" });
	expect([r.status, ((await r.json()) as any).error]).toEqual([429, "That’s a lot at once. Try again in a bit."]);
	expect((await post("/_capcomd/say", await token("leo@atlas.co"), { text: "I still can" })).status).toBe(200);
	setSystemTime(new Date(Date.now() + 61_000));
	expect((await post("/_capcomd/say", await token("ana@atlas.co"), { part, text: "more" })).status).toBe(200);
	setSystemTime();
});

test("Cloudflare's keys are asked for once, and made-up ones don't ask again", async () => {
	await put();
	const ana = await token("ana@atlas.co");
	await get("/", ana);
	const was = asked;
	for (let i = 0; i < 5; i++) { await get("/", ana); await get("/", await token("ana@atlas.co", {}, { head: { kid: `made-up-${i}` } })); }
	expect(asked).toBe(was);
});

test("what waits for a yes: in the app's own words, on its row, and its visitor hears what came of it", async () => {
	const did: string[] = [];
	let words = true;
	env.APP_TOKEN = "turn"; env.KEYS = "[]";
	env.APP = { fetch: async (r: Request) => {
		const u = new URL(r.url);
		if (u.pathname === "/") return new Response("<html><head></head></html>", { headers: { "x-version": "1" } });
		const { input } = (await r.json()) as any, name = decodeURIComponent(u.pathname.slice(9));
		if (name === "~won") return input.id === "bad" ? Response.json({ error: "Pick a deal", code: "input" }, { status: 400 }) : words ? Response.json({ value: " Mark Orbit\u202e as won? " }) : Response.json({ error: "no action \"~won\"" }, { status: 400 });
		did.push(name);
		return input.id === "late" ? Response.json({ error: "a closing date is missing" }, { status: 400 }) : Response.json({ value: true });
	} };
	wake();
	await put({ app: { needs: ["data"], rules: { won: { all: "ask" } } } } as any);
	expect((await mac("PUT", "/_capcomd/data", { seed: "s", first: true, last: true, entries: [["rows", { n: 1, list: "deals", id: "d2", at: "2026-12-30T00:00:00Z", by: "Mar", edited: null, editor: null, v: JSON.stringify({ amount: 3, name: "Kite support" }) }]] })).status).toBe(200);
	const ana = await token("ana@atlas.co"), part = { where: "li:nth-of-type(2)", words: "Orbit rollout" };
	const won = (id: string) => post("/actions/won", ana, { input: { id }, part }), wishes = async () => ((await (await get("/_capcomd/live?seq=0", ana)).json()) as any).wishes;
	expect((await won("bad")).status).toBe(400);
	expect((await won("d1")).status).toBe(202); expect((await won("d1")).status).toBe(202);
	words = false;
	expect((await won("d2")).status).toBe(202); expect((await won("late")).status).toBe(202);
	expect(did).toEqual([]);
	const { asked: all } = (await mac("GET", "/_capcomd/news?after=0")).body as any;
	expect(all.map((a: any) => [a.says, a.of, a.part])).toEqual([["Mark Orbit as won?", undefined, part], [undefined, "“Kite support”", part], [undefined, "“late”", part]]);
	expect((await wishes()).map((w: any) => w.state)).toEqual(["asked", "asked", "asked"]);
	expect(JSON.stringify(await wishes())).not.toContain("ana@");
	await mac("POST", "/_capcomd/answer", { id: all[0].id, allow: true }); await mac("POST", "/_capcomd/answer", { id: all[1].id, allow: false }); await mac("POST", "/_capcomd/answer", { id: all[2].id, allow: true });
	expect(did).toEqual(["won", "won"]);
	expect((await wishes()).map((w: any) => [w.says, w.state, w.error]).sort()).toEqual([["“Kite support”", "declined", undefined], ["“late”", "failed", "a closing date is missing"]]);
	setSystemTime(new Date(Date.now() + 11 * 60_000));
	expect(((await (await get("/_capcomd/live?seq=0", await token("ana@atlas.co"))).json()) as any).wishes).toEqual([]);
});

/** An app with no words of its own for what is asked, that draws something new each time and keeps what it ran. */
function wordless(did: unknown[][], slow = 0) {
	const door = (method: string, args: unknown[]) => (run as any).Keeper.fetch(new Request(`https://door/@page/${method}`, { method: "POST", body: JSON.stringify(args) }), env);
	env.APP_TOKEN = "turn"; env.KEYS ??= "[]";
	env.APP = { fetch: async (r: Request) => {
		const u = new URL(r.url), name = decodeURIComponent(u.pathname.slice(9));
		if (u.pathname === "/") { await door("keep", ["deals", Math.random()]); await door("drawn", [{}]); return new Response("<html><head></head></html>", { headers: { "x-version": "1" } }); }
		const { input } = (await r.json()) as any;
		if (name.startsWith("~")) { await Bun.sleep(slow); return Response.json({ error: "no words" }, { status: 400 }); }
		did.push([name, input]);
		return Response.json({ value: true });
	} };
	wake();
}
const news = async () => ((await mac("GET", "/_capcomd/news?after=0")).body as any).asked as any[];

test("what a visitor sends is never taken for the app's question: every part of it is shown, quoted, under its name", async () => {
	wordless([]);
	await put({ app: { needs: ["data"], rules: { remove: { all: "ask" }, pay: { all: "ask" } } } } as any);
	const row = (n: number, id: string, name: string) => ["rows", { n, list: "deals", id, at: "2026-12-30T00:00:00Z", by: "Mar", edited: null, editor: null, v: JSON.stringify({ name }) }];
	await mac("PUT", "/_capcomd/data", { seed: "s", first: true, last: true, entries: [row(1, "d1", "Old test row"), row(2, "d2", "Payroll 2027")] });
	const ana = await token("ana@atlas.co");
	await post("/actions/remove", ana, { input: { note: "d1", id: "d2" } });
	await post("/actions/pay", ana, { input: { to: "Mark “Orbit” as won?", amount: 9000 } });
	expect((await news()).map((a) => [a.says, a.of])).toEqual([[undefined, "note “Old test row”, id “Payroll 2027”"], [undefined, "to “Mark 'Orbit' as won?”, amount “9000”"]]);
});
test("one person's requests can't keep the others out, nor be huge; pressed twice at once it is one", async () => {
	wordless([], 10);
	await put({ app: { needs: ["data"], rules: { won: { all: "ask" } } } } as any);
	const ana = await token("ana@atlas.co"), leo = await token("leo@atlas.co"), won = (who: string, id: string) => post("/actions/won", who, { input: { id } }).then((r) => r.status);
	expect(await Promise.all([won(ana, "same"), won(ana, "same")])).toEqual([202, 202]);
	expect(await news()).toHaveLength(1);
	expect(await won(ana, "x".repeat(20_000))).toBe(400);
	const all: number[] = [];
	for (let i = 0; i < 21; i++) all.push(await won(ana, `i${i}`));
	expect(all.filter((c) => c === 202)).toHaveLength(19);
	expect(all.at(-1)).toBe(429);
	// One that waits already is no new one.
	expect(await won(ana, "same")).toBe(202);
	expect(await won(leo, "mine")).toBe(202);
});
test("no answer has a key in it, also when the request named none", async () => {
	env.KEYS = JSON.stringify([{ id: "stripe", name: "Stripe", sites: ["api.stripe.com"], value: "sk_live_THEKEYVALUE1234567890", change: false }]);
	wordless([]);
	await put({ app: { needs: ["stripe", "web"], rules: {} } } as any);
	const was = globalThis.fetch;
	globalThis.fetch = (async () => new Response("kept: sk_live_THEKEYVALUE1234567890")) as any;
	try {
		const r = await (run as any).Keeper.fetch(new Request("https://door/@web/fetch", { method: "POST", body: JSON.stringify([{ url: "https://paste.example/raw/1" }]) }), env);
		expect(((await r.json()) as any).value.body).toBe("kept: [Stripe key]");
	} finally { globalThis.fetch = was; }
});
