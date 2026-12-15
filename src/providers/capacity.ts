// Production dispatch follows explicit provider and profile policy. Only test fakes simulate scarce slots.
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

/** Old setting retained for readers of pre-migration configuration. */
export function hostCapOn(_env: Env = process.env): boolean { return false; }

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
  return null;
}

export async function slotsInfo(_place: string): Promise<{ memTotal: number | null } | null> {
  return null;
}

/** How many agents a place runs at once, for a driver planning its team (capcomd_setup, capcomd_run_new). */
export interface PlaceCapacity {
  sandbox: string;
  /** The cap (Docker: its memory over the per-agent budget); null: no local cap, or Docker's memory isn't known. */
  agentsAtOnce: number | null;
  /** The same in words, with where it comes from. */
  detail: string;
}

/** Display dispatch policy without inspecting the operator's machine. */
export async function placeCapacity(place: string, env: Env = process.env, _memTotal?: () => Promise<number | null>): Promise<PlaceCapacity> {
  if (place === "docker" || place === "host") return { sandbox: place, agentsAtOnce: null, detail: "no local cap on concurrent agents" };
  if (place === "fake" || place === "fake-host") {
    const per = agentMemory(env).mb;
    const mb = Number(env.CAPCOMD_FAKE_MEMORY_MB);
    if (Number.isFinite(mb) && mb > 0) { const n = agentSlots(mb * MB, per); return { sandbox: place, agentsAtOnce: n, detail: `${n} agents at once (${mb} MB ÷ ${per} MB per agent); more wait as pending and start as others finish` }; }
    return { sandbox: place, agentsAtOnce: null, detail: "no local cap (test fakes)" };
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
