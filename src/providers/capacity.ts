// How many agents a local place runs at once. On Docker every agent's container shares one machine's memory (Docker
// Desktop's or OrbStack's VM), and memory, not disk, runs out first: one Claude Code process is 0.3-0.6 GB. So the cap
// is Docker's memory (`docker info` MemTotal) divided by a per-agent budget (1 GB by default). Above it, a new agent
// waits (it stays `pending`: its workflow isn't started) and starts when another finishes. The cloud (boxd) has no cap.
//
// The budget is a setting in the ADR-021 sense (Memory per agent, `agentMemory`: 512 MB, 1 GB, 2 GB or 4 GB in the
// apps): CAPCOMD_DOCKER_AGENT_MEMORY_MB in capcomd's environment wins, then the user config (`sandboxes.docker.agentMemory`,
// MB), then the default (src/providers/settings.ts `currentAgentMemory`). It is read each time an agent asks, never
// cached, so a change applies to the next agent that starts. Slots are counted in the engine's process: agents
// admitted here, plus capcomd agent containers Docker runs now (so agents that were running before a restart count).
import { dockerBin, DOCKER_LABEL } from "./docker";
import { AGENT_MEMORY_DEFAULT_MB, AGENT_MEMORY_ENV, AGENT_MEMORY_MIN_MB, currentAgentMemory, fileSettingsStore, settingsPath, type AgentMemory } from "./settings";

export { AGENT_MEMORY_DEFAULT_MB, AGENT_MEMORY_ENV, AGENT_MEMORY_MIN_MB, type AgentMemory };

type Env = Record<string, string | undefined>;
const MB = 1024 * 1024;

/** The per-agent memory budget on Docker: the environment variable, else the user config (at `configPath`), else 1 GB. */
export function agentMemory(env: Env = process.env, configPath: string | null = settingsPath(env)): AgentMemory {
  return currentAgentMemory("docker", { env, store: fileSettingsStore(configPath) });
}

/** Agents that fit at once: the memory over the budget, rounded down, and never fewer than one. */
export function agentSlots(memTotalBytes: number, perAgentMb: number): number {
  return Math.max(1, Math.floor(memTotalBytes / (perAgentMb * MB)));
}

/** Whether an agent may start: the slots in use plus the agents that asked before it still leave one free. */
export function admits(o: { slots: number; used: number; ahead: number }): boolean {
  return o.used + o.ahead < o.slots;
}

/** "7.8 GB". */
export const gb = (bytes: number) => `${(bytes / (1024 * MB)).toFixed(1).replace(/\.0$/, "")} GB`;

export interface SlotRequest { admitted: boolean; slots: number | null; used: number; ahead: number; memTotal: number | null; perAgentMb: number }

/**
 * The slots of one place, in the engine's process. `request(name, since)`: may the agent whose machine will be `name`
 * start now? Agents are admitted oldest request first; an admitted agent holds its slot until `release(name)` (its
 * machine is destroyed, or its workflow ended: src/actors/agent-workflow.ts `freeSlot`), or, if its machine never shows
 * up among the running ones, for `graceMs`: a backstop for an agent still starting (its machine's start being retried).
 */
export class AgentSlots {
  private admitted = new Map<string, number>();
  private waiting = new Map<string, { since: number; seen: number }>();
  constructor(private readonly o: {
    memTotal: () => Promise<number | null>;
    /** Names of capcomd's agent machines running now. */
    running: () => Promise<string[]>;
    perAgentMb: () => number;
    now?: () => number;
    /** How long an admitted agent holds its slot before its machine is running (default 10 minutes). */
    graceMs?: number;
    /** A waiting agent that stopped asking for this long is no longer ahead of anyone (default 1 minute). */
    staleMs?: number;
  }) {}

  async request(name: string, since: number): Promise<SlotRequest> {
    const now = (this.o.now ?? Date.now)();
    const perAgentMb = this.o.perAgentMb();
    const [memTotal, running] = await Promise.all([this.o.memTotal().catch(() => null), this.o.running().catch(() => null)]);
    // Docker didn't say (it's down, or slow): don't hold agents back on a probe; starting them reports the real problem.
    if (memTotal === null || running === null) { this.admitted.set(name, now); this.waiting.delete(name); return { admitted: true, slots: null, used: 0, ahead: 0, memTotal, perAgentMb }; }
    const live = new Set(running);
    for (const [n, at] of this.admitted) if (!live.has(n) && now - at > (this.o.graceMs ?? 10 * 60_000)) this.admitted.delete(n);
    for (const [n, w] of this.waiting) if (now - w.seen > (this.o.staleMs ?? 60_000)) this.waiting.delete(n);
    const slots = agentSlots(memTotal, perAgentMb);
    // Already holding a slot (asked again, or running since before a restart).
    if (this.admitted.has(name) || live.has(name)) { this.admitted.set(name, this.admitted.get(name) ?? now); this.waiting.delete(name); return { admitted: true, slots, used: new Set([...this.admitted.keys(), ...live]).size, ahead: 0, memTotal, perAgentMb }; }
    const used = new Set([...this.admitted.keys(), ...live]).size;
    this.waiting.set(name, { since, seen: now });
    const ahead = [...this.waiting].filter(([n, w]) => n !== name && (w.since < since || (w.since === since && n < name))).length;
    if (!admits({ slots, used, ahead })) return { admitted: false, slots, used, ahead, memTotal, perAgentMb };
    this.waiting.delete(name);
    this.admitted.set(name, now);
    return { admitted: true, slots, used: used + 1, ahead, memTotal, perAgentMb };
  }

  release(name: string): void {
    this.admitted.delete(name);
    this.waiting.delete(name);
  }

  /** Still in use (a machine that isn't an agent's, so never among the running ones: a check's): its grace starts again. */
  renew(name: string): void {
    if (this.admitted.has(name)) this.admitted.set(name, (this.o.now ?? Date.now)());
  }

  /** Whether `name` holds a slot here now (admitted, not yet released): tests and the release on a workflow's end. */
  holds(name: string): boolean { return this.admitted.has(name); }
}

/** Runs the docker CLI for a short answer (3 s), or null when it doesn't give one. */
async function dockerOut(args: string[], env: Env): Promise<string | null> {
  let p: ReturnType<typeof Bun.spawn>;
  try { p = Bun.spawn([dockerBin(env), ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", env: env as Record<string, string> }); } catch { return null; }
  const timer = setTimeout(() => p.kill(), 3_000);
  const [out, code] = await Promise.all([new Response(p.stdout as ReadableStream).text(), p.exited]).finally(() => clearTimeout(timer));
  return code === 0 ? out : null;
}

const cached = <T>(ttlMs: number, ask: () => Promise<T>) => {
  let last: { at: number; value: Promise<T> } | null = null;
  return () => {
    if (!last || Date.now() - last.at > ttlMs) last = { at: Date.now(), value: ask() };
    return last.value;
  };
};

/** Docker's memory (`docker info` MemTotal, bytes), asked at most every 5 minutes; null when Docker doesn't answer. */
export const dockerMemTotal = cached(5 * 60_000, async () => {
  const out = await dockerOut(["info", "--format", "{{.MemTotal}}"], process.env);
  const n = Number(out?.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
});

/** capcomd's agent containers running now (an agent's carry its worker's id as a label), asked at most every 2 s. */
const dockerAgentsRunning = cached(2_000, async () => {
  const out = await dockerOut(["ps", "--filter", `label=${DOCKER_LABEL}=1`, "--filter", "label=workerId", "--filter", "status=running", "--format", "{{.Names}}"], process.env);
  if (out === null) throw new Error("docker ps failed");
  return out.split("\n").map((l) => l.trim()).filter(Boolean);
});

/** The places with a memory cap, by name: only Docker (its agents share this machine's memory). */
const PLACES: Record<string, () => AgentSlots> = {};
let docker: AgentSlots | null = null;
PLACES.docker = () => (docker ??= new AgentSlots({ memTotal: dockerMemTotal, running: dockerAgentsRunning, perAgentMb: () => agentMemory().mb }));

// This Mac (ADR-028 §6): the Mac's memory less what the user keeps for their own apps (HOST_RESERVE_MB), over the
// per-agent budget (4 GB by default: src/providers/settings.ts). A 16 GB Mac runs 3 agents at once. The user can lower
// the budget, or turn the cap off: CAPCOMD_HOST_AGENT_CAP=off, or `sandboxes.host.agentCap: false` in the user config.
export const HOST_RESERVE_MB = 4096;
export async function hostMemTotal(): Promise<number> {
  const { totalmem } = await import("os");
  return Math.max(HOST_RESERVE_MB * MB, totalmem() - HOST_RESERVE_MB * MB);
}
/** Whether This Mac's cap is on (the default). */
export function hostCapOn(env: Env = process.env): boolean {
  const v = env.CAPCOMD_HOST_AGENT_CAP?.trim().toLowerCase();
  if (v) return !["off", "0", "false", "no"].includes(v);
  try {
    const { readConfig, userConfigPath } = require("../config/store") as typeof import("../config/store");
    return (readConfig(userConfigPath(env)).sandboxes?.host as { agentCap?: unknown } | undefined)?.agentCap !== false;
  } catch { return true; }
}
let host: AgentSlots | null = null;
PLACES.host = () => (host ??= new AgentSlots({
  memTotal: hostMemTotal,
  running: async () => new (require("./host") as typeof import("./host")).HostProvider().running(),
  perAgentMb: () => currentAgentMemory("host").mb,
}));

// Test knob: CAPCOMD_FAKE_MEMORY_MB gives the test fakes a cap of that much memory (none of their machines runs in
// Docker, so only the agents admitted here hold slots).
let fakes: { mb: number; slots: AgentSlots } | null = null;
function fakeSlots(): AgentSlots | null {
  const mb = Number(process.env.CAPCOMD_FAKE_MEMORY_MB);
  if (!Number.isFinite(mb) || mb <= 0) return null;
  if (fakes?.mb !== mb) fakes = { mb, slots: new AgentSlots({ memTotal: async () => mb * MB, running: async () => [], perAgentMb: () => agentMemory().mb }) };
  return fakes.slots;
}

/**
 * An agent's machine will never be (or is no longer) asked for: free its slot on every place that has one. Safe at any
 * time after the agent's workflow ended: a container that still runs is counted from `docker ps` anyway, so only an
 * admitted agent whose container never appeared (its start failed, it was cancelled or paused first) gets its slot
 * back sooner than the grace period.
 */
export function releaseSlot(name: string): void {
  docker?.release(name);
  fakes?.slots.release(name);
}

/**
 * A slot on `place` for a machine that isn't an agent's (a check's sandbox, `capcomd check`): where the place has a cap
 * it waits its turn with the agents (oldest ask first, every `pollMs`), holds the slot until `release()` (renewed meanwhile,
 * so the grace for a machine that never shows up among the agents' doesn't drop it), and gives up after `waitMs` with an
 * error that says so. No cap (the cloud), nothing to wait for.
 */
export async function holdSlot(place: string | null | undefined, name: string, o: { pollMs?: number; waitMs?: number } = {}): Promise<{ waitedMs: number; release: () => void }> {
  const slots = slotsFor(place);
  if (!slots) return { waitedMs: 0, release: () => {} };
  const since = Date.now();
  for (;;) {
    const r = await slots.request(name, since);
    if (r.admitted) break;
    if (Date.now() - since > (o.waitMs ?? 20 * 60_000)) {
      slots.release(name);
      throw new Error(`no machine slot came free on ${place} in ${Math.max(1, Math.round((Date.now() - since) / 60_000))} minute(s) (${r.used} of ${r.slots} in use)`);
    }
    await new Promise((res) => setTimeout(res, o.pollMs ?? 2000));
  }
  const renew = setInterval(() => slots.renew(name), 60_000);
  return { waitedMs: Date.now() - since, release: () => { clearInterval(renew); slots.release(name); } };
}

/** The slots of a place, or null when it has no cap (the cloud, the test fakes). */
export function slotsFor(place: string | null | undefined): AgentSlots | null {
  if (place === "fake" || place === "fake-host") return fakeSlots();
  if (place === "host" && !hostCapOn()) return null;
  return place && Object.hasOwn(PLACES, place) ? PLACES[place]!() : null;
}

/** What the place's info row needs from Docker: its memory (the budget is the setting's, read with the row), or null
 *  when the place has no cap. */
export async function slotsInfo(place: string): Promise<{ memTotal: number | null } | null> {
  if (!Object.hasOwn(PLACES, place)) return null;
  if (place === "host") return hostCapOn() ? { memTotal: await hostMemTotal() } : null;
  return { memTotal: await dockerMemTotal().catch(() => null) };
}

/** How many agents a place runs at once, for a driver planning its team (capcomd_setup, capcomd_run_new). */
export interface PlaceCapacity {
  sandbox: string;
  /** The cap (Docker: its memory over the per-agent budget); null: no local cap, or Docker's memory isn't known. */
  agentsAtOnce: number | null;
  /** The same in words, with where it comes from. */
  detail: string;
}

/** The capacity of `place` now. Docker is asked for its memory (3 s at most, cached); the others need no probe. */
export async function placeCapacity(place: string, env: Env = process.env, memTotal: () => Promise<number | null> = dockerMemTotal): Promise<PlaceCapacity> {
  const per = agentMemory(env).mb;
  if (place === "docker") {
    const mem = await memTotal().catch(() => null);
    if (mem === null) return { sandbox: place, agentsAtOnce: null, detail: `Docker's memory isn't known (is Docker running?); each agent gets ${per} MB of it, and agents above the cap wait as pending` };
    const n = agentSlots(mem, per);
    return { sandbox: place, agentsAtOnce: n, detail: `${n} agents at once (Docker's ${gb(mem)} ÷ ${per} MB per agent); more wait as pending and start as others finish` };
  }
  if (place === "fake" || place === "fake-host") {
    const mb = Number(env.CAPCOMD_FAKE_MEMORY_MB);
    if (Number.isFinite(mb) && mb > 0) { const n = agentSlots(mb * MB, per); return { sandbox: place, agentsAtOnce: n, detail: `${n} agents at once (${mb} MB ÷ ${per} MB per agent); more wait as pending and start as others finish` }; }
    return { sandbox: place, agentsAtOnce: null, detail: "no local cap (test fakes)" };
  }
  if (place === "host") {
    if (!hostCapOn(env)) return { sandbox: place, agentsAtOnce: null, detail: "no cap on This Mac (turned off: CAPCOMD_HOST_AGENT_CAP or sandboxes.host.agentCap); mind your Mac's memory" };
    const hmb = currentAgentMemory("host", { env }).mb, mem = await hostMemTotal();
    const n = agentSlots(mem, hmb);
    return { sandbox: place, agentsAtOnce: n, detail: `${n} agents at once (this Mac's memory less ${HOST_RESERVE_MB / 1024} GB kept for you, ${gb(mem)} ÷ ${hmb} MB per agent); more wait as pending and start as others finish` };
  }
  if (place === "boxd") return { sandbox: place, agentsAtOnce: null, detail: "no local cap: each agent runs in its own boxd cloud VM (only the fan-out limits of the profiles you spawn apply)" };
  return { sandbox: place, agentsAtOnce: null, detail: "no cap known for this sandbox" };
}

/** How many agents of one profile can start now (capcomd_profiles `capacity`, ADR-024 §4). */
export interface ProfileCapacity {
  /** The place's cap, or 0 while its login waits for a usage limit to reset; null: no local cap. */
  agentsAtOnce: number | null;
  /** When its login's usage limit resets (ISO time), while it is limited. */
  waitsUntil?: string;
  detail: string;
}

/**
 * A profile's capacity: the place's (every profile shares its slots), unless the login it spends from (`login`,
 * "claude:subscription") is at its usage limit until `limitedUntil` (ms epoch, src/primitives/quota.ts quotaUntil;
 * 0: it isn't): then none of it starts before the reset, and an agent spawned meanwhile waits for it.
 */
export function profileCapacity(place: PlaceCapacity, login: string | null, limitedUntil: number): ProfileCapacity {
  if (login && limitedUntil > 0) {
    const at = new Date(limitedUntil).toISOString();
    return { agentsAtOnce: 0, waitsUntil: at, detail: `its login (${login.replace(":", " ")}) is at its usage limit until ${at}: an agent spawned now waits for the reset` };
  }
  return { agentsAtOnce: place.agentsAtOnce, detail: place.agentsAtOnce !== null ? `${place.agentsAtOnce} at once on ${place.sandbox}, shared with every other profile` : place.detail };
}

/** The one-line hint a driver gets before its first spawn. */
export function teamShapeHint(c: PlaceCapacity): string {
  return `Plan the team shape first (skill: Choose a team shape): ${c.agentsAtOnce !== null ? `${c.agentsAtOnce} agents can run at once here (${c.sandbox})` : `there's no fixed number of agents at once here (${c.sandbox}: ${c.detail})`}.`;
}
