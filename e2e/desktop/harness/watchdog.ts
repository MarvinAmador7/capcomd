// The prompt watchdog. A macOS password / Keychain / authentication dialog on the maintainer's screen is the one thing a
// run must never cause. While a run is active this polls every 500 ms for a prompt process that was NOT there when the run
// began (SecurityAgent draws Keychain and password sheets; coreauthd and AuthenticationServicesAgent the others). When one
// appears it kills the test copy (its own pids, by exact executable path), stops the run, records a marker file in the
// session directory, and the run is not retried: the marker makes every later run refuse until `down` (look at why first).
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stopCopy } from "./bundle.ts";
import { sh } from "./sh.ts";

/** Process names (exact) whose arrival means an authentication prompt. */
export const PROMPT_PROCESSES = ["SecurityAgent", "coreauthd", "AuthenticationServicesAgent"];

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

export interface Watchdog { stop(): void; seen(): string | null }

/**
 * Start watching. `onSeen` runs once, after the test copy is stopped, with the message printed to the user; the caller stops
 * its e2e child there. Returns a handle: `stop()` ends the polling, `seen()` is the message if a prompt was seen.
 */
export function startWatchdog(o: { bundle: string; sessionDir: string; onSeen: (message: string) => void; intervalMs?: number; now?: () => Date }): Watchdog {
  const before = snapshot();
  let message: string | null = null;
  const timer = setInterval(() => {
    if (message) return;
    const found = newPrompts(before, snapshot());
    if (!found.length) return;
    stopCopy(o.bundle); // its own pids only
    const at = (o.now?.() ?? new Date()).toTimeString().slice(0, 8);
    message = `KEYCHAIN/AUTH PROMPT SEEN at ${at} (${found.map((f) => `${f.name} pid ${f.pid}`).join(", ")}): the test copy was stopped and the run aborted. Not retrying.`;
    try { writeFileSync(markerPath(o.sessionDir), `${message}\n`); } catch { /* the session dir is gone */ }
    clearInterval(timer);
    o.onSeen(message);
  }, o.intervalMs ?? 500);
  return { stop: () => clearInterval(timer), seen: () => message };
}
