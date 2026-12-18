// Connect boxd's state machine (capability sandboxes.connect, src/api/boxd-connect.ts), driven through a fake `boxd`
// command-line tool: installed or not, signed in or not, one org or several, a key boxd refuses to make or then rejects,
// cancel, disconnect, a key from the environment, a boxd machine's own credentials, a key given by hand. No account, no
// network, no real key; the keychain and boxd's API are stubs. Engine-free.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoxdConnect, boxdSigninUrl, type ConnectState } from "../../src/api/boxd-connect";
import { BOXD_INSTALL_URL, boxdKeyName, scrub } from "../../src/providers/boxd-account";
import { fakeBoxd, type FakeBoxd } from "../helpers/fake-boxd";

const cleanups: Array<() => void> = [];
/** What a BoxdConnect would otherwise read from the machine: the keychain (none), whether the tool is there and signed in
 *  (as the fake says), boxd's API. A test that leaves one out depends on the machine it runs on. */
const hermetic = (fb: FakeBoxd) => ({ installed: () => existsSync(fb.bin), signedIn: () => fb.has("logged-in"), keyHome: { kind: () => null, set: () => {}, get: () => null, del: () => {} }, validate: async () => true });
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

interface Rig {
	connect: BoxdConnect; fb: FakeBoxd; env: Record<string, string | undefined>; home: string; configPath: string;
	kc: { value: string | null; kind: "macos" | null };
	fetched: string[];
	config(): Record<string, any>;
	/** Poll until a state satisfies `pred`; every distinct state seen on the way (in order). */
	until(pred: (s: ConnectState) => boolean, ms?: number): Promise<{ seen: string[]; last: ConnectState }>;
}
function rig(o: { installed?: boolean; loggedIn?: boolean; startupEnv?: Record<string, string | undefined>; kind?: "macos" | null; machine?: boolean; signinTimeoutMs?: number; script?: string; status?: number; fetchThrows?: boolean; validate?: (k: string) => boolean } = {}): Rig {
	const fb = fakeBoxd({ installed: o.installed ?? true, loggedIn: o.loggedIn ?? false });
	const home = mkdtempSync(join(tmpdir(), "capcomd-boxdconnect-home-"));
	const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin", HOME: home, CAPCOMD_HOME: home, CAPCOMD_BOXD_CLI: fb.bin };
	const kc = { value: null as string | null, kind: (o.kind === undefined ? "macos" : o.kind) as "macos" | null };
	const configPath = join(home, "config.json");
	const fetched: string[] = [];
	const connect = new BoxdConnect({
		env, startupEnv: o.startupEnv ?? {}, configPath, signinTimeoutMs: o.signinTimeoutMs ?? 5000,
		installed: () => existsSync(fb.bin), signedIn: () => fb.has("logged-in"),
		keyHome: { kind: () => kc.kind, set: (k) => { if (!kc.kind) throw new Error("no keychain"); kc.value = k; }, get: () => kc.value, del: () => { kc.value = null; } },
		validate: async (k) => (o.validate ? o.validate(k) : !k.includes("bad")),
		fetch: (async (url: unknown) => { fetched.push(String(url)); if (o.fetchThrows) throw new Error("offline"); return new Response(o.script ?? fb.installer, { status: o.status ?? 200 }); }) as unknown as typeof fetch,
		machine: async () => ({ credentials: !!o.machine }),
	});
	cleanups.push(() => { connect.dispose(); fb.cleanup(); rmSync(home, { recursive: true, force: true }); });
	const until = async (pred: (s: ConnectState) => boolean, ms = 8000) => {
		const seen: string[] = [];
		const end = Date.now() + ms;
		for (;;) {
			const s = await connect.status();
			if (seen[seen.length - 1] !== s.state) seen.push(s.state);
			if (pred(s)) return { seen, last: s };
			if (Date.now() > end) throw new Error(`timed out; saw ${seen.join(" → ")}; last ${JSON.stringify(s)}`);
			await Bun.sleep(15);
		}
	};
	return { connect, fb, env, home, configPath, kc, fetched, until, config: () => (existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {}) };
}
const ok = (r: Awaited<ReturnType<BoxdConnect["start"]>>) => { if (!r.ok) throw new Error(`refused: ${r.message}`); return r.state; };

describe("what is true before anything runs", () => {
	test("idle says whether the boxd tool is installed and signed in, and asking starts no process (a logged-out `boxd auth` starts a sign-in)", async () => {
		const a = rig({ installed: false });
		expect(await a.connect.status()).toEqual({ state: "idle", cli: { installed: false, loggedIn: false } });
		const b = rig({ loggedIn: false });
		expect(await b.connect.status()).toEqual({ state: "idle", cli: { installed: true, loggedIn: false } });
		const c = rig({ loggedIn: true });
		for (let i = 0; i < 5; i++) expect(await c.connect.status()).toEqual({ state: "idle", cli: { installed: true, loggedIn: true } });
		for (const r of [a, b, c]) expect(r.fb.calls()).toEqual([]);
	});

	test("a key capcomd keeps is connected, with whose it is, and the daemon picks it up without a restart", async () => {
		const r = rig({ loggedIn: true });
		ok(await r.connect.start());
		await r.until((x) => x.state === "connected");
		expect(r.config().boxdKey).toBe("keychain");
		// A daemon that starts later (or the keychain was locked at its start): its environment has no key yet.
		const later = new BoxdConnect({ ...hermetic(r.fb), env: r.env, startupEnv: {}, configPath: r.configPath, keyHome: { kind: () => "macos", set: () => {}, get: () => r.kc.value, del: () => {} } });
		delete r.env.BOXD_API_KEY;
		expect(await later.status()).toMatchObject({ state: "connected", storedIn: "keychain", user: "Dev", org: "Alpha" });
		expect((r.env as Record<string, string | undefined>).BOXD_API_KEY).toBe(r.kc.value!);
	});
});

describe("the flow", () => {
	test("signed in, one org: the key is made, checked, kept in the keychain and used by the running daemon", async () => {
		const r = rig({ loggedIn: true });
		const s = ok(await r.connect.start());
		const done = s.state === "connected" ? s : (await r.until((x) => x.state === "connected")).last;
		expect(done).toEqual({ state: "connected", user: "Dev", org: "Alpha", keyName: boxdKeyName(), storedIn: "keychain" });
		// the active org: no --org (the boxd CLI rejects it there)
		expect(r.fb.calls()).toContain(`auth keys create ${boxdKeyName()} --json`);
		expect(r.kc.value).toBe(`bxd_made_${boxdKeyName()}`);
		expect(r.env.BOXD_API_KEY).toBe(r.kc.value!);
		// Connecting changes no default place: capcomd setup's CAPCOMD_SANDBOX is not written.
		expect(r.config()).toEqual({ boxdKey: "keychain", boxdAccount: { user: "Dev", org: "Alpha", keyName: boxdKeyName() } });
		expect(statSync(r.configPath).mode & 0o777).toBe(0o600);
		expect(JSON.stringify(await r.connect.status())).not.toContain("bxd_");
		// The boxd tool never saw the old key's variable (its sign-in speaks for the person).
		expect(r.fb.calls().every((c) => !c.includes("bxd_"))).toBe(true);
	});

	test("already connected: connected at once, nothing run", async () => {
		const r = rig({ loggedIn: true });
		ok(await r.connect.start());
		await r.until((x) => x.state === "connected");
		const before = r.fb.calls().length;
		expect(ok(await r.connect.start()).state).toBe("connected");
		expect(r.fb.calls().length).toBe(before);
	});

	test("the tool is missing: stops at needs-install, and installs only when asked (the URL is fixed)", async () => {
		const r = rig({ installed: false, loggedIn: false });
		expect(ok(await r.connect.start())).toEqual({ state: "needs-install" });
		expect(await r.connect.status()).toEqual({ state: "needs-install" });
		expect(r.fetched).toEqual([]);
		// Said again, without consent, it is still just the question.
		expect(ok(await r.connect.start({})).state).toBe("needs-install");
		expect(r.fetched).toEqual([]);

		const s = ok(await r.connect.start({ installCli: true }));
		expect(s.state).toBe("installing");
		const { seen, last } = await r.until((x) => x.state === "connected" || x.state === "failed");
		expect(seen).toEqual(expect.arrayContaining(["installing", "waiting-for-signin", "making-key", "connected"]));
		expect(last).toMatchObject({ state: "connected", storedIn: "keychain" });
		expect(r.fetched).toEqual([BOXD_INSTALL_URL]);
		expect(existsSync(r.fb.bin)).toBe(true);
	});

	test("not signed in: the browser page is offered (boxd.sh only), then it goes on to the key", async () => {
		const r = rig({ loggedIn: false });
		const s = ok(await r.connect.start());
		expect(s.state).toBe("waiting-for-signin");
		const waiting = (await r.until((x) => x.state === "waiting-for-signin" && !!x.signinUrl)).last;
		expect(waiting.signinUrl).toBe("https://app.boxd.sh/?session=test-session");
		const { last } = await r.until((x) => x.state === "connected" || x.state === "failed");
		expect(last.state).toBe("connected");
		expect(r.fb.calls().filter((c) => c === "auth login").length).toBe(1);
	});

	test("several orgs and none active: asks, then makes the key for the org named (an id or a name)", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("orgs", "multi");
		const s = ok(await r.connect.start());
		expect(s).toEqual({ state: "choose-org", orgs: [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }] });
		expect(await r.connect.status()).toEqual(s);
		expect(r.fb.calls().some((c) => c.includes("keys create"))).toBe(false);

		ok(await r.connect.start({ org: "beta" }));
		const { last } = await r.until((x) => x.state === "connected" || x.state === "failed");
		expect(last).toMatchObject({ state: "connected", org: "Beta" });
		expect(r.fb.calls()).toContain(`auth keys create ${boxdKeyName()} --org org-b --json`);
	});

	test("several orgs, one active: the active one, without asking; an org you're not in fails at the org step", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("orgs", "multi-active");
		ok(await r.connect.start());
		expect((await r.until((x) => x.state === "connected" || x.state === "failed")).last).toMatchObject({ state: "connected", org: "Beta" });

		const w = rig({ loggedIn: true });
		w.fb.set("orgs", "multi");
		expect(ok(await w.connect.start({ org: "Nope" }))).toMatchObject({ state: "failed", step: "org", reason: "You're not in a boxd org named Nope." });
		const none = rig({ loggedIn: true });
		none.fb.set("orgs", "none");
		expect(ok(await none.connect.start())).toMatchObject({ state: "failed", step: "org" });
	});

	test("boxd refuses to make a key: failed at the key step with its reason, and nothing is stored", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("mint", "fail");
		ok(await r.connect.start());
		const { last } = await r.until((x) => x.state === "failed");
		expect(last).toMatchObject({ state: "failed", step: "key" });
		expect(last.reason).toBe("boxd couldn't make a key: error: quota exceeded");
		expect(r.kc.value).toBeNull();
		expect(r.config()).toEqual({});
		expect(r.env.BOXD_API_KEY).toBeUndefined();
		// the failure stays until someone acts: Try again
		expect((await r.connect.status()).state).toBe("failed");
		r.fb.set("mint", "ok");
		ok(await r.connect.start());
		expect((await r.until((x) => x.state === "connected" || x.state === "failed")).last.state).toBe("connected");
	});

	test("a key never reaches a reason, even one boxd printed", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("mint", "leak");
		const s = ok(await r.connect.start());
		const f = s.state === "failed" ? s : (await r.until((x) => x.state === "failed")).last;
		expect(f.reason).toContain("[key]");
		expect(JSON.stringify(f)).not.toContain("supersecret");
		expect(scrub("token bxd_abcd1234 and sk\u001b[31m red")).toBe("token [key] and sk red");
		expect(scrub("x MYSECRETVALUE y", ["MYSECRETVALUE"])).toBe("x [key] y");
	});

	test("a key name already taken in boxd: made again under a suffixed name", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("mint", "exists-once");
		ok(await r.connect.start());
		const { last } = await r.until((x) => x.state === "connected" || x.state === "failed");
		expect(last.state).toBe("connected");
		expect(last.keyName).toMatch(new RegExp(`^${boxdKeyName()}-[0-9a-f]{4}$`));
		expect(r.config().boxdAccount.keyName).toBe(last.keyName!);
	});

	test("boxd makes a key and then rejects it: removed again, failed, nothing stored", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("mint", "bad");
		const s = ok(await r.connect.start());
		const f = s.state === "failed" ? s : (await r.until((x) => x.state === "failed")).last;
		expect(f).toMatchObject({ state: "failed", step: "key" });
		expect(f.reason).toContain("rejected it");
		await Bun.sleep(100);
		expect(r.fb.calls()).toContain(`auth keys rm ${boxdKeyName()}`);
		expect(r.kc.value).toBeNull();
		expect(r.config()).toEqual({});
	});

	test("not signed in: `boxd auth --json` is never run before the sign-in (it would start one of its own)", async () => {
		const r = rig({ loggedIn: false });
		ok(await r.connect.start());
		await r.until((x) => x.state === "connected" || x.state === "failed");
		const calls = r.fb.calls();
		expect(calls.indexOf("auth login")).toBeGreaterThanOrEqual(0);
		expect(calls.indexOf("auth --json")).toBeGreaterThan(calls.indexOf("auth login"));
		expect(r.fb.has("signins.log")).toBe(false);
	});

	test("a sign-in on file that has expired: the sign-in boxd then starts is what is shown, and what fails if it isn't finished", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("orgs", "stale");
		ok(await r.connect.start());
		const { seen, last } = await r.until((x) => x.state === "failed");
		expect(seen).toContain("waiting-for-signin");
		expect(last).toMatchObject({ state: "failed", step: "signin" });
		expect(last.reason).toContain("doesn't show you as signed in");
		expect(r.kc.value).toBeNull();
	});

	test("sign-in fails, or is not finished in time: failed at the signin step", async () => {
		const r = rig({ loggedIn: false });
		r.fb.set("login", "fail");
		const s = ok(await r.connect.start());
		const f = s.state === "failed" ? s : (await r.until((x) => x.state === "failed")).last;
		expect(f).toMatchObject({ step: "signin" });
		expect(f.reason).toBe("Sign-in didn't finish: error: sign-in was denied.");

		const t = rig({ loggedIn: false, signinTimeoutMs: 400 });
		t.fb.set("login", "hang");
		ok(await t.connect.start());
		const tl = (await t.until((x) => x.state === "failed")).last;
		expect(tl).toEqual({ state: "failed", step: "signin", reason: "Sign-in took longer than 5 minutes. Try again." });
	});

	test("no keychain: the key goes to a 0600 credentials file instead of being lost", async () => {
		const r = rig({ loggedIn: true, kind: null });
		ok(await r.connect.start());
		const { last } = await r.until((x) => x.state === "connected" || x.state === "failed");
		expect(last).toMatchObject({ state: "connected", storedIn: "file" });
		const file = join(r.home, "credentials");
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ BOXD_API_KEY: `bxd_made_${boxdKeyName()}` });
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(r.config().boxdKey).toBe("file");
	});

	test("settings are off: nowhere to keep a key, so none is made to be lost (it is removed again)", async () => {
		const fb = fakeBoxd({ loggedIn: true });
		const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin", HOME: fb.dir, CAPCOMD_HOME: fb.dir, CAPCOMD_BOXD_CLI: fb.bin };
		const c = new BoxdConnect({ ...hermetic(fb), env, startupEnv: {}, configPath: null });
		cleanups.push(() => { c.dispose(); fb.cleanup(); });
		const s = ok(await c.start());
		const f = s.state === "failed" ? s : (await (async () => { for (let i = 0; i < 300; i++) { const x = await c.status(); if (x.state === "failed") return x; await Bun.sleep(15); } throw new Error("never failed"); })());
		expect(f).toMatchObject({ state: "failed", step: "key" });
		expect(env.BOXD_API_KEY).toBeUndefined();
		await Bun.sleep(100);
		expect(fb.calls().some((x) => x.startsWith("auth keys rm"))).toBe(true);
	});
});

describe("the installer", () => {
	const failed = async (r: Rig) => { const s = ok(await r.connect.start({ installCli: true })); return s.state === "failed" ? s : (await r.until((x) => x.state === "failed")).last; };

	test("a download that fails, an answer that isn't a script, an installer that fails: failed at the install step", async () => {
		expect(await failed(rig({ installed: false, status: 503 }))).toMatchObject({ step: "install", reason: expect.stringContaining("boxd.sh answered 503") });
		expect(await failed(rig({ installed: false, fetchThrows: true }))).toMatchObject({ step: "install", reason: expect.stringContaining("Couldn't reach boxd.sh") });
		expect(await failed(rig({ installed: false, script: "<html>not a script</html>" }))).toMatchObject({ step: "install", reason: "boxd.sh didn't send an installer. Try again later." });
		expect(await failed(rig({ installed: false, script: "#!/bin/sh\necho 'disk is full' >&2\nexit 3\n" }))).toMatchObject({ step: "install", reason: "The boxd installer failed: disk is full." });
		// installed, but not where capcomd looks
		const r = rig({ installed: false, script: "#!/bin/sh\nexit 0\n" });
		expect(await failed(r)).toMatchObject({ step: "install", reason: expect.stringContaining("can't find it") });
	});

	test("cancel while it installs kills it", async () => {
		const r = rig({ installed: false });
		const pidFile = join(r.fb.dir, "install.pid");
		const c = new BoxdConnect({ ...hermetic(r.fb), env: r.env, startupEnv: {}, configPath: r.configPath, fetch: (async () => new Response(`#!/bin/sh\necho $$ > ${pidFile}.tmp\nmv ${pidFile}.tmp ${pidFile}\nexec sleep 30\n`)) as unknown as typeof fetch });
		cleanups.push(() => c.dispose());
		expect(ok(await c.start({ installCli: true })).state).toBe("installing");
		for (let i = 0; i < 100 && !existsSync(pidFile); i++) await Bun.sleep(20);
		const pid = Number(readFileSync(pidFile, "utf8"));
		expect(await c.cancel()).toEqual({ state: "idle", cli: { installed: false, loggedIn: false } });
		await gone(pid);
	});
});

const gone = async (pid: number) => {
	for (let i = 0; i < 150; i++) { try { process.kill(pid, 0); } catch { return; } await Bun.sleep(20); }
	throw new Error(`process ${pid} is still running`);
};

describe("cancel, one flow at a time, shutdown", () => {
	test("cancel during sign-in kills the tool and returns to idle; a failed state is forgotten by cancel too", async () => {
		const r = rig({ loggedIn: false });
		r.fb.set("login", "hang");
		expect(ok(await r.connect.start()).state).toBe("waiting-for-signin");
		for (let i = 0; i < 100 && !r.fb.has("login.pid"); i++) await Bun.sleep(20);
		const pid = Number(readFileSync(join(r.fb.dir, "login.pid"), "utf8"));
		const s = await r.connect.cancel();
		expect(s).toEqual({ state: "idle", cli: { installed: true, loggedIn: false } });
		await gone(pid);
		// nothing comes back from the dead flow
		await Bun.sleep(100);
		expect((await r.connect.status()).state).toBe("idle");
		expect(r.kc.value).toBeNull();

		r.fb.set("mint", "fail"); r.fb.set("login", "ok");
		ok(await r.connect.start());
		await r.until((x) => x.state === "failed");
		expect((await r.connect.cancel()).state).toBe("idle");
	});

	test("a second start while one runs returns that flow: one sign-in, and disconnect or a given key wait", async () => {
		const r = rig({ loggedIn: false });
		r.fb.set("login", "hang");
		const [a, b] = await Promise.all([r.connect.start(), r.connect.start()]);
		expect(ok(a).state).toBe("waiting-for-signin");
		expect(ok(b).state).toBe("waiting-for-signin");
		for (let i = 0; i < 100 && !r.fb.calls().includes("auth login"); i++) await Bun.sleep(20);
		expect(r.fb.calls().filter((c) => c === "auth login").length).toBe(1);
		const d = await r.connect.disconnect();
		expect(d).toMatchObject({ ok: false, status: 409, code: "conflict" });
		const k = await r.connect.putKey("bxd_whatever1");
		expect(k).toMatchObject({ ok: false, status: 409 });
	});

	test("polling while a flow runs starts nothing", async () => {
		const r = rig({ loggedIn: false });
		r.fb.set("login", "hang");
		ok(await r.connect.start());
		for (let i = 0; i < 100 && !r.fb.calls().includes("auth login"); i++) await Bun.sleep(20);
		const before = r.fb.calls().length;
		for (let i = 0; i < 20; i++) await r.connect.status();
		expect(r.fb.calls().length).toBe(before);
	});

	test("dispose (the daemon stops) kills the child", async () => {
		const r = rig({ loggedIn: false });
		r.fb.set("login", "hang");
		ok(await r.connect.start());
		for (let i = 0; i < 100 && !r.fb.has("login.pid"); i++) await Bun.sleep(20);
		const pid = Number(readFileSync(join(r.fb.dir, "login.pid"), "utf8"));
		r.connect.dispose();
		await gone(pid);
	});

	test("cancel while the key is being made: what boxd made is removed again, nothing is kept", async () => {
		const r = rig({ loggedIn: true });
		r.fb.set("mint", "ok");
		ok(await r.connect.start());
		const s = await r.connect.cancel();
		expect(s.state === "idle" || s.state === "connected").toBe(true);
		if (s.state === "idle") { await Bun.sleep(400); expect(r.kc.value).toBeNull(); }
	});
});

describe("disconnect", () => {
	const connected = async (o: Parameters<typeof rig>[0] = {}) => {
		const r = rig({ loggedIn: true, ...o });
		ok(await r.connect.start());
		await r.until((x) => x.state === "connected");
		return r;
	};

	test("forgets the key: keychain, config and the running daemon's environment", async () => {
		const r = await connected();
		const d = await r.connect.disconnect();
		expect(d).toMatchObject({ ok: true, state: { state: "idle" } });
		expect(r.kc.value).toBeNull();
		expect(r.config()).toEqual({});
		expect(r.env.BOXD_API_KEY).toBeUndefined();
		expect(r.fb.calls().some((c) => c.startsWith("auth keys rm"))).toBe(false);
		// again: nothing to do, still fine
		expect(await r.connect.disconnect()).toMatchObject({ ok: true, state: { state: "idle" } });
	});

	test("with revoke: the key is also removed in boxd, by name", async () => {
		const r = await connected();
		const d = await r.connect.disconnect({ revoke: true });
		expect(d.ok).toBe(true);
		expect(r.fb.calls()).toContain(`auth keys rm ${boxdKeyName()}`);
		expect(r.kc.value).toBeNull();
	});

	test("revoke that boxd can't do: 503, and the key stays connected", async () => {
		const r = await connected();
		r.fb.set("rm", "fail");
		const d = await r.connect.disconnect({ revoke: true });
		expect(d).toMatchObject({ ok: false, status: 503, code: "unavailable" });
		expect(r.kc.value).not.toBeNull();
		expect((await r.connect.status()).state).toBe("connected");
		// without revoking, it goes
		expect((await r.connect.disconnect()).ok).toBe(true);
	});

	test("a key given by hand has no name to revoke: 422 for revoke, fine without", async () => {
		const r = rig({ loggedIn: true });
		ok(await r.connect.putKey("bxd_handmade1"));
		expect(await r.connect.disconnect({ revoke: true })).toMatchObject({ ok: false, status: 422, field: "revoke" });
		expect((await r.connect.disconnect()).ok).toBe(true);
		expect(r.kc.value).toBeNull();
	});

	test("a key from the environment capcomd started with is reported and never removed", async () => {
		const r = rig({ loggedIn: true, startupEnv: { BOXD_API_KEY: "bxd_from_env_1" } });
		r.env.BOXD_API_KEY = "bxd_from_env_1";
		expect(await r.connect.status()).toEqual({ state: "connected", user: null, org: null, keyName: null, storedIn: "environment" });
		const d = await r.connect.disconnect({ revoke: true });
		expect(d).toMatchObject({ ok: false, status: 409, code: "conflict" });
		expect(!d.ok && d.message).toContain("BOXD_API_KEY");
		expect(r.env.BOXD_API_KEY).toBe("bxd_from_env_1");
		// Connect finds it connected and runs nothing; a given key is refused (the environment wins)
		expect(ok(await r.connect.start()).state).toBe("connected");
		expect(await r.connect.putKey("bxd_another_1")).toMatchObject({ ok: false, status: 409 });
		expect(r.fb.calls()).toEqual([]);
		expect(r.kc.value).toBeNull();
	});

	test("inside a boxd machine with its own credentials: storedIn machine, nothing to disconnect", async () => {
		const r = rig({ machine: true });
		expect(await r.connect.status()).toEqual({ state: "connected", user: null, org: null, keyName: null, storedIn: "machine" });
		expect(await r.connect.disconnect()).toMatchObject({ ok: false, status: 409 });
		expect(r.fb.calls()).toEqual([]);
	});
});

describe("a key given by hand (PUT …/key)", () => {
	test("checked with boxd first: a rejected key stores nothing", async () => {
		const r = rig({ loggedIn: false });
		const k = await r.connect.putKey("bxd_bad_one_1");
		expect(k).toMatchObject({ ok: false, status: 422, code: "invalid", field: "key", message: "boxd rejected that key. Check it and try again." });
		expect(JSON.stringify(k)).not.toContain("bxd_bad");
		expect(r.kc.value).toBeNull();
		expect(r.config()).toEqual({});
		expect(r.env.BOXD_API_KEY).toBeUndefined();
		for (const junk of ["", "  ", "bxd short", "x".repeat(600), "bxd_a\nb_c_d_e"]) expect(await r.connect.putKey(junk)).toMatchObject({ ok: false, status: 422 });
		expect(await r.connect.putKey(42)).toMatchObject({ ok: false, status: 422 });
	});

	test("a good key is kept like a made one, replaces a stored one, and is used at once", async () => {
		const r = rig({ loggedIn: true });
		ok(await r.connect.start());
		await r.until((x) => x.state === "connected");
		const k = await r.connect.putKey("  bxd_mine_12345  ");
		expect(k).toEqual({ ok: true, state: { state: "connected", user: null, org: null, keyName: null, storedIn: "keychain" } });
		expect(r.kc.value).toBe("bxd_mine_12345");
		expect(r.env.BOXD_API_KEY).toBe("bxd_mine_12345");
		expect(r.config()).toEqual({ boxdKey: "keychain" });
		expect(JSON.stringify(k)).not.toContain("bxd_mine");
	});
});

describe("boxdSigninUrl", () => {
	test("only boxd.sh pages over https are offered", () => {
		expect(boxdSigninUrl("use this URL:\n  https://app.boxd.sh/?session=abc\n")).toBe("https://app.boxd.sh/?session=abc");
		expect(boxdSigninUrl("https://boxd.sh/login")).toBe("https://boxd.sh/login");
		expect(boxdSigninUrl("http://app.boxd.sh/x")).toBeNull();
		expect(boxdSigninUrl("https://evil.example.com/ https://boxd.sh.evil.com/ https://user:pw@app.boxd.sh/")).toBeNull();
		expect(boxdSigninUrl("https://evil.example.com/ then https://app.boxd.sh/ok")).toBe("https://app.boxd.sh/ok");
	});
});
