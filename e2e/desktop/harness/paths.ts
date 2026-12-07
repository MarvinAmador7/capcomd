// Where everything of the warm session lives. One fixed directory (short, so the daemon's unix socket path stays under
// ~104 characters); `E2E_SESSION_DIR` moves it (the harness's own self tests do).
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."); // not import.meta.dir: the e2e CLI loads the config under Node
export const REPO_DIR = resolve(E2E_DIR, "..");
export const APP_PKG = join(REPO_DIR, "apps", "menubar", "app"); // legacy folder name: it holds the desktop app's Swift package
export const APP_SOURCES = join(APP_PKG, "Sources");
export const RESULTS_DIR = join(E2E_DIR, ".e2e");

// The real path, not the /tmp symlink: the app compares the daemon's project paths with the git root it is handed, which macOS
// reports as /private/tmp/...; with /tmp/... the Apple fixture never matched (no badge, no "This Mac").
export const SESSION_DIR = resolve(process.env.E2E_SESSION_DIR || "/private/tmp/capcomd-e2e-session");

export const sessionPaths = (dir = SESSION_DIR) => ({
  dir,
  state: join(dir, "state.json"),
  socket: join(dir, "h.sock"),
  token: join(dir, "token"),
  bundle: join(dir, "app", "capcomd-e2e.app"),
  data: join(dir, "data"),
  home: join(dir, "home"),
  projects: join(dir, "projects"),
  /** The agent profiles the daemon reads (a Claude and a Codex driver on API keys: see daemon.ts). */
  agents: join(dir, "agents.json"),
  log: join(dir, "daemon.log"),
  /** Created by `up`/`down` while they change the session. */
  lock: `${dir}.lock`,
});

/** The folder the app's debug control reads `cmd` from and writes `state.txt` to (DeskDebug; the test copy is a debug build). */
export const deskControlDir = (dir = SESSION_DIR) => join(dir, "desk-control");

/** One GUI run at a time on a Mac (one screen, one pointer, one accessibility tree). */
export const GUI_LOCK = "/tmp/capcomd-e2e-gui.lock";
/** One Swift build at a time on a Mac, for every agent (a parallel build starves everything: the skill's rule 6). */
export const SWIFT_BUILD_LOCK = "/tmp/capcomd-swift-build.lock";
