// ADR-021 §2 (phase 2): provider settings the user can change. Two today:
// - the idle machine lifetime (every place): how long a machine capcomd made lives without its lease being renewed (a
//   running agent renews it every 10 minutes), so one left behind (a crash, a stopped run) is deleted and stops billing.
//   Precedence: CAPCOMD_SANDBOX_IDLE_SECONDS in capcomd's environment, then the user config (`~/.capcomd/config.json`
//   `sandboxes.<name>.idleLifetime`, seconds), then the default (1 hour). `run new` records the value with the run
//   (src/providers/run-sandbox.ts), so a change applies to new runs and needs no restart.
// - the memory per agent (Docker, src/providers/capacity.ts): how much of Docker's memory each agent gets, which caps
//   how many run at once. Precedence: CAPCOMD_DOCKER_AGENT_MEMORY_MB, then `sandboxes.docker.agentMemory` (MB), then
//   1 GB. Read each time an agent asks for a slot, so a change applies to the next agent that starts.
// - how long a parked machine is kept (a place that parks machines, ADR-026 §6): a planner's or lead's machine is
//   hibernated when its turn ends and deleted this long after (or sooner: more than 10 parked at the place, the run
//   archived, the agent cancelled, the user's Delete). Precedence: CAPCOMD_PARKED_RETENTION_SECONDS, then
//   `sandboxes.<name>.parkedRetention` (seconds), then 24 hours; recorded with the run like the idle lifetime.
// Settings live in the user config, never the project's: they decide billing and load for the machine and account.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { userConfigPath } from "../config/store";

type Env = Record<string, string | undefined>;

export const IDLE_LIFETIME_ENV = "CAPCOMD_SANDBOX_IDLE_SECONDS";
/** 1 hour. */
export const IDLE_LIFETIME_DEFAULT = 3600;
/** 15 minutes: the lease is renewed every 10, so anything shorter would delete live machines between renewals. */
export const IDLE_LIFETIME_MIN = 900;
/** The presets the app offers (decided 2026-10-27): the same on every provider. */
export const IDLE_LIFETIME_PRESETS = [900, 3600, 14400, 43200] as const;

export type SettingSource = "default" | "env" | "config";
export interface IdleLifetime { seconds: number; source: SettingSource }

export const AGENT_MEMORY_ENV = "CAPCOMD_DOCKER_AGENT_MEMORY_MB";
export const AGENT_MEMORY_DEFAULT_MB = 1024;
/** This Mac (ADR-028 §6): its own variable and a bigger default, since an Xcode build (xcodebuild, swift-frontend jobs,
 *  the simulator) takes 2-4 GB besides the agent CLI's 0.3-0.6 GB. */
export const HOST_AGENT_MEMORY_ENV = "CAPCOMD_HOST_AGENT_MEMORY_MB";
export const HOST_AGENT_MEMORY_DEFAULT_MB = 4096;
/** Less than this can't run an agent CLI at all (an environment variable may go this low; the app offers the presets). */
export const AGENT_MEMORY_MIN_MB = 256;
/** The presets the app offers (decided 2026-11-03), in MB. */
export const AGENT_MEMORY_PRESETS = [512, 1024, 2048, 4096] as const;
export interface AgentMemory { mb: number; source: SettingSource }

/** A memory budget capcomd accepts (the environment, the user config): whole MB, at least the minimum, at most 1 TB. */
export function validMemoryMb(v: unknown): number | null {
	const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : v;
	return typeof n === "number" && Number.isSafeInteger(n) && n >= AGENT_MEMORY_MIN_MB && n <= 1024 * 1024 ? n : null;
}

export const PARKED_RETENTION_ENV = "CAPCOMD_PARKED_RETENTION_SECONDS";
/** 24 hours (the owner's decision, 2026-11-19). */
export const PARKED_RETENTION_DEFAULT = 86_400;
/** The presets the app offers: 4 hours, 24 hours, 7 days (decided 2026-11-19). */
export const PARKED_RETENTION_PRESETS = [14_400, 86_400, 604_800] as const;
/** At most this many parked machines per place: past it, the oldest is deleted first (decided 2026-11-19). */
export const PARKED_MAX_DEFAULT = 10;
export interface ParkedRetention { seconds: number; source: SettingSource }

/** A retention capcomd accepts (the environment, the user config, a run's record): whole seconds, more than none, at
 *  most 7 days. The environment may go below the presets (tests, an operator who wants machines gone sooner). */
export function validRetention(v: unknown): number | null {
	const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : v;
	return typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 7 * 86_400 ? n : null;
}

/** The values a setting holds in the user config, by id (only valid ones are read back). */
export interface StoredSettings { idleLifetime?: number; agentMemory?: number; parkedRetention?: number; agentPermissions?: AgentPermissions; localMode?: LocalMode }
export type StoredSettingId = keyof StoredSettings;
const VALID: Record<StoredSettingId, (v: unknown) => number | string | null> = { idleLifetime: (v) => validLifetime(v), agentMemory: validMemoryMb, parkedRetention: validRetention, agentPermissions: validPermissions, localMode: validLocalMode };

/** ADR-028 §4: how agents on This Mac run by default, unless a profile says otherwise: with full access
 *  (`full`, the default: as the user, no sandbox, nothing refused) or in their CLI's own sandbox (`agent`). CAPCOMD_HOST_AGENT_PERMISSIONS wins
 *  over the user config (`sandboxes.host.agentPermissions`); a profile's own setting wins over both, and
 *  CAPCOMD_CODEX_SANDBOX over everything. */
export type AgentPermissions = "agent" | "full";
export const HOST_PERMISSIONS_ENV = "CAPCOMD_HOST_AGENT_PERMISSIONS";
export const HOST_PERMISSIONS_DEFAULT: AgentPermissions = "full";
export function validPermissions(v: unknown): AgentPermissions | null {
	const s = typeof v === "string" ? v.trim() : v;
	return s === "agent" || s === "full" ? s : null;
}
/**
 * ADR-028 (amended 2026-12-01): what "Local" means for a run that names no place. `worktree` (the default) runs agents
 * on this Mac, each in a git worktree of the project's checkout, under the harness's own sandbox: the place `host`.
 * `isolated` runs them in a container (Docker today, Moonpool later): the place `docker`. CAPCOMD_LOCAL_MODE wins over
 * the user config (`sandboxes.host.localMode`). Cloud is never what a run defaults to because of this setting.
 */
export type LocalMode = "worktree" | "isolated";
export const LOCAL_MODE_ENV = "CAPCOMD_LOCAL_MODE";
export const LOCAL_MODE_DEFAULT: LocalMode = "worktree";
export function validLocalMode(v: unknown): LocalMode | null {
	const s = typeof v === "string" ? v.trim().toLowerCase() : v;
	return s === "worktree" || s === "isolated" ? s : null;
}
export interface CurrentLocalMode { value: LocalMode; source: SettingSource }
/** The Local mode now: the environment, else the user config, else worktree. */
export function currentLocalMode(o: { env?: Env; store?: SettingsStore } = {}): CurrentLocalMode {
	const env = o.env ?? process.env;
	const fromEnv = validLocalMode(env[LOCAL_MODE_ENV]);
	if (fromEnv) return { value: fromEnv, source: "env" };
	const stored = (o.store ?? fileSettingsStore(settingsPath(env))).read("host").localMode;
	if (stored) return { value: stored, source: "config" };
	return { value: LOCAL_MODE_DEFAULT, source: "default" };
}
export interface HostPermissions { value: AgentPermissions; source: SettingSource }
/** This Mac's default agent permissions now: the environment, else the user config, else full access. */
export function currentAgentPermissions(name = "host", o: { env?: Env; store?: SettingsStore } = {}): HostPermissions {
	const env = o.env ?? process.env;
	const fromEnv = validPermissions(env[HOST_PERMISSIONS_ENV]);
	if (fromEnv) return { value: fromEnv, source: "env" };
	const stored = (o.store ?? fileSettingsStore(settingsPath(env))).read(name).agentPermissions;
	if (stored) return { value: stored, source: "config" };
	return { value: HOST_PERMISSIONS_DEFAULT, source: "default" };
}

/** CAPCOMD_SANDBOX_IDLE_SECONDS as seconds: a positive whole number, raised to the 15-minute minimum; null when unset or
 *  not a number (then the user config and the default apply). */
export function idleLifetimeFromEnv(env: Env = process.env): number | null {
	const raw = env[IDLE_LIFETIME_ENV]?.trim();
	if (!raw || !/^\d+$/.test(raw)) return null;
	const n = Number(raw);
	if (!Number.isSafeInteger(n) || n <= 0) return null;
	return Math.max(n, IDLE_LIFETIME_MIN);
}

/** A lifetime capcomd accepts from its own records (the user config, a run's recorded settings): whole seconds, at
 *  least the minimum, at most a week. */
export function validLifetime(v: unknown): number | null {
	const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : v;
	return typeof n === "number" && Number.isSafeInteger(n) && n >= IDLE_LIFETIME_MIN && n <= 7 * 86_400 ? n : null;
}

/** The user config file the settings live in; null when settings are off (CAPCOMD_NO_CONFIG, which tests set). */
export function settingsPath(env: Env = process.env): string | null {
	return env.CAPCOMD_NO_CONFIG ? null : userConfigPath(env);
}

/** Where provider settings are kept: the user config file, or memory (tests, the in-memory API source). */
export interface SettingsStore {
	/** The stored values for one provider (only valid ones). */
	read(name: string): StoredSettings;
	/** Whether a value can be written at all (false while settings are off). */
	writable(): boolean;
	write(name: string, id: StoredSettingId, value: number | string): void;
}

export class ConfigFileError extends Error {}

function readRaw(path: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	const text = readFileSync(path, "utf8");
	if (!text.trim()) return {};
	let v: unknown;
	try { v = JSON.parse(text); } catch { throw new ConfigFileError(`capcomd's user config (${path}) isn't valid JSON: fix it or remove it, then try again`); }
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new ConfigFileError(`capcomd's user config (${path}) isn't a JSON object: fix it or remove it, then try again`);
	return v as Record<string, unknown>;
}

/**
 * The user config (`~/.capcomd/config.json`, or $CAPCOMD_HOME's). Writes keep every other key, go to a temporary file
 * in the same directory and are renamed over the old one (0600), so a reader never sees half a file.
 */
export function fileSettingsStore(path: string | null): SettingsStore {
	return {
		read(name) {
			if (!path) return {};
			let raw: Record<string, unknown>;
			try { raw = readRaw(path); } catch { return {}; }
			const all = raw.sandboxes;
			const mine = all && typeof all === "object" ? (all as Record<string, unknown>)[name] : undefined;
			if (!mine || typeof mine !== "object") return {};
			const out: StoredSettings = {};
			for (const id of Object.keys(VALID) as StoredSettingId[]) {
				const v = VALID[id]((mine as Record<string, unknown>)[id]);
				if (v !== null) (out as Record<string, unknown>)[id] = v;
			}
			return out;
		},
		writable: () => path !== null,
		write(name, id, value) {
			if (!path) throw new ConfigFileError("capcomd's settings are off (CAPCOMD_NO_CONFIG is set in its environment)");
			const raw = readRaw(path);
			const all = raw.sandboxes && typeof raw.sandboxes === "object" && !Array.isArray(raw.sandboxes) ? { ...(raw.sandboxes as Record<string, unknown>) } : {};
			const mine = all[name] && typeof all[name] === "object" && !Array.isArray(all[name]) ? { ...(all[name] as Record<string, unknown>) } : {};
			mine[id] = value;
			all[name] = mine;
			const next = { ...raw, sandboxes: all };
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
			const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
			writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
			renameSync(tmp, path);
		},
	};
}

/** Settings in memory (tests and the in-memory API source). */
export function memorySettingsStore(initial: Record<string, StoredSettings> = {}, o: { writable?: boolean } = {}): SettingsStore & { values: Record<string, StoredSettings> } {
	const values: Record<string, StoredSettings> = JSON.parse(JSON.stringify(initial));
	return {
		values,
		read: (name) => ({ ...(values[name] ?? {}) }),
		writable: () => o.writable ?? true,
		write(name, id, value) { ((values[name] ??= {}) as Record<string, unknown>)[id] = value; },
	};
}

/** The idle lifetime machines on `name` get now: the environment variable, else the user config, else 1 hour. */
export function currentIdleLifetime(name: string, o: { env?: Env; store?: SettingsStore } = {}): IdleLifetime {
	const env = o.env ?? process.env;
	const fromEnv = idleLifetimeFromEnv(env);
	if (fromEnv !== null) return { seconds: fromEnv, source: "env" };
	const stored = (o.store ?? fileSettingsStore(settingsPath(env))).read(name).idleLifetime;
	if (stored !== undefined) return { seconds: stored, source: "config" };
	return { seconds: IDLE_LIFETIME_DEFAULT, source: "default" };
}

/**
 * The memory each agent on `name` gets (Docker): CAPCOMD_DOCKER_AGENT_MEMORY_MB, else the user config, else 1 GB. Read
 * fresh on every call (nothing caches it), so the cap and the Agents at once row follow a change at once.
 */
export function currentAgentMemory(name = "docker", o: { env?: Env; store?: SettingsStore } = {}): AgentMemory {
	const env = o.env ?? process.env;
	const fromEnv = validMemoryMb(env[name === "host" ? HOST_AGENT_MEMORY_ENV : AGENT_MEMORY_ENV]);
	if (fromEnv !== null) return { mb: fromEnv, source: "env" };
	const stored = (o.store ?? fileSettingsStore(settingsPath(env))).read(name).agentMemory;
	if (stored !== undefined) return { mb: stored, source: "config" };
	return { mb: name === "host" ? HOST_AGENT_MEMORY_DEFAULT_MB : AGENT_MEMORY_DEFAULT_MB, source: "default" };
}

/** How long a parked machine on `name` is kept now: CAPCOMD_PARKED_RETENTION_SECONDS, else the user config, else 24 h. */
export function currentParkedRetention(name: string, o: { env?: Env; store?: SettingsStore } = {}): ParkedRetention {
	const env = o.env ?? process.env;
	const fromEnv = validRetention(env[PARKED_RETENTION_ENV]?.trim());
	if (fromEnv !== null) return { seconds: fromEnv, source: "env" };
	const stored = (o.store ?? fileSettingsStore(settingsPath(env))).read(name).parkedRetention;
	if (stored !== undefined) return { seconds: stored, source: "config" };
	return { seconds: PARKED_RETENTION_DEFAULT, source: "default" };
}

/** How many parked machines a place keeps at most: CAPCOMD_PARKED_MAX (tests), else 10. */
export function parkedMax(env: Env = process.env): number {
	const n = Number(env.CAPCOMD_PARKED_MAX);
	return Number.isSafeInteger(n) && n >= 0 ? n : PARKED_MAX_DEFAULT;
}

/** What `run new` records with a run (`_sandbox.settings`): the provider's settings as they are now. */
export function settingsForRun(name: string, o: { env?: Env; store?: SettingsStore } = {}): { idleLifetime: number; parkedRetention: number } {
	return { idleLifetime: currentIdleLifetime(name, o).seconds, parkedRetention: currentParkedRetention(name, o).seconds };
}
