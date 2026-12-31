// The boxd API key in the OS keychain: macOS Keychain (`security`), or the Linux Secret Service
// (`secret-tool`, libsecret). The value is passed on stdin, never on a command line (no process-list leak).
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { realpathSync } from "fs";
import { homedir } from "os";
import { basename, dirname, join } from "path";
import { capcomdHome } from "../utils/home";

const SERVICE = "capcomd.boxd";
const ACCOUNT = "capcomd";
/** The same before and after the folder is made: what exists of it is resolved. */
const real = (p: string): string => { try { return realpathSync(p); } catch { return dirname(p) === p ? p : join(real(dirname(p)), basename(p)); } };
/** Whose item: ~/.capcomd's is `capcomd`; another home (`CAPCOMD_HOME`) has its own, so it never replaces or removes that one. */
export function keychainAccount(env: Record<string, string | undefined> = process.env, user = homedir()): string {
  const home = real(capcomdHome(env));
  return home === real(join(user, ".capcomd")) ? ACCOUNT : `${ACCOUNT}-${createHash("sha256").update(home).digest("hex").slice(0, 12)}`;
}
export type Keychain = "macos" | "secret-service";
export type Runner = (cmd: string, args: string[], input?: string) => { code: number; stdout: string };
const run: Runner = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { input, encoding: "utf8" });
  return { code: r.status ?? 1, stdout: r.stdout ?? "" };
};
const has = (cmd: string, r: Runner) => r("sh", ["-c", `command -v ${cmd}`]).code === 0;

export function keychainKind(r: Runner = run, platform = process.platform): Keychain | null {
  if (platform === "darwin" && has("security", r)) return "macos";
  if (platform === "linux" && has("secret-tool", r)) return "secret-service";
  return null;
}

const q = (s: string) => `"${s.replace(/(["\\])/g, "\\$1")}"`;

/** Store (or replace) the key. */
export function keychainSet(value: string, r: Runner = run, kind = keychainKind(r), account = keychainAccount()): void {
  if (!kind) throw new Error("no OS keychain available (macOS Keychain or Linux secret-tool)");
  const res = kind === "macos"
    ? r("security", ["-i"], `add-generic-password -U -a ${account} -s ${SERVICE} -l ${q("capcomd boxd API key")} -w ${q(value)}\n`)
    : r("secret-tool", ["store", "--label=capcomd boxd API key", "service", SERVICE, "account", account], value);
  if (res.code !== 0) throw new Error(`could not store the key in the ${kind === "macos" ? "macOS Keychain" : "Secret Service"}`);
}

/** The stored key, or null. A home whose key was saved before homes had their own item still reads the shared one. */
export function keychainGet(r: Runner = run, kind = keychainKind(r), account = keychainAccount()): string | null {
  return read(r, kind, account) ?? (account === ACCOUNT ? null : read(r, kind, ACCOUNT));
}
function read(r: Runner, kind: Keychain | null, account: string): string | null {
  if (!kind) return null;
  const res = kind === "macos"
    ? r("security", ["find-generic-password", "-a", account, "-s", SERVICE, "-w"])
    : r("secret-tool", ["lookup", "service", SERVICE, "account", account]);
  const v = res.stdout.trim();
  return res.code === 0 && v ? v : null;
}

export function keychainDelete(r: Runner = run, kind = keychainKind(r), account = keychainAccount()): void {
  if (!kind) return;
  if (kind === "macos") r("security", ["delete-generic-password", "-a", account, "-s", SERVICE]);
  else r("secret-tool", ["clear", "service", SERVICE, "account", account]);
}
