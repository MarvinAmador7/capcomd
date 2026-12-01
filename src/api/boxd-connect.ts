// Connect boxd (capability sandboxes.connect): the app's one button from "Cloud needs a boxd key" to a working key.
// `capcomd setup` does the same in a terminal; this is its non-interactive twin, run by the daemon (which is what holds
// the key: it runs in the background, with no terminal). The steps, each one a state the app draws and polls:
//
//   idle ──connect──▶ needs-install ──connect {installCli}──▶ installing ─┐
//                          (the CLI is missing)                            ▼
//        waiting-for-signin (`boxd auth login`; opens the browser itself) ─▶ choose-org (several orgs, none active)
//                                                                              │ connect {org}
//        making-key (`boxd auth keys create`, validated with boxd, kept in the keychain or a 0600 file) ◀─┘
//                          ▼
//                      connected          failed {reason, step} from any step; cancel returns to idle
//
// One flow at a time per daemon. The installer runs only when a request says `installCli` (and never from a URL a request
// gave); a child process is killed on cancel and when the daemon stops. The key is never returned, logged, put in a
// message or passed on a command line (it goes to the keychain on stdin, as `capcomd setup` does). Shared with setup:
// src/providers/boxd-account.ts.
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
	BOXD_INSTALL_URL, boxdBin, boxdInstalled, boxdKeyName, boxdSignedIn, credentialsPath, forgetBoxdKey, keepBoxdKey, mintArgs, parseBoxdAuth, parseMinted, realKeyHome, recordBoxdKey, revokeArgs, scrub,
	storedBoxd, validBoxdKey, type BoxdOrg, type KeyHome,
} from "../providers/boxd-account";
import { userConfigPath } from "../config/store";

type Env = Record<string, string | undefined>;

export type ConnectStep = "install" | "signin" | "org" | "key";
export type StoredIn = "keychain" | "file" | "environment" | "machine";
/** The connect state as the API serves it (contract BoxdConnectState): `state`, and the fields that state has. */
export interface ConnectState {
	state: "idle" | "needs-install" | "installing" | "waiting-for-signin" | "choose-org" | "making-key" | "connected" | "failed";
	/** idle: whether the boxd tool is installed and signed in. */
	cli?: { installed: boolean; loggedIn: boolean };
	/** choose-org */
	orgs?: Array<{ id: string; name: string }>;
	/** waiting-for-signin: the boxd.sh page boxd opened (or tried to), for "Open again"; absent until boxd prints it. */
	signinUrl?: string;
	/** making-key: the org and the key's name. connected: whose, and the key's name (null for a key given by hand). */
	org?: string | null;
	keyName?: string | null;
	user?: string | null;
	storedIn?: StoredIn;
	/** failed */
	reason?: string;
	step?: ConnectStep;
}

export interface ConnectOptions { installCli?: boolean; org?: string }
export type Refused = { ok: false; status: 409 | 422 | 503; code: "conflict" | "invalid" | "unavailable"; message: string; field?: string };
export type ConnectOutcome = Refused | { ok: true; state: ConnectState };

// ---- processes ----
export interface Ran { code: number | null; out: string; err: string; timedOut: boolean; aborted: boolean; spawnError?: string }
export interface Proc { done: Promise<Ran>; kill(): void }
export type Spawn = (cmd: string, args: string[], o: { env: Env; timeoutMs: number; stdin?: string; onData?: (chunk: string) => void }) => Proc;

const live = new Set<Proc & { child: ChildProcess }>();
let exitHook = false;
/** Run `cmd` without blocking, killable (SIGTERM, then SIGKILL after 2 s), with its output kept (the last 64 KB). Every one
 *  still running when the daemon exits is killed. */
export const spawnProc: Spawn = (cmd, args, o) => {
	if (!exitHook) { exitHook = true; process.on("exit", () => { for (const p of live) { try { p.child.kill("SIGKILL"); } catch { /* gone */ } } }); }
	let child: ChildProcess;
	try { child = nodeSpawn(cmd, args, { env: Object.fromEntries(Object.entries(o.env).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv, stdio: [o.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"] }); } catch (e) {
		return { kill() {}, done: Promise.resolve({ code: null, out: "", err: "", timedOut: false, aborted: false, spawnError: (e as Error).message }) };
	}
	let out = "", err = "", timedOut = false, aborted = false, killer: ReturnType<typeof setTimeout> | undefined;
	const keep = (s: string, add: string) => (s + add).slice(-64 * 1024);
	child.stdout?.on("data", (b: Buffer) => { const t = b.toString("utf8"); out = keep(out, t); o.onData?.(t); });
	child.stderr?.on("data", (b: Buffer) => { const t = b.toString("utf8"); err = keep(err, t); o.onData?.(t); });
	if (o.stdin !== undefined) { child.stdin?.on("error", () => {}); child.stdin?.end(o.stdin); }
	const stop = () => { try { child.kill("SIGTERM"); } catch { /* gone */ } killer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 2000); };
	const timer = setTimeout(() => { timedOut = true; stop(); }, o.timeoutMs);
	const handle = { child, kill() { if (!aborted) { aborted = true; stop(); } }, done: null as unknown as Promise<Ran> };
	live.add(handle);
	handle.done = new Promise<Ran>((resolve) => {
		let spawnError: string | undefined, over = false;
		const done = (code: number | null) => { if (over) return; over = true; clearTimeout(timer); clearTimeout(killer); live.delete(handle); resolve({ code, out, err, timedOut, aborted, ...(spawnError ? { spawnError } : {}) }); };
		// A program that can't start (not installed) is an error with no process behind it: no close follows on every runtime.
		child.on("error", (e) => { spawnError = (e as Error).message; if (child.pid === undefined) done(null); });
		child.on("close", (code) => done(code));
	});
	return handle;
};

/** What a sign-in page may be: boxd's own, over https (anything else boxd prints is not offered to be opened). */
export function boxdSigninUrl(text: string): string | null {
	for (const m of text.matchAll(/https:\/\/[^\s"'<>)\]]+/g)) {
		try {
			const u = new URL(m[0]);
			if (u.protocol === "https:" && !u.username && !u.password && (u.hostname === "boxd.sh" || u.hostname.endsWith(".boxd.sh"))) return u.toString();
		} catch { /* not a URL */ }
	}
	return null;
}

export const SIGNIN_TIMEOUT_MS = 5 * 60_000;
export const INSTALL_TIMEOUT_MS = 3 * 60_000;
const MINT_TIMEOUT_MS = 30_000;
const INSTALL_SCRIPT_MAX = 2 * 1024 * 1024;

export interface BoxdConnectDeps {
	/** The daemon's environment, where the stored key is put and read back (process.env). */
	env?: Env;
	/** The environment the daemon started with, before capcomd's settings filled it in (src/utils/startup-env.ts): a
	 *  BOXD_API_KEY there is one the person set, which capcomd never replaces or removes. */
	startupEnv?: Env;
	spawn?: Spawn;
	fetch?: typeof fetch;
	validate?: (key: string) => Promise<boolean>;
	keyHome?: KeyHome;
	/** The user config the key's whereabouts are written to; null: settings are off (nowhere to keep a key). */
	configPath?: string | null;
	/** Inside a boxd machine with credentials of its own. */
	machine?: () => Promise<{ credentials: boolean }>;
	/** Is the boxd tool there, and is anyone signed in to it? Local reads, no process (the defaults read the tool's files). */
	installed?: () => boolean;
	signedIn?: () => boolean;
	signinTimeoutMs?: number;
	installTimeoutMs?: number;
}

interface Flow { aborted: boolean; procs: Set<Proc>; first: () => void; firstDone: Promise<void> }
type Connection = { storedIn: StoredIn; user: string | null; org: string | null; keyName: string | null };

export class BoxdConnect {
	private flow: Flow | null = null;
	private current: ConnectState | null = null;
	/** The state a flow stopped in and waits there: needs-install, choose-org, failed. */
	private parked: ConnectState | null = null;
	/** A disconnect or a given key under way (one at a time, and never beside a flow). */
	private working = false;
	private envReadFailedAt = 0;
	private readonly d: Required<Pick<BoxdConnectDeps, "env" | "startupEnv" | "spawn" | "fetch" | "validate" | "keyHome" | "signinTimeoutMs" | "installTimeoutMs" | "installed" | "signedIn">> & Pick<BoxdConnectDeps, "machine"> & { configPath: () => string | null };

	constructor(deps: BoxdConnectDeps = {}) {
		const env = deps.env ?? process.env;
		this.d = {
			env, startupEnv: deps.startupEnv ?? { ...env }, spawn: deps.spawn ?? spawnProc, fetch: deps.fetch ?? fetch, validate: deps.validate ?? validBoxdKey, keyHome: deps.keyHome ?? realKeyHome,
			installed: deps.installed ?? (() => boxdInstalled(env)), signedIn: deps.signedIn ?? (() => boxdSignedIn(env)),
			signinTimeoutMs: deps.signinTimeoutMs ?? SIGNIN_TIMEOUT_MS, installTimeoutMs: deps.installTimeoutMs ?? INSTALL_TIMEOUT_MS, machine: deps.machine,
			configPath: () => (deps.configPath !== undefined ? deps.configPath : env.CAPCOMD_NO_CONFIG ? null : userConfigPath(env)),
		};
	}

	/** The children the boxd tool runs as: capcomd's environment without BOXD_API_KEY, so the person's sign-in (not an old
	 *  key) is what `boxd auth` and `boxd auth keys` speak for. */
	private childEnv(): Env {
		const { BOXD_API_KEY: _k, ...rest } = this.d.env;
		return rest;
	}
	/** The installer's environment: what a script needs to put a binary in the person's home, and boxd's own switches (its
	 *  install folder, telemetry), not the rest of the daemon's (its tokens). */
	private installerEnv(): Env {
		const keep = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "BOXD_INSTALL_DIR", "BOXD_TELEMETRY", "DO_NOT_TRACK", "XDG_CONFIG_HOME", "NO_COLOR"];
		return Object.fromEntries(keep.filter((k) => this.d.env[k] !== undefined).map((k) => [k, this.d.env[k]]));
	}
	private run(args: string[], timeoutMs: number, f?: Flow, onData?: (c: string) => void): Promise<Ran> {
		const p = this.d.spawn(boxdBin(this.d.env), args, { env: this.childEnv(), timeoutMs, ...(onData ? { onData } : {}) });
		if (f) { f.procs.add(p); if (f.aborted) p.kill(); }
		return p.done.finally(() => f?.procs.delete(p));
	}
	/**
	 * `boxd auth --json`: who is signed in and their orgs. Only ever run once the tool's files say someone is: with no
	 * sign-in the tool doesn't just say so, it starts one (the browser opens), which would be a status check opening
	 * windows. With a token that has expired that still happens here, and then it is the sign-in the person sees: the page
	 * boxd prints becomes waiting-for-signin, and the wait is the sign-in's five minutes.
	 */
	private async authInfo(f: Flow): Promise<{ ok: true; user: string | undefined; orgs: BoxdOrg[] } | { ok: false; step: ConnectStep; reason: string }> {
		let seen = "";
		const r = await this.run(["auth", "--json"], this.d.signinTimeoutMs, f, (chunk) => {
			if (f.aborted || this.flow !== f || this.current?.signinUrl) return;
			seen = (seen + chunk).slice(-4096);
			const url = boxdSigninUrl(seen);
			if (url) this.set(f, { state: "waiting-for-signin", signinUrl: url });
		});
		if (f.aborted) return { ok: false, step: "signin", reason: "cancelled" };
		if (r.spawnError) return { ok: false, step: "install", reason: "capcomd couldn't start the boxd tool." };
		if (r.timedOut) return { ok: false, step: "signin", reason: "Sign-in took longer than 5 minutes. Try again." };
		const cli = parseBoxdAuth({ status: r.code, stdout: r.out });
		if (!cli.loggedIn) {
			const tail = scrub(r.err.trim().split("\n").filter((l) => l.trim() && !/https?:\/\//.test(l) && !/waiting for|let's fix that|new version/i.test(l)).pop() ?? "").replace(/[.\s]+$/, "");
			return { ok: false, step: "signin", reason: `boxd doesn't show you as signed in${tail ? `: ${tail}` : ""}. Try again.` };
		}
		return { ok: true, user: cli.user, orgs: cli.orgs };
	}

	// ---- what is true now ----

	/** Where the key comes from now, or null when there is none. Local reads only (the keychain at most once, to hand a key
	 *  the daemon started without to the running process). */
	private async connection(): Promise<Connection | null> {
		const env = this.d.env;
		if (this.d.startupEnv.BOXD_API_KEY?.trim()) return { storedIn: "environment", user: null, org: null, keyName: null };
		const st = storedBoxd(this.d.configPath());
		if (st.where) {
			if (!env.BOXD_API_KEY?.trim()) this.loadStored(st.where);
			if (env.BOXD_API_KEY?.trim()) return { storedIn: st.where, user: st.account.user ?? null, org: st.account.org ?? null, keyName: st.account.keyName ?? null };
		}
		if (!env.BOXD_API_KEY?.trim() && this.d.machine && (await this.d.machine().catch(() => ({ credentials: false }))).credentials) return { storedIn: "machine", user: null, org: null, keyName: null };
		return null;
	}
	/** The stored key into the running daemon's environment (a daemon started before it was made, or with the keychain locked). */
	private loadStored(where: "keychain" | "file"): void {
		if (Date.now() - this.envReadFailedAt < 30_000) return;
		let key: string | null = null;
		try {
			if (where === "keychain") key = this.d.keyHome.get();
			else if (existsSync(credentialsPath(this.d.env))) { const k = (JSON.parse(readFileSync(credentialsPath(this.d.env), "utf8")) as Record<string, unknown>).BOXD_API_KEY; if (typeof k === "string") key = k; }
		} catch { /* unreadable: treated as not stored */ }
		if (key) this.d.env.BOXD_API_KEY = key; else this.envReadFailedAt = Date.now();
	}

	private connectedState(c: Connection): ConnectState {
		return { state: "connected", user: c.user, org: c.org, keyName: c.keyName, storedIn: c.storedIn };
	}

	/** GET: the flow's state while one runs, the state it stopped in, else connected or idle. Poll-friendly: it starts no
	 *  process, whatever the state (the tool's own files say whether it is there and signed in). */
	async status(): Promise<ConnectState> {
		if (this.flow) return this.current!;
		if (this.parked) return this.parked;
		const c = await this.connection();
		if (c) return this.connectedState(c);
		return { state: "idle", cli: { installed: this.d.installed(), loggedIn: this.d.signedIn() } };
	}

	// ---- the flow ----

	private set(f: Flow, s: ConnectState): void {
		if (this.flow !== f) return;
		this.current = s;
		f.first();
	}
	private finish(f: Flow, s: ConnectState | null): void {
		if (this.flow !== f) return;
		this.flow = null; this.current = null;
		this.parked = s && (s.state === "needs-install" || s.state === "choose-org" || s.state === "failed") ? s : null;
		f.first();
	}
	private fail(f: Flow, step: ConnectStep, reason: string): void { this.finish(f, { state: "failed", step, reason }); }

	/** POST: start the flow, or return the one already running. */
	async start(o: ConnectOptions = {}): Promise<ConnectOutcome> {
		if (this.flow) return { ok: true, state: await this.firstState(this.flow) };
		if (this.working) return { ok: false, status: 409, code: "conflict", message: "capcomd is changing the boxd connection: wait a moment" };
		this.parked = null;
		let first!: () => void;
		const firstDone = new Promise<void>((r) => { first = r; });
		const f: Flow = { aborted: false, procs: new Set(), first, firstDone };
		this.flow = f;
		this.current = { state: "idle", cli: { installed: true, loggedIn: false } };
		void this.go(f, o).catch((e) => this.fail(f, "key", scrub(`capcomd couldn't connect boxd: ${(e as Error)?.message ?? e}`)));
		return { ok: true, state: await this.firstState(f) };
	}
	/** The first state a flow reaches (the tool check is quick; the cap covers a tool that hangs). */
	private async firstState(f: Flow): Promise<ConnectState> {
		await Promise.race([f.firstDone, new Promise((r) => setTimeout(r, 10_000))]);
		return this.flow === f ? this.current! : await this.status();
	}

	private async go(f: Flow, o: ConnectOptions): Promise<void> {
		const c = await this.connection();
		if (f.aborted) return;
		if (c) return this.finish(f, null);
		// 1. the boxd tool
		if (!this.d.installed()) {
			if (!o.installCli) return this.finish(f, { state: "needs-install" });
			this.set(f, { state: "installing" });
			const r = await this.install(f);
			if (f.aborted) return;
			if (!r.ok) return this.fail(f, "install", r.reason);
			if (!this.d.installed()) return this.fail(f, "install", "The boxd tool was installed, but capcomd can't find it. Open Terminal and run `boxd auth login`, or paste a key.");
		}

		// 2. sign in (the tool opens the browser itself)
		if (!this.d.signedIn()) {
			this.set(f, { state: "waiting-for-signin" });
			const r = await this.signin(f);
			if (f.aborted) return;
			if (!r.ok) return this.fail(f, "signin", r.reason);
			if (!this.d.signedIn()) return this.fail(f, "signin", "Sign-in didn't finish: boxd doesn't show you as signed in. Try again.");
		}

		// 3. who, and the org
		const info = await this.authInfo(f);
		if (f.aborted) return;
		if (!info.ok) return this.fail(f, info.step, info.reason);
		const orgs = info.orgs;
		const want = o.org?.trim();
		let org: BoxdOrg | undefined;
		if (want) {
			org = orgs.find((x) => x.id === want) ?? orgs.find((x) => x.name.toLowerCase() === want.toLowerCase());
			if (!org) return this.fail(f, "org", orgs.length ? `You're not in a boxd org named ${scrub(want)}.` : "Your boxd account isn't in any org yet. Create one at boxd.sh, then try again.");
		} else {
			org = orgs.find((x) => x.active) ?? (orgs.length === 1 ? orgs[0] : undefined);
			if (!org && !orgs.length) return this.fail(f, "org", "Your boxd account isn't in any org yet. Create one at boxd.sh, then try again.");
			if (!org) return this.finish(f, { state: "choose-org", orgs: orgs.map((x) => ({ id: x.id, name: x.name })) });
		}

		// 4. the key
		const base = boxdKeyName();
		let name = base;
		this.set(f, { state: "making-key", org: org.name, keyName: name });
		let made = await this.mint(f, name, org);
		if (f.aborted) { if ("key" in made) await this.revoke(name); return; }
		if ("error" in made && /exist|already|taken|duplicate|in use|conflict/i.test(made.error)) {
			// A key of this Mac's name is still in boxd (a disconnect that didn't revoke it): this one gets a suffix.
			name = `${base}-${randomBytes(2).toString("hex")}`;
			this.set(f, { state: "making-key", org: org.name, keyName: name });
			made = await this.mint(f, name, org);
			if (f.aborted) { if ("key" in made) await this.revoke(name); return; }
		}
		if ("error" in made) return this.fail(f, "key", `boxd couldn't make a key: ${made.error || "no reason given"}`);
		const key = made.key;

		if (!(await this.d.validate(key))) {
			await this.revoke(name);
			return this.fail(f, "key", "boxd made the key but then rejected it. Try again, or paste a key you made yourself.");
		}
		if (f.aborted) { await this.revoke(name); return; }
		const kept = this.keep(key, { ...(info.user ? { user: info.user } : {}), org: org.name, keyName: name });
		if (!kept.ok) { await this.revoke(name); return this.fail(f, "key", kept.reason); }
		this.finish(f, null);
	}

	/** The key into the keychain (else the 0600 file), the user config and the daemon's own environment. */
	private keep(key: string, account: { user?: string | undefined; org?: string; keyName?: string } | null): { ok: true } | { ok: false; reason: string } {
		const configPath = this.d.configPath();
		if (!configPath) return { ok: false, reason: "capcomd's settings are turned off here (CAPCOMD_NO_CONFIG), so there is nowhere to keep the key." };
		try {
			const where = keepBoxdKey(key, this.d.keyHome, this.d.env);
			recordBoxdKey(configPath, { selectCloud: false, stored: where, account: account ? { ...(account.user ? { user: account.user } : {}), ...(account.org ? { org: account.org } : {}), ...(account.keyName ? { keyName: account.keyName } : {}) } : null });
		} catch (e) { return { ok: false, reason: scrub(`capcomd couldn't keep the key: ${(e as Error).message}`, [key]) }; }
		// The running daemon uses it from now on: nothing needs a restart.
		this.d.env.BOXD_API_KEY = key;
		this.envReadFailedAt = 0;
		return { ok: true };
	}

	private async mint(f: Flow, name: string, org: BoxdOrg): Promise<{ key: string } | { error: string }> {
		const r = await this.run(mintArgs(name, org), MINT_TIMEOUT_MS, f);
		if (r.spawnError) return { error: "capcomd couldn't start the boxd tool" };
		if (r.timedOut) return { error: "it took too long" };
		const m = parseMinted({ status: r.code, stdout: r.out, stderr: r.err });
		return m;
	}
	/** Best effort: a key boxd made that nothing keeps (cancelled, rejected, couldn't be saved) is removed again. */
	private async revoke(name: string): Promise<boolean> {
		const r = await this.run(revokeArgs(name), MINT_TIMEOUT_MS).catch(() => null);
		return !!r && r.code === 0 && !r.timedOut;
	}

	private async signin(f: Flow): Promise<{ ok: true } | { ok: false; reason: string }> {
		let seen = "";
		const r = await this.run(["auth", "login"], this.d.signinTimeoutMs, f, (chunk) => {
			if (f.aborted || this.flow !== f || this.current?.signinUrl) return;
			seen = (seen + chunk).slice(-4096);
			const url = boxdSigninUrl(seen);
			if (url) this.current = { ...this.current!, state: "waiting-for-signin", signinUrl: url };
		});
		if (f.aborted) return { ok: false, reason: "cancelled" };
		if (r.spawnError) return { ok: false, reason: "capcomd couldn't start the boxd tool to sign you in." };
		if (r.timedOut) return { ok: false, reason: "Sign-in took longer than 5 minutes. Try again." };
		if (r.code !== 0) {
			const tail = scrub(r.err.trim().split("\n").filter((l) => l.trim() && !/https?:\/\//.test(l) && !/waiting for/i.test(l)).pop() ?? "").replace(/[.\s]+$/, "");
			return { ok: false, reason: `Sign-in didn't finish: ${tail || "the browser window was closed, or boxd stopped"}.` };
		}
		return { ok: true };
	}

	/** boxd's own installer (`curl -fsSL <url> | sh`), the URL fixed here: fetched by the daemon (so a failed download stops here, not as an empty script that "succeeds") and run with `sh -s`.
	 *  With no terminal to ask on it installs only the binary (~/.local/bin/boxd); it checks the binary's checksum itself. */
	private async install(f: Flow): Promise<{ ok: true } | { ok: false; reason: string }> {
		let script: string;
		try {
			const res = await this.d.fetch(BOXD_INSTALL_URL, { signal: AbortSignal.timeout(30_000), redirect: "follow" });
			if (!res.ok) return { ok: false, reason: `Couldn't download the boxd installer (boxd.sh answered ${res.status}). Check your connection and try again.` };
			script = await res.text();
		} catch { return { ok: false, reason: "Couldn't reach boxd.sh to download the boxd tool. Check your connection and try again." }; }
		if (!script.trim() || script.length > INSTALL_SCRIPT_MAX || !script.startsWith("#!")) return { ok: false, reason: "boxd.sh didn't send an installer. Try again later." };
		if (f.aborted) return { ok: false, reason: "cancelled" };
		const p = this.d.spawn("sh", ["-s"], { env: this.installerEnv(), timeoutMs: this.d.installTimeoutMs, stdin: script });
		f.procs.add(p);
		if (f.aborted) p.kill();
		const r = await p.done.finally(() => f.procs.delete(p));
		if (f.aborted) return { ok: false, reason: "cancelled" };
		if (r.timedOut) return { ok: false, reason: "Installing the boxd tool took too long. Try again." };
		if (r.spawnError || r.code !== 0) return { ok: false, reason: `The boxd installer failed${scrub(r.err.trim().split("\n").pop() ?? "") ? `: ${scrub(r.err.trim().split("\n").pop() ?? "")}` : ""}.` };
		return { ok: true };
	}

	// ---- cancel, disconnect, a given key, shutdown ----

	/** POST …/cancel: kill what runs and go back to idle. */
	async cancel(): Promise<ConnectState> {
		const f = this.flow;
		this.parked = null;
		if (f) {
			f.aborted = true;
			for (const p of f.procs) p.kill();
			this.flow = null; this.current = null;
			f.first();
		}
		return this.status();
	}

	/** DELETE: forget the key capcomd keeps (never one from the environment), and with `revoke` take it out of boxd too. */
	async disconnect(o: { revoke?: boolean } = {}): Promise<ConnectOutcome> {
		if (this.flow || this.working) return { ok: false, status: 409, code: "conflict", message: "capcomd is connecting boxd right now: cancel that first" };
		this.working = true;
		try {
			const c = await this.connection();
			if (!c) { this.parked = null; return { ok: true, state: await this.status() }; }
			if (c.storedIn === "environment") return { ok: false, status: 409, code: "conflict", message: "This boxd key comes from BOXD_API_KEY in the environment capcomd was started with. capcomd won't remove it: unset it where capcomd starts, then restart capcomd." };
			if (c.storedIn === "machine") return { ok: false, status: 409, code: "conflict", message: "capcomd is using this boxd machine's own credentials, so there is no key of capcomd's to disconnect." };
			if (o.revoke) {
				if (!c.keyName) return { ok: false, status: 422, code: "invalid", message: "capcomd didn't make this key (it was pasted in), so it doesn't know its name to revoke. Disconnect without revoking, or remove it in boxd.", field: "revoke" };
				if (!(await this.revoke(c.keyName))) return { ok: false, status: 503, code: "unavailable", message: `boxd couldn't revoke the key ${c.keyName} (the boxd tool isn't signed in, or boxd didn't answer). It is still connected: sign in with \`boxd auth login\` and try again, or disconnect without revoking.` };
			}
			const where = c.storedIn;
			try { forgetBoxdKey({ where, configPath: this.d.configPath(), home: this.d.keyHome, env: this.d.env }); } catch (e) { return { ok: false, status: 503, code: "unavailable", message: scrub(`capcomd couldn't forget the key: ${(e as Error).message}`) }; }
			// Only a key capcomd put there (never one the daemon started with) leaves the running daemon's environment.
			if (!this.d.startupEnv.BOXD_API_KEY) delete this.d.env.BOXD_API_KEY;
			this.parked = null;
			return { ok: true, state: await this.status() };
		} finally { this.working = false; }
	}

	/** PUT …/key: a key the person made (headless hosts, CI, a shared org key): checked with boxd, then kept like a made one. */
	async putKey(raw: unknown): Promise<ConnectOutcome> {
		const key = typeof raw === "string" ? raw.trim() : "";
		if (!key || key.length < 8 || key.length > 512 || /[\s\u0000-\u001f]/.test(key)) return { ok: false, status: 422, code: "invalid", message: "That doesn't look like a boxd API key (it starts with bxd_).", field: "key" };
		if (this.flow || this.working) return { ok: false, status: 409, code: "conflict", message: "capcomd is connecting boxd right now: cancel that first" };
		this.working = true;
		try {
			if (this.d.startupEnv.BOXD_API_KEY?.trim()) return { ok: false, status: 409, code: "conflict", message: "BOXD_API_KEY is set in the environment capcomd was started with, and it wins over a stored key. Unset it, then restart capcomd." };
			if (!(await this.d.validate(key))) return { ok: false, status: 422, code: "invalid", message: "boxd rejected that key. Check it and try again.", field: "key" };
			const kept = this.keep(key, null);
			if (!kept.ok) return { ok: false, status: 503, code: "unavailable", message: kept.reason };
			this.parked = null;
			return { ok: true, state: await this.status() };
		} finally { this.working = false; }
	}

	/** The daemon stops: kill whatever the flow runs. */
	dispose(): void {
		const f = this.flow;
		this.flow = null; this.current = null; this.parked = null;
		if (f) { f.aborted = true; for (const p of f.procs) p.kill(); f.first(); }
	}
}

/** The daemon's own: its startup environment is the one capcomd's settings had not yet filled in, and it knows a boxd machine's credentials. */
export async function daemonBoxdConnect(): Promise<BoxdConnect> {
	const { STARTUP_ENV } = await import("../utils/startup-env");
	return new BoxdConnect({ startupEnv: STARTUP_ENV, machine: async () => (await import("../providers/boxd-machine")).boxdMachine() });
}
