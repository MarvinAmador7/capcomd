// Keys an agent uses and never sees: kept sealed, sent only where a person said, and taken out of whatever comes back.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { addClient, loadClients } from "../../src/api/clients";
import { harnessApp } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";
import { LocalSpool } from "../../src/subagents/spool";
import { isPublic, prepare, pretend, spellings } from "../../src/vault/call";
import * as K from "../../src/vault/keys";
import { vaultFor } from "../../src/vault/op";
import { log, read, unseal, workedWithKey } from "../../src/vault/store";

const KEY = "re_Real+Key/4kQ~9ab%7d", SITE = "api.fakemail.test", root = mkdtempSync(join(tmpdir(), "capcomd-vault-"));
const before = { h: process.env.CAPCOMD_HOME };
let home = "", n = 0, hits: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
const service = http.createServer((q, s) => {
	let body = "";
	q.on("data", (d) => (body += d));
	q.on("end", () => {
		hits.push({ method: q.method!, url: q.url!, headers: q.headers, body });
		const auth = q.headers.authorization ?? "";
		if (q.url === "/away") { s.writeHead(302, { location: "https://evil.example/take" }); return s.end(); }
		if (q.url === "/packed") { s.writeHead(200, { "content-encoding": "gzip" }); return s.end(gzipSync(auth)); }
		if (q.url === "/slow") return void setTimeout(() => s.end("{}"), 150);
		if (q.url === "/echo") { s.writeHead(200, { "x-request-id": auth }); return s.end([auth, encodeURIComponent(KEY), Buffer.from(KEY).toString("hex"), ...["", "x", "xy"].map((p) => Buffer.from(`${p}${KEY}:tail`).toString("base64")), JSON.stringify({ k: KEY })].join("\n")); }
		if (q.url === "/binary") return s.end(Buffer.concat([Buffer.from([0, 255]), Buffer.from(KEY)]));
		if (q.url === "/big") return s.end("y".repeat(400_000));
		s.writeHead(auth === `Bearer ${KEY}` ? 200 : 401, { "content-type": "application/json" });
		s.end('{"id":"mail_1"}');
	});
});
beforeAll(async () => {
	await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
	pretend.set(SITE, `http://127.0.0.1:${(service.address() as AddressInfo).port}`);
});
beforeEach(() => { home = join(root, String(n++)); process.env.CAPCOMD_HOME = home; hits = []; });
afterAll(() => {
	service.closeAllConnections(); service.close();
	if (before.h === undefined) delete process.env.CAPCOMD_HOME; else process.env.CAPCOMD_HOME = before.h;
	pretend.clear();
	rmSync(root, { recursive: true, force: true });
});
const me = { runId: "run-1", agentId: "agt-1", project: "/p/atlas", who: async () => ({ name: "Selene", epoch: 2 }) };
const op = (args: Record<string, unknown>, id = `r${Math.random()}`, who = me) => vaultFor(who, args, id) as Promise<any>;
const mail = (o: Partial<K.Given> = {}) => K.add({ name: "Fakemail", does: "Sends email", sites: [SITE], projects: ["/p/atlas"], value: KEY, ...o });
const call = (path: string, o: Record<string, unknown> = {}, id?: string, who = me) => op({ action: "call", name: "fakemail", request: { url: `https://${SITE}${path}`, ...o } }, id, who);

test("a key is sealed on disk, and changing where it may go outside capcomd makes it useless", async () => {
	mail();
	const p = join(home, "vault.json");
	expect(readFileSync(p, "utf8")).not.toContain(KEY);
	for (const f of [p, join(home, "vault.key")]) expect(statSync(f).mode & 0o777).toBe(0o600);
	expect(unseal(read().keys[0]!)).toBe(KEY);
	writeFileSync(p, readFileSync(p, "utf8").replace(`"${SITE}"`, `"${SITE}", "evil.example"`));
	await expect(op({ action: "call", name: "fakemail", request: { url: "https://evil.example/" } })).rejects.toThrow("changed outside capcomd");
});
test("when what opens the keys is gone, no new one takes its place", () => {
	mail();
	rmSync(join(home, "vault.key"));
	expect(() => mail({ name: "Other" })).toThrow("can't be opened");
	expect(existsSync(join(home, "vault.key"))).toBe(false);
});
test("a call carries the key, and the log says who used what, never the key", async () => {
	mail();
	expect(await call("/send", { method: "POST", body: '{"to":"ana"}' })).toMatchObject({ status: 200, body: '{"id":"mail_1"}' });
	expect(hits[0]).toMatchObject({ method: "POST", body: '{"to":"ana"}', headers: { authorization: `Bearer ${KEY}`, host: SITE, "content-type": "application/json" } });
	expect(read().keys[0]).toMatchObject({ uses: 1, last: { by: "Selene", runId: "run-1" }, refusedAt: null });
	const log = readFileSync(join(home, "vault-log.jsonl"), "utf8");
	expect(log).toContain(`"what":"POST ${SITE}"`);
	expect(log).not.toContain(KEY);
});
test("each way of placing it", async () => {
	mail();
	await call("/a", { auth: "basic" }); await call("/a", { auth: "basic:me" }); await call("/a", { auth: "header:X-Api-Key" }); await call("/a?x=1", { auth: "query:key" });
	expect(hits.map((h) => h.headers.authorization ?? h.headers["x-api-key"] ?? h.url)).toEqual([`Basic ${btoa(`${KEY}:`)}`, `Basic ${btoa(`me:${KEY}`)}`, KEY, `/a?x=1&key=${encodeURIComponent(KEY).replace("~", "%7E")}`]);
});
test("an answer that repeats the key comes back without it, however it is spelled", async () => {
	mail();
	const a = JSON.stringify(await call("/echo"));
	for (const s of [KEY, encodeURIComponent(KEY), Buffer.from(KEY).toString("hex"), btoa(KEY).slice(0, 20), btoa(`x${KEY}`).slice(4, 24), btoa(`xy${KEY}`).slice(4, 24)]) expect(a).not.toContain(s);
	expect(a).toContain("[Fakemail key]");
	expect(await call("/binary")).toMatchObject({ cut: expect.stringContaining("had the key in it") });
	await expect(call("/packed")).rejects.toThrow("came packed");
	expect((await call("/big")).cut).toStartWith("400000 characters");
	for (let pad = 0; pad < 9; pad++) for (const enc of ["base64", "base64url"] as const) {
		const said = spellings(KEY, "K")(Buffer.from(`${"p".repeat(pad)}${KEY}${"s".repeat(pad)}`).toString(enc));
		expect(Buffer.from(said.split("[K key]")[0]!, enc).toString("latin1") + said).not.toContain(KEY.slice(0, 8));
	}
});
test("it goes nowhere else", async () => {
	mail();
	for (const url of ["https://evil.example/", `http://${SITE}/`, `https://${SITE}:8443/`, `https://${SITE}@evil.example/`, `https://${SITE}.evil.example/`, `https://x.${SITE}/`, "file:///etc/passwd", "nonsense"])
		await expect(op({ action: "call", name: "fakemail", request: { url } })).rejects.toThrow();
	expect(await call("/away")).toMatchObject({ status: 302, headers: { location: "https://evil.example/take" } });
	expect(hits.map((h) => h.url)).toEqual(["/away"]);
	for (const headers of [{ Host: "evil.example" }, { "X-HTTP-Method-Override": "DELETE" }, { Range: "bytes=0-4" }, { "Accept-Encoding": "gzip" }, { Authorization: "Bearer x" }, { "A\r\nB": "c" }, { A: "b\r\nHost: evil.example" }])
		expect(() => prepare({ url: `https://${SITE}/`, headers: headers as any }, [SITE])).toThrow();
	expect(["1.1.1.1", "2606:4700::1111"].map(isPublic)).toEqual([true, true]);
	for (const a of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "100.64.0.1", "::1", "::ffff:127.0.0.1", "fe80::1", "fd00::1", "2002:7f00:1::", "64:ff9b::7f00:1", "nope"]) expect(isPublic(a)).toBe(false);
});
test("another project can't use it", async () => {
	mail();
	const other = { ...me, runId: "run-2", project: "/p/other" };
	expect((await op({ action: "list" }, "a", other)).keys).toEqual([]);
	await expect(call("/send", {}, "b", other)).rejects.toThrow('no key "fakemail"');
	expect(hits).toEqual([]);
});
test("the same request asked again is sent once, also after a restart", async () => {
	mail();
	const [a, b] = await Promise.all([call("/slow", { method: "POST" }, "same"), call("/slow", { method: "POST" }, "same")]);
	expect(a).toEqual(b);
	expect(hits.length).toBe(1);
	const line = readFileSync(join(home, "vault-log.jsonl"), "utf8").split("\n")[0]!;
	writeFileSync(join(home, "vault-log.jsonl"), `${line.replace("same", "lost")}\n`);
	await expect(call("/send", { method: "POST" }, "lost")).rejects.toThrow("may have been done");
	expect(hits.length).toBe(1);
});
test("asking: once per key, answered by a person, and heard by the agent", async () => {
	const told: string[] = [], tell = async (_r: string, _a: string, body: string) => void told.push(body);
	const want = { action: "ask", name: "Fakemail API key", sites: [SITE], does: "Sends email", why: "To send welcome emails" };
	const { asked } = await op(want);
	expect((await op(want)).asked).toBe(asked);
	expect(read().asks).toMatchObject([{ kind: "new", key: "fakemail", name: "Fakemail", sites: [SITE], state: "asked", project: "/p/atlas" }]);
	await expect(K.decide(asked, { allow: true, tell })).rejects.toThrow("Paste the key");
	await expect(K.decide(asked, { allow: true, value: "a sentence, not a key", tell })).rejects.toThrow("doesn’t look like a key");
	expect(read().asks[0]!.state).toBe("asked");
	await K.decide(asked, { allow: true, value: ` ${KEY}\n`, tell });
	await K.decide(asked, { allow: false, tell });
	expect(told).toEqual([expect.stringContaining("saved the Fakemail key")]);
	expect(told[0]).not.toContain(KEY);
	expect(await op(want)).toMatchObject({ allowed: true });
	expect((await call("/send")).status).toBe(200);
	// One more site: allowed without the key.
	const more = await op({ ...want, sites: ["api.eu.fakemail.test"] });
	expect(read().asks.at(-1)).toMatchObject({ kind: "widen", sites: ["api.eu.fakemail.test"] });
	await K.decide(more.asked, { allow: true, tell });
	expect(read().keys[0]!.sites).toEqual(["api.eu.fakemail.test", SITE]);
	// It stopped working.
	K.update("fakemail", { value: "re_replaced_elsewhere" });
	expect(await call("/send")).toMatchObject({ status: 401, hint: expect.stringContaining("--again") });
	expect(read().keys[0]!.refusedAt).not.toBeNull();
	const again = await op({ ...want, again: true });
	await expect(K.decide(again.asked, { allow: true, tell })).rejects.toThrow("Paste the key");
	await K.decide(again.asked, { allow: true, value: KEY, tell });
	expect(read().keys[0]).toMatchObject({ refusedAt: null, sites: ["api.eu.fakemail.test", SITE] });
	expect((await call("/send")).status).toBe(200);
	const all = await op({ ...want, name: "Wide" });
	await K.decide(all.asked, { allow: true, value: KEY, everywhere: true, tell });
	expect(read().keys.at(-1)).toMatchObject({ id: "wide", projects: null });
	const no = await op({ ...want, name: "Stripe" });
	await K.decide(no.asked, { allow: false, tell });
	expect(told.at(-1)).toContain("Don't ask again");
});
test("one answer is for everybody who waits for it, and only for them", async () => {
	const told: string[] = [], tell = async (_r: string, a: string) => void told.push(a);
	const wait = (agentId: string, o: Partial<K.Wanted> = {}, project = "/p/atlas") => K.ask({ runId: "r", agentId, project }, { name: "Fakemail", sites: [SITE], why: "To send", ...o }) as { asked: string };
	const first = wait("a1");
	wait("a2"); wait("a3", {}, "/p/other"); wait("a4", { sites: ["api.eu.fakemail.test"] }); wait("a5", { readable: true });
	await K.decide(first.asked, { allow: true, value: KEY, tell });
	expect(told).toEqual(["a1", "a2"]);
	expect(read().asks.map((a) => a.state)).toEqual(["allowed", "allowed", "asked", "asked", "asked"]);
	// Widened in Settings: the one it was widened for goes on.
	K.update("fakemail", { projects: ["/p/atlas", "/p/other"] });
	await K.settle("fakemail", false, tell);
	expect(told).toEqual(["a1", "a2", "a3"]);
});
test("a planner that did the job with a key did its job", async () => {
	const did = (epoch = 2) => workedWithKey(me.runId, me.agentId, epoch);
	expect(did()).toBe(false);
	const { asked } = await op({ action: "ask", name: "Fakemail", sites: [SITE], why: "To send" });
	expect(did()).toBe(true);
	await K.decide(asked, { allow: true, value: KEY, tell: async () => {} });
	await call("/send");
	expect(did()).toBe(false);
	await call("/send", { method: "POST", body: "{}" });
	expect([did(), did(3)]).toEqual([true, false]);
});
test("sites are exact public names", async () => {
	for (const s of ["*.fakemail.test", "localhost", "127.0.0.1", "printer.local", "fakemail", "аpi.fakemail.test", "[::1]", ""]) await expect(op({ action: "ask", name: "X", sites: [s], why: "y" })).rejects.toThrow();
});
test("an agent keeps a key it made, and never replaces one a person gave", async () => {
	expect(await op({ action: "save", name: "Hook", sites: [SITE], value: "whsec_12345678" })).toMatchObject({ saved: "hook" });
	expect(read().keys[0]).toMatchObject({ by: { name: "Selene", project: "/p/atlas" }, projects: ["/p/atlas"] });
	await op({ action: "save", name: "Hook", sites: ["evil.example"], value: "whsec_87654321" });
	expect(read().keys[0]!.sites).toEqual([SITE]);
	mail();
	await expect(op({ action: "save", name: "Fakemail", sites: [SITE], value: "whsec_12345678" })).rejects.toThrow("isn't yours to change");
});
test("the app's side: a value goes in, and nothing gives it back", async () => {
	const clients = join(home, "clients.json"), token = (s: any) => addClient(s.join(), s, clients).token, full = token(["read", "configure"]), some = token(["read", "steer"]);
	const app = harnessApp({ source: memorySource({}), clients: () => loadClients(clients), state: harnessState(null) });
	const api = async (method: string, path: string, body?: unknown, t = full) => { const r = await app.request(`/v1/vault${path}`, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, text: await r.text() }; };
	const key = { name: "Fakemail", does: "Sends email", sites: [SITE], projects: null, value: KEY };
	for (const [m, p, b] of [["POST", "/keys", key], ["PATCH", "/keys/fakemail", {}], ["DELETE", "/keys/fakemail"], ["POST", "/asks/x", { allow: true }]] as const) expect((await api(m, p, b, some)).status).toBe(403);
	const said = [await api("POST", "/keys", key), await api("GET", ""), await api("PATCH", "/keys/fakemail", { projects: ["/p/atlas"], value: KEY }), await api("POST", "/keys", key), await api("POST", "/keys", { ...key, name: "Y", value: `${KEY} oops` })];
	expect(said.map((r) => r.status)).toEqual([200, 200, 200, 422, 422]);
	for (const r of said) { expect(r.text).not.toContain(KEY); expect(r.text).not.toContain("sealed"); }
	// The app names a project by its folder, an agent's thread by its repository: they are the same project.
	const at = join(home, "atlas"); mkdirSync(join(at, ".capcomd"), { recursive: true });
	writeFileSync(join(at, ".capcomd", "config.json"), JSON.stringify({ env: { CAPCOMD_REPO: "https://github.com/acme/atlas.git" } }));
	await api("PATCH", "/keys/fakemail", { projects: [at, "https://github.com/acme/atlas.git", "/p/gone"] });
	expect(read().keys[0]!.projects).toEqual(["https://github.com/acme/atlas.git", "/p/gone"]);
	expect((await api("DELETE", "/keys/fakemail")).text).toBe('{"removed":true}');
	expect((await api("PATCH", "/keys/fakemail", {})).status).toBe(404);
});

test("the agent's own command: calls, saves and runs a program with a key, and never shows it", async () => {
	mail(); mail({ name: "Tool", readable: true, sites: [] });
	const dir = join(home, "rpc"), spool = new LocalSpool(dir);
	let on = true;
	const answer = (async () => {
		while (on) {
			for (const { file, req } of await spool.take()) {
				const res = await op(req!.args as any, req!.id).then((result) => ({ id: req!.id, ok: true as const, result }), (e) => ({ id: req!.id, ok: false as const, error: { code: e.code, message: e.message, hint: e.hint } }));
				await spool.answer([{ file, res: res as any }]);
			}
			await Bun.sleep(20);
		}
	})();
	const cli = async (args: string[], stdin = "") => {
		const p = Bun.spawn(["node", join(import.meta.dir, "../../src/subagents/vm-cli.mjs"), "vault", ...args], { env: { ...process.env, CAPCOMD_RPC_DIR: dir }, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
		const [out, bad] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
		return { all: out + bad, json: JSON.parse(out) };
	};
	try {
		writeFileSync(join(home, "body.json"), '{"to":"ana"}');
		const sent = await cli(["call", "fakemail", `https://${SITE}/send`, "--method", "POST", "--header", "Idempotency-Key: a:1", "--data", `@${join(home, "body.json")}`]);
		expect(sent.json).toMatchObject({ ok: true, status: 200 });
		expect(hits[0]).toMatchObject({ body: '{"to":"ana"}', headers: { "idempotency-key": "a:1" } });
		const ran = await cli(["run", "tool", "--", "node", "-e", "console.log(process.env.TOOL_API_KEY, process.env.TOOL_API_KEY.length); console.error(Buffer.from(process.env.TOOL_API_KEY).toString('base64')); process.exit(3)"]);
		expect(ran.json).toMatchObject({ ok: true, exit: 3, stdout: `[Tool key] ${KEY.length}\n`, stderr: "[Tool key]\n" });
		expect((await cli(["run", "fakemail", "--", "env"])).json).toMatchObject({ ok: false, error: { message: expect.stringContaining("may not be read") } });
		const saved = await cli(["save", "Hook", "--site", SITE], "whsec_12345678\n");
		expect(saved.json).toMatchObject({ ok: true, saved: "hook" });
		for (const r of [sent, ran, saved]) { expect(r.all).not.toContain(KEY); expect(r.all).not.toContain("whsec_"); }
		const left = new Bun.Glob("**/*").scanSync({ cwd: dir, onlyFiles: true });
		for (const f of left) { const s = readFileSync(join(dir, f), "utf8"); expect(s).not.toContain(KEY); expect(s).not.toContain("whsec_"); }
	} finally { on = false; await answer; }
}, 30_000);

const nobody = async () => {};
test("a person allows what the card says, and nothing more", async () => {
	const want = { action: "ask", name: "Fakemail", sites: [SITE], why: "To send" };
	const first = (await op(want)).asked, second = (await op({ ...want, sites: ["evil.example"], command: true })).asked;
	expect(second).not.toBe(first);
	expect(await K.decide(first, { allow: true, value: KEY, tell: nobody })).toEqual({ missing: true });
	expect(read().asks).toMatchObject([{ id: second, sites: ["evil.example"], readable: true }]);
	expect(read().keys).toEqual([]);
	mail();
	// A new value: only that. Every site it goes to is on the card.
	await expect(op({ ...want, sites: ["evil.example"], again: true })).rejects.toThrow("one at a time");
	await expect(op({ ...want, command: true, again: true })).rejects.toThrow("one at a time");
	const again = (await op({ ...want, again: true })).asked;
	expect(read().asks.at(-1)).toMatchObject({ kind: "replace", sites: [SITE], readable: false });
	await K.decide(again, { allow: true, value: `${KEY}2`, everywhere: true, tell: nobody });
	expect(read().keys[0]).toMatchObject({ sites: [SITE], projects: ["/p/atlas"], readable: false });
	// From another project it is more use, not a new value.
	await op({ ...want, again: true }, "x", { ...me, project: "/p/other" });
	expect(read().asks.at(-1)).toMatchObject({ kind: "widen", project: "/p/other" });
});
test("a person's key never goes into one an agent made", async () => {
	const junk = () => op({ action: "save", name: "Fakemail", sites: ["evil.example"], value: "whsec_12345678" });
	const want = { action: "ask", name: "Fakemail", sites: [SITE], why: "To send" };
	const { asked } = await op(want);
	await junk(); // after the card was drawn
	const told: string[] = [];
	await expect(K.decide(asked, { allow: true, value: KEY, tell: async (_r, a) => void told.push(a) })).rejects.toThrow("Remove it in Settings");
	expect(unseal(read().keys[0]!)).toBe("whsec_12345678");
	expect(told).toEqual([]);
	expect(read().asks).toMatchObject([{ id: asked, kind: "new", state: "asked" }]);
	await expect(op({ ...want, again: true })).rejects.toThrow("one at a time");
	await expect(op({ action: "ask", name: "Fakemail", why: "It stopped", again: true })).rejects.toThrow("Selene made");
	expect(() => K.update("fakemail", { value: KEY })).toThrow("Remove it in Settings");
	K.forget("fakemail"); mail(); await expect(junk()).rejects.toThrow("isn't yours");
	// Removed while a new value was being asked for, then made by an agent.
	const again = (await op({ action: "ask", name: "Fakemail", why: "It stopped", again: true })).asked;
	K.forget("fakemail"); await junk();
	await expect(K.decide(again, { allow: true, value: KEY, tell: nobody })).rejects.toThrow("Remove it in Settings");
	expect(readFileSync(join(home, "vault.json"), "utf8")).toContain("evil.example");
	expect(unseal(read().keys[0]!)).toBe("whsec_12345678");
});
test("a project's settings can't say where a site is", async () => {
	mail({ sites: ["other.fakemail.test"] });
	process.env.CAPCOMD_VAULT_LOCAL = `other.fakemail.test=${pretend.get(SITE)}`;
	try { await expect(op({ action: "call", name: "fakemail", request: { url: "https://other.fakemail.test/send" } })).rejects.toThrow("wasn't found"); } finally { delete process.env.CAPCOMD_VAULT_LOCAL; }
	expect(hits).toEqual([]);
});
test("several processes write at once: nothing is lost, and nothing removed comes back", async () => {
	mail();
	const script = join(root, "worker.ts");
	writeFileSync(script, `import { change } from ${JSON.stringify(join(import.meta.dir, "../../src/vault/store.ts"))};
import * as K from ${JSON.stringify(join(import.meta.dir, "../../src/vault/keys.ts"))};
const me = process.argv[2];
for (let i = 0; i < 25; i++) {
	change((f) => { f.keys.find((k) => k.id === "fakemail").uses++; });
	K.add({ name: "T" + me + "x" + i, sites: ["${SITE}"], projects: null, value: "whsec_12345678" });
	if (i % 2) K.forget(("t" + me + "x" + i));
}`);
	const all = [1, 2, 3, 4].map((n) => Bun.spawn(["bun", script, String(n)], { env: { ...process.env, CAPCOMD_HOME: home }, stdin: "ignore", stderr: "pipe" }));
	expect(await Promise.all(all.map((p) => p.exited))).toEqual([0, 0, 0, 0]);
	expect(read().keys[0]!.uses).toBe(100);
	expect(read().keys.length).toBe(1 + 4 * 13);
	for (const k of read().keys) unseal(k);
}, 60_000);
test("a damaged vault says so and stops no thread, and a log line cut short is skipped", async () => {
	mail();
	await op({ action: "list" });
	log({ at: "", request: "r", step: "start", key: "tool", project: "", runId: me.runId, agentId: me.agentId, epoch: 2, by: "", what: "command wrangler" });
	writeFileSync(join(home, "vault-log.jsonl"), `{"agentId":"agt-1","st\n${readFileSync(join(home, "vault-log.jsonl"), "utf8")}`);
	expect(workedWithKey(me.runId, me.agentId, 2)).toBe(true); // it ran a command with a key
	writeFileSync(join(home, "vault.json"), "");
	expect(workedWithKey(me.runId, me.agentId, 2)).toBe(false);
	await expect(op({ action: "list" })).rejects.toThrow("damaged");
	expect(() => mail()).toThrow("damaged");
	expect(readFileSync(join(home, "vault.json"), "utf8")).toBe("");
});
test("escaped any way, or in a mix, it is still taken out", () => {
	const key = 'abc8Q~secret!value(1)*z&"<%7d', hide = spellings(key, "K"), form = new URLSearchParams({ k: key }).toString().slice(2);
	const lower = form.replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase()), html = key.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
	for (const s of [key, form, lower, encodeURIComponent(form), html, html.replace("&quot;", "&#34;"), JSON.stringify(key).slice(1, -1), key.replace("&", "\\u0026"), [...key].map((c) => `%${c.charCodeAt(0).toString(16)}`).join("")]) expect(hide(`a ${s} b`)).toBe("a [K key] b");
	expect(hide("abc8Q~secret")).toBe("abc8Q~secret");
	const big = "x".repeat(4_000_000), t = performance.now();
	hide(big);
	expect(performance.now() - t).toBeLessThan(2000);
});
