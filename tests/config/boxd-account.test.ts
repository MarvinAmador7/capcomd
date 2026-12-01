// The boxd account's shared core (src/providers/boxd-account.ts): where the daemon finds the boxd tool when launchd gave it
// a bare PATH, what the tool's answers parse to, and what is kept or forgotten. Pure: temporary folders, no boxd.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxdBin, boxdCredentialsPaths, boxdInstalled, boxdSignedIn, forgetBoxdKey, keepBoxdKey, mintArgs, parseBoxdAuth, parseMinted, recordBoxdKey, storedBoxd, type KeyHome } from "../../src/providers/boxd-account";
import { readConfig } from "../../src/config/store";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "capcomd-boxdaccount-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const exe = (path: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "#!/bin/sh\n"); chmodSync(path, 0o755); return path; };

test("boxdBin: CAPCOMD_BOXD_CLI, then PATH, then where boxd's installer puts it (a service's PATH has no ~/.local/bin)", () => {
	const home = tmp(), onPath = tmp();
	// no system folders (Homebrew's, /usr/local/bin): this machine's own boxd must not matter
	const bin = (env: Record<string, string>) => boxdBin(env, []);
	expect(bin({ CAPCOMD_BOXD_CLI: "/x/fake", PATH: onPath, HOME: home })).toBe("/x/fake");
	expect(bin({ PATH: "/usr/bin:/bin", HOME: home })).toBe("boxd");
	const installed = exe(join(home, ".local", "bin", "boxd"));
	expect(bin({ PATH: "/usr/bin:/bin", HOME: home })).toBe(installed);
	const custom = exe(join(home, "tools", "boxd"));
	expect(bin({ PATH: "/usr/bin:/bin", HOME: home, BOXD_INSTALL_DIR: join(home, "tools") })).toBe(custom);
	const first = exe(join(onPath, "boxd"));
	expect(bin({ PATH: `${onPath}:/usr/bin`, HOME: home })).toBe(first);
	const sys = tmp();
	const inSystem = exe(join(sys, "boxd"));
	expect(boxdBin({ PATH: "/usr/bin:/bin", HOME: tmp() }, [sys])).toBe(inSystem);
});

test("is someone signed in: the tool's own files say (asking it would start a sign-in), per platform", () => {
	const home = tmp();
	expect(boxdCredentialsPaths({ HOME: home }, "darwin")).toEqual([join(home, "Library", "Application Support", "boxd", "credentials.json")]);
	expect(boxdCredentialsPaths({ HOME: home, XDG_CONFIG_HOME: join(home, "xdg") }, "linux")[0]).toBe(join(home, "xdg", "boxd", "credentials.json"));
	expect(boxdSignedIn({ HOME: home }, "linux")).toBe(false);
	mkdirSync(join(home, ".config", "boxd"), { recursive: true });
	writeFileSync(join(home, ".config", "boxd", "credentials.json"), "{not json");
	expect(boxdSignedIn({ HOME: home }, "linux")).toBe(false);
	writeFileSync(join(home, ".config", "boxd", "credentials.json"), JSON.stringify({ token: "t", user_id: "usr_1", api_url: "u", cli_name: "boxd" }));
	expect(boxdSignedIn({ HOME: home }, "linux")).toBe(true);
	expect(boxdSignedIn({ HOME: home }, "darwin")).toBe(false);
	expect(boxdSignedIn({ HOME: tmp(), BOXD_TOKEN: "t" }, "darwin")).toBe(true);
	expect(boxdInstalled({ CAPCOMD_BOXD_CLI: join(home, "nope"), HOME: home })).toBe(false);
	expect(boxdInstalled({ CAPCOMD_BOXD_CLI: exe(join(home, "bin", "boxd")), HOME: home })).toBe(true);
	expect(boxdInstalled({ PATH: "/usr/bin:/bin", HOME: home }, [])).toBe(false);
});

test("the tool's answers: not installed, logged out, logged in; a key or the last line it said", () => {
	expect(parseBoxdAuth({ error: new Error("ENOENT"), status: null })).toEqual({ installed: false, loggedIn: false, orgs: [] });
	expect(parseBoxdAuth({ status: 1, stdout: "" })).toEqual({ installed: true, loggedIn: false, orgs: [] });
	expect(parseBoxdAuth({ status: 0, stdout: 'notice\n{"user_id":"u1","display_name":"Ann","orgs":[{"id":"o1","name":"Acme","active":true},{"id":"o2"}]}' }))
		.toEqual({ installed: true, loggedIn: true, user: "Ann", orgs: [{ id: "o1", name: "Acme", active: true }, { id: "o2", name: "o2", active: false }] });
	expect(mintArgs("capcomd-x", { id: "o1", name: "Acme", active: true })).toEqual(["auth", "keys", "create", "capcomd-x", "--json"]);
	expect(mintArgs("capcomd-x", { id: "o2", name: "Beta", active: false })).toEqual(["auth", "keys", "create", "capcomd-x", "--org", "o2", "--json"]);
	expect(parseMinted({ status: 0, stdout: '{"api_key":"bxd_k1"}' })).toEqual({ key: "bxd_k1" });
	expect(parseMinted({ status: 1, stderr: "warn\nerror: no for bxd_leaked123\n" })).toEqual({ error: "error: no for [key]" });
});

test("a key is kept in the keychain, else a 0600 file; forgetting removes it and what the config says", () => {
	const home = tmp();
	const env = { CAPCOMD_HOME: home };
	const cfg = join(home, "config.json");
	let stored: string | null = null;
	const kc = (kind: "macos" | null, fails = false): KeyHome => ({ kind: () => kind, set: (k) => { if (fails) throw new Error("locked"); stored = k; }, get: () => stored, del: () => { stored = null; } });
	expect(keepBoxdKey("bxd_a", kc("macos"), env)).toBe("keychain");
	recordBoxdKey(cfg, { selectCloud: false, stored: "keychain", account: { user: "Ann", org: "Acme", keyName: "capcomd-x" } });
	expect(readConfig(cfg)).toEqual({ boxdKey: "keychain", boxdAccount: { user: "Ann", org: "Acme", keyName: "capcomd-x" } });
	expect(storedBoxd(cfg)).toEqual({ where: "keychain", account: { user: "Ann", org: "Acme", keyName: "capcomd-x" } });
	forgetBoxdKey({ where: "keychain", configPath: cfg, home: kc("macos"), env });
	expect(stored).toBeNull();
	expect(readConfig(cfg)).toEqual({});

	// a locked keychain, or none: the file keeps it (a key made here exists nowhere else)
	expect(keepBoxdKey("bxd_b", kc("macos", true), env)).toBe("file");
	expect(keepBoxdKey("bxd_c", kc(null), env)).toBe("file");
	const file = join(home, "credentials");
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ BOXD_API_KEY: "bxd_c" });
	expect(statSync(file).mode & 0o777).toBe(0o600);
	forgetBoxdKey({ where: "file", configPath: cfg, env });
	expect(existsSync(file)).toBe(false);

	// capcomd setup's way: it also makes boxd the sandbox; a key given by hand forgets whose the old one was
	recordBoxdKey(cfg, { selectCloud: true, stored: "file", account: { keyName: "k" } });
	expect(readConfig(cfg)).toEqual({ env: { CAPCOMD_SANDBOX: "boxd" }, boxdKey: "file", boxdAccount: { keyName: "k" } });
	recordBoxdKey(cfg, { selectCloud: true, stored: "file" });
	expect(readConfig(cfg).boxdAccount).toEqual({ keyName: "k" });
	recordBoxdKey(cfg, { selectCloud: false, stored: "file", account: null });
	expect(readConfig(cfg)).toEqual({ env: { CAPCOMD_SANDBOX: "boxd" }, boxdKey: "file" });
});
