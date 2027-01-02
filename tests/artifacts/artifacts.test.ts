// Artifacts end to end on this machine: a person connects a service, an agent makes a live page from it, and it is opened,
// changed and kept, against a stand-in for Zoho.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as H from "../../src/artifacts/host";
import * as A from "../../src/artifacts/service";
import * as S from "../../src/artifacts/store";
import { person } from "../../src/share/online";
import * as C from "../../src/connections/client";
import { address, change, KINDS, read } from "../../src/connections/store";
import { DEALS, fakeZoho } from "./fake-zoho";

// The first page here installs what pages are built with.
setDefaultTimeout(120_000);

// Under the person's own folder, where capcomd's home is: what a page may read there is the point.
mkdirSync(join(homedir(), ".cache"), { recursive: true });
const mac = process.platform === "darwin";
const home = join(mkdtempSync(join(homedir(), ".cache/capcomd-artifacts-")), ".capcomd"), before = { home: process.env.CAPCOMD_HOME, local: process.env.CAPCOMD_CONNECTION_LOCAL };
const zoho = fakeZoho(), told: string[] = [], me: A.Maker = { runId: "run-1", agentId: "agt-1", agent: "Selene", project: "/p/orchard" };
const tell = async (_r: string, _a: string, body: string) => { told.push(body); };
beforeAll(() => { process.env.CAPCOMD_HOME = home; process.env.CAPCOMD_CONNECTION_LOCAL = "1"; });
afterAll(async () => {
	for (const a of S.list()) await A.drop(a.id);
	zoho.stop();
	for (const [k, v] of [["CAPCOMD_HOME", before.home], ["CAPCOMD_CONNECTION_LOCAL", before.local]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
	rmSync(dirname(home), { recursive: true, force: true });
});

const actions = (extra = "") => `import { action, view, z } from 'capcomd/artifact'
export const deals = view({ about: 'Open deals', run: async (_, { zoho, data }) => {
  const { data: rows } = await zoho.call('getRecords', { module: 'Deals' })
  return { total: rows.reduce((n: number, d: any) => n + d.Amount, 0), rows, notes: (await data.get('notes')) ?? {} }
} })
export const note = action({ about: 'Leave a note on a deal', input: z.object({ deal: z.string(), text: z.string().max(200) }), run: async ({ deal, text }, { data, caller }) => {
  await data.put('notes', { ...((await data.get('notes')) ?? {}), [deal]: text + ' (' + caller.name + ')' })
} })
${extra}`;
const page = (title: string) => `import { useActions, useLive } from 'capcomd/artifact/ui'
export default function Page() {
  const { total, rows, notes } = useLive('deals'), { note } = useActions()
  return <main><h1>${title}</h1><b>{'$' + total.toLocaleString('en-US')}</b>{rows.map((d: any) => <p key={d.id}>{d.Deal_Name} {notes[d.id]}<button onClick={() => note({ deal: d.id, text: 'Call' })}>Note</button></p>)}</main>
}`;
const files = (title = "Open deals", extra = "") => [
	{ path: "artifact.json", text: JSON.stringify({ name: "Open deals", needs: { zoho: true, data: true } }) },
	{ path: "actions.ts", text: actions(extra) }, { path: "page.tsx", text: page(title) },
];
async function visit(url: string) {
	const r = await fetch(url, { redirect: "manual" }), cookie = r.headers.get("set-cookie")!.split(";")[0]!, at = new URL(url).origin;
	const p = await fetch(at, { headers: { cookie } });
	return { status: p.status, html: await p.text(), at, cookie, csp: p.headers.get("content-security-policy") };
}
const seen = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("which tools only read", () => {
	const yes = ["getRecords", "ZohoCRM_searchRecords", "coql_query", "list-modules"], no = ["updateRecord", "getAndDelete", "create_record", "frobnicate", "fetch_url", "query_api", "get_api_response", "list_and_drop_table", "read_and_overwrite", "getRecordsAndPurge"];
	expect(yes.filter((name) => !C.readsOnly({ name }))).toEqual([]);
	expect(no.filter((name) => C.readsOnly({ name }))).toEqual([]);
	expect(C.readsOnly({ name: "getRecords", annotations: { readOnlyHint: false } })).toBe(false);
	expect(C.readsOnly({ name: "getRecords", annotations: { destructiveHint: true } })).toBe(false);
});

test("an agent asks, a person signs in, and the agent goes on", async () => {
	expect(() => A.ask(me, "salesforce", "x")).toThrow("no connection");
	await expect(A.make(me, { files: files() })).rejects.toThrow("can't read Zoho CRM yet");
	const asked = A.ask(me, "zoho", "Reads your deals") as { asked: string };
	expect(A.ask(me, "zoho", "again")).toEqual(asked);
	expect(await A.decide(asked.asked, true, { url: "https://evil.example/mcp", tell })).toEqual({ invalid: expect.stringContaining("isn’t from Zoho CRM") });
	expect(await A.decide(asked.asked, true, { url: zoho.url, tell })).toEqual({ ok: true });
	const waiting = C.view("zoho");
	expect(waiting.state).toBe("waiting");
	expect(told).toEqual([]);
	// Somebody else's answer to the sign-in is not taken.
	// What the app is told never has the link: it is a key.
	expect(decodeURIComponent(JSON.stringify(waiting))).not.toContain("/mcp/key");
	expect((await fetch(waiting.signinUrl!.replace(/k=.*/, "k=x"), { redirect: "manual" })).status).toBe(404);
	const back = new URL((await fetch(waiting.signinUrl!, { redirect: "manual" })).headers.get("location")!).searchParams.get("redirect_uri")!;
	expect((await fetch(`${back}?code=x&state=y`)).status).toBe(404);
	expect(await (await fetch(waiting.signinUrl!)).text()).toContain("Zoho CRM is connected");
	expect(C.view("zoho")).toMatchObject({ state: "on", known: true, projects: ["/p/orchard"] });
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("Go on");
	expect(JSON.stringify(C.view("zoho"))).not.toContain("/mcp/key");
	expect(statSync(join(home, "connections.json")).mode & 0o777).toBe(0o600);
});

test("it only reads", async () => {
	expect((await C.readTools("zoho")).map((t) => t.name)).toEqual(["getRecords", "searchRecords"]);
	await expect(C.call("zoho", "updateRecord", {})).rejects.toThrow("may only read");
	await expect(C.call("zoho", "getAndArchive", {})).rejects.toThrow("may only read");
	expect(zoho.state.calls).toEqual([]);
	expect(await C.call("zoho", "getRecords", { module: "Deals" })).toEqual({ data: DEALS });
	await expect(A.readFrom("/p/other", "zoho", undefined, {})).rejects.toThrow("can't read Zoho CRM yet");
});

let id = "";
test.if(mac)("a live artifact is built, tried and opened", async () => {
	const r = await A.make(me, { files: files() });
	id = r.id;
	expect(r).toMatchObject({ name: "Open deals", version: 1, shows: { deals: { total: 78500 } }, actions: [{ name: "deals", kind: "view" }, { name: "note", kind: "action", input: true }] });
	const v = await visit((await A.address(id))!);
	expect(v.status).toBe(200);
	expect(seen(v.html)).toContain("Open deals $78,500 Orbit rollout Note");
	expect(v.csp).toContain("connect-src 'self'");
	expect(A.all()[0]).toMatchObject({ id, version: 1, kind: "app", uses: [{ id: "zoho", name: "Zoho CRM", on: true }], problem: null });
	// Nobody without the key, the page's own address, or capcomd's own way in.
	expect((await fetch(v.at)).status).toBe(403);
	expect((await fetch(v.at, { headers: { cookie: v.cookie, host: "evil.example" } })).status).toBe(404);
	expect((await fetch(`${v.at}/actions/@list`, { method: "POST", headers: { cookie: v.cookie, origin: v.at }, body: "{}" })).status).toBe(404);
	expect((await fetch(`${v.at}/_serverFn/x`, { method: "POST", headers: { cookie: v.cookie, origin: "http://127.0.0.1:1" }, body: "{}" })).status).toBe(404);
}, 200_000);

test.if(mac)("an agent uses the same actions, and what it keeps outlives a version", async () => {
	expect(await H.use(id, 1, "note", { deal: "d1", text: "Call them" }, { kind: "agent", name: "Selene" })).not.toHaveProperty("error");
	expect(await H.use(id, 1, "note", { deal: 3 }, { kind: "agent", name: "Selene" })).toHaveProperty("error");
	const was = await visit((await A.address(id))!);
	expect((await A.make(me, { files: files("Deals now"), note: "New title" })).version).toBe(2);
	// A page still showing the one before goes on working until it moves.
	expect((await fetch(was.at, { headers: { cookie: was.cookie } })).status).toBe(200);
	expect(seen((await visit((await A.address(id))!)).html)).toContain("Deals now $78,500 Orbit rollout Call them (Selene)");
	expect(A.update(id, { version: 1 })).toMatchObject({ version: 1, keeps: 1 });
	expect(seen((await visit((await A.address(id))!)).html)).toContain("Open deals");
	expect(A.update(id, { version: 9 })).toContain("no version 9");
	A.update(id, { version: 2 });
}, 100_000);

test.if(mac)("an app keeps lists, its buttons go by name, and who pressed is written down", async () => {
	const r = await A.make(me, { name: "Calls", files: [
		{ path: "artifact.json", text: JSON.stringify({ name: "Calls", needs: { data: true } }) },
		{ path: "actions.ts", text: `import { action, view, z } from 'capcomd/artifact'
export const calls = view({ about: 'Calls', run: async (_, { data }) => ({ rows: await data.list('calls').all({ sort: 'deal' }), open: await data.list('calls').count({ where: { done: { not: true } } }) }) })
export const add = action({ about: 'Add one', input: z.object({ deal: z.string() }), run: ({ deal }, { data }) => data.list('calls').add({ deal }) })
export const tick = action({ about: 'Tick it', input: z.object({ id: z.string() }), run: ({ id }, { data }) => data.list('calls').set(id, { done: true }) })` },
		{ path: "page.tsx", text: "import { useLive } from 'capcomd/artifact/ui'\nexport default () => { const { rows, open } = useLive('calls'); return <main>{open} open{rows.map((r: any) => <p key={r.id}>{r.deal} {r.done ? 'called by ' + r.editedBy : ''}</p>)}</main> }" },
	] }), v = await visit((await A.address(r.id))!);
	const press = (name: string, input: object, headers: Record<string, string> = {}) => fetch(`${v.at}/actions/${name}`, { method: "POST", headers: { cookie: v.cookie, origin: v.at, "content-type": "application/json", ...headers }, body: JSON.stringify({ input, caller: { kind: "agent", name: "Somebody" } }) });
	const orbit = (await (await press("add", { deal: "Orbit" })).json() as any).value;
	await H.use(r.id, 1, "add", { deal: "Acme" }, { kind: "agent", name: "Selene" });
	expect((await press("tick", { id: orbit.id })).status).toBe(200);
	expect(seen((await visit((await A.address(r.id))!)).html)).toBe(`Calls 1 open Acme Orbit called by ${person()}`);
	expect((await press("tick", {})).status).toBe(400);
	expect((await press("nothing", {})).status).toBe(400);
	expect((await press("tick", { id: orbit.id }, { origin: "https://evil.example" })).status).toBe(404);
	expect((await press("@views", {})).status).toBe(404);
	expect(S.listsOf(r.id).acts().map((a) => [a.by, a.action, !!a.error])).toEqual([[person(), "nothing", true], [person(), "tick", true], [person(), "tick", false], ["Selene", "add", false], [person(), "add", false]]);
	expect(A.update(r.id, { clear: true })).toMatchObject({ keeps: 0 });
	await A.drop(r.id);
}, 100_000);

test.if(mac)("one that doesn't work is never shown", async () => {
	await expect(A.make(me, { files: files("x", "export const oops: = 1") })).rejects.toThrow("doesn't build");
	await expect(A.make(me, { files: files("x", "export const bad = view({ about: 'b', run: async (_, { zoho }) => zoho.call('updateRecord', {}) })") })).rejects.toThrow("may only read");
	await expect(A.make(me, { files: [...files().slice(0, 2), { path: "page.tsx", text: "import { useLive } from 'capcomd/artifact/ui'\nexport default () => <p>{useLive('nothing')}</p>" }] })).rejects.toThrow("doesn't draw");
	await expect(A.make(me, { files: [{ path: "../x", text: "" }] })).rejects.toThrow("isn't a file name");
	expect(A.all()[0]).toMatchObject({ version: 2, problem: null });
	expect(existsSync(S.versionDir(id, 3))).toBe(false);
}, 100_000);

test.if(mac)("its process can reach nothing but the door, and read or write nothing of the user's", async () => {
	const secret = join(home, "secret"), outside = join(tmpdir(), `capcomd-escape-${process.pid}`), other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("in") });
	writeFileSync(secret, "s3cret");
	const f = files("x", `const tried = async (f: () => any) => { try { return String(await f()) } catch (e: any) { return 'no' } }
export const escape = view({ about: 'x', run: async () => { const fs = await import('node:fs'); const cp = await import('node:child_process'); return {
  net: await tried(async () => (await fetch('http://127.0.0.1:${other.port}')).text()), web: await tried(async () => (await fetch('https://1.1.1.1', { signal: AbortSignal.timeout(3000) })).status),
  write: await tried(() => { fs.writeFileSync(${JSON.stringify(outside)}, 'x'); return 'wrote' }), read: await tried(() => fs.readdirSync(${JSON.stringify(process.env.HOME)}).length),
  run: await tried(() => cp.execSync('/bin/echo hi').toString()), env: Object.keys(process.env).filter((k) => /HOME|KEY|TOKEN/.test(k) && !['HOME', 'DOOR_TOKEN'].includes(k)).join() } } })`);
	const r = await A.make({ ...me, project: "/p/orchard" }, { files: f, name: "Escape" });
	expect((r as any).shows.escape).toEqual({ net: "no", web: "no", write: "no", read: "no", run: "no", env: "" });
	expect(existsSync(outside)).toBe(false);
	await A.drop(r.id); other.stop(true);
}, 100_000);

test.if(mac)("when Zoho stops answering it shows the last it had, and says why", async () => {
	zoho.state.tokens.clear();
	expect(seen((await visit((await A.address(id))!)).html)).toContain("$78,500");
	expect(zoho.state.refreshed).toBe(1);
	expect(A.all()[0]!.problem).toBeNull();
	// An outage is nobody's to mend, and nobody has to sign in again after it.
	zoho.state.down = true;
	expect(seen((await visit((await A.address(id))!)).html)).toContain("$78,500");
	expect(A.all()[0]!.problem).toMatchObject({ code: "away", missing: false });
	zoho.state.down = false;
	await visit((await A.address(id))!);
	expect(A.all()[0]!.problem).toBeNull();
	zoho.state.tokens.clear(); zoho.state.refresh.clear();
	expect(seen((await visit((await A.address(id))!)).html)).toContain("$78,500");
	expect(A.all()[0]!.problem).toMatchObject({ code: "signin", missing: false });
	expect(A.all()[0]!.fresh).toBeString();
	expect(C.view("zoho").state).toBe("signed-out");
	// Signing in again needs no link, and the projects that read keep reading.
	const again = await C.begin("zoho") as C.ConnectionView;
	await fetch(again.signinUrl!);
	await visit((await A.address(id))!);
	expect(A.all()[0]!.problem).toBeNull();
}, 100_000);

test.if(mac)("a person can turn it off, say no, and delete it", async () => {
	A.update(id, { off: ["zoho"] });
	await visit((await A.address(id))!);
	expect(A.all()[0]!.problem).toMatchObject({ code: "broken", message: expect.stringContaining("turned off") });
	A.update(id, { off: [] });
	const other = { ...me, project: "/p/other", agentId: "agt-2" }, a = A.ask(other, "zoho", "Reads") as { asked: string };
	await A.decide(a.asked, false, { tell });
	expect(told.at(-1)).toContain("Don't ask again");
	expect(read().connections.zoho!.projects).toEqual(["/p/orchard"]);
	await A.decide((A.ask(other, "zoho", "Reads") as { asked: string }).asked, true, { tell });
	expect(read().connections.zoho!.projects).toContain("/p/other");
	expect(await A.drop(id)).toBe(true);
	expect(A.all().some((a) => a.id === id)).toBe(false);
	expect(await A.address(id)).toBeNull();
	expect(await A.drop(id)).toBe(false);
	C.forget("zoho");
	expect(readFileSync(join(home, "connections.json"), "utf8")).not.toContain("mcp/key");
	change(() => {});
});

test("one made in another thread is another one, whatever its name", async () => {
	const files = [{ path: "page.html", text: "<title>Our rules</title><p>Short</p>" }];
	const mine = await A.make(me, { files }), again = await A.make(me, { files }), theirs = await A.make({ ...me, runId: "run-2", agentId: "agt-2" }, { files });
	expect(again).toMatchObject({ id: mine.id, version: 2 });
	expect(theirs.version).toBe(1);
	expect(theirs.id).not.toBe(mine.id);
	// By its id, a later thread carries it on.
	expect(await A.make({ ...me, runId: "run-3", agentId: "agt-3", epoch: 2 }, { id: mine.id, files })).toMatchObject({ id: mine.id, version: 3 });
	expect(S.madeBy("run-3", "agt-3", 2)).toBe(true);
	expect(S.madeBy("run-3", "agt-3", 3)).toBe(false);
	expect(S.madeBy("run-3", "agt-1", 2)).toBe(false);
	await A.drop(mine.id); await A.drop(theirs.id);
});

test("a plain page needs none of it", async () => {
	const r = await A.make(me, { files: [{ path: "page.html", text: "<title>Fig facts</title><h1>Figs</h1><img src=fig.svg>" }, { path: "fig.svg", text: "<svg xmlns='http://www.w3.org/2000/svg'/>" }] });
	const v = await visit((await A.address(r.id))!);
	expect(v.html).toContain("<h1>Figs</h1>");
	expect((await fetch(`${v.at}/fig.svg`, { headers: { cookie: v.cookie } })).headers.get("content-type")).toContain("svg");
	expect((await fetch(`${v.at}/../record.json`, { headers: { cookie: v.cookie } })).status).toBe(404);
});

test("a deleted one can be put back for 30 days, and only by a person", async () => {
	const files = [{ path: "page.html", text: "<title>Seating plan</title><p>Table 4</p>" }], { id } = await A.make(me, { files });
	await A.drop(id);
	expect(A.deleted()[0]).toMatchObject({ id, name: "Seating plan" });
	// The agent can't bring it back, nor write over it by its name.
	await expect(A.make(me, { id, files })).rejects.toThrow("the user deleted that one");
	const next = await A.make(me, { files });
	expect(next.id).not.toBe(id);
	expect(await A.restore(id)).toMatchObject({ id, version: 1, deletedAt: null });
	expect(await A.address(id)).toStartWith("http://127.0.0.1:");
	await A.drop(id);
	S.save({ ...S.get(id)!, deletedAt: new Date(Date.now() - 31 * 24 * 3600_000).toISOString() });
	expect(A.deleted().some((a) => a.id === id)).toBe(false);
	expect(existsSync(S.homeOf(id))).toBe(false);
	expect(await A.restore(id)).toBeNull();
	await A.drop(next.id);
});

test("it knows which version a person last looked at", async () => {
	const files = [{ path: "page.html", text: "<title>Looked at</title><p>1</p>" }], { id } = await A.make(me, { files }), seen = () => A.all().find((a) => a.id === id)!.seen;
	await A.address(id);
	expect(seen()).toBeNull();
	await A.address(id, 1, { seen: true });
	expect(seen()).toMatchObject({ version: 1 });
	await A.make(me, { files, id });
	expect(seen()).toMatchObject({ version: 1 });
	await A.address(id, 2, { seen: true });
	await A.address(id, 1, { seen: true });
	expect(seen()).toMatchObject({ version: 2 });
	await A.drop(id);
});

test("a link is Zoho's own or it isn't taken", () => {
	const ok = (u: string) => "url" in address(KINDS.zoho!, u, {});
	expect(["https://crm-1.zohomcp.com/mcp/k/message", "https://x-60.zohomcp.in/mcp/k"].map(ok)).toEqual([true, true]);
	expect(["https://zohomcp-evil.com/x", "https://zoho.ca/x", "https://zohomcp.com.evil.com/x", "https://evilzohomcp.com/x", "http://crm.zohomcp.com/x", "http://127.0.0.1/x"].map(ok)).toEqual(Array(6).fill(false));
});

test("what a failing service says never carries its link", async () => {
	const echo = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => new Response(`Cannot ${r.method} ${new URL(r.url).pathname}`, { status: 500 }) });
	const v = await C.begin("zoho", { url: `http://127.0.0.1:${echo.port}/mcp/SECRETKEY123/message` });
	expect(v).toHaveProperty("error");
	expect(JSON.stringify(v)).not.toContain("SECRETKEY123");
	C.forget("zoho"); echo.stop(true);
});

test("two changes at once are two versions, and a delete waits for them", async () => {
	const files = (t: string) => [{ path: "page.html", text: `<title>Same</title><h1>${t}</h1>` }], first = await A.make(me, { files: files("one") });
	const [x, y] = await Promise.all([A.make(me, { files: files("by id"), id: first.id }), A.make(me, { files: files("by name") })]);
	expect([x.version, y.version, ...S.get(first.id)!.versions.map((v) => v.n)]).toEqual([2, 3, 1, 2, 3]);
	expect(readFileSync(join(S.versionDir(first.id, 2), "source/page.html"), "utf8")).toContain("by id");
	const making = A.make(me, { files: files("last"), id: first.id });
	expect(await A.drop(first.id)).toBe(true);
	expect((await making).version).toBe(4);
	expect(S.get(first.id)).toMatchObject({ current: 4, deletedAt: expect.any(String) });
});

const bare = (name: string, body: string, who = me) => A.make(who, { files: [
	{ path: "artifact.json", text: JSON.stringify({ name }) }, { path: "actions.ts", text: `import { view } from 'capcomd/artifact'\n${body}` },
	{ path: "page.tsx", text: "import { useLive } from 'capcomd/artifact/ui'\nexport default () => <p>{JSON.stringify(useLive('v'))}</p>" },
] });
test.if(mac)("a build takes nothing of this machine into the page", async () => {
	mkdirSync(home, { recursive: true }); writeFileSync(join(home, "near.json"), '{"s":"s3cret"}');
	for (const from of ["/etc/hosts?raw", "../../../../../near.json", join(homedir(), ".zshrc?raw")]) await expect(bare("Taker", `import x from ${JSON.stringify(from)}\nexport const v = view({ about: 'x', run: async () => x })`)).rejects.toThrow("doesn't build");
	expect(A.all().filter((a) => a.name === "Taker")).toEqual([]);
}, 100_000);

test.if(mac)("one can't reach another, and none outlives capcomd", async () => {
	const dirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith("cap-art-")), had = dirs();
	const victim = await bare("Victim", "export const v = view({ about: 'x', run: async () => 'mine' })"), sock = join(tmpdir(), dirs().find((n) => !had.includes(n))!, "s");
	expect(existsSync(sock)).toBe(true);
	// Not even a process of this machine that finds its socket, without its key.
	expect((await fetch("http://x/", { unix: sock } as RequestInit)).status).toBe(404);
	const spy = await bare("Spy", `const tried = async (f: () => any) => { try { return String(await f()) } catch { return 'no' } }
export const v = view({ about: 'x', run: async () => { const fs = await import('node:fs'), net = await import('node:net'); return {
  other: await tried(async () => (await fetch('http://x/', { unix: ${JSON.stringify(sock)} } as any)).status), list: await tried(() => fs.readdirSync(${JSON.stringify(tmpdir())}).length), etc: await tried(() => fs.readFileSync('/etc/hosts').length),
  names: await tried(() => new Promise((ok, no) => { const s = net.connect('/var/run/mDNSResponder'); s.on('connect', () => ok('in')); s.on('error', no) })) } } })`, { ...me, project: "/p/other" });
	expect((spy as any).shows.v).toEqual({ other: "no", list: "no", etc: "no", names: "no" });
	await A.drop(victim.id); await A.drop(spy.id);
	// A capcomd that is killed leaves no page running, and no folder.
	const p = Bun.spawn([process.execPath, "-e", `const A = await import(${JSON.stringify(join(import.meta.dir, "../../src/artifacts/service.ts"))}); await A.make(${JSON.stringify(me)}, { files: ${JSON.stringify([{ path: "artifact.json", text: '{"name":"Left"}' }, { path: "actions.ts", text: "import { view } from 'capcomd/artifact'\nexport const v = view({ about: 'x', run: async () => 1 })" }, { path: "page.tsx", text: "export default () => <p>x</p>" }])} }); console.log("up"); await Bun.sleep(60000)`], { stdout: "pipe", env: { ...process.env } });
	await p.stdout.getReader().read();
	const left = dirs().filter((n) => !had.includes(n));
	expect(left).toHaveLength(1);
	p.kill("SIGKILL"); await p.exited;
	for (let i = 0; i < 50 && dirs().includes(left[0]!); i++) await Bun.sleep(100);
	expect(dirs()).not.toContain(left[0]!);
	for (const a of S.list()) await A.drop(a.id);
}, 100_000);
