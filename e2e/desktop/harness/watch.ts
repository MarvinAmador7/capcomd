// `watch <test>`: on a change under the app's sources, build INCREMENTALLY (one Swift build at a time on this Mac, through
// a global lock every agent shares), hot-swap the executable into the test bundle, rerun the chosen tests, print the result.
import { spawn } from "node:child_process";
import { existsSync, watch as fsWatch } from "node:fs";
import { join } from "node:path";
import { swapBundle } from "./bundle.ts";
import { withLock } from "./lock.ts";
import { APP_PKG, APP_SOURCES, SWIFT_BUILD_LOCK } from "./paths.ts";
import { runTests } from "./runner.ts";
import { up, type Log } from "./session.ts";
import { sh } from "./sh.ts";

const PRODUCT = "CapcomdApp";

/** A source file worth rebuilding for: Swift, the package manifest, and files a target bundles (fonts, assets). */
export function watchedPath(rel: string): boolean {
  if (!rel || rel.split("/").some((p) => p.startsWith(".") || p === ".build")) return false;
  return /\.(swift|ttf|otf|json|png|pdf|plist|strings)$/i.test(rel) || rel === "Package.swift";
}

/** The `error:` lines of a Swift build's output (what an agent needs; the rest is noise). */
export function buildErrors(output: string, max = 20): string[] {
  const lines = output.split("\n").filter((l) => /\berror:/.test(l));
  return [...new Set(lines)].slice(0, max);
}

/** Debounce: calls inside `ms` of each other become one, `ms` after the last. */
export function debounced(f: () => void, ms: number): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return () => { if (t) clearTimeout(t); t = setTimeout(f, ms); };
}

function swiftBuild(log: Log): Promise<{ ok: boolean; ms: number; output: string }> {
  return new Promise((done) => {
    const t0 = Date.now();
    let output = "";
    const child = spawn("swift", ["build", "--product", PRODUCT, "--package-path", APP_PKG], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("exit", (code) => done({ ok: code === 0, ms: Date.now() - t0, output }));
    child.on("error", (e) => { log(`could not start swift: ${e.message}`); done({ ok: false, ms: Date.now() - t0, output: String(e) }); });
  });
}

/** One cycle: build (locked), swap, run. Returns the run's exit code, or 2 when the build failed. */
export async function cycle(testArgs: string[], log: Log): Promise<number> {
  const t0 = Date.now();
  const state = await up(log);
  const build = await withLock(SWIFT_BUILD_LOCK, "swift build (e2e watch)", () => swiftBuild(log), { waitMs: 20 * 60_000, onWait: (h) => log(`another Swift build holds the lock (${h.label}, pid ${h.pid}): waiting`) });
  if (!build.ok) {
    console.log(`BUILD FAILED in ${(build.ms / 1000).toFixed(1)}s`);
    for (const l of buildErrors(build.output)) console.log(`  ${l}`);
    return 2;
  }
  const bin = sh("swift", ["build", "--show-bin-path", "--package-path", APP_PKG]).out;
  const exe = join(bin, PRODUCT);
  if (!existsSync(exe)) { console.log(`build ok but ${exe} is missing`); return 2; }
  const swap = swapBundle(state.bundlePath, exe);
  log(`build ${(build.ms / 1000).toFixed(1)}s, swap ${swap.ms} ms (${swap.detail})`);
  const code = await runTests(testArgs, log, { skipLoadCheck: true });
  console.log(`${code === 0 ? "GREEN" : "RED"}: edit to result ${((Date.now() - t0) / 1000).toFixed(1)}s (build ${(build.ms / 1000).toFixed(1)}s, swap ${swap.ms} ms)`);
  return code;
}

/** `watch`: a cycle now, then one on every change (debounced), never two at once. Runs until interrupted. */
export async function watch(testArgs: string[], o: { once: boolean }, log: Log): Promise<number> {
  if (o.once) return cycle(testArgs, log);
  let pending = false;
  let busy = false;
  const go = async () => {
    if (busy) { pending = true; return; }
    busy = true;
    try { do { pending = false; await cycle(testArgs, log); } while (pending); }
    catch (e) { log((e as Error).message); }
    finally { busy = false; }
    log("watching for changes (Ctrl-C to stop)");
  };
  const kick = debounced(() => { void go(); }, 800);
  const watcher = fsWatch(APP_SOURCES, { recursive: true }, (_ev, name) => { if (name && watchedPath(String(name))) kick(); });
  const pkg = fsWatch(join(APP_PKG, "Package.swift"), () => kick());
  await go();
  await new Promise<void>((resolve) => {
    const stop = () => { watcher.close(); pkg.close(); resolve(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
