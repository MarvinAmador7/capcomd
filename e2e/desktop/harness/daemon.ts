// The second daemon the app talks to: its own state, its own unix socket, its own engine port block (:28300). Never the
// maintainer's (:6420, ~/.capcomd). Started from a capcomd checkout or the global install (CAPCOMD_SRC), detached, so it
// outlives the command that started it (the session is warm until `down`).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { REPO_DIR, sessionPaths } from "./paths.ts";
import { alive, listeners, sh, sleep, waitExit } from "./sh.ts";

export const ENGINE_PORT = Number(process.env.E2E_ENGINE_PORT ?? 28300);
if (!Number.isInteger(ENGINE_PORT) || ENGINE_PORT < 1024 || ENGINE_PORT > 65525) {
  throw new Error("E2E_ENGINE_PORT must be between 1024 and 65525");
}
/** The engine takes a block: the engine itself, its peer, and metrics. All three must be free, and are ours. */
export const PORTS = [ENGINE_PORT, ENGINE_PORT + 1, ENGINE_PORT + 10];

export interface Fixtures { plain: string; apple: string; unset: string }

/**
 * Where the daemon's source is: CAPCOMD_SRC (a checkout, or the global install's `capcomd` package directory), else the
 * checkout this harness sits in. It must have src/cli/index.ts and its dependencies installed.
 */
export function resolveSrc(): string {
  const dir = resolve(process.env.CAPCOMD_SRC ?? REPO_DIR);
  if (!existsSync(join(dir, "src", "cli", "index.ts"))) throw new Error(`CAPCOMD_SRC ${dir} has no src/cli/index.ts (set CAPCOMD_SRC to a capcomd checkout or the global install's capcomd package)`);
  // A checkout keeps its dependencies beside it, the global install in the folder above (flat node_modules).
  const hasDeps = existsSync(join(dir, "node_modules")) || existsSync(join(dirname(dir), "rivetkit")) || existsSync(join(dirname(dir), "@rivetkit"));
  if (!hasDeps) throw new Error(`${dir} has no node_modules: run \`bun install --frozen-lockfile\` there first`);
  return dir;
}

/** The daemon's environment: built from nothing, so none of the maintainer's keys or capcomd settings leak into it. */
export function daemonEnv(sessionDir: string): Record<string, string> {
  const p = sessionPaths(sessionDir);
  const keep = (k: string) => (process.env[k] ? { [k]: process.env[k] as string } : {});
  return {
    ...keep("PATH"), ...keep("TMPDIR"), ...keep("LANG"), ...keep("SHELL"), ...keep("USER"), ...keep("LOGNAME"),
    HOME: p.home,
    CAPCOMD_HOME: p.data,
    CAPCOMD_ENGINE_DATA: join(p.data, "engine"),
    CAPCOMD_HARNESS_SOCKET: p.socket,
    CAPCOMD_ENDPOINT: `http://127.0.0.1:${ENGINE_PORT}`,
    // Docker "not running" on purpose: Isolated's refusal path is part of what the tests check.
    CAPCOMD_DOCKER_BIN: "/usr/bin/false",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    ...driverEnv(sessionDir),
  };
}

// ── drivers ─────────────────────────────────────────────────────────────────────────────────

/** The agent profiles of the throwaway daemon: a planner on Claude Code (it may spawn) with a worker, and a worker on Codex. */
export const agentProfiles = () => ({
  schema: "capcomd.agents/v1",
  agents: {
    planner: { provider: "claude", auth: "apikey", children: { allowSpawn: true, allowedChildProfiles: ["worker", "codex-worker"] } },
    worker: { provider: "claude", auth: "apikey" },
    // The fixture projects name `reviewer` (run.reviewer): without it a started run fails in its own process, right after the daemon accepted it.
    reviewer: { provider: "claude", auth: "apikey" },
    "codex-worker": { provider: "codex", auth: "apikey" },
  },
});

/**
 * What makes `GET /v1/run-options` list Claude Code (six effort levels with Auto) and Codex (four) as available, so the app's
 * model chip has a menu to open: an agents file with the profiles above, test credentials and the repository's fake agent CLIs.
 * Local runs exercise the real daemon without calling a model provider.
 */
export function driverEnv(sessionDir: string): Record<string, string> {
  const p = sessionPaths(sessionDir);
  const fakes = join(REPO_DIR, "tests", "agents");
  return {
    CAPCOMD_AGENTS_FILE: p.agents,
    ANTHROPIC_API_KEY: "e2e-fake-key-not-a-secret",
    OPENAI_API_KEY: "e2e-fake-key-not-a-secret",
    CAPCOMD_AGENT_CLAUDE_BIN: join(fakes, "fake-claude.sh"),
    CAPCOMD_AGENT_BIN: join(REPO_DIR, "e2e", "desktop", "harness", "fake-driver.sh"),
  };
}

/**
 * A plan login for fx in the throwaway daemon's own state (the auth ledger of the Local place, `auths-docker.json`), or none:
 * what `capcomd auth login fx` leaves, without a login machine. Only the ledger is written; nothing is ever sent anywhere, and
 * the real one is never touched (this daemon's CAPCOMD_HOME is the session's). `reset` removes it.
 */
export function setFxLogin(sessionDir: string, on: boolean): void {
  const file = join(sessionPaths(sessionDir).data, "state", "auths-docker.json");
  if (!on) { rmSync(file, { force: true }); return; }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ fx: { agent: "fx", store: "snapshot", method: "device-auth", login: "vercel", env: "e2e-fake", createdAt: new Date().toISOString() } }, null, 2) + "\n", { mode: 0o600 });
}

export function writeAgentProfiles(sessionDir: string): void {
  const p = sessionPaths(sessionDir);
  mkdirSync(dirname(p.agents), { recursive: true });
  writeFileSync(p.agents, JSON.stringify(agentProfiles(), null, 2) + "\n");
}

// ── fixtures ────────────────────────────────────────────────────────────────────────────────

const GIT_ID = ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "-c", "commit.gpgsign=false"];
function git(dir: string, ...args: string[]): void {
  const r = sh("git", [...GIT_ID, ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null" } });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} in ${dir}: ${r.err}`);
}

/** A git repo with one commit, an origin (never fetched: there is no network use) and origin/main as its head. */
function makeRepo(dir: string, name: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fixture");
  git(dir, "remote", "add", "origin", `https://github.com/e2e-fixtures/${name}.git`);
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
}

/** What `capcomd setup project` writes, for a project that is "set up". */
export const projectConfig = (name: string) => ({
  env: {
    CAPCOMD_REPO: `https://github.com/e2e-fixtures/${name}.git`,
    CAPCOMD_MERGE_MODE: "pr",
    CAPCOMD_MERGE_TARGET: "main",
    CAPCOMD_GITHUB_REPO: `e2e-fixtures/${name}`,
  },
  run: { reviewer: "reviewer" },
});

function markSetUp(dir: string, name: string): void {
  mkdirSync(join(dir, ".capcomd"), { recursive: true });
  writeFileSync(join(dir, ".capcomd", "config.json"), JSON.stringify(projectConfig(name), null, 2) + "\n");
}

const APPLE_FILES = { "README.md": "# apple\n", "Package.swift": "// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: \"apple\")\n" };

export const fixturePaths = (sessionDir: string): Fixtures => {
  const base = sessionPaths(sessionDir).projects;
  return { plain: join(base, "plain"), apple: join(base, "apple"), unset: join(base, "unset") };
};

/** The user config the daemon serves: three projects, no other setting. */
export const userConfig = (f: Fixtures) => ({
  projects: { default: "plain", list: [{ name: "plain", path: f.plain }, { name: "apple", path: f.apple }, { name: "unset", path: f.unset }] },
});

/**
 * Three projects, written to the user config the daemon serves:
 *  - plain: set up (a git origin and .capcomd/config.json)
 *  - apple: set up, with a root Package.swift (the app shows the Apple badge and "This Mac")
 *  - unset: a git repo with no .capcomd config (the app shows the setup card)
 */
export function makeFixtures(sessionDir: string): Fixtures {
  const f = fixturePaths(sessionDir);
  rmSync(sessionPaths(sessionDir).projects, { recursive: true, force: true });
  makeRepo(f.plain, "plain", { "README.md": "# plain\n" });
  markSetUp(f.plain, "plain");
  makeRepo(f.apple, "apple", APPLE_FILES);
  markSetUp(f.apple, "apple");
  makeRepo(f.unset, "unset", { "README.md": "# unset\n" });
  writeUserConfig(sessionDir, f);
  writeAgentProfiles(sessionDir);
  return f;
}

function writeUserConfig(sessionDir: string, f: Fixtures): void {
  const p = sessionPaths(sessionDir);
  mkdirSync(p.data, { recursive: true });
  writeFileSync(join(p.data, "config.json"), JSON.stringify(userConfig(f), null, 2) + "\n");
}

/** Put the fixtures back as `makeFixtures` made them, without making the repos again (tens of milliseconds). */
export function resetFixtures(sessionDir: string): void {
  const f = fixturePaths(sessionDir);
  for (const dir of [f.plain, f.apple, f.unset]) {
    if (!existsSync(join(dir, ".git"))) { makeFixtures(sessionDir); return; } // damaged: make them again
    git(dir, "reset", "-q", "--hard", "main");
    git(dir, "clean", "-q", "-fdx");
  }
  markSetUp(f.plain, "plain");
  markSetUp(f.apple, "apple");
  writeUserConfig(sessionDir, f);
  writeAgentProfiles(sessionDir);
  setFxLogin(sessionDir, false);
}

// ── the daemon ──────────────────────────────────────────────────────────────────────────────

export async function healthy(socket: string, timeoutMs = 2_000): Promise<boolean> {
  if (!existsSync(socket)) return false;
  try {
    const r = await fetch("http://localhost/v1/health", { unix: socket, signal: AbortSignal.timeout(timeoutMs) } as RequestInit);
    return r.ok;
  } catch { return false; }
}

function tail(path: string): string {
  try { return readFileSync(path, "utf8").split("\n").slice(-15).join("\n"); } catch { return ""; }
}

/** Start the daemon detached; resolves with its pid once it answers on its socket. */
export async function startDaemon(sessionDir: string, src: string, log: (s: string) => void): Promise<number> {
  const busy = PORTS.filter((p) => listeners(p).length > 0);
  if (busy.length) throw new Error(`engine port(s) ${busy.join(", ")} already in use: a leftover daemon of an earlier session? \`bun run e2e:desktop down\` stops ours; otherwise find the pid with \`lsof -nP -i tcp:${busy[0]} -sTCP:LISTEN\``);
  const p = sessionPaths(sessionDir);
  mkdirSync(p.home, { recursive: true });
  const fd = openSync(p.log, "a");
  const child = spawn(process.execPath, [join(src, "src", "cli", "index.ts"), "serve", "--port", String(ENGINE_PORT)], {
    cwd: p.home, env: daemonEnv(sessionDir), stdio: ["ignore", fd, fd], detached: true,
  });
  child.unref();
  const pid = child.pid;
  if (!pid) throw new Error("the daemon did not start");
  log(`daemon pid ${pid}, socket ${p.socket}, from ${src}: waiting for it (seconds, up to 2 minutes)`);
  const end = Date.now() + 240_000;
  while (Date.now() < end) {
    if (!alive(pid)) throw new Error(`the daemon exited while starting (see ${p.log}):\n${tail(p.log)}`);
    if (await healthy(p.socket)) return pid;
    await sleep(500);
  }
  throw new Error(`the daemon was not ready in 4 minutes (see ${p.log}):\n${tail(p.log)}`);
}

const cli = (src: string) => join(src, "src", "cli", "index.ts");

/** A token for the app: `capcomd clients add`, JSON, shown once. */
export function addClient(sessionDir: string, src: string): { token: string; id: string } {
  const env = daemonEnv(sessionDir);
  const r = sh(process.execPath, [cli(src), "clients", "add", "e2e", "--scopes", "read,steer,approve,configure"], { env, cwd: env.HOME });
  if (r.code !== 0) throw new Error(`clients add failed: ${r.err || r.out}`);
  let j: Record<string, unknown>;
  try { j = JSON.parse(r.out); } catch { throw new Error(`clients add printed no JSON: ${r.out.slice(0, 200)}`); }
  const token = String(j.token ?? "");
  const id = String(j.id ?? j.clientId ?? "");
  if (!token) throw new Error(`clients add gave no token (keys: ${Object.keys(j).join(", ")})`);
  return { token, id };
}

export function revokeClient(sessionDir: string, src: string, id: string): string {
  if (!id) return "no client id to revoke";
  const env = daemonEnv(sessionDir);
  const r = sh(process.execPath, [cli(src), "clients", "revoke", id], { env, cwd: env.HOME });
  return r.code === 0 ? "client revoked" : `client revoke failed: ${r.err || r.out}`;
}

/** Stop the daemon with SIGINT on OUR pid, then make sure its socket and ports are gone. Returns what it found. */
export async function stopDaemon(pid: number, socket: string): Promise<string[]> {
  const notes: string[] = [];
  if (pid > 0 && alive(pid)) {
    try { process.kill(pid, "SIGINT"); } catch { /* gone */ }
    if (!(await waitExit(pid, 60_000))) {
      notes.push(`daemon ${pid} ignored SIGINT for 60 s: SIGTERM`);
      try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
      if (!(await waitExit(pid, 15_000))) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } await waitExit(pid, 5_000); }
    }
  }
  // A busy port can belong to a different session, especially after a failed
  // start. Wait for our daemon's children, but never signal by port alone.
  if (pid > 0) {
    for (let i = 0; i < 20 && PORTS.some((p) => listeners(p).length); i++) await sleep(500);
  }
  if (existsSync(socket)) notes.push(`socket ${socket} still exists`);
  return notes;
}

// ── the API, for reset ──────────────────────────────────────────────────────────────────────

async function api(socket: string, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  const r = await fetch(`http://localhost${path}`, {
    method, unix: socket, signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  } as RequestInit);
  return { status: r.status, json: await r.json().catch(() => null) };
}

/** Cancel and archive whatever runs a test left (ids only; errors for runs already finished are expected). Returns how many. */
export async function clearRuns(socket: string, token: string): Promise<number> {
  const list = await api(socket, token, "GET", "/v1/runs");
  if (list.status !== 200 || !Array.isArray(list.json)) return 0;
  const ids = (list.json as Array<{ id?: unknown; runId?: unknown }>).map((r) => String(r.id ?? r.runId ?? "")).filter(Boolean);
  for (const id of ids) {
    await api(socket, token, "POST", `/v1/runs/${encodeURIComponent(id)}/cancel`, {});
    await api(socket, token, "POST", `/v1/runs/${encodeURIComponent(id)}/archive`, {});
  }
  return ids.length;
}
