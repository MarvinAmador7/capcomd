// Self tests of the harness's pure helpers (no app, no daemon, no Keychain). `bun run e2e:typecheck`. Named *.selftest.ts on purpose: a bare `bun test` at the root does not pick them up, and they are in no CI script.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { compareAccents, judgeAccents } from "../harness/accent.ts";
import { agentProfiles, daemonEnv, driverEnv, writeAgentProfiles } from "../harness/daemon.ts";
import { holder, tryLock, unlock, withLock } from "../harness/lock.ts";
import { distance, medianColor, readPng } from "../harness/pixels.ts";
import { formatRows, rowOf, totalLine, exitCodeOf } from "../harness/report.ts";
import { parseRunArgs, tagsForChanged } from "../harness/select.ts";
import { testDomain } from "../harness/paths.ts";
import { launchArguments } from "../harness/launch.ts";
import { TOKEN_ARG, readTokenFile, removeTokenFile, tokenFileText, writeTokenFile } from "../harness/token.ts";
import { keychainPromptLines, logStart, newPrompts, PROMPT_PROCESSES } from "../harness/watchdog.ts";
import { buildErrors, debounced, watchedPath } from "../harness/watch.ts";
import changedMap from "../changed-map.json";
import { statSync } from "node:fs";

const tmp = mkdtempSync(join(tmpdir(), "e2e-selftest-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const E2E = join(import.meta.dir, "..", "..");

test("custom sessions cannot reset the default copy or each other", () => {
  expect(testDomain("/private/tmp/capcomd-e2e-session")).toBe("dev.capcomd.app.e2e");
  expect(testDomain(tmp)).toMatch(/^dev\.capcomd\.app\.e2e\.[a-f0-9]{12}$/);
  expect(testDomain(tmp)).not.toBe(testDomain(tmp + "-another"));
});

describe("select", () => {
  test("parses files, tags, grep and flags", () => {
    const a = parseRunArgs(["composer", "@place,@settings", "--grep", "Shift", "--shots", "--changed"], E2E, {});
    expect(a.files).toEqual(["desktop/tests/composer.e2e.ts"]);
    expect(a.tags).toEqual(["place", "settings"]);
    expect(a.grep).toBe("Shift");
    expect(a.shots && a.changed).toBe(true);
  });
  test("E2E_FILTER is a grep", () => expect(parseRunArgs([], E2E, { E2E_FILTER: "relaunch" }).grep).toBe("relaunch"));
  test("an unknown file or option is an error", () => {
    expect(() => parseRunArgs(["nope"], E2E, {})).toThrow(/no test file/);
    expect(() => parseRunArgs(["--wat"], E2E, {})).toThrow(/unknown option/);
  });
  test("changed files map to tags, unmapped ones are listed", () => {
    const p = tagsForChanged(["apps/menubar/rune/src/view/composer.rs", "apps/menubar/rune/src/view/preferences.rs", "docs/x.md"], changedMap);
    expect(p.tags).toEqual(["accounts", "composer", "model", "place", "settings", "setup", "smoke", "start"]);
    expect(p.unmapped).toEqual(["docs/x.md"]);
    expect(p.all).toBe(false);
  });
  test("a change under e2e/ runs everything", () => expect(tagsForChanged(["e2e/desktop/cli.ts"], changedMap).all).toBe(true));
  test("the dropdown, place switch and provider artwork select the relevant desktop tests", () => {
    const tags = (file: string) => tagsForChanged([`apps/menubar/rune/src/${file}`], changedMap).tags;
    expect(tags("planner.rs")).toContain("model");
    expect(tags("view/model_menu.rs")).toContain("model");
    expect(tags("view/place.rs")).toContain("place");
    expect(tags("view/marks/claude.svg")).toContain("accounts");
  });
  test("a Rust module nothing names falls back to smoke", () => expect(tagsForChanged(["apps/menubar/rune/src/avatar.rs"], changedMap).tags).toEqual(["smoke"]));
});

describe("lock", () => {
  test("a held lock refuses, a stale one is taken over, unlock frees it", () => {
    const f = join(tmp, "a.lock");
    expect(tryLock(f, "me")).toBeNull();
    expect(holder(f)?.label).toBe("me");
    writeFileSync(f, JSON.stringify({ pid: 999999, label: "dead", since: "" }));
    expect(tryLock(f, "me")).toBeNull(); // dead pid: stale
    unlock(f);
    expect(holder(f)).toBeNull();
  });
  test("withLock runs and releases", async () => {
    const f = join(tmp, "b.lock");
    expect(await withLock(f, "x", async () => 7)).toBe(7);
    expect(holder(f)).toBeNull();
  });
});

describe("token (a file, never the Keychain)", () => {
  test("is written 0600, read back, removed", () => {
    const f = join(tmp, "token");
    writeTokenFile(f, "abc123");
    expect(readTokenFile(f)).toBe("abc123");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(tokenFileText("abc123")).toBe("abc123\n");
    expect(removeTokenFile(f)).toBe(true);
  });
  test("the launch arguments name the file, skip onboarding and keep the app behind everything, in one place", () => {
    expect(launchArguments({ socket: "/s", tokenPath: "/t" })).toEqual({ "capcomd.socketPath": "/s", [TOKEN_ARG]: "/t", "capcomd.onboarding.finished": "YES", "capcomd.backdrop": "YES" });
  });
  test("an accent target is launched in front: no backdrop", () => {
    const a = launchArguments({ socket: "/s", tokenPath: "/t" }, { AppleAccentColor: 4 });
    expect(a).toEqual({ "capcomd.socketPath": "/s", [TOKEN_ARG]: "/t", "capcomd.onboarding.finished": "YES", AppleAccentColor: 4 });
  });
});

describe("watchdog", () => {
  test("only a SecurityAgent that was not there before counts", () => {
    expect(PROMPT_PROCESSES).toEqual(["SecurityAgent"]); // AutoFill and Touch ID agents start for any app: not triggers
    expect(newPrompts({ SecurityAgent: [] }, { SecurityAgent: [] })).toEqual([]);
    expect(newPrompts({ SecurityAgent: [12] }, { SecurityAgent: [12] })).toEqual([]);
    expect(newPrompts({ SecurityAgent: [12] }, { SecurityAgent: [12, 41546] })).toEqual([{ name: "SecurityAgent", pid: 41546 }]);
  });
  test("a log line counts only for this run's test copy", () => {
    const copy = "/private/tmp/capcomd-e2e-session/app/capcomd-e2e.app";
    const log = [
      `2026-12-02 14:56:43.1 securityd: displaying keychain prompt for ${copy}/Contents/MacOS/CapcomdApp`,
      "2026-12-02 14:56:44.2 securityd: displaying keychain prompt for /Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      `2026-12-02 14:56:45.3 other: ${copy} started`,
    ].join("\n");
    expect(keychainPromptLines(log, copy)).toEqual([log.split("\n")[0]!]);
    expect(keychainPromptLines("", copy)).toEqual([]);
  });
  test("the log start is local time to the second", () => {
    expect(logStart(new Date(2026, 11, 2, 9, 5, 7))).toBe("2026-12-02 09:05:07");
  });
});

describe("watch helpers", () => {
  test("watched paths", () => {
    expect(watchedPath("view.rs")).toBe(true);
    expect(watchedPath("Cargo.toml")).toBe(true);
    expect(watchedPath("src/view.rs")).toBe(true);
    expect(watchedPath("CapcomdApp/Fonts/Geist.ttf")).toBe(true);
    expect(watchedPath("target/debug/x.rs")).toBe(false);
    expect(watchedPath("src/.#view.rs")).toBe(false);
    expect(watchedPath("notes.md")).toBe(false);
  });
  test("build errors are the error: lines, once each", () => {
    const out = "Compiling A\nerror[E0425]: cannot find value x in this scope\nerror[E0425]: cannot find value x in this scope\nwarning: y\n";
    expect(buildErrors(out)).toEqual(["error[E0425]: cannot find value x in this scope"]);
  });
  test("debounce collapses a burst into one call", async () => {
    let n = 0;
    const d = debounced(() => { n++; }, 20);
    d(); d(); d();
    await new Promise((r) => setTimeout(r, 80));
    expect(n).toBe(1);
  });
});

describe("report", () => {
  const raw = (status: string, tags: string[] = [], err = "") => ({ status, titlePath: ["t"], tags, targetId: "desktop", attempts: [{ durationMs: 1234, error: err ? { message: err } : undefined, artifacts: [{ kind: "screenshot", path: "t/a.png" }] }] });
  test("green, known-red, red, fixed", () => {
    expect(rowOf(raw("passed"), "/o")?.kind).toBe("green");
    expect(rowOf(raw("failed", ["known-red"], "boom"), "/o")?.kind).toBe("known-red");
    expect(rowOf(raw("failed", [], "boom"), "/o")?.kind).toBe("red");
    expect(rowOf(raw("passed", ["known-red"]), "/o")?.kind).toBe("fixed");
    // A tinted fill (the Follow pill) is close in RGB but a different hue: followed. A grey has no hue: not followed.
    expect(judgeAccents({ what: "p", color: [20, 31, 53] }, { what: "p", color: [49, 27, 28] }).kind).toBe("fixed");
    expect(judgeAccents({ what: "p", color: [60, 60, 62] }, { what: "p", color: [60, 60, 62] }).kind).toBe("known-red");
    expect(rowOf({ status: "skipped", skip: { cause: "filtered" } }, "/o")).toBeNull();
  });
  test("exit code is 1 only for a red; screenshots only for red unless --shots; load tag", () => {
    const rows = [rowOf(raw("failed", ["known-red"], "x"), "/o")!, rowOf(raw("passed"), "/o")!];
    expect(exitCodeOf(rows)).toBe(0);
    const red = [rowOf(raw("failed", [], "x"), "/o")!];
    expect(exitCodeOf(red)).toBe(1);
    expect(formatRows(red, { shots: false }).join("\n")).toContain("/o/results/t/a.png");
    expect(formatRows(rows, { shots: false }).join("\n")).not.toContain("screenshot:");
    expect(formatRows(rows, { shots: true, inflated: true }).join("\n")).toContain("load-inflated");
    expect(totalLine(rows, 2000, true)).toContain("load-inflated");
  });
});

describe("pixels and accent", () => {
  function png(w: number, h: number, rgb: [number, number, number]): string {
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2]; }
    const chunk = (type: string, data: Buffer) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, "ascii"); data.copy(b, 8); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const f = join(tmp, `p${w}${h}${rgb.join("")}.png`);
    writeFileSync(f, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
    return f;
  }
  test("reads a PNG and samples the median colour of a region", () => {
    const p = readPng(png(8, 8, [10, 100, 250]));
    expect([p.width, p.height]).toEqual([8, 8]);
    expect(medianColor(p, { x: 0, y: 0, width: 8, height: 8 })).toEqual([10, 100, 250]);
  });
  test("the same colour under both accents is known red, different colours are fixed", () => {
    expect(judgeAccents({ what: "b", color: [10, 100, 250] }, { what: "b", color: [10, 100, 250] }).kind).toBe("known-red");
    expect(judgeAccents({ what: "b", color: [10, 100, 250] }, { what: "b", color: [250, 60, 50] }).kind).toBe("fixed");
    expect(distance([0, 0, 0], [1, 2, 3])).toBe(6);
  });
  test("every sampled control gets its own verdict row, read from <target>.<key>.json", () => {
    const dir = join(tmp, "accent-samples");
    mkdirSync(dir, { recursive: true });
    const put = (f: string, color: [number, number, number]) => writeFileSync(join(dir, f), JSON.stringify({ what: f, color }));
    put("accent-blue.setup.json", [10, 100, 250]); put("accent-red.setup.json", [10, 100, 250]); // Set Up as a fixed blue
    const rows = compareAccents(dir, true);
    expect(rows.map((r) => r.kind)).toEqual(["known-red"]);
    expect(compareAccents(dir, false).every((r) => r.kind === "skipped")).toBe(true);
    expect(compareAccents(join(tmp, "none"), true).every((r) => r.kind === "skipped")).toBe(true);
  });
});

describe("the daemon's drivers", () => {
  test("the throwaway daemon gets an agents file with a Claude planner and a Codex worker, API-key logins and the fake CLIs", () => {
    const dir = join(tmp, "drivers");
    mkdirSync(dir, { recursive: true });
    writeAgentProfiles(dir);
    const file = JSON.parse(readFileSync(join(dir, "agents.json"), "utf8"));
    expect(file).toEqual(agentProfiles());
    expect(file.agents.planner.children.allowSpawn).toBe(true);
    expect(Object.values(file.agents).map((a: any) => a.provider).sort()).toEqual(["claude", "claude", "claude", "codex"]);
    const env = driverEnv(dir);
    expect(env.CAPCOMD_AGENTS_FILE).toBe(join(dir, "agents.json"));
    for (const k of ["CAPCOMD_AGENT_CLAUDE_BIN", "CAPCOMD_AGENT_BIN"]) expect(existsSync(env[k]!)).toBe(true); // the repository's fake CLIs
    expect(env.ANTHROPIC_API_KEY).toContain("fake");
    expect(daemonEnv(dir).CAPCOMD_AGENTS_FILE).toBe(env.CAPCOMD_AGENTS_FILE);
  });
});
