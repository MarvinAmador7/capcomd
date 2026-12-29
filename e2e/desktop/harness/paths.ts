// Where everything of the warm session lives. One fixed directory (short, so the daemon's unix socket path stays under
// ~104 characters); `E2E_SESSION_DIR` moves it (the harness's own self tests do).
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."); // not import.meta.dir: the e2e CLI loads the config under Node
export const REPO_DIR = resolve(E2E_DIR, "..");
export const APP_PKG = join(REPO_DIR, "apps", "menubar", "rune");
export const APP_SOURCES = join(APP_PKG, "src");
export const RESULTS_DIR = join(E2E_DIR, ".e2e");

// The real path, not the /tmp symlink: the app compares the daemon's project paths with the git root it is handed, which macOS
// reports as /private/tmp/...; with /tmp/... the Apple fixture never matched (no badge, no "This Mac").
const defaultSession = "/private/tmp/capcomd-e2e-session";
export const SESSION_DIR = resolve(process.env.E2E_SESSION_DIR || defaultSession);
// A separate session must never attach to another copy or reset its preferences.
export const testDomain = (dir: string) => dir === defaultSession
  ? "dev.capcomd.app.e2e"
  : "dev.capcomd.app.e2e." + createHash("sha256").update(dir).digest("hex").slice(0, 12);
export const TEST_BUNDLE_ID = testDomain(SESSION_DIR);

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

/** One GUI run at a time on a Mac (one screen, one pointer, one accessibility tree). */
export const GUI_LOCK = "/tmp/capcomd-e2e-gui.lock";
/** One desktop build at a time on a Mac, for every agent (a parallel build starves everything: the skill's rule 6). */
export const DESKTOP_BUILD_LOCK = "/tmp/capcomd-desktop-build.lock";
