// `bun run e2e:desktop <command>`: the warm verification loop for the desktop app. See e2e/README.md.
//
//   up                       start the second daemon and the persistent test bundle (once; idempotent)
//   run [file|@tag|--grep re|--changed|--shots|--no-reset]   run tests against the warm session
//   swap [executable|.app]   hot-swap a new build into the test bundle (default: the debug build's executable)
//   watch [run args]         on a source change: incremental swift build (one at a time), swap, rerun   (--once: one cycle)
//   shot [screen]            relaunch the test copy at a screen: one screenshot + the accessibility tree
//   reset                    put the daemon, fixtures and the copy's preferences back, without restarting
//   live [--stdio]           print the .mcp.json entry (or, with --stdio, serve `e2e mcp` on the test copy)
//   status | down            show the session | stop everything and verify nothing is left
//
// E2E_APP=<built .app>   the app to make the bundle from (default: apps/menubar/build/capcomd.app; never the installed one)
// CAPCOMD_SRC=<dir>      the daemon's source (default: this checkout)
// E2E_FILTER=<regex>     a --grep applied to every run
import { spawn } from "node:child_process";
import { join } from "node:path";
import { swapBundle } from "./harness/bundle.ts";
import { checkLoad, withLock } from "./harness/lock.ts";
import { APP_PKG, E2E_DIR, GUI_LOCK, SESSION_DIR } from "./harness/paths.ts";
import { runTests, shot } from "./harness/runner.ts";
import { down, reset, status, stderrLog as log, up } from "./harness/session.ts";
import { watch } from "./harness/watch.ts";

const USAGE = `usage: bun run e2e:desktop <up|run|swap|watch|shot|reset|live|status|down> [...]   (see e2e/README.md)`;

async function main(argv: string[]): Promise<number> {
  process.env.E2E_TELEMETRY_DISABLED = "1";
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "up": {
      const t0 = Date.now();
      const s = await up(log);
      console.log(`session up (${((Date.now() - t0) / 1000).toFixed(1)}s): daemon ${s.pid}, bundle ${s.bundlePath}`);
      return 0;
    }
    case "down": {
      const issues = await withLock(GUI_LOCK, "e2e down", () => down(log), { waitMs: 60_000, onWait: (h) => log(`waiting for ${h.label} (pid ${h.pid}) to finish`) });
      return issues.length ? 3 : 0;
    }
    case "status": console.log(await status()); return 0;
    case "reset": {
      checkLoad();
      await withLock(GUI_LOCK, "e2e reset", () => reset(SESSION_DIR, log), { waitMs: 60_000 });
      console.log("reset: fixtures, runs and the copy's preferences are back to the start");
      return 0;
    }
    case "run": return runTests(rest, log);
    case "swap": {
      const s = await up(log);
      const from = rest[0] ?? join(APP_PKG, ".build", "debug", "CapcomdApp");
      const r = swapBundle(s.bundlePath, from);
      console.log(`swap: ${r.changed ? "swapped" : "nothing to do"} in ${r.ms} ms (${r.detail})`);
      return 0;
    }
    case "watch": {
      const once = rest.includes("--once");
      return watch(rest.filter((a) => a !== "--once"), { once }, log);
    }
    case "shot": return shot(rest[0] ?? "home", log);
    case "live": return live(rest.includes("--stdio"));
    default: console.error(USAGE); return cmd ? 2 : 0;
  }
}

/** The MCP entry for a coding agent to drive the test copy interactively. */
async function live(stdio: boolean): Promise<number> {
  const bun = process.execPath;
  const cli = join(E2E_DIR, "desktop", "cli.ts");
  if (!stdio) {
    const s = await up(log);
    const entry = { mcpServers: { "capcomd-desktop": { command: bun, args: [cli, "live", "--stdio"] } } };
    console.log(JSON.stringify(entry, null, 2));
    console.error(`
The session is up (daemon ${s.pid}). Put the entry above in the agent's .mcp.json (project scope), or run
  claude mcp add --scope project capcomd-desktop -- ${bun} ${cli} live --stdio
It serves \`e2e mcp\` on the TEST COPY only (bundle ${s.bundlePath}), holds the GUI lock while it lives, logical input only.
RULE: an agent must open sessions ONLY on the \`desktop\` target of this config. \`open_session\` can name any app: never
name /Applications/capcomd.app, ~/Applications, or any other app of the maintainer's, and never type into one.`);
    return 0;
  }
  // stdout carries the MCP protocol: everything we say goes to stderr.
  await up(log);
  checkLoad();
  return withLock(GUI_LOCK, "e2e live (mcp)", () => new Promise<number>((done) => {
    const child = spawn("node", [join(E2E_DIR, "node_modules", "e2e", "dist", "cli", "bin.js"), "mcp", "--config", join(E2E_DIR, "e2e.config.ts"), "--target", "desktop", "--max-sessions", "1"],
      { cwd: E2E_DIR, env: { ...process.env, E2E_TELEMETRY_DISABLED: "1" }, stdio: "inherit" });
    const forward = (sig: NodeJS.Signals) => { try { child.kill(sig); } catch { /* gone */ } };
    process.once("SIGINT", forward);
    process.once("SIGTERM", forward);
    child.on("exit", (code) => done(code ?? 0));
    child.on("error", () => done(4));
  }), { waitMs: 0 });
}

main(process.argv.slice(2)).then(
  (c) => process.exit(c),
  (e) => { console.error(`[e2e:desktop] ${(e as Error).message}`); process.exit(3); },
);
