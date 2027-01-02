// Pages in the person's own Cloudflare, against one that remembers: closed until it should be open, and nothing left behind.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudflare as cf } from "../../src/share/cloudflare";
import { pace } from "../../src/share/cloudflare-api";
import { HostError, type Access, type Placed } from "../../src/share/types";
import { program } from "../../src/share/worker/index";
import { read as vault } from "../../src/vault/store";
import { PERMISSIONS, startFakeCloudflare, type Failure, type Options } from "./fake-cloudflare";

const root = mkdtempSync(join(tmpdir(), "capcomd-cloudflare-")), usual = pace.wait, ID = "art-0a1b2c3d4e5f", NAME = `capcomd-${ID}`;
let n = 0, env: Record<string, string> = {}, fake: ReturnType<typeof startFakeCloudflare>;
beforeEach(() => { pace.wait = 1; });
afterEach(() => { fake?.stop(); });
afterAll(() => { pace.wait = usual; rmSync(root, { recursive: true, force: true }); });

async function begin(o: Options = {}, connected = true) {
	fake?.stop();
	fake = startFakeCloudflare(o);
	env = { CAPCOMD_HOME: join(root, String(n++)), CAPCOMD_TEST_CLOUDFLARE: fake.url };
	if (connected) { await cf.connect(fake.state.key, env); fake.state.calls.length = 0; }
	return fake.state;
}
/** Things of the person's own, some with names close to ours. */
function theirs(st = fake.state) {
	const own = ["shop", "capcomd-art-0a1b2c3d4e5", `${NAME}-2`, "capcomd-art-ffffffffffff"];
	for (const name of own) {
		const id = `w-${name}`, pass = `p-${name}`;
		st.workers.set(id, { id, name, subdomain: { enabled: true, previews_enabled: true }, tag: null, uploads: 1, script: null });
		st.passes.set(pass, { id: pass, name, client_id: `${name}.access`, secret: "x" });
		st.apps.set(`a-${name}`, { id: `a-${name}`, name, aud: name, domain: `${name}.example.com`, destinations: [], policies: [] });
	}
	const all = () => JSON.stringify([[...st.workers.values()], [...st.passes.values()], [...st.apps.values()]].map((k) => k.filter((x) => own.includes(x.name))));
	const was = all();
	return { same: () => expect(all()).toBe(was) };
}
const ours = () => [...fake.state.workers.values(), ...fake.state.apps.values(), ...fake.state.passes.values()].filter((x) => x.name === NAME);
let last: Placed | null = null;
const place = (access: Access, people: string[], had: Placed | null = null) => { last = had; return cf.place({ artifactId: ID, name: "Costs", access, people, had, wrote: (p) => { last = JSON.parse(JSON.stringify(p)); } }, env); };
const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { expect(e).toBeInstanceOf(HostError); expect(String((e as Error).stack) + JSON.stringify(e)).not.toContain(fake.state.key); return e as HostError; } throw new Error("it went through"); };
const setting = (name: string) => [...fake.state.workers.values()].find((w) => w.name === NAME)!.script!.bindings.find((b) => b.name === name);

test("the link to make a key asks for what is needed, and nothing goes anywhere until there is one", async () => {
	await begin({}, false);
	const s = await cf.status(env), u = new URL(s.keyUrl);
	expect(s).toMatchObject({ state: "off", account: null, problem: null, signinUrl: null });
	expect(u.searchParams.get("to")).toBe("/:account/api-tokens");
	expect(JSON.parse(u.searchParams.get("permissionGroupKeys")!).map((p: { key: string; type: string }) => `${p.key}:${p.type}`)).toEqual(["workers_scripts:edit", "access:edit", "access_service_token:edit", "access_acct:edit", "account_settings:read"]);
	expect((await refused(place("people", ["ana@example.com"]))).code).toBe("key");
	expect(fake.state.calls).toEqual([]);
});

test("a key is checked, then kept sealed, out of sight of agents and answers", async () => {
	const st = await begin({ pin: false }, false), key = st.key;
	const s = await cf.connect(`  ${key}\n`, env);
	expect(s).toMatchObject({ state: "on", account: "Atlas", problem: null });
	expect(st.idps.filter((i) => i.type === "onetimepin")).toHaveLength(1);
	expect(JSON.stringify(s)).not.toContain(key);
	expect(vault(env).keys).toEqual([]);
	for (const f of readdirSync(env.CAPCOMD_HOME!)) expect(readFileSync(join(env.CAPCOMD_HOME!, f), "utf8")).not.toContain(key);
	expect(statSync(join(env.CAPCOMD_HOME!, "share-host.json")).mode & 0o777).toBe(0o600);
	expect(ours()).toEqual([]);
	await cf.disconnect(env);
	expect(existsSync(join(env.CAPCOMD_HOME!, "share-host.json"))).toBe(false);
	expect((await cf.status(env)).state).toBe("off");
});

test("while pages are shared, only a key of the same account will do", async () => {
	await begin();
	// Another account's key would leave the pages in the first one with nobody to look after them.
	const mine = fake.state.accounts;
	fake.state.accounts = [{ id: "f".repeat(32), name: "Other" }];
	expect((await refused(cf.connect(fake.state.key, env, () => true))).message).toContain("your shared pages are in Atlas");
	expect((await cf.status(env)).account).toBe("Atlas");
	fake.state.accounts = mine;
	await cf.connect(fake.state.key, env, () => true);
});

test("a key that can't do the job is refused with what to do, and isn't kept", async () => {
	await begin({}, false);
	expect((await refused(cf.connect(`${fake.state.key}x`, env))).message).toContain("doesn't accept this key");
	expect((await refused(cf.connect("a key\nwith lines, not a key", env))).code).toBe("key");
	for (const [without, words] of [["workers", "Workers Scripts: Edit"], ["access", "Apps and Policies: Edit"], ["service_tokens", "Service Tokens: Edit"], ["access_org", "Identity Providers"], ["account", "reaches no Cloudflare account"]] as const) {
		await begin({ permissions: PERMISSIONS.filter((p) => p !== without) }, false);
		const e = await refused(cf.connect(fake.state.key, env));
		expect(e.code).toBe("key");
		expect(e.message).toContain(words);
		expect((await cf.status(env)).state).toBe("off");
	}
	await begin({ accounts: [{ id: "a".repeat(32), name: "One" }, { id: "b".repeat(32), name: "Two" }] }, false);
	expect((await refused(cf.connect(fake.state.key, env))).message).toContain("reaches 2 Cloudflare accounts");
});

test("a muddled answer to a permission check doesn't stand in the way; elsewhere it is called what it is, and logged without the key", async () => {
	const said: string[] = [], error = console.error;
	console.error = (...a: unknown[]) => void said.push(a.join(" "));
	try {
		const st = await begin({ fail: (c) => (c.method === "DELETE" ? { status: 500, code: 11500, message: "internal error" } : undefined) }, false);
		expect((await cf.connect(st.key, env)).state).toBe("on");
		expect(said.join("\n")).toContain("DELETE access/apps/… → 500 [11500] internal error");
		st.fail = (c) => (c.path.includes("organizations") ? { status: 502 } : undefined);
		expect((await refused(cf.connect(st.key, env))).message).toContain("Cloudflare answered, but not in a way capcomd understands (502)");
		expect(said.join("\n")).not.toContain(st.key);
	} finally { console.error = error; }
});

test("sign-in that is off is said, and found once it is on; a page for anyone doesn't wait for it", async () => {
	const st = await begin({ access: false, pin: false });
	expect(await cf.status(env)).toMatchObject({ state: "needs-signin", signinUrl: "https://one.dash.cloudflare.com/" });
	expect((await refused(place("people", ["ana@example.com"]))).code).toBe("signin");
	expect(ours()).toEqual([]);
	const p = await place("anyone", []);
	expect(st.visit(NAME)).toBe("page");
	await cf.remove(p, env);
	expect(ours()).toEqual([]);
	st.access = true;
	expect(await cf.check(env)).toMatchObject({ state: "on", signinUrl: null, problem: null });
	expect(st.idps.some((i) => i.type === "onetimepin")).toBe(true);
});

test("a page for named people: only they and this Mac get in, and it was never open before", async () => {
	const st = await begin({ subdomain: null }), foreign = theirs(), met: string[] = [];
	st.after = () => { met.push(st.visit(NAME)); };
	const p = await place("people", ["Ana@Example.com ", "ana@example.com", "leo@example.com"]);
	expect(met).not.toContain("page");
	expect(st.subdomain).toMatch(/^pages-[0-9a-f]{8}$/);
	expect(p.url).toBe(`https://${NAME}.${st.subdomain}.workers.dev`);
	expect([st.visit(NAME), st.visit(NAME, { email: "ana@example.com" }), st.visit(NAME, { email: "eve@example.com" }), st.visit(NAME, { pass: p.pass })]).toEqual(["sign-in", "page", "sign-in", "page"]);
	const w = [...st.workers.values()].find((x) => x.name === NAME)!, app = [...st.apps.values()].find((a) => a.name === NAME)!;
	expect(w.subdomain).toEqual({ enabled: true, previews_enabled: false });
	expect(app).toMatchObject({ allowed_idps: [st.idps.find((i) => i.type === "onetimepin")!.id], app_launcher_visible: false });
	expect(setting("SECRET")).toEqual({ type: "secret_text", name: "SECRET", text: p.secret });
	expect([setting("AUD")!.text, setting("TEAM")!.text]).toEqual([app.aud, "atlas.cloudflareaccess.com"]);
	expect(Object.fromEntries(Object.entries(w.script!.parts).map(([k, v]) => [k, v.type]))).toEqual(Object.fromEntries(program().modules.map((m) => [m.name, m.type])));
	expect(w.script!.parts[program().main]!.text).toBe(program().modules.find((m) => m.name === program().main)!.text);
	expect(p.made.map((m) => [m.kind, m.id, m.name])).toEqual([["worker", w.id, NAME], ["service-token", [...st.passes.values()].find((x) => x.name === NAME)!.id, NAME], ["access-app", app.id, NAME]]);
	foreign.same();
});

test("each thing is written down before it is asked for", async () => {
	const st = await begin(), kinds = { "workers/workers": "worker", "access/service_tokens": "service-token", "access/apps": "access-app" } as Record<string, string>;
	let checked = 0;
	st.after = (c) => { if (c.method === "POST" && kinds[c.path]) { checked++; expect(last!.made.map((m) => m.kind as string)).toContain(kinds[c.path]!); } };
	await place("people", ["ana@example.com"]);
	expect(checked).toBe(3);
});

test("placing again brings it up to date and makes nothing twice", async () => {
	const st = await begin(), a = await place("people", ["ana@example.com"]), met: string[] = [];
	st.after = () => { met.push(st.visit(NAME)); };
	const b = await place("people", ["leo@example.com"], a);
	expect(met).not.toContain("page");
	expect(b).toEqual(a);
	expect(ours()).toHaveLength(3);
	expect([st.visit(NAME, { email: "ana@example.com" }), st.visit(NAME, { email: "leo@example.com" })]).toEqual(["sign-in", "page"]);
	// Everything this Mac knew is gone: the same things are found by name, and it gets a new way in.
	const c = await place("people", ["leo@example.com"]);
	expect(ours()).toHaveLength(3);
	expect(st.visit(NAME, { pass: a.pass })).toBe("sign-in");
	expect(st.visit(NAME, { pass: c.pass })).toBe("page");
	// Somebody deleted the program in Cloudflare's own pages.
	st.workers.clear();
	const d = await place("people", ["leo@example.com"], c);
	expect(st.visit(NAME)).toBe("sign-in");
	expect(st.visit(NAME, { pass: d.pass })).toBe("page");
});

test("changing who may open it: to people it is closed before it returns, to anyone it opens last", async () => {
	const st = await begin(), foreign = theirs(), p = await place("anyone", []);
	expect([st.visit(NAME), setting("AUD"), setting("TEAM"), p.pass, p.made.length]).toEqual(["page", undefined, undefined, null, 1]);
	let met: string[] = [];
	const watch = () => { met = []; st.calls.length = 0; st.after = (c) => { if (c.method !== "GET") met.push(st.visit(NAME)); }; };
	watch();
	const q = await cf.allow(p, "people", ["ana@example.com"], env);
	expect(met[0]).toBe("nothing");
	expect(met).not.toContain("page");
	expect([st.visit(NAME), st.visit(NAME, { pass: q.pass }), setting("AUD")!.type]).toEqual(["sign-in", "page", "plain_text"]);
	expect(p).toEqual(q);
	watch();
	const r = await cf.allow(q, "people", ["leo@example.com"], env);
	expect(st.calls.some((c) => c.path.startsWith("workers/scripts"))).toBe(false);
	expect([st.visit(NAME, { email: "ana@example.com" }), st.visit(NAME, { email: "leo@example.com" })]).toEqual(["sign-in", "page"]);
	watch();
	const s = await cf.allow(r, "anyone", [], env);
	expect(met.indexOf("page")).toBe(met.length - 1);
	expect([s.made.map((m) => m.kind), s.pass, setting("AUD"), ours().length]).toEqual([["worker"], null, undefined, 1]);
	foreign.same();
});

test("rules Cloudflare didn't keep as asked: the page stays closed", async () => {
	const st = await begin();
	const p = await place("people", ["ana@example.com"]), set = st.apps.set.bind(st.apps);
	st.apps.set = (k, a) => set(k, { ...a, policies: [...a.policies, { id: "x", name: "all", decision: "bypass", include: [{ everyone: {} }] }] });
	expect((await refused(cf.allow(p, "people", ["ana@example.com"], env))).message).toContain("stays closed");
	expect(st.visit(NAME)).toBe("nothing");
});

// Every call of a change fails once and for all, in each way a call can fail; then it is all taken away, or done again.
const WAYS: Array<[string, Failure]> = [["no answer, not done", { status: 500 }], ["done, but the answer is lost", { status: 502, done: true }], ["a dead line", { status: 0, done: true }], ["a refusal", { status: 400 }]];
const settle = async (p: Promise<unknown>) => { try { await p; return true; } catch (e) { expect(e).toBeInstanceOf(HostError); return false; } };
for (const [way, failure] of WAYS) for (const [what, from, to] of [["a new page for people", null, "people"], ["a new page for anyone", null, "anyone"], ["anyone to people", "anyone", "people"], ["people to anyone", "people", "anyone"]] as const) {
	test(`${what}, ${way} at every call: nothing is left, nothing opens early, and it can go on`, async () => {
		let failed = 0;
		for (let at = 1; ; at++) {
			for (const then of ["remove", "again"] as const) {
				const st = await begin({ subdomain: null }), foreign = theirs(), had = from ? await place(from, ["ana@example.com"]) : null;
				let k = 0, hit = "";
				st.fail = (c) => { const key = `${c.method} ${c.path}`; if (!hit && ++k === at) hit = key; return key === hit ? failure : undefined; };
				let early = false;
				st.after = () => { if (to === "people" && !had && st.visit(NAME) === "page") early = true; };
				const ok = await settle(place(to, ["ana@example.com"], had));
				if (!hit) { expect(ok).toBe(true); expect(failed).toBeGreaterThan(3); return; }
				if (!ok) failed++;
				expect(early).toBe(false);
				// Opening is the last thing asked: only when just its answer is lost can it be open after a failure.
				if (!ok && from === "people" && !(hit.startsWith("PATCH ") && failure.done && ours().length === 1)) expect(st.visit(NAME)).not.toBe("page");
				st.fail = undefined;
				if (then === "again") {
					const p = await place(to, ["ana@example.com"], last);
					expect(ours()).toHaveLength(to === "people" ? 3 : 1);
					expect(st.visit(NAME)).toBe(to === "people" ? "sign-in" : "page");
					expect(st.visit(NAME, { pass: p.pass })).toBe("page");
				}
				if (last) await cf.remove(last, env);
				expect(ours()).toEqual([]);
				expect(last?.made ?? []).toEqual([]);
				foreign.same();
			}
		}
	}, 60_000);
}

test("this Mac dies right after any call: what it didn't get to write down is found by its name", async () => {
	for (const from of [null, "anyone"] as const) for (let at = 1; ; at++) {
		const st = await begin({ subdomain: null }), foreign = theirs(), had = from ? await place(from, []) : null;
		let seen = 0;
		st.fail = () => (++seen < at ? undefined : { status: 0, done: seen === at });
		const ok = await settle(place("people", ["ana@example.com"], had));
		if (seen < at) { expect(ok).toBe(true); expect(at).toBeGreaterThan(8); break; }
		if (!had) expect(st.visit(NAME)).not.toBe("page");
		st.fail = undefined;
		if (last) await cf.remove(last, env);
		expect(ours()).toEqual([]);
		foreign.same();
	}
});

test("taking it away: a failure at any call says what is left, never opens it, and the next try finishes", async () => {
	for (const failure of [{ status: 500 }, { status: 503, done: true }, { status: 400 }]) for (let at = 1; ; at++) {
		const st = await begin(), foreign = theirs(), p = await place("people", ["ana@example.com"]);
		let k = 0, hit = "";
		st.fail = (c) => { const key = `${c.method} ${c.path}`; if (!hit && ++k === at) hit = key; return key === hit ? failure : undefined; };
		st.after = () => expect(st.visit(NAME)).not.toBe("page");
		let e: HostError | null = null;
		try { await cf.remove(p, env); } catch (x) { e = x as HostError; }
		if (!hit) break;
		if (e) { expect(e.message).toContain("Still there: "); expect(p.made.length).toBeGreaterThan(0); }
		expect(st.visit(NAME)).not.toBe("page");
		st.fail = undefined;
		await cf.remove(p, env);
		await cf.remove(p, env);
		expect(ours()).toEqual([]);
		expect(p.made).toEqual([]);
		foreign.same();
	}
});

test("refusals: what a person can do about each; a key that stopped working shows, and a slow moment is waited out", async () => {
	const st = await begin();
	let times = 0;
	st.fail = (c) => (c.path === "workers/workers" && times++ < 2 ? { status: 429, retryAfter: 0 } : undefined);
	const p = await place("anyone", []);
	expect(times).toBe(3);
	st.fail = () => ({ status: 429, retryAfter: 300 });
	expect((await refused(place("anyone", [], p))).code).toBe("limit");
	st.fail = () => ({ status: 503 });
	expect((await refused(place("anyone", [], p))).code).toBe("away");
	st.fail = (c) => (c.method === "PUT" ? { status: 400, code: 10021, message: `it doesn't start ${st.key}` } : undefined);
	expect((await refused(place("anyone", [], p))).message).toBe("Cloudflare said no: it doesn't start …");
	st.fail = undefined;
	await cf.remove(p, env);
	for (let i = 0; st.workers.size < 100; i++) st.workers.set(`w${i}`, { id: `w${i}`, name: `w${i}`, subdomain: { enabled: false, previews_enabled: false }, tag: null, uploads: 0, script: null });
	expect((await refused(place("anyone", []))).code).toBe("limit");
	st.workers.clear();
	const key = st.key;
	st.key = "another";
	expect((await refused(place("anyone", []))).code).toBe("key");
	expect(await cf.status(env)).toMatchObject({ state: "off", account: "Atlas" });
	expect((await cf.status(env)).problem).toContain("Make a new key");
	st.key = key;
	expect(await cf.check(env)).toMatchObject({ state: "on", problem: null });
});

test("an app's own program: no address of its own, and a failure at any call leaves nothing that can't be finished or taken away", async () => {
	const out = join(root, "out");
	mkdirSync(join(out, "server"), { recursive: true });
	writeFileSync(join(out, "server/server.js"), "export default { fetch: () => new Response('hi') }");
	const a = { out, version: 1, keys: [{ id: "crm", name: "CRM", sites: ["crm.example.com"], value: "made-up-value", change: true }] }, app = () => [...fake.state.workers.values()].find((w) => w.name === `${NAME}-app`);
	for (const failure of [{ status: 500 }, { status: 503, done: true }]) for (let at = 1; ; at++) {
		const st = await begin(), foreign = theirs(), p = await place("people", ["ana@example.com"]);
		let k = 0, hit = "";
		st.fail = (c) => { const key = `${c.method} ${c.path}`; if (!hit && ++k === at) hit = key; return key === hit ? failure : undefined; };
		st.after = () => { expect(st.visit(NAME)).not.toBe("page"); expect(!!app()?.subdomain.enabled).toBe(false); };
		await cf.app(p, a, env).catch(() => {});
		if (!hit) { st.fail = undefined; expect(JSON.stringify(app()!.script)).not.toContain("made-up-value"); await cf.remove(p, env); expect(app()).toBeUndefined(); break; }
		st.fail = undefined;
		// Half of them go on, the others are given up.
		if (at % 2) { await cf.app(p, a, env); expect(app()?.script).toBeTruthy(); await cf.app(p, null, env); expect(app()).toBeUndefined(); expect(st.visit(NAME)).not.toBe("page"); }
		await cf.remove(p, env);
		expect(app()).toBeUndefined(); expect(ours()).toEqual([]); expect(p.made).toEqual([]);
		foreign.same();
	}
});
