// Persisted settings: `capcomd setup` writes them, every command reads them. They are defaults for the
// environment, applied when the CLI starts: a real environment variable always wins, then the project's
// .capcomd/config.json (found from the current directory upward), then ~/.capcomd/config.json.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { homedir, userInfo } from "os";
import { accountHome } from "./account-home";
import { capcomdHome, withProcessHome } from "../utils/home";

export interface CapcomdConfig {
  /** CAPCOMD_* (and BOXD_*) defaults, e.g. CAPCOMD_SANDBOX, CAPCOMD_REPO, CAPCOMD_MERGE_TARGET. */
  env?: Record<string, string>;
  /** Where the boxd API key lives: the OS keychain, or the environment only. */
  boxdKey?: "keychain" | "file" | "env";
  /** Who the boxd key was made for (the app's Connect boxd, src/providers/boxd-account.ts): the account, the org it is
   *  fenced to and the key's name in boxd (what `boxd auth keys rm` takes). Never the key. Absent for a key given by hand. */
  boxdAccount?: { user?: string; org?: string; keyName?: string };
  /** A project that is only a folder (project config; src/folders/store.ts): which copy is its, what happens to finished
   *  work, and the files that look like secrets its agents may have anyway. */
  folder?: { id: string; results: "straight" | "ask"; allow?: string[] };
  /** Defaults for `run new` when its flags are absent (project config). */
  run?: { checks?: Record<string, string>; reviewer?: string; target?: string };
  /**
   * What an agent driving capcomd over MCP may do (ADR-018 §4). `approvals`: "human" (default) leaves merges into
   * protected branches to a person; "elicit" lets `capcomd_approve` ask the person itself (MCP elicitation, a prompt
   * capcomd writes) and approve only on their accept; "client-confirmed" (kept for compatibility, not recommended)
   * lets the tool approve after the client's own confirmation. `elicitTimeoutSeconds`: how long the prompt waits
   * (default 300). `elicitClients`: the MCP clients (their initialize clientInfo.name, e.g. "hermes-agent") that may
   * approve by elicitation; unset: any client except Claude Code ("claude-code"), whose hooks can answer a prompt.
   * `maxRunBudget`: a cap per run, e.g. "usd=20,turns=400" (units over it are refused, not clamped).
   */
  driver?: { approvals?: DriverApprovals; elicitTimeoutSeconds?: number; elicitClients?: string[]; maxRunBudget?: string };
  /**
   * The projects (repository checkouts) one capcomd MCP server serves, e.g. Hermes's single `mcp_servers.capcomd`
   * entry (user config). `capcomd setup agent` adds the checkout it runs in. MCP tools take `project` (a name or a
   * path); without one: the server's own checkout, else `default`, else the only project.
   */
  projects?: { default?: string; list?: ProjectEntry[] };
  /** harness.v1 API (docs/harness-architecture.md §6). `socket`: Unix socket path (default ~/.capcomd/harness.sock), e.g. a macOS app-group container. */
  harness?: { socket?: string };
  /**
   * Provider settings by place (ADR-021 §2; user config only, written by PATCH /v1/sandboxes/{name}/settings):
   * `idleLifetime`, seconds a machine left behind lives (at least 900; CAPCOMD_SANDBOX_IDLE_SECONDS wins);
   * `agentMemory` (docker), MB of Docker's memory each agent gets, which caps how many run at once (at least 256;
   * CAPCOMD_DOCKER_AGENT_MEMORY_MB wins; This Mac's: CAPCOMD_HOST_AGENT_MEMORY_MB); `agentCap` (host), false turns This
   * Mac's cap on agents at once off (CAPCOMD_HOST_AGENT_CAP wins).
   */
  sandboxes?: Record<string, { idleLifetime?: number; agentMemory?: number; agentCap?: boolean }>;
  /**
   * The context layer's project settings (ADR-025 §10; project config): `brains`, the business-knowledge brains a
   * profile's `groundray` provider may name (`brain: <name>`), each a repository pinned to a commit by `capcomd context
   * brain add` (src/context/groundray.ts). `run new` records them with the run.
   */
  context?: { brains?: Record<string, ContextBrain> };
  /**
   * Triggers (plugin API §16.3; user config only, read by the daemon for each trigger): per source, the actors whose
   * requests are allowed, the threads opened to anyone's, what a request that doesn't address capcomd does (`mode`:
   * off, observe (the default: recorded, nothing runs), auto) and the project a run it starts works in.
   * CAPCOMD_TRIGGERS_FILE names a JSON file of this object instead. See src/triggers/intake.ts.
   */
  triggers?: { sources?: Record<string, { allowed?: string[]; opened?: string[]; mode?: "off" | "observe" | "auto"; project?: string }> };
  /**
   * Plugin settings by plugin name (plugin API §10.2, src/plugins/config.ts): `enabled`, and the plugin's own keys
   * (its manifest's config schema), e.g. `{"watchdog": {"enabled": true, "stalledAfterMs": 900000}}`. A project's
   * .capcomd/config.json, then CAPCOMD_PLUGIN_<NAME>_<KEY>, win.
   */
  plugins?: Record<string, Record<string, unknown>>;
  /**
   * Agents' CLI sessions (ADR-026 §2; user config only): `replica`, a session store that gets a copy of every saved
   * session besides this Mac's own (`icloud-drive`: iCloud Drive files, encrypted on this Mac first), or null (the
   * default: this Mac only). CAPCOMD_SESSIONS_REPLICA wins. See src/sessions/store.ts.
   */
  sessions?: { replica?: "icloud-drive" | (string & {}) | null };
}

/** A brain a project maps (`capcomd context brain add <name> <repo>`): where it is, the commit its agents read, and the
 *  identity its `brain.yaml` had then (a later commit must keep it). */
export interface ContextBrain { repo: string; branch: string; commit: string; slug: string; id: string; title?: string; bundle?: string; addedAt?: string }

export type DriverApprovals = "human" | "elicit" | "client-confirmed";
export const DRIVER_APPROVALS: DriverApprovals[] = ["human", "elicit", "client-confirmed"];
export interface ProjectEntry { name: string; path: string }

type Source = Record<string, string | undefined>;
export const userConfigPath = (source: Source = process.env) => join(capcomdHome(withProcessHome(source)), "config.json");

const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };

/**
 * The nearest .capcomd/config.json from `cwd` upward. Stops at $HOME (env's and this process's) and at the account's own
 * home folder, wherever they lie (a scratch HOME, `/` included, must not let the walk reach the real ~/.capcomd), or the filesystem root.
 * capcomd's user configs (HOME's, CAPCOMD_HOME's and the account home's, by real path, so links to them too) are passed
 * over, never a project's. A home's .capcomd/config.json is never looked at.
 *
 * `account` is the account's home from the account database (not HOME, which Bun's userInfo follows): asked once per
 * call, before anything is looked at (`accountHome` itself looks up once per process). When it can't say (null), no
 * folder is known not to be that home, so nothing is a project's (fail closed).
 */
export function projectConfigPath(cwd = process.cwd(), env: Source = process.env, account: () => string | null = accountHome): string | null {
  const a = account();
  if (a === null) return null;
  // This process's own home too (under Bun its HOME, which `env` may not be): its config is a user's as well.
  const homes = new Set([env.HOME || homedir(), a, processHome()].filter((h): h is string => !!h).map(real));
  const userConfigs = new Set([userConfigPath(env), ...[...homes].map((h) => join(h, ".capcomd", "config.json"))].map(real));
  for (let d = resolve(cwd); ; d = dirname(d)) {
    // At a home the walk ends without looking: its .capcomd/config.json is the user's, never a project's.
    if (homes.has(real(d))) return null;
    const p = join(d, ".capcomd", "config.json");
    if (existsSync(p) && !userConfigs.has(real(p))) return p;
    if (dirname(d) === d) return null;
  }
}

const processHome = () => { try { return userInfo().homedir; } catch { return null; } };

export function readConfig(path: string | null): CapcomdConfig {
  if (!path || !existsSync(path)) return {};
  try { const v = JSON.parse(readFileSync(path, "utf8")); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

/** `patch` merged into `cur` as writeConfig does it (env and run merge key by key, plugins plugin by plugin and then key
 *  by key; other keys are replaced). */
export function mergeConfig(cur: CapcomdConfig, patch: CapcomdConfig): CapcomdConfig {
  const plugins: Record<string, Record<string, unknown>> = { ...(cur.plugins ?? {}) };
  // A plugin's settings merge key by key; a list (a project's `plugins.use`, plugin API §4.8) is replaced.
  for (const [name, p] of Object.entries(patch.plugins ?? {})) plugins[name] = Array.isArray(p) ? p : { ...(plugins[name] ?? {}), ...p };
  const next: CapcomdConfig = { ...cur, ...patch, env: { ...(cur.env ?? {}), ...(patch.env ?? {}) }, run: { ...(cur.run ?? {}), ...(patch.run ?? {}) }, plugins };
  if (!Object.keys(next.env!).length) delete next.env;
  if (!Object.keys(next.run!).length) delete next.run;
  if (!Object.keys(next.plugins!).length) delete next.plugins;
  return next;
}
/** `cur` without these top-level keys. */
export function withoutKeys(cur: CapcomdConfig, keys: ReadonlyArray<keyof CapcomdConfig>): CapcomdConfig {
  const next: CapcomdConfig = { ...cur };
  for (const k of keys) delete next[k];
  return next;
}
/** A config file's bytes. */
export const configText = (c: CapcomdConfig) => JSON.stringify(c, null, 2) + "\n";

/** Merge `patch` into the config at `path` (env maps merge key by key). */
export function writeConfig(path: string, patch: CapcomdConfig): CapcomdConfig {
  const next = mergeConfig(readConfig(path), patch);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, configText(next), { mode: 0o600 });
  return next;
}

/** Remove top-level keys from the config at `path` (a missing file stays missing). */
export function removeConfigKeys(path: string, keys: ReadonlyArray<keyof CapcomdConfig>): CapcomdConfig {
  const cur = readConfig(path);
  if (!existsSync(path) || !keys.some((k) => k in cur)) return cur;
  const next = withoutKeys(cur, keys);
  writeFileSync(path, configText(next), { mode: 0o600 });
  return next;
}

export interface Applied { user: string | null; project: string | null; keys: string[]; boxdKeyFrom: "env" | "keychain" | "file" | null }

/** The values applyConfig put into process.env (a key whose value is still this one came from a config file, not the
 *  environment the process was started with). */
export const APPLIED_TO_PROCESS = new Map<string, string>();

/**
 * Fill `env` with the persisted defaults (never overriding what's set). The boxd key comes from the OS
 * keychain when the user config says so and BOXD_API_KEY isn't already set.
 */
export function applyConfig(env: Source = process.env, cwd = process.cwd(), keychain: () => string | null = () => defaultKeychain(env)): Applied {
  const userPath = userConfigPath(env);
  const user = readConfig(userPath);
  const projectPath = projectConfigPath(cwd, env);
  const project = readConfig(projectPath);
  const keys: string[] = [];
  for (const [k, v] of Object.entries({ ...(user.env ?? {}), ...(project.env ?? {}) })) {
    if (env[k] === undefined && typeof v === "string") { env[k] = v; keys.push(k); if (env === process.env) APPLIED_TO_PROCESS.set(k, v); }
  }
  let boxdKeyFrom: Applied["boxdKeyFrom"] = env.BOXD_API_KEY ? "env" : null;
  if (!env.BOXD_API_KEY && user.boxdKey === "keychain") {
    const k = keychain();
    if (k) { env.BOXD_API_KEY = k; boxdKeyFrom = "keychain"; }
  }
  // No OS keychain and the user agreed: a 0600 file next to the config.
  if (!env.BOXD_API_KEY && user.boxdKey === "file") {
    const k = readConfig(join(capcomdHome(env), "credentials")) as Record<string, unknown>;
    if (typeof k.BOXD_API_KEY === "string") { env.BOXD_API_KEY = k.BOXD_API_KEY; boxdKeyFrom = "file"; }
  }
  return { user: existsSync(userPath) ? userPath : null, project: projectPath, keys, boxdKeyFrom };
}

/** `run new` defaults from the project config (flags win). */
export function runDefaults(cwd = process.cwd()): NonNullable<CapcomdConfig["run"]> {
  return readConfig(projectConfigPath(cwd)).run ?? {};
}

/** The driver policy: the project's settings over the user's. */
export function driverPolicy(cwd = process.cwd(), env: Source = process.env): NonNullable<CapcomdConfig["driver"]> {
  if (env.CAPCOMD_NO_CONFIG) return {};
  return { ...(readConfig(userConfigPath(env)).driver ?? {}), ...(readConfig(projectConfigPath(cwd, env)).driver ?? {}) };
}

function defaultKeychain(env: Source): string | null {
  try { const k = require("./keychain") as typeof import("./keychain"); return k.keychainGet(undefined, undefined, k.keychainAccount(env)); } catch { return null; }
}
