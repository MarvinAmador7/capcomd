// Connect boxd over the API (capability sandboxes.connect): GET/POST/DELETE /v1/sandboxes/boxd/connect, POST …/cancel and
// PUT /v1/sandboxes/boxd/key: the configure scope on every route, the bodies, the answers, the key nowhere in any of them, and
// the boxd place becoming usable the moment the key is kept (no restart). A fake `boxd` stands in for the CLI; the
// keychain and boxd's API are stubs. Engine-free: the memory source.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addClient, loadClients } from "../../src/api/clients";
import { BoxdConnectState, CAPABILITY_NAMES } from "../../src/api/contract";
import { harnessApp } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";
import { BoxdConnect } from "../../src/api/boxd-connect";
import { sandboxAvailable } from "../../src/api/run-options";
import { boxdKeyName } from "../../src/providers/boxd-account";
import { fakeBoxd } from "../helpers/fake-boxd";
import spec from "../../openapi/capcomd.json";

const dir = mkdtempSync(join(tmpdir(), "capcomd-boxdroutes-"));
const cpath = join(dir, "clients.json");
const configurer = addClient("menubar", ["read", "steer", "approve", "configure"], cpath);
const steerer = addClient("steerer", ["read", "steer", "approve"], cpath);
const cleanups: Array<() => void> = [() => rmSync(dir, { recursive: true, force: true })];
afterAll(() => { for (const c of cleanups.splice(0)) c(); });

function setup(o: { loggedIn?: boolean; installed?: boolean; startupEnv?: Record<string, string> } = {}) {
	const fb = fakeBoxd({ installed: o.installed ?? true, loggedIn: o.loggedIn ?? true });
	const home = mkdtempSync(join(dir, "home-"));
	const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin", HOME: home, CAPCOMD_HOME: home, CAPCOMD_BOXD_CLI: fb.bin };
	let kc: string | null = null;
	const fetched: string[] = [];
	const boxdConnect = new BoxdConnect({
		env, startupEnv: o.startupEnv ?? {}, configPath: join(home, "config.json"), installed: () => existsSync(fb.bin), signedIn: () => fb.has("logged-in"), validate: async (k) => !k.includes("bad"),
		keyHome: { kind: () => "macos", set: (k) => { kc = k; }, get: () => kc, del: () => { kc = null; } },
		fetch: (async (u: unknown) => { fetched.push(String(u)); return new Response(fb.installer); }) as unknown as typeof fetch,
	});
	cleanups.push(() => { boxdConnect.dispose(); fb.cleanup(); });
	const src = memorySource({ surface: { env: { CAPCOMD_NO_CONFIG: "1" }, availability: async (name) => ({ ...(await sandboxAvailable(name, env)), default: false }) } });
	const app = harnessApp({ source: src, clients: () => loadClients(cpath), state: harnessState(null), pollMs: 20, boxdConnect });
	const bodies: string[] = [], states: string[] = [];
	const req = async (method: string, p: string, body?: unknown, token = configurer.token) => {
		const r = await app.request(p, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
		const text = await r.text();
		bodies.push(text);
		if (r.status === 200 && p.startsWith("/v1/sandboxes/boxd/")) states.push(text);
		return { status: r.status, body: text ? JSON.parse(text) : null };
	};
	const poll = async (pred: (b: any) => boolean) => {
		for (let i = 0; i < 400; i++) { const r = await req("GET", "/v1/sandboxes/boxd/connect"); if (pred(r.body)) return r.body; await Bun.sleep(15); }
		throw new Error(`never reached: ${JSON.stringify((await req("GET", "/v1/sandboxes/boxd/connect")).body)}`);
	};
	return { app, fb, env, home, fetched, bodies, states, req, poll, key: () => kc };
}
const ROUTES: Array<[string, string, unknown?]> = [
	["GET", "/v1/sandboxes/boxd/connect"], ["POST", "/v1/sandboxes/boxd/connect", {}], ["POST", "/v1/sandboxes/boxd/connect/cancel"],
	["DELETE", "/v1/sandboxes/boxd/connect", {}], ["PUT", "/v1/sandboxes/boxd/key", { key: "bxd_some_key_1" }],
];

describe("Connect boxd routes", () => {
	test("advertised and published; every route needs the configure scope, GET too", async () => {
		expect(CAPABILITY_NAMES).toContain("sandboxes.connect");
		const paths = (spec as any).paths;
		expect(Object.keys(paths["/v1/sandboxes/boxd/connect"]).sort()).toEqual(["delete", "get", "post"]);
		expect(paths["/v1/sandboxes/boxd/connect/cancel"].post).toBeTruthy();
		expect(paths["/v1/sandboxes/boxd/key"].put).toBeTruthy();
		const s = setup();
		for (const [m, p, b] of ROUTES) {
			expect((await s.req(m, p, b, steerer.token)).status).toBe(403);
			expect((await s.req(m, p, b, "bogus-token")).status).toBe(401);
		}
		expect(s.fb.calls()).toEqual([]);
		expect(s.key()).toBeNull();
	});

	test("the state shape: not connected says what the tool is; every answer fits the contract", async () => {
		const s = setup({ loggedIn: false });
		const r = await s.req("GET", "/v1/sandboxes/boxd/connect");
		expect(r).toEqual({ status: 200, body: { state: "idle", cli: { installed: true, loggedIn: false } } });
		for (const b of s.states) expect(BoxdConnectState.safeParse(JSON.parse(b)).success).toBe(true);
	});

	test("connect from the start, with the tool signed in: connected, the key never in an answer, the place usable at once", async () => {
		const s = setup();
		expect((await s.req("GET", "/v1/sandboxes")).body.sandboxes.find((x: any) => x.name === "boxd")).toMatchObject({ available: false });
		const start = await s.req("POST", "/v1/sandboxes/boxd/connect", {});
		expect(start.status).toBe(200);
		const done = await s.poll((b) => b.state === "connected" || b.state === "failed");
		expect(done).toEqual({ state: "connected", user: "Dev", org: "Alpha", keyName: boxdKeyName(), storedIn: "keychain" });
		// No restart: the place the daemon lists is usable as soon as the key is kept.
		expect((await s.req("GET", "/v1/sandboxes")).body.sandboxes.find((x: any) => x.name === "boxd")).toMatchObject({ available: true, reason: null });
		expect(s.env.BOXD_API_KEY).toBe(s.key()!);
		for (const b of s.bodies) expect(b).not.toContain("bxd_");
		for (const b of s.states) expect(BoxdConnectState.safeParse(JSON.parse(b)).success).toBe(true);
	});

	test("the whole walk: missing tool, consent, sign-in, two orgs, the key; then disconnect with revoke", async () => {
		const s = setup({ installed: false, loggedIn: false });
		s.fb.set("orgs", "multi");
		expect((await s.req("POST", "/v1/sandboxes/boxd/connect")).body).toEqual({ state: "needs-install" });
		expect(s.fetched).toEqual([]);
		expect((await s.req("POST", "/v1/sandboxes/boxd/connect", { installCli: true })).body.state).toBe("installing");
		const choose = await s.poll((b) => b.state === "choose-org" || b.state === "failed");
		expect(choose).toEqual({ state: "choose-org", orgs: [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }] });
		expect(s.fetched).toEqual(["https://boxd.sh/downloads/install.sh"]);
		expect((await s.req("POST", "/v1/sandboxes/boxd/connect", { org: "org-b" })).status).toBe(200);
		expect(await s.poll((b) => b.state === "connected" || b.state === "failed")).toMatchObject({ state: "connected", org: "Beta" });

		const gone = await s.req("DELETE", "/v1/sandboxes/boxd/connect", { revoke: true });
		expect(gone.status).toBe(200);
		expect(gone.body.state).toBe("idle");
		expect(s.fb.calls()).toContain(`auth keys rm ${boxdKeyName()}`);
		expect(s.key()).toBeNull();
		expect(s.env.BOXD_API_KEY).toBeUndefined();
		expect((await s.req("GET", "/v1/sandboxes")).body.sandboxes.find((x: any) => x.name === "boxd")).toMatchObject({ available: false });
	});

	test("cancel, and a failure with its reason", async () => {
		const s = setup({ loggedIn: false });
		s.fb.set("login", "hang");
		expect((await s.req("POST", "/v1/sandboxes/boxd/connect")).body.state).toBe("waiting-for-signin");
		const w = await s.poll((b) => !!b.signinUrl);
		expect(w.signinUrl).toBe("https://app.boxd.sh/?session=test-session");
		expect((await s.req("POST", "/v1/sandboxes/boxd/connect/cancel")).body).toEqual({ state: "idle", cli: { installed: true, loggedIn: false } });
		s.fb.set("login", "fail");
		await s.req("POST", "/v1/sandboxes/boxd/connect");
		expect(await s.poll((b) => b.state === "failed")).toEqual({ state: "failed", step: "signin", reason: "Sign-in didn't finish: error: sign-in was denied." });
	});

	test("bodies are checked: 422 invalid with the field", async () => {
		const s = setup();
		expect((await s.req("POST", "/v1/sandboxes/boxd/connect", "{nope")).status).toBe(422);
		expect(await s.req("POST", "/v1/sandboxes/boxd/connect", { installCli: "yes" })).toMatchObject({ status: 422, body: { code: "invalid", field: "installCli" } });
		expect(await s.req("DELETE", "/v1/sandboxes/boxd/connect", { revoke: 1 })).toMatchObject({ status: 422, body: { field: "revoke" } });
		expect(await s.req("PUT", "/v1/sandboxes/boxd/key", {})).toMatchObject({ status: 422, body: { field: "key" } });
		expect((await s.req("PUT", "/v1/sandboxes/boxd/key")).status).toBe(422);
		expect(s.fb.calls()).toEqual([]);
	});

	test("PUT …/key: a rejected key is a clear 422 and stores nothing; a good one connects", async () => {
		const s = setup({ loggedIn: false });
		const bad = await s.req("PUT", "/v1/sandboxes/boxd/key", { key: "bxd_bad_key_1" });
		expect(bad).toMatchObject({ status: 422, body: { code: "invalid", field: "key", message: "boxd rejected that key. Check it and try again." } });
		expect(JSON.stringify(bad.body)).not.toContain("bxd_bad");
		expect(s.key()).toBeNull();
		expect((await s.req("GET", "/v1/sandboxes/boxd/connect")).body.state).toBe("idle");
		const good = await s.req("PUT", "/v1/sandboxes/boxd/key", { key: "bxd_good_key_1" });
		expect(good).toEqual({ status: 200, body: { state: "connected", user: null, org: null, keyName: null, storedIn: "keychain" } });
		expect(s.key()).toBe("bxd_good_key_1");
		expect(s.bodies.join("\n")).not.toContain("bxd_good");
	});

	test("a key from the daemon's own environment is reported, and disconnect refuses with a reason (409)", async () => {
		const s = setup({ startupEnv: { BOXD_API_KEY: "bxd_env_key_1" } });
		s.env.BOXD_API_KEY = "bxd_env_key_1";
		expect((await s.req("GET", "/v1/sandboxes/boxd/connect")).body).toEqual({ state: "connected", user: null, org: null, keyName: null, storedIn: "environment" });
		const d = await s.req("DELETE", "/v1/sandboxes/boxd/connect");
		expect(d.status).toBe(409);
		expect(d.body).toMatchObject({ code: "conflict" });
		expect(d.body.message).toContain("BOXD_API_KEY");
		expect(s.env.BOXD_API_KEY).toBe("bxd_env_key_1");
		expect(s.bodies.join("\n")).not.toContain("bxd_env_key");
	});
});
