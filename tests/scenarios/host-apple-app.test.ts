// ADR-028 §3: an Apple app built and tested on This Mac, through the host provider, in a worktree with its Apple
// defaults. The fixture (tests/fixtures/ios-app: a SwiftUI app, iOS and macOS, with hosted XCTest tests) is built for
// the iOS Simulator into the worktree's own DerivedData (inside Codex's workspace-write sandbox when codex is installed,
// with the nested-sandbox fix), its tests run (macOS destination: no device in the user's simulator set is touched), and
// the iOS build is installed and launched on a device in the worktree's private simulator set. Removing the worktree
// removes that device. Gated: opt-in with CAPCOMD_TEST_XCODE=1, on macOS with Xcode and an iOS simulator runtime. It
// boots a simulator and runs xcodebuild for minutes, which starves the other scenario files run beside it (their
// engines stop answering), so it never runs in the parallel suites: the release workflow runs it alone in its own job.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

function iosRuntime(): string | null {
  if (process.env.CAPCOMD_TEST_XCODE !== "1") return null;
  if (process.platform !== "darwin" || !Bun.which("xcodebuild")) return null;
  if (Bun.spawnSync(["xcodebuild", "-version"], { stdout: "ignore", stderr: "ignore" }).exitCode !== 0) return null;
  const r = Bun.spawnSync(["xcrun", "simctl", "list", "runtimes", "-j"], { stdout: "pipe", stderr: "ignore" });
  if (r.exitCode !== 0) return null;
  try {
    const rts = (JSON.parse(r.stdout.toString()).runtimes as Array<{ identifier: string; isAvailable: boolean; platform?: string; version: string }>)
      .filter((x) => x.isAvailable && /iOS/.test(x.identifier));
    return rts.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }))[0]?.identifier ?? null;
  } catch { return null; }
}
const RUNTIME = iosRuntime();
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-host-apple-")));
const saved = { ...process.env };
afterAll(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  rmSync(ROOT, { recursive: true, force: true });
});

const sh = (cwd: string, cmd: string) => {
  const r = Bun.spawnSync(["sh", "-c", cmd], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

describe.skipIf(!RUNTIME)("This Mac builds and tests an Apple app (Xcode, the Simulator)", () => {
  test("build for the Simulator in the worktree's DerivedData, run its tests, install and launch it in a private simulator set", async () => {
    const env = { ...process.env, CAPCOMD_HOME: join(ROOT, "home"), CAPCOMD_NO_CONFIG: "1" };
    process.env.CAPCOMD_HOME = env.CAPCOMD_HOME;
    const main = join(ROOT, "app");
    cpSync(new URL("../fixtures/ios-app", import.meta.url).pathname, main, { recursive: true });
    sh(main, "git init -q -b main . && git add -A && git commit -qm app");
    const S = await import("../../src/worktrees/service");
    const { HostProvider } = await import("../../src/providers/host");
    const wt = await S.createWorktree({ name: "feat/apple", project: main, env, noSetup: true });
    expect(wt.env.CAPCOMD_DERIVED_DATA).toBe(join(wt.path, ".capcomd-worktree", "DerivedData"));
    const p = new HostProvider({ env });
    const { id } = await p.ensure({ idemKey: `apple-${Date.now()}`, egressAllow: ["*"], isolated: true, ttlSeconds: 3600, labels: {} });
    const times: Record<string, number> = {};
    const run = async (what: string, cmd: string, timeoutMs = 600_000) => {
      const t0 = Date.now();
      const r = await p.exec(id, ["sh", "-c", cmd], { cwd: wt.path, env: { ...wt.env }, timeoutMs });
      times[what] = Date.now() - t0;
      if (r.code !== 0) console.error(`${what} failed (${r.code}):\n${(r.stdout + r.stderr).slice(-3000)}`);
      return r;
    };
    try {
      // Under Codex's own sandbox when codex is installed (the harness an agent would run it in), else as it is.
      const codex = Bun.which("codex") ? `codex sandbox -P :workspace -C ${JSON.stringify(wt.path)} -- ` : "";
      const flags = `-project TinyApp.xcodeproj -scheme TinyApp -derivedDataPath "$CAPCOMD_DERIVED_DATA" 'OTHER_SWIFT_FLAGS=$(inherited) -disable-sandbox'`;
      const build = await run("build", `${codex}xcodebuild ${flags} -destination 'generic/platform=iOS Simulator' build-for-testing`);
      expect(build.code).toBe(0);
      expect(build.stdout).toContain("TEST BUILD SUCCEEDED");
      const app = join(wt.env.CAPCOMD_DERIVED_DATA!, "Build", "Products", "Debug-iphonesimulator", "TinyApp.app");
      expect(existsSync(app)).toBe(true);
      const tests = await run("test", `xcodebuild ${flags} -destination 'platform=macOS' test`);
      expect(tests.code).toBe(0);
      expect(tests.stdout).toMatch(/Executed 2 tests, with 0 failures/);

      // The worktree's own simulator set: nothing in the user's.
      const set = wt.env.CAPCOMD_SIM_SET!;
      const defaultSet = () => (Object.values(JSON.parse(sh(ROOT, "xcrun simctl list devices -j")).devices) as Array<Array<{ udid: string }>>).flat().map((d) => d.udid).sort();
      const before = defaultSet();
      const made = await run("create", `mkdir -p "$CAPCOMD_SIM_SET" && xcrun simctl --set "$CAPCOMD_SIM_SET" create capcomd-fixture com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro ${RUNTIME}`);
      expect(made.code).toBe(0);
      const udid = made.stdout.trim();
      expect((await run("boot", `xcrun simctl --set "$CAPCOMD_SIM_SET" bootstatus ${udid} -b`, 300_000)).code).toBe(0);
      expect((await run("install", `xcrun simctl --set "$CAPCOMD_SIM_SET" install ${udid} ${JSON.stringify(app)}`)).code).toBe(0);
      const launched = await run("launch", `xcrun simctl --set "$CAPCOMD_SIM_SET" launch ${udid} dev.capcomd.fixture.TinyApp`);
      expect(launched.code).toBe(0);
      expect(launched.stdout).toContain("dev.capcomd.fixture.TinyApp:");
      expect((await run("screenshot", `xcrun simctl --set "$CAPCOMD_SIM_SET" io ${udid} screenshot "$CAPCOMD_WORKTREE_DATA/shot.png"`)).code).toBe(0);
      // The user's default set: the same devices, ours not among them.
      expect(defaultSet()).toEqual(before);
      expect(before).not.toContain(udid);
      console.log(`[host-apple-app] ms: ${JSON.stringify(times)}`);

      // Removing the worktree shuts its devices down and deletes them.
      await S.removeWorktree(`id:${wt.id}`, { force: true, env });
      expect(existsSync(set) ? readdirSync(set).filter((f) => /^[0-9A-F-]{36}$/.test(f)) : []).toEqual([]);
    } finally {
      await S.removeWorktree(`id:${wt.id}`, { force: true, env }).catch(() => {});
      await p.destroy(id);
    }
  }, 900_000);
});
