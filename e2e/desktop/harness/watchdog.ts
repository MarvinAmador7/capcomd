// The prompt watchdog. A macOS password / Keychain dialog on the maintainer's screen is the one thing a run must never
// cause. It trips on exactly two things, both specific to a real Keychain prompt for THIS run's test copy:
//   1. a `SecurityAgent` process (it draws the Keychain and password sheets) that was not there when the run began, polled
//      every 500 ms;
//   2. a unified-log line `displaying keychain prompt for <path of the test copy>` since the run began, read every few
//      seconds while the run is active and once more when it ends.
// Other agents (AuthenticationServicesAgent, coreauthd: AutoFill, Touch ID, another app's sign-in) are not triggers: they
// start for any app on the Mac, such as a Chrome-driven run next to ours. When it trips it kills the test copy (its own
// pids, by exact executable path), stops the run, records a marker file in the session directory, and the run is not
// retried: the marker makes every later run refuse until `down` (look at why first).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stopCopy } from "./bundle.ts";
import { sh } from "./sh.ts";

/** Process names (exact) whose arrival means a Keychain / password prompt. */
export const PROMPT_PROCESSES = ["SecurityAgent"];

/** The log phrase securityd writes when it asks for the Keychain password. */
export const PROMPT_LOG_PHRASE = "displaying keychain prompt";

/** Pure: the lines of `log show` output that are a Keychain prompt for the test copy at `copyPath` (a path inside its bundle). */
export function keychainPromptLines(logOutput: string, copyPath: string): string[] {
  return logOutput.split("\n").filter((l) => l.includes(PROMPT_LOG_PHRASE) && l.includes(copyPath));
}

/** `log show --start` takes local time as `YYYY-MM-DD HH:MM:SS`. */
export function logStart(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** The Keychain-prompt lines for the test copy since `since`. Slow (seconds): never call it on a hot path. */
export function promptLogLines(since: Date, bundle: string): Promise<string[]> {
  return new Promise((done) => {
    const child = spawn("log", ["show", "--start", logStart(since), "--style", "compact", "--predicate", `eventMessage CONTAINS "${PROMPT_LOG_PHRASE}"`], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => done([]));
    child.on("close", () => done(keychainPromptLines(out, bundle)));
  });
}

/** pids of one process name, matched EXACTLY (pgrep -x), never by pattern. */
export function pidsOf(name: string): number[] {
  return sh("pgrep", ["-x", name]).out.split("\n").map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

export type Snapshot = Record<string, number[]>;
export const snapshot = (names = PROMPT_PROCESSES): Snapshot => Object.fromEntries(names.map((n) => [n, pidsOf(n)]));

/** Pure: the prompt processes in `now` that were not in `before`. */
export function newPrompts(before: Snapshot, now: Snapshot): Array<{ name: string; pid: number }> {
  const out: Array<{ name: string; pid: number }> = [];
  for (const [name, pids] of Object.entries(now)) for (const pid of pids) if (!(before[name] ?? []).includes(pid)) out.push({ name, pid });
  return out;
}

export const markerPath = (sessionDir: string) => join(sessionDir, "PROMPT_SEEN");

/** The note an earlier run left, or null. */
export function promptMarker(sessionDir: string): string | null {
  try { return existsSync(markerPath(sessionDir)) ? readFileSync(markerPath(sessionDir), "utf8") : null; } catch { return null; }
}
export const clearPromptMarker = (sessionDir: string) => rmSync(markerPath(sessionDir), { force: true });

export interface Watchdog {
  stop(): void;
  seen(): string | null;
  /** After the run: read the log once more for a prompt the polling missed (it also trips the watchdog). */
  finalCheck(): Promise<string | null>;
}

/**
 * Start watching. `onSeen` runs once, after the test copy is stopped, with the message printed to the user; the caller stops
 * its e2e child there. Returns a handle: `stop()` ends the polling, `seen()` is the message if a prompt was seen.
 */
export function startWatchdog(o: { bundle: string; sessionDir: string; onSeen: (message: string) => void; intervalMs?: number; logIntervalMs?: number; now?: () => Date }): Watchdog {
  const before = snapshot();
  const began = o.now?.() ?? new Date();
  let message: string | null = null;
  const trip = (what: string) => {
    if (message) return;
    stopCopy(o.bundle); // its own pids only
    const at = (o.now?.() ?? new Date()).toTimeString().slice(0, 8);
    message = `KEYCHAIN/AUTH PROMPT SEEN at ${at} (${what}): the test copy was stopped and the run aborted. Not retrying.`;
    try { writeFileSync(markerPath(o.sessionDir), `${message}\n`); } catch { /* the session dir is gone */ }
    clearInterval(timer);
    clearInterval(logTimer);
    o.onSeen(message);
  };
  const timer = setInterval(() => {
    if (message) return;
    const found = newPrompts(before, snapshot());
    if (found.length) trip(found.map((f) => `${f.name} pid ${f.pid}`).join(", "));
  }, o.intervalMs ?? 500);
  let reading = false; // one log read at a time: `log show` takes seconds
  const checkLog = async (final = false): Promise<void> => {
    if (message || (reading && !final)) return;
    reading = true;
    try {
      const lines = await promptLogLines(began, o.bundle);
      if (lines.length) trip(`securityd: ${lines[0]!.trim().slice(0, 200)}`);
    } finally { reading = false; }
  };
  const logTimer = setInterval(() => { void checkLog(); }, o.logIntervalMs ?? 5000);
  return {
    stop: () => { clearInterval(timer); clearInterval(logTimer); },
    seen: () => message,
    finalCheck: async () => { await checkLog(true); return message; },
  };
}
