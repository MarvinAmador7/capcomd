// Running tests against the warm session: the e2e CLI is started per run (a second or two), the daemon and the test bundle
// are already there. One GUI run at a time (a lock), a cheap reset first, one summary line per test after.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { compareAccents, CONTROLS } from "./accent.ts";
import { checkLoad, loadInflated, withLock } from "./lock.ts";
import { promptMarker, startWatchdog } from "./watchdog.ts";
import { stopCopy } from "./bundle.ts";
import { E2E_DIR, GUI_LOCK, REPO_DIR, RESULTS_DIR, SESSION_DIR } from "./paths.ts";
import { exitCodeOf, formatRows, readResults, skippedRow, totalLine, type Row } from "./report.ts";
import { ACCENTS } from "./launch.ts";
import { globMatch, parseRunArgs, relevantChange, tagsForChanged, type ChangedMap, type RunArgs } from "./select.ts";
import { fixturePaths } from "./daemon.ts";
import { reset, up, type Log } from "./session.ts";
import { sh } from "./sh.ts";
import type { State } from "./state.ts";

const E2E_BIN = join(E2E_DIR, "node_modules", "e2e", "dist", "cli", "bin.js");

/** The environment every e2e child gets: telemetry off, where tests write samples, the fixture paths. No secrets. */
export function childEnv(state: State, results: string, shots: boolean, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    E2E_TELEMETRY_DISABLED: "1",
    E2E_SESSION_DIR: state.sessionDir,
    E2E_SAMPLES_DIR: join(results, "samples"),
    E2E_PROJECTS_JSON: JSON.stringify(fixturePaths(state.sessionDir)),
    ...(shots ? { E2E_SHOTS: "1" } : {}),
    ...extra,
  };
}

/** Refuse to go on after a prompt was seen in this session (look at why, then `down`). */
export function assertNoPrompt(state: State): void {
  const m = promptMarker(state.sessionDir);
  if (m) throw new Error(`an earlier run saw an authentication prompt and was stopped; not running again until you have looked at why and run \`down\`:\n${m.trim()}`);
}

/**
 * The e2e CLI, stdout to a log file (our summary replaces its output), stderr through, WATCHED: if a prompt process appears
 * while it runs, the test copy is killed, the child is stopped and this resolves with exit code 4 (and `promptMessage`).
 */
export function runE2E(args: string[], env: Record<string, string>, logFile: string, state: State): Promise<number> {
  return new Promise((done) => {
    const out = openSync(logFile, "a");
    const child = spawn("node", [E2E_BIN, "run", "--config", join(E2E_DIR, "e2e.config.ts"), "--reporter", "list", ...args], { cwd: E2E_DIR, env, stdio: ["ignore", out, "inherit"] });
    const dog = startWatchdog({
      bundle: state.bundlePath, sessionDir: state.sessionDir,
      onSeen: (m) => { promptMessage = m; console.error(`\n[e2e:desktop] ${m}`); try { child.kill("SIGTERM"); } catch { /* gone */ } },
    });
    const forward = (sig: NodeJS.Signals) => { try { child.kill(sig); } catch { /* gone */ } };
    process.once("SIGINT", forward);
    process.once("SIGTERM", forward);
    child.on("exit", (code) => {
      stopCopy(state.bundlePath);
      // One more read of the log for a prompt the polling missed, then stop watching.
      void dog.finalCheck().then((m) => { dog.stop(); if (m && !promptMessage) { promptMessage = m; console.error(`\n[e2e:desktop] ${m}`); } done(m ? 4 : (code ?? 4)); });
    });
    child.on("error", () => { dog.stop(); done(4); });
  });
}
let promptMessage: string | null = null;

/** Keep the newest few result directories (screenshots add up); touches only run-* directories of ours. */
export function pruneResults(keep = 8): void {
  try {
    const runs = readdirSync(RESULTS_DIR).filter((n) => n.startsWith("run-")).sort();
    for (const n of runs.slice(0, Math.max(0, runs.length - keep))) rmSync(join(RESULTS_DIR, n), { recursive: true, force: true });
  } catch { /* none yet */ }
}

export function newResultsDir(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = join(RESULTS_DIR, `run-${stamp}`);
  mkdirSync(join(dir, "samples"), { recursive: true });
  pruneResults();
  return dir;
}

/** The files changed in the working tree against HEAD, plus untracked ones. */
export function changedFiles(): string[] {
  const a = sh("git", ["diff", "--name-only", "HEAD"], { cwd: REPO_DIR }).out.split("\n");
  const b = sh("git", ["ls-files", "--others", "--exclude-standard"], { cwd: REPO_DIR }).out.split("\n");
  return [...new Set([...a, ...b].filter(Boolean))];
}

export function readChangedMap(): ChangedMap {
  return JSON.parse(readFileSync(join(E2E_DIR, "desktop", "changed-map.json"), "utf8")) as ChangedMap;
}

interface Plan { tags: string[]; note: string; skip: boolean }

/** `--changed`: the tags the working tree's changes call for. */
export function planChanged(args: RunArgs, files = changedFiles(), map = readChangedMap()): Plan {
  const relevant = files.filter(relevantChange);
  if (!relevant.length) return { tags: [], note: "no changes in the app or the e2e directory", skip: true };
  const pick = tagsForChanged(relevant, map, globMatch);
  if (pick.all) return { tags: [], note: "e2e/ changed: running everything", skip: false };
  const tags = [...new Set([...pick.tags, ...args.tags])];
  if (!tags.length) return { tags: ["smoke"], note: `${relevant.length} changed file(s), none mapped: smoke`, skip: false };
  return { tags, note: `changed ${relevant.length} file(s) -> @${tags.join(", @")}`, skip: false };
}

/** Run the chosen tests; returns the process exit code (1 only for a red test). */
export async function runTests(argv: string[], log: Log, o: { skipLoadCheck?: boolean } = {}): Promise<number> {
  const args = parseRunArgs(argv, E2E_DIR);
  if (!o.skipLoadCheck) checkLoad();
  let tags = args.tags;
  if (args.changed) {
    const plan = planChanged(args);
    log(plan.note);
    if (plan.skip) return 0;
    tags = plan.tags;
  }
  const t0 = Date.now();
  const state = await up(log);
  assertNoPrompt(state);
  return withLock(GUI_LOCK, "e2e run", async () => {
    const t1 = Date.now();
    const inflated = loadInflated();
    if (!args.noReset) await reset(SESSION_DIR, log);
    const results = newResultsDir();
    const logFile = join(results, "e2e.log");
    const env = childEnv(state, results, args.shots);
    const filter = [...(args.grep ? ["--grep", args.grep] : []), ...args.files];
    const mainArgs = ["--target", "desktop", "--exclude-tag", "accent,tool", ...(tags.length ? ["--tag", tags.join(",")] : []), "--pass-with-no-tests", ...filter, "--output", join(results, "main")];
    const wantsAccent = args.accent || tags.includes("accent");
    const code = await runE2E(mainArgs, env, logFile, state);
    if (promptMessage) { console.error(promptMessage); return 4; }
    let accentCode = 0;
    const rows: Row[] = readResults(join(results, "main"));
    if (wantsAccent) {
      // The main run changed the fixtures (a test sets a project up): the accent tests need them as they started.
      if (!args.noReset) await reset(SESSION_DIR, log);
      log("accent check: the test copy is brought to the FRONT for it (an inactive window paints grey): do not type meanwhile");
      for (const name of Object.keys(ACCENTS)) {
        accentCode = Math.max(accentCode, await runE2E(["--target", name, "--tag", "accent", "--headed", "--pass-with-no-tests", ...(args.grep ? ["--grep", args.grep] : []), "--output", join(results, name)], { ...env, E2E_ACCENT: "1", E2E_TARGET_NAME: name }, logFile, state));
        rows.push(...readResults(join(results, name)));
      }
      rows.push(...compareAccents(join(results, "samples"), rows.some((r) => r.target.startsWith("accent-"))));
    } else if (!tags.length && !args.files.length && !args.grep) {
      for (const c of CONTROLS) rows.push(skippedRow(c.title, "not run: needs the test copy in front (pass --accent when the Mac is yours)"));
    }
    const infra = code >= 2 || accentCode >= 2;
    for (const line of formatRows(rows, { shots: args.shots, inflated })) console.log(line);
    console.log(totalLine(rows, Date.now() - t0, inflated) + `  (run ${((Date.now() - t1) / 1000).toFixed(1)}s after the session was ready)`);
    console.log(`results: ${results}`);
    if (infra) console.error(`the e2e CLI failed (exit ${code}/${accentCode}), not a test: tail of ${logFile}\n${tailOf(logFile)}`);
    return infra ? 3 : exitCodeOf(rows);
  }, { waitMs: 180_000, onWait: (h) => log(`waiting for ${h.label} (pid ${h.pid}) to finish: one GUI run at a time`) });
}

const tailOf = (f: string, n = 25) => { try { return readFileSync(f, "utf8").split("\n").slice(-n).join("\n"); } catch { return ""; } };

// ── shot ────────────────────────────────────────────────────────────────────────────────────

/** `shot [screen]`: launch the test copy at a screen; one screenshot and the accessibility tree out. Screens: see tests/tool/shot.e2e.ts. */
export async function shot(screen: string, log: Log): Promise<number> {
  checkLoad();
  const state = await up(log);
  assertNoPrompt(state);
  return withLock(GUI_LOCK, "e2e shot", async () => {
    await reset(SESSION_DIR, log);
    const results = newResultsDir();
    const out = join(results, "shot.json");
    const env = childEnv(state, results, false, { E2E_SHOT: screen, E2E_SHOT_OUT: out });
    const code = await runE2E(["--target", "desktop", "--tag", "tool", "desktop/tests/tool/shot.e2e.ts", "--output", join(results, "main")], env, join(results, "e2e.log"), state);
    if (promptMessage) return 4;
    if (!existsSync(out)) { console.error(`no screenshot (exit ${code}):\n${tailOf(join(results, "e2e.log"))}`); return 3; }
    const j = JSON.parse(readFileSync(out, "utf8")) as { screen: string; screenshot: string; tree: string };
    console.log(`screen: ${j.screen}\nscreenshot: ${j.screenshot}\n--- accessibility tree ---\n${j.tree}`);
    return 0;
  }, { waitMs: 180_000, onWait: (h) => log(`waiting for ${h.label} (pid ${h.pid})`) });
}

