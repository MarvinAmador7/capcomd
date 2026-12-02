// The warm session: `up` starts the second daemon and makes the persistent test bundle ONCE; every later command reuses
// them; `down` removes everything and verifies nothing is left. Commands that change the session hold its lock.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertTokenCapable, copyPids, makeBundle, stopCopy, swapBundle, wipeAppState } from "./bundle.ts";
import { addClient, clearRuns, fixturePaths, healthy, makeFixtures, PORTS, resetFixtures, resolveSrc, revokeClient, startDaemon, stopDaemon } from "./daemon.ts";
import { checkLoad, withLock } from "./lock.ts";
import { APP_PKG, SESSION_DIR, sessionPaths } from "./paths.ts";
import { alive, listeners } from "./sh.ts";
import { clearState, readState, writeState, type State } from "./state.ts";
import { readTokenFile, removeTokenFile, writeTokenFile } from "./token.ts";

export type Log = (s: string) => void;
export const stderrLog: Log = (s) => console.error(`[e2e:desktop] ${s}`);

/**
 * The .app SKELETON the test bundle is made from (Info.plist, icon, resources): E2E_APP, else the installed app. The
 * installed app is only READ (copied); it is never launched, and its own executable (beta.1: reads the Keychain) is not
 * used: see `defaultExecutable`.
 */
export function defaultApp(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.E2E_APP ?? "/Applications/capcomd.app");
}

/**
 * The executable that goes into the bundle: E2E_EXE, else this checkout's SwiftPM debug build. It must be a build with
 * PR #329 (the `-capcomd.tokenPath` override): `up` and `swap` refuse one that is not.
 */
export function defaultExecutable(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.E2E_EXE ?? join(APP_PKG, ".build", "debug", "CapcomdApp"));
}

/** Is the session up (daemon alive and answering)? */
export async function isUp(dir = SESSION_DIR): Promise<State | null> {
  const s = readState(dir);
  if (!s || !alive(s.pid)) return null;
  return (await healthy(s.socket)) ? s : null;
}

/** Start the session, or reuse it. Idempotent: a second call finds the first and returns it. */
export async function up(log: Log = stderrLog, dir = SESSION_DIR): Promise<State> {
  const running = await isUp(dir);
  if (running && existsSync(running.bundlePath)) return running;
  return withLock(sessionPaths(dir).lock, "e2e up/down", async () => {
    const again = await isUp(dir); // another `up` may have finished while we waited
    if (again && existsSync(again.bundlePath)) return again;
    checkLoad();
    if (readState(dir) || existsSync(dir)) {
      log("cleaning up what an earlier session left");
      const issues = await tearDown(dir, log);
      if (issues.length) throw new Error(`an earlier session could not be cleaned: ${issues.join("; ")}`);
    }
    const p = sessionPaths(dir);
    const src = resolveSrc();
    const appSource = defaultApp();
    if (!existsSync(appSource)) throw new Error(`no app skeleton at ${appSource}: set E2E_APP to a .app (its Info.plist and resources are used)`);
    const exe = defaultExecutable();
    if (!existsSync(exe)) throw new Error(`no executable at ${exe}: set E2E_EXE to a SwiftPM debug build with PR #329 (apps/menubar/app/.build/debug/CapcomdApp)`);
    mkdirSync(p.dir, { recursive: true, mode: 0o700 });
    let pid = 0;
    let clientId = "";
    try {
      const t0 = Date.now();
      makeFixtures(dir);
      const m = makeBundle(p.bundle, appSource);
      const sw = swapBundle(p.bundle, exe);
      assertTokenCapable(p.bundle);
      log(`bundle ${p.bundle}: skeleton ${appSource} (${m.version}) with ${exe} (${sw.detail}), ad hoc signed`);
      pid = await startDaemon(dir, src, log);
      const client = addClient(dir, src);
      clientId = client.id;
      writeTokenFile(p.token, client.token);
      const state: State = { pid, socket: p.socket, tokenPath: p.token, bundlePath: p.bundle, clientId, src, appSource, sessionDir: dir, startedAt: new Date().toISOString() };
      writeState(state);
      log(`up in ${((Date.now() - t0) / 1000).toFixed(1)} s: daemon ${pid}, client ${clientId || "?"}, token file ${p.token}`);
      return state;
    } catch (e) {
      // A failed start must not leave a half session behind.
      if (pid) { try { process.kill(pid, "SIGINT"); } catch { /* gone */ } }
      await tearDown(dir, log, { pid, clientId, src });
      throw e;
    }
  });
}

/**
 * Stop everything and delete everything: the test copy's processes and preferences, the client token (revoked), the
 * daemon (SIGINT on its own pid), the token file, the session directory. Returns what is STILL there afterwards (empty:
 * nothing left). Safe to call at any time, with or without a state file.
 */
export async function tearDown(dir = SESSION_DIR, log: Log = stderrLog, found?: { pid: number; clientId: string; src: string }): Promise<string[]> {
  const issues: string[] = [];
  const p = sessionPaths(dir);
  const s = readState(dir);
  const pid = s?.pid ?? found?.pid ?? 0;
  const clientId = s?.clientId ?? found?.clientId ?? "";
  const src = s?.src ?? found?.src ?? "";
  const step = async (what: string, f: () => unknown | Promise<unknown>) => { try { await f(); } catch (e) { issues.push(`${what}: ${(e as Error).message}`); } };

  await step("test copy", () => stopCopy(p.bundle));
  await step("revoke client", () => { if (clientId && src && pid && alive(pid)) log(revokeClient(dir, src, clientId)); });
  await step("daemon", async () => { for (const n of await stopDaemon(pid, p.socket)) issues.push(n); });
  await step("token file", () => { if (!removeTokenFile(p.token)) issues.push(`token file ${p.token} still exists`); });
  await step("app state", () => { for (const left of wipeAppState()) issues.push(`left behind: ${left}`); });
  await step("session dir", () => {
    clearState(dir);
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(dir)) issues.push(`${dir} still exists`);
  });
  // Verify, from the outside, that nothing is left.
  if (pid && alive(pid)) issues.push(`daemon pid ${pid} still alive`);
  for (const port of PORTS) if (listeners(port).length) issues.push(`something still listens on :${port}`);
  if (copyPids(p.bundle).length) issues.push("the test copy is still running");
  return issues;
}

export async function down(log: Log = stderrLog, dir = SESSION_DIR): Promise<string[]> {
  return withLock(sessionPaths(dir).lock, "e2e up/down", async () => {
    const t0 = Date.now();
    const issues = await tearDown(dir, log);
    if (issues.length) log(`down left things behind:\n  ${issues.join("\n  ")}`);
    else log(`down in ${((Date.now() - t0) / 1000).toFixed(1)} s: nothing left (daemon, socket, ports, token file, client token, temp dir, app state)`);
    return issues;
  });
}

/**
 * Put the daemon back to fixture state WITHOUT restarting it: the three projects (files and git), the user config
 * (projects, no other setting), the runs a test left (cancelled, archived), and the test copy's own preferences.
 */
export async function reset(dir = SESSION_DIR, log: Log = stderrLog): Promise<void> {
  const s = await isUp(dir);
  if (!s) throw new Error("no session: run `bun run e2e:desktop up` first");
  stopCopy(s.bundlePath);
  resetFixtures(dir);
  const token = readTokenFile(s.tokenPath);
  let runs = 0;
  if (token) runs = await clearRuns(s.socket, token);
  const left = wipeAppState();
  if (left.length) log(`could not remove: ${left.join(", ")}`);
  if (runs) log(`cancelled and archived ${runs} run(s)`);
}

export async function status(dir = SESSION_DIR): Promise<string> {
  const s = readState(dir);
  if (!s) return existsSync(dir) ? `no state file, but ${dir} exists: run \`down\` to clean it` : "down";
  const up = await isUp(dir);
  const f = fixturePaths(dir);
  return [
    up ? "up" : `NOT healthy (daemon ${s.pid} ${alive(s.pid) ? "alive but not answering" : "gone"}): run \`down\` then \`up\``,
    `daemon pid ${s.pid}, socket ${s.socket}, started ${s.startedAt}`,
    `bundle ${s.bundlePath} (from ${s.appSource})`,
    `token file ${s.tokenPath}`,
    `projects ${Object.keys(f).join(", ")}`,
  ].join("\n");
}
