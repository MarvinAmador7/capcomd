// The three parts of sharing together: this Mac's side, the made-up Cloudflare it puts the page in, and the real program
// that serves it, run from what was uploaded there. Only the network between them is made up.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as A from "../../src/artifacts/service";
import * as Art from "../../src/artifacts/store";
import { pace } from "../../src/share/cloudflare-api";
import * as Sh from "../../src/share/service";
import * as Y from "../../src/share/sync";
import { startFakeCloudflare, type FakeWorker } from "./fake-cloudflare";

const root = mkdtempSync(join(tmpdir(), "capcomd-share-joined-")), real = globalThis.fetch, usual = { ...Y.with_ }, wait = pace.wait;
const before = { home: process.env.CAPCOMD_HOME, cf: process.env.CAPCOMD_TEST_CLOUDFLARE }, cf = startFakeCloudflare(), dbs: Database[] = [];
const rsa = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, b64 = (v: string | ArrayBuffer) => Buffer.from(v as string).toString("base64url");
let key: CryptoKeyPair, down = false;
const up = new Map<string, Promise<{ mod: any; page: any }>>();
/** The program as it was uploaded, with storage of its own that outlives a new upload. */
function running(w: FakeWorker) {
	let r = up.get(w.id);
	if (!r) up.set(w.id, (r = (async () => {
		const dir = join(root, w.id), d = new Database(":memory:"); dbs.push(d);
		(await import("node:fs")).mkdirSync(dir);
		for (const [name, p] of Object.entries(w.script!.parts)) writeFileSync(join(dir, name), p.text);
		const mod = await import(join(dir, w.script!.main)), sql = { exec: (q: string, ...v: any[]) => { const rows = d.query(q).all(...v.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))) as any[]; return { toArray: () => rows }; } };
		return { mod, page: new mod.Page({ storage: { sql, transactionSync: (f: () => unknown) => d.transaction(f)() } }) };
	})()));
	return r;
}
/** A request to a page's address: Cloudflare's sign-in first, then the program. */
async function edge(req: Request, email?: string): Promise<Response> {
	const name = new URL(req.url).hostname.split(".")[0]!, id = req.headers.get("cf-access-client-id"), secret = req.headers.get("cf-access-client-secret");
	const meets = cf.state.visit(name, { email, pass: id && secret ? { id, secret } : null });
	if (meets === "nothing") return new Response("nothing here", { status: 404 });
	if (meets === "sign-in") return new Response(null, { status: 302, headers: { location: `https://${cf.state.team}/` } });
	const w = [...cf.state.workers.values()].find((x) => x.name === name)!, { mod, page } = await running(w), set = (n: string) => w.script!.bindings.find((b) => b.name === n)?.text;
	const headers = new Headers(req.headers);
	if (email && set("AUD")) { const now = Math.floor(Date.now() / 1000), t = `${b64('{"alg":"RS256","kid":"k1"}')}.${b64(JSON.stringify({ iss: `https://${cf.state.team}`, aud: [set("AUD")], exp: now + 600, email }))}`; headers.set("cf-access-jwt-assertion", `${t}.${b64(await crypto.subtle.sign(rsa.name, key.privateKey, new TextEncoder().encode(t)))}`); }
	return mod.default.fetch(new Request(req, { headers }), { SECRET: set("SECRET"), TEAM: set("TEAM"), AUD: set("AUD"), PAGE: { idFromName: (n: string) => n, get: () => page } });
}
beforeAll(async () => {
	process.env.CAPCOMD_HOME = join(root, "home"); process.env.CAPCOMD_TEST_CLOUDFLARE = cf.url; pace.wait = 1;
	key = (await crypto.subtle.generateKey(rsa, true, ["sign", "verify"])) as CryptoKeyPair;
	const jwk = await crypto.subtle.exportKey("jwk", key.publicKey);
	globalThis.fetch = (async (input: any, init?: any) => {
		const req = new Request(input, init), u = new URL(req.url);
		if (u.hostname === cf.state.team) return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
		if (u.hostname.endsWith(".workers.dev")) { if (down) throw new TypeError("offline"); return edge(req); }
		return real(input, init);
	}) as typeof fetch;
	Object.assign(Y.with_, { who: async () => ({ name: "Selene", face: null }), note: async () => {}, owner: () => "Mar", times: { ...usual.times, news: 25, quiet: 50, values: 100, retry: 25, most: 60 } });
	Sh.begin();
});
afterAll(async () => {
	await Y.pause();
	Object.assign(Y.with_, usual); globalThis.fetch = real; pace.wait = wait;
	for (const a of Art.list()) await A.drop(a.id);
	await Y.pause();
	cf.stop(); for (const d of dbs) d.close();
	for (const [k, v] of [["CAPCOMD_HOME", before.home], ["CAPCOMD_TEST_CLOUDFLARE", before.cf]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
	rmSync(root, { recursive: true, force: true });
});
async function until(what: string, ok: () => unknown) { for (let i = 0; i < 500; i++) { if (await ok()) return; await Bun.sleep(10); } throw new Error(`never: ${what} ${JSON.stringify(Sh.shares())}`); }

test("a page is shared, read, written on, answered, changed, taken from one and then from all", async () => {
	const me = { runId: "run-1", agentId: "agt-1", agent: "Selene", project: "/p/orchard" }, files = (t: string) => [{ path: "page.html", text: `<!doctype html><html><head><title>Figs</title></head><body><h1>${t}</h1><script src="app.js"></script></body></html>` }, { path: "app.js", text: "1" }];
	const { id } = await A.make(me, { name: "Figs", files: files("Ripe") });
	await expect(Sh.share(id, { people: ["ana@x.co"] })).rejects.toMatchObject({ code: "host_needed" });
	expect((await Sh.host({ key: cf.state.key })).state).toBe("on");
	await Sh.share(id, { people: ["ana@x.co", "leo@x.co"] });
	const share = () => Sh.shares()[0]!;
	await until("on", () => share().state === "on");
	const url = share().url!, get = (path: string, email?: string) => edge(new Request(url + path), email), post = (path: string, email: string, body: unknown) => edge(new Request(url + path, { method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(body) }), email);
	expect(await (await get("/", "ana@x.co")).text()).toContain("<h1>Ripe</h1>");
	expect(await (await get("/assets/app.js", "ana@x.co")).text()).toBe("1");
	expect((await get("/", "eve@x.co")).status).toBe(302);
	expect((await get("/")).status).toBe(302);
	await until("she's seen here", () => share().people[0]!.here && share().opens === 1);

	const said = (await (await post("/_capcomd/say", "ana@x.co", { text: "Riper?", part: { where: "h1", words: "Ripe" } })).json()) as { talks: Array<{ id: string }> }, talk = said.talks[0]!.id;
	await until("her words", () => Sh.talks()[0]?.messages[0]?.text === "Riper?");
	expect(Sh.talks()[0]).toMatchObject({ id: talk, state: "new", part: { where: "h1", words: "Ripe" } });
	await Sh.talk(id, talk, { reply: "By how much?", seen: 99 });
	const live = async (email: string) => (await get("/_capcomd/live", email)).json() as Promise<any>;
	await until("the reply", async () => (await live("ana@x.co")).talks[0]?.messages.at(-1).text === "By how much?");
	expect((await live("leo@x.co")).talks).toMatchObject([{ id: talk, messages: [{ name: "Ana" }, { text: "By how much?" }] }]);

	await A.make(me, { id, files: files("Riper") });
	await until("the new version", async () => (await live("leo@x.co")).version === 2);
	expect(await (await get("/", "leo@x.co")).text()).toContain("<h1>Riper</h1>");

	// Taken off: his sign-in over there still lasts, and the page refuses him all the same.
	await Sh.share(id, { people: ["ana@x.co"] });
	await until("on again", () => share().state === "on");
	expect(cf.state.visit(`capcomd-${id}`, { email: "leo@x.co" })).toBe("sign-in");
	const { page } = await running([...cf.state.workers.values()][0]!);
	expect((await page.fetch(new Request(`${url}/`, { headers: { "x-from-person": encodeURIComponent("leo@x.co") } }))).status).toBe(403);
	expect((await get("/", "ana@x.co")).status).toBe(200);

	await Sh.share(id, { access: "anyone" });
	await until("open", () => share().state === "on");
	expect(await (await get("/")).text()).toContain("<h1>Riper</h1>");
	expect(cf.state.apps.size + cf.state.passes.size).toBe(0);
	await Sh.share(id, { access: "people" });
	await until("closed again", () => share().state === "on");
	expect((await get("/")).status).toBe(302);

	down = true;
	await A.make(me, { id, files: files("Ripest") });
	await until("it says so", () => share().problem?.code === "away");
	down = false;
	await until("version 3", async () => (await live("ana@x.co")).version === 3);

	await Sh.stop(id);
	await until("gone", () => !Sh.shares().length);
	expect((await get("/", "ana@x.co")).status).toBe(404);
	expect(cf.state.workers.size + cf.state.apps.size + cf.state.passes.size).toBe(0);
	expect((await Sh.unhost()).state).toBe("off");
}, 30_000);
