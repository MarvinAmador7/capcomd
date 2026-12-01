// ADR-020: the sandbox providers capcomd knows, by the name CAPCOMD_SANDBOX selects, and what each can do. Code
// that depends on a feature asks for the capability (`sandboxCaps().snapshots`), never for a provider by name, so a
// new provider is one sandbox plugin (docs/spec/plugin-api.md §7.2).
// ADR-021 §1: each entry is the provider's descriptor, which the daemon also serves to clients as data
// (GET /v1/sandboxes): its name and label, the settings and info rows its details screen shows, and the resource
// actions it supports. Everything that lists places (run options, logins, environments, the API's sandbox names) is
// derived from the listed descriptors here.
import { env as envVar } from "../utils/env";
import type { SANDBOX_BUILTINS } from "../plugins/builtin/sandboxes";
import { describedSandboxes } from "../plugins/sandboxes";

export interface ProviderCaps {
  /** Where an agent's commands run: in a VM or a container (real agent CLIs, checks on agent code), or on this host
   *  (the test fakes). */
  isolation: "vm" | "container" | "host";
  /** Saved images to boot from: `capcomd env build` (the agent CLIs baked in) and plan logins (`capcomd auth login`). */
  snapshots: boolean;
  /** Secrets the platform swaps in on the way to one host, so the agent only ever sees a placeholder
   *  (`capcomd secrets sync`, credential mode "secret"). Without it, an API key reaches the agent in its environment. */
  hostBoundSecrets: boolean;
  /** Egress limited to a list of hosts (a profile's `egress`, the checks sandbox's package registries only). */
  egressAllowlist: boolean;
  /** A command with a terminal, for interactive logins. */
  interactive: boolean;
  /** Who deletes a machine left behind once its idle lifetime is up: the provider itself (`platform`), capcomd's
   *  engine (`sweep`, every few minutes), or nobody (`none`: nothing outlives the process). */
  idleLifetime: "platform" | "sweep" | "none";
  /** An interactive shell into a live machine (`capcomd sandbox shell`). */
  shell: boolean;
  /** ADR-026 §6: what a parked (hibernated) machine keeps (memory, disk), or none (absent: none). */
  hibernate?: "memory" | "disk" | "none";
}

/** Setting rows a provider's details screen can show (GET /v1/sandboxes/{name} `settings`). agentMemory: a place
 *  whose agents share one machine's memory (with agentSlots; src/providers/capacity.ts). parkedRetention: a place that
 *  parks machines (`caps.hibernate`), how long a parked planner's machine is kept (ADR-026 §6). */
export const SETTING_IDS = ["idleLifetime", "agentMemory", "parkedRetention", "agentPermissions", "localMode"] as const;
export type SettingId = (typeof SETTING_IDS)[number];
/** Read-only info rows (GET /v1/sandboxes/{name} `info`). */
export const INFO_IDS = ["logins", "checkpoints", "agentSlots"] as const;
export type InfoId = (typeof INFO_IDS)[number];
/** Actions on a resource: a closed list in code; a descriptor says which of them its provider supports. */
export const RESOURCE_ACTIONS = ["open_terminal", "delete"] as const;
export type ResourceAction = (typeof RESOURCE_ACTIONS)[number];
/** Actions this daemon serves (ADR-021): open_terminal (phase 1, a GET), delete (phase 3, capability sandboxes.actions). */
export const SERVED_ACTIONS: readonly ResourceAction[] = ["open_terminal", "delete"];
/** Actions a client POSTs (`…/resources/{id}/actions/{action}`); open_terminal is read with a GET instead. */
export const POSTED_ACTIONS: readonly ResourceAction[] = ["delete"];

export interface ProviderDescriptor {
  /** What CAPCOMD_SANDBOX and the API call it. */
  name: string;
  /** Bumped only by a breaking change to the descriptor's shape (additions never bump it). */
  descriptorVersion: 1;
  /** What to call the place: "Local" (This Mac), "Isolated" (Docker), "Cloud" (boxd). */
  label: string;
  /** How the app groups it and which glyph it falls back to. */
  kind: "local" | "cloud";
  /** Who provides it: what the title says after the dot. */
  vendor: string;
  /** "Cloud · boxd". */
  title: string;
  /** Id of the mark the app bundles (never an image). */
  mark: string;
  /** Shown to clients (run options, logins, GET /v1/sandboxes); false for the test fakes. */
  listed: boolean;
  caps: ProviderCaps;
  settings: readonly SettingId[];
  info: readonly InfoId[];
  resourceKinds: readonly "machine"[];
  actions: readonly ResourceAction[];
}

// docs/spec/plugin-api.md §17.2 step 3: each provider is a built-in sandbox plugin (src/plugins/builtin/), and this
// registry is what their seams describe themselves as (`describe()`), activated through the plugin host's context in
// its load order: docker, then boxd (the listed ones, in the order clients show them), then the test fakes. The types
// come from the same plugins.
type SandboxBuiltin = (typeof SANDBOX_BUILTINS)[number];
type Described = { [B in SandboxBuiltin as B["descriptor"]["name"]]: B["descriptor"] };
export const PROVIDERS = Object.fromEntries(describedSandboxes().map((d) => [d.name, d])) as Described satisfies Record<string, ProviderDescriptor>;
export type ProviderName = keyof typeof PROVIDERS;
/** The providers clients see (`listed: true`), as a type. */
export type ListedProvider = { [K in ProviderName]: (typeof PROVIDERS)[K]["listed"] extends true ? K : never }[ProviderName];

/** Every descriptor, in declaration order. */
export const DESCRIPTORS: readonly ProviderDescriptor[] = Object.values(PROVIDERS);
/** The listed providers' names, in the order clients show them (docker, then boxd). */
export const LISTED_PROVIDERS = DESCRIPTORS.filter((d) => d.listed).map((d) => d.name) as readonly ListedProvider[];
/** The listed places capcomd keeps agent logins for (an `info` row `logins`): not This Mac, whose agents use the user's
 *  own CLI logins (ADR-028). */
export const LOGIN_PROVIDERS = LISTED_PROVIDERS.filter((n) => (PROVIDERS[n].info as readonly string[]).includes("logins"));
/** The listed places with agent environments (snapshots: `capcomd env build`). */
export const ENV_PROVIDERS = LISTED_PROVIDERS.filter((n) => PROVIDERS[n].caps.snapshots);
/** What to call each listed place ("Local", "Isolated", "Cloud"). */
export const PROVIDER_LABEL = Object.fromEntries(LISTED_PROVIDERS.map((n) => [n, PROVIDERS[n].label])) as Record<ListedProvider, string>;

export function isProviderName(name: string): name is ProviderName {
  return Object.hasOwn(PROVIDERS, name);
}
/** A provider clients may name (API `sandbox` fields, `?sandbox=`, /v1/sandboxes/{name}). */
export function isListedProvider(name: string): name is ListedProvider {
  return isProviderName(name) && PROVIDERS[name].listed;
}
export function descriptorOf(name: string): ProviderDescriptor | null {
  return isProviderName(name) ? PROVIDERS[name] : null;
}

/** The provider CAPCOMD_SANDBOX (or the deprecated RELAY_SANDBOX) names; the in-memory fake when unset. */
export function sandboxName(source: Record<string, string | undefined> = process.env): ProviderName {
  const name = (envVar("SANDBOX", source) ?? "fake").toLowerCase();
  if (!isProviderName(name)) throw new Error(`Unknown CAPCOMD_SANDBOX=${name} (expected ${Object.keys(PROVIDERS).join("|")})`);
  return name;
}

export function sandboxCaps(source: Record<string, string | undefined> = process.env): ProviderCaps {
  return PROVIDERS[sandboxName(source)].caps;
}

/** What a place keeps of a parked machine (ADR-026 §6): its descriptor's `caps.hibernate`, none when it doesn't say or
 *  isn't known. */
export function hibernateCap(name: string | null | undefined): "memory" | "disk" | "none" {
  const d = name ? descriptorOf(name) : null;
  return (d?.caps as ProviderCaps | undefined)?.hibernate ?? "none";
}

/**
 * A state file of this provider's (env snapshots, plan logins): boxd and the fakes keep the original name, others get
 * their own (`envs-docker.json`), so switching providers never points one at the other's images.
 */
export function providerStateFile(base: string, source: Record<string, string | undefined> = process.env): string {
  const name = sandboxName(source);
  return name === "boxd" || name === "fake" || name === "fake-host" ? base : base.replace(/(\.[a-z]+)$/, `-${name}$1`);
}

/** Real agent CLIs run here, not in a test fake: isolated from this host (a VM or a container), or on it as the user
 *  with their CLI's own sandbox (This Mac, ADR-028: a listed place with host isolation; the fakes aren't listed). */
export function realSandbox(source: Record<string, string | undefined> = process.env): boolean {
  const d = PROVIDERS[sandboxName(source)] as ProviderDescriptor;
  return d.caps.isolation !== "host" || d.listed;
}

/** A place whose machines share this host's filesystem (This Mac, the host test fake): each agent's spool and job
 *  machine get folders of their own instead of a VM's fixed paths. */
export function sharesHost(name: string | null | undefined): boolean {
  const d = name ? descriptorOf(name) : null;
  return d?.caps.isolation === "host" && d.name !== "fake";
}
