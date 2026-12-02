// The session's state file: what `up` started, so every other command (and the e2e config) can find it.
// It holds NO secret: the token is in its own 0600 file, whose path is here.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { sessionPaths } from "./paths.ts";

export interface State {
  /** The daemon's pid (SIGINT stops it). */
  pid: number;
  socket: string;
  tokenPath: string;
  /** The persistent test bundle the e2e config launches. */
  bundlePath: string;
  clientId: string;
  /** The daemon's source (a checkout, or the global install). */
  src: string;
  /** Where the bundle was first copied from. */
  appSource: string;
  sessionDir: string;
  startedAt: string;
}

export function readState(dir?: string): State | null {
  const f = sessionPaths(dir).state;
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, "utf8")) as State; } catch { return null; }
}

export function writeState(s: State): void {
  writeFileSync(sessionPaths(s.sessionDir).state, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
}

export function clearState(dir?: string): void {
  rmSync(sessionPaths(dir).state, { force: true });
}
