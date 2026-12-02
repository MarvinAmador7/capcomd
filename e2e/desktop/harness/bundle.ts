// The persistent test bundle: ONE copy of the built .app, made once by `up`, with its own bundle id (its own
// UserDefaults, and never in the way of the maintainer's single-instance app) and an ad hoc signature. After that a new
// build is HOT-SWAPPED into it (`swap`): only the executable (and SwiftPM resource bundles) change, then it is signed
// again. The maintainer's installed app is only ever read, and only when E2E_APP names it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { realHome, sh } from "./sh.ts";
import { TOKEN_ARG } from "./token.ts";

export const TEST_BUNDLE_ID = "dev.capcomd.app.e2e";
const PLIST_BUDDY = "/usr/libexec/PlistBuddy";

const infoPlist = (app: string) => join(app, "Contents", "Info.plist");
const plist = (app: string, key: string) => sh(PLIST_BUDDY, ["-c", `Print :${key}`, infoPlist(app)]);

export const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The executable inside a .app (CFBundleExecutable). */
export function executableOf(app: string): string {
  const name = plist(app, "CFBundleExecutable").out;
  if (!name) throw new Error(`${app} has no CFBundleExecutable`);
  return join(app, "Contents", "MacOS", name);
}

/**
 * Does this executable know the `-capcomd.tokenPath` launch override (PR #329)? A build without it reads the Keychain,
 * which can raise a system prompt on the maintainer's screen: the harness refuses to launch one. The key is a string in
 * the binary, so a plain byte search finds it. E2E_SKIP_TOKEN_CHECK=1 turns the check off (only if you know better).
 */
export function supportsTokenPath(exe: string): boolean {
  if (process.env.E2E_SKIP_TOKEN_CHECK === "1") return true;
  return readFileSync(exe).includes(Buffer.from(TOKEN_ARG, "utf8"));
}

/** What `up` and `swap` leave in the bundle; `fingerprint` identifies the installed build (see `fingerprint`). */
interface Marker { source: string; fingerprint: string; version: string }
/** Beside the bundle, not in it: a file in a signed bundle would be unsealed content. */
const markerPath = (bundle: string) => join(dirname(bundle), "marker.json");
const readMarker = (bundle: string): Marker | null => {
  try { return JSON.parse(readFileSync(markerPath(bundle), "utf8")) as Marker; } catch { return null; }
};

function sign(bundle: string): void {
  const r = sh("codesign", ["--force", "--deep", "-s", "-", bundle], { timeoutMs: 120_000 });
  if (r.code !== 0) throw new Error(`could not sign ${bundle}: ${r.err}`);
  const v = sh("codesign", ["--verify", "--deep", bundle]);
  if (v.code !== 0) throw new Error(`the signed bundle does not verify: ${v.err}`);
}

/**
 * Make the persistent bundle from a .app SKELETON (once): its Info.plist, icon and resources. The skeleton may be the
 * installed app (only read, never launched): its own executable (beta.1 reads the Keychain) is replaced by `swapBundle`
 * with a build that knows the token-file override, and `assertTokenCapable` refuses to go on until it does.
 */
export function makeBundle(bundle: string, source: string): Marker {
  if (!existsSync(infoPlist(source))) throw new Error(`${source} is not a .app bundle`);
  const id = plist(source, "CFBundleIdentifier").out;
  if (id === TEST_BUNDLE_ID) throw new Error(`${source} already has the test bundle id: pass the built app, not a copy`);
  const exe = executableOf(source);
  rmSync(bundle, { recursive: true, force: true });
  sh("mkdir", ["-p", dirname(bundle)]);
  const cp = sh("ditto", [source, bundle], { timeoutMs: 120_000 });
  if (cp.code !== 0) throw new Error(`could not copy the app: ${cp.err}`);
  const set = sh(PLIST_BUDDY, ["-c", `Set :CFBundleIdentifier ${TEST_BUNDLE_ID}`, infoPlist(bundle)]);
  if (set.code !== 0) throw new Error(`could not set the bundle id: ${set.err}`);
  sign(bundle);
  const m: Marker = { source, fingerprint: fingerprint(exe, []), version: plist(source, "CFBundleShortVersionString").out };
  writeFileSync(markerPath(bundle), JSON.stringify(m));
  return m;
}

/** Throw unless the bundle's executable knows the token-file override (a build without it would read the Keychain). */
export function assertTokenCapable(bundle: string): void {
  if (!supportsTokenPath(executableOf(bundle))) {
    throw new Error(`the test bundle's executable does not know -${TOKEN_ARG} (PR #329): it would read the Keychain and may prompt the maintainer. Pass a build WITH #329 as E2E_EXE (a SwiftPM debug executable: apps/menubar/app/.build/debug/CapcomdApp).`);
  }
}

export interface SwapResult { changed: boolean; ms: number; detail: string }

/**
 * Hot-swap a new build into the persistent bundle: `from` is a built executable (SwiftPM's `.build/debug/CapcomdApp`; its
 * sibling `*.bundle` resource bundles go to Contents/Resources, as build-app.sh puts them) or a whole .app (its Contents are
 * synced over). Unchanged executable: nothing happens (milliseconds). Seconds otherwise: one file copy and a signature.
 */
export function swapBundle(bundle: string, from: string): SwapResult {
  const t0 = Date.now();
  if (!existsSync(infoPlist(bundle))) throw new Error(`no test bundle at ${bundle}: run \`bun run e2e:desktop up\` first`);
  const isApp = from.endsWith(".app");
  const newExe = isApp ? executableOf(from) : from;
  if (!existsSync(newExe) || !statSync(newExe).isFile()) throw new Error(`${newExe} is not a file`);
  if (!supportsTokenPath(newExe)) throw new Error(`${newExe} does not know -${TOKEN_ARG} (PR #329): it would read the Keychain. Build from a branch with #329.`);
  const resources = isApp ? [] : siblingBundles(dirname(newExe));
  const print = fingerprint(newExe, resources);
  const marker = readMarker(bundle);
  if (marker?.fingerprint === print && !isApp) return { changed: false, ms: Date.now() - t0, detail: "build unchanged" };
  if (isApp) {
    const r = sh("rsync", ["-a", "--delete", `${join(from, "Contents")}/`, `${join(bundle, "Contents")}/`], { timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(`could not sync ${from}: ${r.err}`);
    const set = sh(PLIST_BUDDY, ["-c", `Set :CFBundleIdentifier ${TEST_BUNDLE_ID}`, infoPlist(bundle)]);
    if (set.code !== 0) throw new Error(`could not set the bundle id: ${set.err}`);
  } else {
    const dest = executableOf(bundle);
    const cp = sh("cp", [newExe, dest]);
    if (cp.code !== 0) throw new Error(`could not copy the executable: ${cp.err}`);
    for (const b of resources) {
      const r = sh("rsync", ["-a", "--delete", `${b}/`, `${join(bundle, "Contents", "Resources", basename(b))}/`]);
      if (r.code !== 0) throw new Error(`could not copy ${b}: ${r.err}`);
    }
  }
  sign(bundle);
  writeFileSync(markerPath(bundle), JSON.stringify({ source: from, fingerprint: print, version: marker?.version ?? "" } satisfies Marker));
  return { changed: true, ms: Date.now() - t0, detail: isApp ? "synced the .app" : `executable${resources.length ? ` and ${resources.length} resource bundle(s)` : ""}` };
}

/** What identifies a build: the executable's hash and the size and mtime of every file in its resource bundles. */
export function fingerprint(exe: string, resourceBundles: string[]): string {
  const h = createHash("sha256").update(sha256(exe));
  const walk = (dir: string) => {
    for (const n of readdirSync(dir).sort()) {
      const p = join(dir, n);
      const st = statSync(p);
      if (st.isDirectory()) walk(p); else h.update(`${p}:${st.size}:${st.mtimeMs}\n`);
    }
  };
  for (const b of resourceBundles) walk(b);
  return h.digest("hex");
}

/** SwiftPM resource bundles next to a built executable (test targets' bundles are skipped, as build-app.sh does). */
export function siblingBundles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => n.endsWith(".bundle") && !n.endsWith("Tests.bundle")).map((n) => join(dir, n));
  } catch { return []; }
}

// ── the copy's own state ─────────────────────────────────────────────────────────────────────

/** The copy's own preference files and caches (real HOME: the app runs with it). Never the maintainer's app's. */
function leftovers(): string[] {
  const lib = join(realHome(), "Library");
  return [
    join(lib, "Preferences", `${TEST_BUNDLE_ID}.plist`),
    join(lib, "Saved Application State", `${TEST_BUNDLE_ID}.savedState`),
    join(lib, "Caches", TEST_BUNDLE_ID),
    join(lib, "HTTPStorages", TEST_BUNDLE_ID),
    join(lib, "HTTPStorages", `${TEST_BUNDLE_ID}.binarycookies`),
    join(lib, "WebKit", TEST_BUNDLE_ID),
  ];
}

/** Forget everything the copy stored (its defaults domain too, through cfprefsd). Returns what could not be removed. */
export function wipeAppState(): string[] {
  sh("defaults", ["delete", TEST_BUNDLE_ID]);
  for (const p of leftovers()) rmSync(p, { recursive: true, force: true });
  return leftovers().filter((p) => existsSync(p));
}

/** Pids of the test copy's processes (matched by the exact path of its executables, never by pattern). */
export function copyPids(bundle: string): number[] {
  const exe = join(bundle, "Contents", "MacOS") + "/";
  const pids: number[] = [];
  for (const line of sh("ps", ["-axo", "pid=,command="]).out.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && m[2]!.startsWith(exe)) pids.push(Number(m[1]));
  }
  return pids;
}

export function stopCopy(bundle: string): void {
  for (const pid of copyPids(bundle)) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
}
