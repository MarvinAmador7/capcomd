// The boxd account's non-interactive core, shared by `capcomd setup` (src/cli/commands/setup.ts, a terminal with
// prompts) and the daemon's Connect boxd flow (src/api/boxd-connect.ts, the app's button): where the boxd CLI is, what
// it says (`boxd auth --json`), the key capcomd makes with it (named, fenced to one org, revocable on its own), how a key
// is validated, and where it is kept (the OS keychain, else a 0600 file) and forgotten again. The two callers differ
// only in how they spawn a process (setup blocks, the daemon never does) and in whether they ask first.
//
// The key is never returned from here except as the value a caller passed in or got from boxd to store, and never put
// in a message: `scrub` takes it, and anything shaped like one, out of text that came from a boxd process.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir, hostname } from "os";
import { join } from "path";
import { keychainDelete, keychainGet, keychainKind, keychainSet, type Keychain } from "../config/keychain";
import { readConfig, removeConfigKeys, writeConfig } from "../config/store";
import { capcomdHome } from "../utils/home";

type Env = Record<string, string | undefined>;

export interface BoxdOrg { id: string; name: string; active: boolean }
export interface BoxdCli { installed: boolean; loggedIn: boolean; user?: string; orgs: BoxdOrg[] }

/** The installer boxd publishes (`curl -fsSL <this> | sh`). Fixed here: no request, and no setting, names another. */
export const BOXD_INSTALL_URL = "https://boxd.sh/downloads/install.sh";

/**
 * The boxd CLI binary. CAPCOMD_BOXD_CLI names it (tests, or a person who keeps it elsewhere); else the first `boxd` on PATH,
 * else where boxd's installer puts it (`~/.local/bin`, or BOXD_INSTALL_DIR) and where a package manager does. The
 * fallbacks matter for the daemon: launchd and systemd start it with a bare PATH that has no `~/.local/bin`, where the
 * installer (and so most people) keep the CLI.
 */
export const BOXD_SYSTEM_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
export function boxdBin(env: Env = process.env, systemDirs: readonly string[] = BOXD_SYSTEM_DIRS): string {
	if (env.CAPCOMD_BOXD_CLI) return env.CAPCOMD_BOXD_CLI;
	const home = env.HOME || homedir();
	const dirs = [env.BOXD_INSTALL_DIR, join(home, ".local", "bin"), ...systemDirs].filter((d): d is string => !!d);
	return Bun.which("boxd", { PATH: env.PATH ?? "" }) ?? dirs.map((d) => join(d, "boxd")).find((p) => existsSync(p)) ?? "boxd";
}

/** Is the boxd tool there? (A path that exists: no process is started.) */
export function boxdInstalled(env: Env = process.env, systemDirs: readonly string[] = BOXD_SYSTEM_DIRS): boolean {
	const b = boxdBin(env, systemDirs);
	return b.includes("/") && existsSync(b);
}

/** Where the boxd tool keeps its sign-in (its `credentials.json`): the OS's config folder, as the tool's Rust `dirs` puts it. */
export function boxdCredentialsPaths(env: Env = process.env, platform: NodeJS.Platform = process.platform): string[] {
	const home = env.HOME || homedir();
	return platform === "darwin"
		? [join(home, "Library", "Application Support", "boxd", "credentials.json")]
		: [join(env.XDG_CONFIG_HOME || join(home, ".config"), "boxd", "credentials.json"), join(home, ".config", "boxd", "credentials.json")];
}
/**
 * Is someone signed in to the boxd tool, as far as its files say? Read from `credentials.json` rather than asked of the
 * tool, because `boxd auth --json` with no sign-in does not just say so: it starts one ("Not logged in. Let's fix that.":
 * the browser opens), which a status check must never do (checked 2026-12-01). A token that has expired still counts
 * here; the flow's own `boxd auth --json` finds that out, where a sign-in starting is expected.
 */
export function boxdSignedIn(env: Env = process.env, platform: NodeJS.Platform = process.platform): boolean {
	if (env.BOXD_TOKEN?.trim()) return true;
	for (const p of boxdCredentialsPaths(env, platform)) {
		try {
			const j = JSON.parse(readFileSync(p, "utf8"));
			if (typeof j?.token === "string" && j.token && typeof j?.user_id === "string") return true;
		} catch { /* missing or unreadable: not signed in */ }
	}
	return false;
}

/** The JSON object in a boxd CLI's output (it may print an update notice first). */
export function boxdJson(out: string): any {
	const i = out.indexOf("{");
	try { return i >= 0 ? JSON.parse(out.slice(i)) : null; } catch { return null; }
}

/** What `boxd auth --json` said, as the result of a process run: not installed (it didn't start), logged out, or logged in. */
export function parseBoxdAuth(r: { error?: unknown; status: number | null; stdout?: string | null }): BoxdCli {
	if (r.error) return { installed: false, loggedIn: false, orgs: [] };
	const j = r.status === 0 ? boxdJson(r.stdout ?? "") : null;
	if (!j?.user_id) return { installed: true, loggedIn: false, orgs: [] };
	return { installed: true, loggedIn: true, user: j.display_name ?? j.user_id, orgs: (j.orgs ?? []).map((o: any) => ({ id: String(o.id), name: String(o.name ?? o.id), active: !!o.active })) };
}

/** A key just for capcomd, made with the logged-in boxd CLI: named, fenced to one org, revocable on its own. */
export function boxdKeyName(): string {
	return `capcomd-${hostname().split(".")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40) || "host"}`;
}

/** The arguments that make a key. A key in the active org is made without `--org`: the boxd CLI rejects `keys create --org`
 *  for it ("org not found" with the id, a membership error with the name; checked 2026-10-24), and a key is fenced to the
 *  active org anyway. */
export function mintArgs(name: string, org: BoxdOrg): string[] {
	return ["auth", "keys", "create", name, ...(org.active ? [] : ["--org", org.id]), "--json"];
}
/** The key `boxd auth keys create --json` printed, or the last line it said instead (scrubbed). */
export function parseMinted(r: { status: number | null; stdout?: string | null; stderr?: string | null }): { key: string } | { error: string } {
	const j = r.status === 0 ? boxdJson(r.stdout ?? "") : null;
	if (typeof j?.api_key === "string" && j.api_key) return { key: j.api_key };
	return { error: scrub((r.stderr || r.stdout || "no output").trim().split("\n").pop()!) };
}
/** The arguments that revoke a key by name. */
export const revokeArgs = (keyName: string): string[] => ["auth", "keys", "rm", keyName];

const KEY_SHAPE = /bxd_[A-Za-z0-9_-]{4,}/g;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0008\u000b-\u001f\u007f]/g;
/** Text from a boxd process, fit for a message: terminal escapes out, one line, keys (the ones named, and anything shaped
 *  like one) replaced, at most 200 characters. */
export function scrub(text: string, secrets: ReadonlyArray<string | undefined | null> = []): string {
	let s = text.replace(ANSI, "").replace(/\s+/g, " ").trim();
	for (const k of secrets) if (k && k.length >= 6) s = s.split(k).join("[key]");
	return s.replace(KEY_SHAPE, "[key]").slice(0, 200);
}

/** Does boxd accept this key? (A list of capcomd's machines, which any valid key may ask.) */
export async function validBoxdKey(key: string): Promise<boolean> {
	try {
		const { BoxdProvider } = await import("./boxd");
		const p = new BoxdProvider({ apiKey: key, keepaliveMs: 0, dbPath: ":memory:" } as any);
		try { await p.list("relay-"); return true; } finally { await (p as any).close?.(); }
	} catch { return false; }
}

// ---- where the key is kept ----

export const credentialsPath = (env: Env = process.env) => join(capcomdHome(env), "credentials");

/** Keep the key in the 0600 credentials file next to the user config (a host with no OS keychain). */
export function writeCredentialsFile(key: string, env: Env = process.env): void {
	mkdirSync(capcomdHome(env), { recursive: true });
	writeFileSync(credentialsPath(env), JSON.stringify({ BOXD_API_KEY: key }) + "\n", { mode: 0o600 });
}

/** What the user config says about the key: where it is kept (and for a key capcomd made, whose it is; `account` null
 *  forgets whose, absent leaves it). `selectCloud`
 *  also makes boxd the sandbox the CLI uses (CAPCOMD_SANDBOX), as `capcomd setup` does; the app's Connect boxd doesn't
 *  (Local stays the default place; a run picks Cloud). */
export function recordBoxdKey(configPath: string, o: { stored?: "keychain" | "file" | ""; selectCloud: boolean; account?: { user?: string; org?: string; keyName?: string } | null }): void {
	writeConfig(configPath, { ...(o.selectCloud ? { env: { CAPCOMD_SANDBOX: "boxd" } } : {}), ...(o.stored ? { boxdKey: o.stored } : {}), ...(o.account ? { boxdAccount: o.account } : {}) });
	// null: a key given by hand has no account, and what a key made before it said is no longer true.
	if (o.account === null) removeConfigKeys(configPath, ["boxdAccount"]);
}

export interface KeyHome {
	kind: () => Keychain | null;
	set: (key: string) => void;
	get: () => string | null;
	del: () => void;
}
export const realKeyHome: KeyHome = { kind: () => keychainKind(), set: (k) => keychainSet(k), get: () => keychainGet(), del: () => keychainDelete() };

/** Keep a new key where this host can: the OS keychain, else the 0600 file (a key made here exists nowhere else, so it is
 *  never dropped). Returns where it went; the caller writes the config (`recordBoxdKey`). */
export function keepBoxdKey(key: string, home: KeyHome = realKeyHome, env: Env = process.env): "keychain" | "file" {
	if (home.kind()) {
		try { home.set(key); return "keychain"; } catch { /* a locked or refusing keychain: the file keeps it */ }
	}
	writeCredentialsFile(key, env);
	return "file";
}

/** Forget a stored key: its keychain item or its credentials file, and what the user config says about it. */
export function forgetBoxdKey(o: { where: "keychain" | "file"; configPath: string | null; home?: KeyHome; env?: Env }): void {
	const env = o.env ?? process.env;
	if (o.where === "keychain") (o.home ?? realKeyHome).del();
	else rmSync(credentialsPath(env), { force: true });
	if (o.configPath) removeConfigKeys(o.configPath, ["boxdKey", "boxdAccount"]);
}

/** Where the user config says the key is kept, and whose it is. */
export function storedBoxd(configPath: string | null): { where: "keychain" | "file" | null; account: { user?: string; org?: string; keyName?: string } } {
	const c = configPath ? readConfig(configPath) : {};
	return { where: c.boxdKey === "keychain" || c.boxdKey === "file" ? c.boxdKey : null, account: c.boxdAccount ?? {} };
}
