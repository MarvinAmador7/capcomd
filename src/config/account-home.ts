// The OS account's own home folder, from the account database, never from $HOME. Node's `os.userInfo().homedir`
// reads it there (getpwuid_r), but Bun's follows $HOME, so under Bun a scratch HOME would make "the account's home"
// the scratch folder and let an upward walk reach the real one (and its ~/.capcomd/config.json).
import { spawnSync } from "child_process";
import { userInfo } from "os";

/** A fixed script, no input: with HOME unset, `~` is the account database's home in bash and zsh (macOS's /bin/sh);
 *  dash leaves it unexpanded, so getent answers there (Linux), and dscl on a Mac whose sh doesn't expand it. */
const SCRIPT = [
  'h=~; case $h in /*) printf %s "$h"; exit 0;; esac',
  'if command -v getent >/dev/null 2>&1; then getent passwd "$(id -u)" | cut -d: -f6',
  'elif command -v dscl >/dev/null 2>&1; then dscl . -read "/Users/$(id -un)" NFSHomeDirectory | sed -n "s/^NFSHomeDirectory: //p"',
  'else exit 1; fi',
].join("; ");

/** How many account-database lookups this process ran (at most one; tests read it). */
export const accountHomeLookups = { count: 0 };

let cached: { home: string | null } | undefined;

/** The account's home folder, whatever $HOME says, or null when it can't be found (callers fail closed). Looked up once
 *  per process, and only when asked: under Node userInfo() (no process), under Bun one `sh`. */
export function accountHome(): string | null {
  return (cached ??= { home: typeof Bun === "undefined" || process.platform === "win32" ? nodeHome() : lookupAccountHome() }).home;
}

function nodeHome(): string | null {
  try { return userInfo().homedir || null; } catch { return null; }
}

/** One lookup through `sh` with only PATH set (no HOME, nothing from the caller's environment). */
export function lookupAccountHome(sh = "/bin/sh"): string | null {
  accountHomeLookups.count++;
  try {
    const r = spawnSync(sh, ["-c", SCRIPT], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    const home = r.status === 0 ? (r.stdout ?? "").replace(/\n$/, "") : "";
    return home.startsWith("/") && !home.includes("\n") ? home : null;
  } catch { return null; }
}
