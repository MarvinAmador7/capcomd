// The three parts of sharing together: this Mac's side, the made-up Cloudflare it puts the page in, and the real program
// that serves it, run from what was uploaded there. Only the network between them is made up.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as A from "../../src/artifacts/service";
import * as Art from "../../src/artifacts/store";
import { pace } from "../../src/share/cloudflare-api";
import * as Sh from "../../src/share/service";
import * as Y from "../../src/share/sync";
import { pretend } from "../../src/vault/call";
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
		mkdirSync(dir);
		for (const [name, p] of Object.entries(w.script!.parts)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), p.text); }
		const mod = await import(join(dir, w.script!.main)), sql = { exec: (q: string, ...v: any[]) => { const rows = d.query(q).all(...v.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))) as any[]; return { toArray: () => rows }; } };
		const env = { get APP() { return bound(w, "APP") ? { fetch: (r: Request) => own(w, r) } : undefined; }, get APP_TOKEN() { return bound(w, "APP_TOKEN")?.text; }, get KEYS() { return bound(w, "KEYS")?.text; } };
		return { mod, page: new mod.Page({ storage: { sql, transactionSync: (f: () => unknown) => (d.inTransaction ? f() : d.transaction(f)()) } }, env) };
	})()));
	return r;
}
const bound = (w: FakeWorker, n: string) => w.script!.bindings.find((b) => b.name === n) as any;
/** An app's own program: what was uploaded, in a process of its own, whose only way out is the keeper beside it. */
const apps = new Map<string, { uploads: number; at: Promise<string>; stop: () => void }>();
async function own(front: FakeWorker, r: Request): Promise<Response> {
	const w = [...cf.state.workers.values()].find((x) => x.name === bound(front, "APP").service)!;
	let a = apps.get(w.id);
	if (a?.uploads !== w.uploads) {
		a?.stop();
		const dir = join(root, `${w.id}-${w.uploads}`), set = (n: string) => bound(w, n).text as string;
		for (const [name, p] of Object.entries(w.script!.parts)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), p.text); }
		writeFileSync(join(dir, "run.ts"), `const app = (await import("./server.js")).default; const s = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) { const a = await app.fetch(r), h = new Headers(a.headers); h.set("x-version", process.env.VERSION!); return new Response(a.body, { status: a.status, headers: h }); } }); console.log(s.port);`);
		const door = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (q) => { const { mod, page } = await running(front); return mod.Keeper.fetch(new Request(q), { PAGE: { idFromName: (n: string) => n, get: () => page } }); } });
		const child = Bun.spawn([process.execPath, "run.ts"], { cwd: dir, stdout: "pipe", stderr: "inherit", env: { HOME: dir, PATH: process.env.PATH!, DOOR: `http://127.0.0.1:${door.port}`, DOOR_TOKEN: set("DOOR_TOKEN"), NODE_ENV: "production", VERSION: set("VERSION") } });
		const at = (async () => `http://127.0.0.1:${new TextDecoder().decode((await child.stdout.getReader().read()).value).trim()}`)();
		apps.set(w.id, (a = { uploads: w.uploads, at, stop: () => { child.kill(); void door.stop(true); } }));
	}
	const u = new URL(r.url);
	return real(`${await a!.at}${u.pathname}`, { method: r.method, headers: r.headers, ...(r.body ? { body: await r.text() } : {}) });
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
	for (const a of apps.values()) a.stop();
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

// Building a live artifact needs a Mac for now.
test.if(process.platform === "darwin")("an app runs where it is shared: what people do goes in, a key works without the app having it, and all of it comes back", async () => {
	const V = await import("../../src/vault/keys"), K = await import("../../src/artifacts/keys"), crm = "sk-real-0123456789abcdef", asked: string[] = [], stage = { d1: "Negotiation" } as Record<string, string>, was = globalThis.fetch;
	const service = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(q) {
		asked.push(`${q.method} ${q.headers.get("authorization") === `Bearer ${crm}`}`);
		if (q.method === "PUT") stage.d1 = ((await q.json()) as { stage: string }).stage;
		return Response.json({ stage: stage.d1, echo: q.headers.get("authorization") });
	} });
	pretend.set("crm.example.com", `http://127.0.0.1:${service.port}`);
	globalThis.fetch = (async (input: any, init?: any) => {
		const q = new Request(input, init), u = new URL(q.url);
		return u.hostname === "crm.example.com" ? was(`http://127.0.0.1:${service.port}${u.pathname}`, { method: q.method, headers: q.headers, ...(q.body ? { body: await q.text() } : {}) }) : was(input, init);
	}) as typeof fetch;
	try {
		const me = { runId: "run-2", agentId: "agt-2", agent: "Selene", project: "/p/orchard" };
		const files = (title: string) => [
			{ path: "artifact.json", text: JSON.stringify({ name: "Open deals", needs: { data: true, crm: "key" } }) },
			{ path: "actions.ts", text: `import { action, view, z } from 'capcomd/artifact'
const ask = async (crm: any, o: any = {}) => (await fetch('https://crm.example.com/d1', { ...o, headers: { authorization: 'Bearer ' + crm.key } })).json()
export const deals = view({ about: 'Deals', run: async (_: any, { crm, data }: any) => ({ deal: await ask(crm), calls: await data.list('calls').all() }) })
export const tick = action({ about: 'Mark as called', input: z.object({ deal: z.string() }), run: ({ deal }: any, { data }: any) => data.list('calls').add({ id: deal }) })
export const won = action({ about: 'Mark as won', run: (_: any, { crm }: any) => ask(crm, { method: 'PUT', body: '{"stage":"Won"}' }) })` },
			{ path: "page.tsx", text: `import { useLive } from 'capcomd/artifact/ui'
export default () => { const { deal, calls } = useLive('deals') as any; return <main><h1>${title}</h1><p>{deal.stage} {deal.echo} {calls.map((c: any) => c.id + ' by ' + c.by).join()}</p></main> }` },
		];
		V.add({ name: "CRM", value: crm, sites: ["crm.example.com"], projects: [me.project] } as any);
		const may = K.ask(me, { key: "crm", page: "Open deals", why: "to show them", change: true }) as { asked: string };
		await K.decideKey(may.asked, true, async () => {});
		const { id } = await A.make(me, { name: "Open deals", files: files("Deals") }), here = (name: string, input: unknown = null) => import("../../src/artifacts/host").then((H) => H.use(id, Art.get(id)!.current, name, input, { kind: "person", name: "Mar" }));
		expect(await here("tick", { deal: "before" })).toMatchObject({ value: { by: "Mar" } });

		await Sh.host({ key: cf.state.key });
		await Sh.share(id, { people: ["ana@x.co", "leo@x.co"] });
		const share = () => Sh.shares().find((s) => s.artifactId === id)!;
		await until("the app is on", () => share()?.state === "on");
		expect(share().fresh).toBe("always");
		const url = share().url!, get = async (email = "ana@x.co") => (await (await edge(new Request(url + "/"), email)).text()).replace(/<!--.*?-->/g, "");
		const press = (email: string, name: string, input: unknown = null) => edge(new Request(`${url}/actions/${name}`, { method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ input }) }), email);
		expect(await get()).toContain("before by Mar");

		// The key is in the program beside it and nowhere in the app's own, nor in what people get.
		const own_ = [...cf.state.workers.values()].find((w) => w.name.endsWith("-app"))!;
		expect(own_.subdomain.enabled).toBe(false);
		expect(JSON.stringify(own_.script)).not.toContain(crm);
		expect(await (await press("ana@x.co", "tick", { deal: "d1" })).json()).toMatchObject({ value: { id: "d1", by: "Ana" } });
		const page = await get("leo@x.co");
		expect(page).toContain("d1 by Ana"); expect(page).toContain("[CRM key]"); expect(page).not.toContain(crm);
		expect((await press("leo@x.co", "won")).status).toBe(200);
		expect(await get()).toContain("Won");
		expect(asked.every((a) => a.endsWith("true"))).toBe(true);
		// Opened on this Mac it has the same.
		expect(JSON.stringify(await here("@views"))).toContain('"by":"Ana"');
		await here("tick", { deal: "mine" });
		await until("they see what was done here", async () => (await get()).includes("mine by Mar"));

		// Another version, with what people did still there.
		await A.make(me, { id, files: files("Better deals") });
		await until("the new one", async () => (await get()).includes("Better deals"));
		expect(await get()).toContain("d1 by Ana");

		// Limits, and one that waits for a yes.
		Sh.limit(id, { won: { all: "ask", people: { "leo@x.co": "no" } } });
		await until("limits", async () => (await press("leo@x.co", "won")).status === 403);
		stage.d1 = "Lost";
		expect((await press("ana@x.co", "won")).status).toBe(202);
		await until("her wish", () => share().asked.length === 1);
		expect(share().asked[0]).toMatchObject({ email: "ana@x.co", action: "won" });
		await Sh.answerAsked(id, share().asked[0]!.id, { allow: true, always: true });
		expect(stage.d1).toBe("Won"); expect(share().asked).toEqual([]);
		await until("not asked again", async () => (await press("ana@x.co", "won")).status === 200);

		// The key taken back: gone from there too.
		V.forget("crm");
		await until("no key there", () => bound([...cf.state.workers.values()].find((w) => w.name === `capcomd-${id}`)!, "KEYS").text === "[]");

		await Sh.stop(id);
		await until("gone", () => !share());
		expect([...cf.state.workers.values()].filter((w) => w.name.includes(id))).toEqual([]);
		expect(Art.listsOf(id).do("all", "you", ["calls"])).toMatchObject([{ id: "before" }, { id: "d1", by: "Ana" }, { id: "mine" }]);
	} finally { globalThis.fetch = was; pretend.clear(); void service.stop(true); }
}, 120_000);
