// The context a plugin's `activate` receives (spec §5.1, §8), built by the host and by the test kit alike. Every
// registration is checked against the manifest (§4.7), recorded in order and disposed in reverse (§5.3); every
// primitive is checked against the plugin principal's scopes (§11.1) before it reaches the kernel's implementation.
import { PluginError } from "../errors";
import { pluginEventType } from "../event-type";
import { HOOKS, type HookName } from "../hooks";
import { ambiguousRoutes, type PluginManifest, type PluginScope } from "../manifest";
import type { Registration } from "../testkit";
import type { ApiRouteSpec, CallOptions, CliCommandSpec, Disposable, EmittedEvent, HarnessEventEnvelope, LogLevel, McpToolSpec, PluginContext, Span, UiDescriptor } from "../context";
import type { TriggerReply } from "../shapes";
import { envPrefixesIssue, type AgentProvider, type Forge, type SandboxProvider } from "../seams";
import type { ContextProvider } from "../context-layer";
import type { Verifier } from "../verifier";
import { activeCall, outsideCalls, withActive, type ActiveCall, type HookRegistry } from "./registry";
import { randomBytes } from "node:crypto";

/** Named contributions every plugin shares one namespace of (§4.2): a second registration of a key is `conflict`. */
export type ContributionKind = "seam" | "context" | "verifier" | "cli" | "mcp" | "instructions" | "api" | "capability" | "ui" | "reply";
export type Contribution =
  | { kind: "seam"; seam: "sandbox" | "agent" | "forge"; impl: SandboxProvider | AgentProvider | Forge }
  | { kind: "context"; kinds: readonly ("fact" | "memory")[]; impl: ContextProvider }
  | { kind: "verifier"; impl: Verifier }
  | { kind: "cli"; spec: CliCommandSpec } | { kind: "mcp"; spec: McpToolSpec } | { kind: "instructions"; text: string }
  | { kind: "api"; spec: ApiRouteSpec } | { kind: "capability"; doc: string } | { kind: "ui"; descriptor: UiDescriptor }
  /** A trigger source's reply path (§16.3.7), keyed by the source's name. */
  | { kind: "reply"; source: string; reply: (r: TriggerReply, o: CallOptions) => Promise<{ url: string | null }> };

export class ContributionStore {
  private readonly items = new Map<string, { kind: ContributionKind; key: string; plugin: string; value: Contribution }>();
  add(key: string, plugin: string, value: Contribution): () => void {
    const k = `${value.kind}:${key}`;
    const had = this.items.get(k);
    if (had) throw new PluginError("conflict", `${value.kind} ${key} is already registered by ${had.plugin}`);
    const entry = { kind: value.kind, key, plugin, value };
    this.items.set(k, entry);
    return () => { if (this.items.get(k) === entry) this.items.delete(k); };
  }
  get<K extends ContributionKind>(kind: K, key: string): { plugin: string; value: Extract<Contribution, { kind: K }> } | undefined {
    const e = this.items.get(`${kind}:${key}`);
    return e ? { plugin: e.plugin, value: e.value as Extract<Contribution, { kind: K }> } : undefined;
  }
  list<K extends ContributionKind>(kind: K): Array<{ key: string; plugin: string; value: Extract<Contribution, { kind: K }> }> {
    return [...this.items.values()].filter((e) => e.kind === kind).map((e) => ({ key: e.key, plugin: e.plugin, value: e.value as Extract<Contribution, { kind: K }> }));
  }
}

/** The scope each primitive needs (§11.1); `null`: none. The services the kernel implements, by name. */
export const PRIMITIVES = {
  runs: { new: "steer", get: "read", list: "read", end: "steer", pause: "steer", resume: "steer", title: "steer" },
  agents: { spawn: "steer", get: "read", tree: "read", await: "read", cancel: "steer", grant: "steer", title: "steer", notice: "steer" },
  messages: { send: "steer", inbox: "read" },
  gates: { verify: "steer", merge: "steer", pending: "read" },
  board: { add: "steer", claim: "steer", done: "steer", release: "steer", list: "read" },
  kv: { get: "read", put: "steer", cas: "steer", list: "read" },
  sandboxes: { provider: null, forRun: null, descriptors: null },
  profiles: { resolve: "read", list: "read" },
  auth: { credentialMode: "read", loginPresent: "read", redact: null },
  jobs: { start: "steer", get: "read", list: "read", cancel: "steer", wait: "read" },
  triggers: { emit: null, subscribe: "steer", unsubscribe: "steer", subscriptions: "read" },
  storage: { get: null, put: null, cas: null, delete: null, list: null },
} as const satisfies Record<string, Record<string, PluginScope | null>>;
export type ServiceName = keyof typeof PRIMITIVES;
/** Where each primitive takes its `CallOptions` (last, §8.2), by argument index; `null`: it answers synchronously, takes
 *  none and is refused with a throw, not a rejection (a seam call through `sandboxes.provider` has its `SeamCall`). */
const OPTIONS_AT = {
  runs: { new: 1, get: 1, list: 1, end: 2, pause: 1, resume: 1, title: 2 },
  agents: { spawn: 1, get: 2, tree: 2, await: 3, cancel: 3, grant: 3, title: 3, notice: 3 },
  messages: { send: 2, inbox: 3 },
  gates: { verify: 2, merge: 2, pending: 1 },
  board: { add: 2, claim: 2, done: 2, release: 2, list: 1 },
  kv: { get: 2, put: 3, cas: 4, list: 2 },
  sandboxes: { provider: null, forRun: 1, descriptors: null },
  profiles: { resolve: 2, list: 1 },
  auth: { credentialMode: null, loginPresent: 2, redact: null },
  jobs: { start: 1, get: 1, list: 1, cancel: 2, wait: 1 },
  triggers: { emit: 1, subscribe: 1, unsubscribe: 1, subscriptions: 1 },
  storage: { get: 2, put: 3, cas: 4, delete: 2, list: 2 },
} as const satisfies { [S in ServiceName]: Record<keyof (typeof PRIMITIVES)[S], number | null> };
/** A primitive's deadline when the call sets no `timeoutMs` (§8.2). */
export const CALL_TIMEOUT_MS = 30_000;
/** Primitives with a default deadline of their own, for the kernel operation they run to its end: `jobs.start` of an
 *  `exec` holds up to 90 000 ms for the job to end (§16.2 rule 1), so that hold plus the call's; `agents.spawn` fires
 *  `profile.resolved` and `agent.spawning` (modify hooks, 60 s at most each, §6.4) before it starts the agent; `gates.verify`
 *  answers once its checks and then its judges have (`verify.judging` at most 60 min, a reviewer agent inside it), so an
 *  hour for the checks and that; `gates.merge` once its landing gates have and it landed or parked. */
const DEFAULT_TIMEOUT_MS: Record<string, number> = {
  "jobs.start": 90_000 + CALL_TIMEOUT_MS,
  "agents.spawn": 2 * 60_000 + CALL_TIMEOUT_MS,
  "gates.verify": 2 * 3_600_000,
  "gates.merge": 3_600_000,
};
/** Primitives that read `timeoutMs` as how long to wait and answer at it, not as a deadline (§16.2: `jobs.wait` answers
 *  the job as it is then; §8.4: `agents.await` answers which agents ended by then). Their `signal` and `ctx.signal` still
 *  bound them. */
const WAITS = new Set(["jobs.wait", "agents.await"]);
/** setTimeout's largest delay: a longer one fires at once. */
const TIMER_MAX_MS = 2 ** 31 - 1;

/** The name the `capcomd mcp` server lists a plugin's MCP tool by (§4.7.2): `capcomd_<plugin>_<tool>`, a kernel front
 *  door's `capcomd_<tool>`. */
export const mcpToolName = (plugin: string, tool: string, kernelSurface: boolean): string =>
  kernelSurface ? `capcomd_${tool}` : `capcomd_${plugin.replace(/-/g, "_")}_${tool}`;

export interface LogLine {
  plugin: string; level: LogLevel; message: string; fields: Record<string, unknown>;
  runId?: string | null; agentId?: string | null; traceId?: string; spanId?: string;
}
export interface PluginSpan {
  name: string; attributes: Record<string, string | number | boolean>; events: string[]; ms: number; ok: boolean;
  traceId: string; spanId: string; parentSpanId: string | null; runId: string | null; agentId: string | null; startedAt: number;
}

/** How a seam's calls are counted (§13.5): one that settled, and one that failed, by the seam's own classifyError. */
export interface SeamCounter { ok(): void; failed(e: unknown): void }
const counters = new WeakMap<object, SeamCounter>();
/** The counter of a registered seam (what the store holds), for a kernel that calls past its methods (a built-in
 *  sandbox's own provider, src/providers/seam.ts). */
export const seamCounter = (seam: object): SeamCounter | undefined => counters.get(seam);
/** Methods that describe a seam rather than use it: not counted. */
const UNCOUNTED = new Set(["describe", "available", "classifyError", "constructor"]);
/** The kinds an `ErrorClass` has (§7): a failure the seam classifies otherwise is counted as `unknown`, so a plugin
 *  can't add keys of its own to its stats. */
const ERROR_KINDS = new Set(["config", "auth", "not_found", "transient", "quota", "timeout", "unknown"]);
/** `impl` with each method call that returns a promise counted by `c` when it settles. Methods run on `impl` itself. */
export function countCalls<T extends object>(impl: T, c: SeamCounter): T {
  const wrapped = new WeakMap<(...a: unknown[]) => unknown, (...a: unknown[]) => unknown>();
  // A proxy can't answer a frozen seam's own method with a wrapper (a non-configurable property reads as itself), so a
  // seam with one stands behind a copy of its shape, every read and write going to the seam.
  const pinned = Reflect.ownKeys(impl).some((k) => Reflect.getOwnPropertyDescriptor(impl, k)?.configurable === false);
  const target = !pinned ? impl : Object.create(Object.getPrototypeOf(impl), Object.fromEntries(Reflect.ownKeys(impl).map((k) => {
    const d = Reflect.getOwnPropertyDescriptor(impl, k)!;
    return [k, { ...d, configurable: true, ...("value" in d ? { writable: true } : {}) }];
  }))) as T;
  return new Proxy(target, {
    set: (_t, k, v) => Reflect.set(impl, k, v),
    get(_t, k) {
      const v = Reflect.get(impl, k, impl) as unknown;
      if (typeof v !== "function" || typeof k !== "string" || UNCOUNTED.has(k)) return v;
      const f = v as (...a: unknown[]) => unknown;
      let w = wrapped.get(f);
      if (!w) {
        w = (...args: unknown[]) => {
          const out = f.apply(impl, args);
          if (!out || typeof (out as { then?: unknown }).then !== "function") return out;
          return (out as Promise<unknown>).then((x) => { c.ok(); return x; }, (e: unknown) => { c.failed(e); throw e; });
        };
        wrapped.set(f, w);
      }
      return w;
    },
  });
}

/** The kernel's implementations of the primitives (absent ones are `unsupported`), plus the sinks the context writes to. */
export interface ContextOptions<C> {
  manifest: PluginManifest;
  runtime: "in-process" | "process";
  root: string;
  dataDir: string;
  hooks: HookRegistry;
  store: ContributionStore;
  config: C;
  /** The kernel's own front door (a built-in the kernel names, §4.2): its MCP tools are `capcomd_<tool>`, the names
   *  capcomd's tools have always had, not `capcomd_<plugin>_<tool>`. */
  kernelSurface?: boolean;
  services?: { [S in ServiceName]?: Partial<PluginContext[S]> };
  secret?(key: string): Promise<string>;
  /** Writes a checked, redacted `plugin.<name>.<type>` event (§4.7.4). */
  emit?(e: EmittedEvent & { type: string }): Promise<{ seq: number }>;
  subscribe?(stream: string, filter: { types?: string[]; after?: number }, handler: (e: HarnessEventEnvelope) => void | Promise<void>): Disposable;
  replay?(stream: string, after: number): Promise<HarnessEventEnvelope[]>;
  /** One `ctx.log` line (§13.3): inside a hook call it carries the call's `runId` and `agentId`, and inside a call or a
   *  `ctx.trace.span` the `traceId` and `spanId` it belongs to. */
  log?(line: LogLine): void;
  /** One finished `ctx.trace.span` (§13.4): `parentSpanId` is the active hook call's span (or the enclosing plugin span),
   *  null outside one; `traceId` the run's trace inside a call, else a new one. */
  span?(s: PluginSpan): void;
  redact?(text: string): string;
  /** Why the kernel refuses a seam this plugin registers (§7.3: an agent provider's `envPrefixes` that would take in a
   *  kernel family), or null. Asked once, at registration; a refusal throws `invalid` from `ctx.seams.<kind>`. */
  refuseSeam?(kind: "sandbox" | "agent" | "forge", impl: SandboxProvider | AgentProvider | Forge): string | null;
}

/** A context and what the host needs to hold it to the manifest and take it apart again. */
export interface PluginRuntime<C> {
  ctx: PluginContext<C>;
  /** Registrations still outstanding, in registration order. */
  registrations(): Registration[];
  /** Registrations the manifest doesn't declare (each also threw `conflict` inside `activate`). */
  violations: string[];
  /** Declared contributions the code never registered (§4.7: a warning, an error in the conformance suite). */
  missing(): string[];
  /** §5.3: abort the signal, stop hook delivery, dispose every registration in reverse order within `budgetMs`. */
  dispose(budgetMs?: number): Promise<{ timedOut: boolean; remaining: Registration[] }>;
  readonly disposed: boolean;
}

const EVENT_DATA_MAX = 64 * 1024;
const EVENT_TEXT_MAX = 500;

export function createContext<C>(o: ContextOptions<C>): PluginRuntime<C> {
  const m = o.manifest, name = m.name, declared = m.contributes ?? {};
  const scopes = [...(m.scopes ?? [])];
  const abort = new AbortController();
  const redact = o.redact ?? ((t: string) => t);
  const deep = (v: unknown): unknown => typeof v === "string" ? redact(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v;
  type Entry = { reg: Registration; remove(): void; finish?: () => void | Promise<void>; live: boolean };
  const entries: Entry[] = [];
  const violations: string[] = [];
  let disposed = false;

  const live = () => { if (disposed || abort.signal.aborted) throw new PluginError("disposed", `${name} is disposing`); };
  const refuse = (what: string): never => {
    violations.push(what);
    throw new PluginError("conflict", `${what} is not declared in ${name}'s manifest (contributes, §4.7)`);
  };
  const register = (reg: Registration, remove: () => void, finish?: () => void | Promise<void>): Disposable => {
    const e: Entry = { reg, remove, ...(finish ? { finish } : {}), live: true };
    entries.push(e);
    return { dispose: () => {
      if (!e.live) return;
      e.live = false;
      entries.splice(entries.indexOf(e), 1);
      e.remove();
    } };
  };
  const contribute = (reg: Registration, key: string, value: Contribution) => register(reg, o.store.add(key, name, value));

  const hooksOn = (hook: HookName, fn: (call: never) => unknown): Disposable => {
    live();
    if (!(hook in HOOKS)) throw new PluginError("invalid", `unknown hook ${String(hook)}`);
    const decl = declared.hooks?.[hook];
    if (!decl) refuse(`hook ${hook}`);
    if (entries.some((e) => e.reg.kind === "hook" && e.reg.hook === hook)) throw new PluginError("conflict", `${name} already listens to ${hook} (one listener per hook, §2)`);
    return register({ kind: "hook", hook }, o.hooks.on(name, hook, fn as never, decl!).dispose);
  };
  const seam = (kind: "sandbox" | "agent" | "forge") => (impl: SandboxProvider | AgentProvider | Forge): Disposable => {
    live();
    const d = (declared.seams ?? []).find((s) => s.kind === kind);
    if (!d) refuse(`${kind} seam`);
    const named = (impl as { describe?: () => { name?: string } }).describe?.().name;
    if (named !== undefined && named !== d!.name) throw new PluginError("invalid", `the ${kind} seam describes itself as ${named}, declared as ${d!.name} (§7.1)`);
    if (kind === "agent") {
      const issue = envPrefixesIssue((impl as Partial<AgentProvider>).describe?.().envPrefixes);
      if (issue) throw new PluginError("invalid", `the agent seam ${d!.name}: ${issue} (§7.3)`);
    }
    const refused = o.refuseSeam?.(kind, impl) ?? null;
    if (refused) throw new PluginError("invalid", `the ${kind} seam ${d!.name}: ${refused}`);
    return contribute({ kind: "seam", seam: kind, name: d!.name }, `${kind}/${d!.name}`, { kind: "seam", seam: kind, impl: counted(kind, impl) });
  };
  // §13.5: the kernel's calls to a seam, counted in the plugin's stats by seam kind, a failed one by its ErrorClass.kind.
  const counted = <T extends object>(seam: string, impl: T): T => {
    const c: SeamCounter = {
      ok: () => o.hooks.seamCall(name, seam, null),
      failed: (e) => {
        let kind = "unknown";
        try { kind = String((impl as { classifyError?(e: unknown): { kind?: unknown } }).classifyError?.(e)?.kind ?? "unknown"); } catch { /* unknown */ }
        o.hooks.seamCall(name, seam, ERROR_KINDS.has(kind) ? kind : "unknown");
      },
    };
    const w = countCalls(impl, c);
    counters.set(w, c);
    return w;
  };

  const guarded = <S extends ServiceName>(service: S): PluginContext[S] => {
    const impl = o.services?.[service] as Record<string, (...a: unknown[]) => unknown> | undefined;
    const out: Record<string, (...a: unknown[]) => unknown> = {};
    for (const [method, scope] of Object.entries(PRIMITIVES[service]) as Array<[string, PluginScope | null]>) {
      const at = (OPTIONS_AT[service] as Record<string, number | null>)[method]!;
      out[method] = (...args: unknown[]) => {
        const go = (args: unknown[]) => {
          live();
          if (scope && !scopes.includes(scope)) throw new PluginError("forbidden", `${service}.${method} needs the ${scope} scope (${name} has ${scopes.join(", ") || "none"}; §11.1)`);
          if (service === "triggers" && method === "emit") {
            const source = (args[0] as { source?: unknown } | undefined)?.source;
            if (!(declared.sources ?? []).some((s) => s.name === source)) throw new PluginError("forbidden", `${name} does not contribute the source ${String(source)} (§16.3)`);
          }
          const f = impl?.[method];
          if (!f) throw new PluginError("unsupported", `${service}.${method} is not available to plugins yet`);
          return f.apply(impl, args);
        };
        return at === null ? go(args) : bounded(`${service}.${method}`, at, args, go);
      };
    }
    return out as unknown as PluginContext[S];
  };
  // §8.2: an async primitive is bounded by its call's deadline (`timeoutMs`, default 30 000: `timeout`, retryable), its
  // `signal` (`timeout`, not retryable) and `ctx.signal` (`disposed`), whichever comes first. The kernel's side gets that
  // composed signal in its options, so it can stop; it either completed or did not, and the caller re-reads.
  const bounded = (what: string, at: number, args: unknown[], go: (args: unknown[]) => unknown): Promise<unknown> => {
    const given = args[at] as CallOptions | undefined;
    if (given !== undefined && (typeof given !== "object" || given === null)) return Promise.reject(new PluginError("invalid", `${what}: its last argument is CallOptions {key?, signal?, timeoutMs?} (§8.2)`));
    const signal = given?.signal;
    if (signal !== undefined && !(signal && typeof signal.addEventListener === "function" && typeof signal.aborted === "boolean")) return Promise.reject(new PluginError("invalid", `${what}: signal is an AbortSignal (§8.2)`));
    const waits = WAITS.has(what);
    const ms = given?.timeoutMs ?? DEFAULT_TIMEOUT_MS[what] ?? CALL_TIMEOUT_MS;
    if (!waits && !(typeof ms === "number" && ms > 0)) return Promise.reject(new PluginError("invalid", `${what}: timeoutMs is a number of milliseconds above 0 (§8.2)`));
    const cancelled = () => new PluginError("timeout", `${what} was cancelled: its signal aborted (§8.2)`);
    try { live(); } catch (e) { return Promise.reject(e); }
    if (signal?.aborted) return Promise.reject(cancelled());
    const own = new AbortController();
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = () => {
        clearTimeout(timer);
        abort.signal.removeEventListener("abort", onDispose);
        signal?.removeEventListener("abort", onCancel);
      };
      const stop = (e: PluginError) => {
        if (own.signal.aborted) return;
        settle();
        own.abort(e);
        reject(e);
      };
      const onDispose = () => stop(new PluginError("disposed", `${name} is disposing`));
      const onCancel = () => stop(cancelled());
      abort.signal.addEventListener("abort", onDispose, { once: true });
      signal?.addEventListener("abort", onCancel, { once: true });
      if (!waits) timer = setTimeout(() => stop(new PluginError("timeout", `${what} did not answer within ${ms} ms (§8.2)`, "It may have taken effect anyway: re-read, or pass a larger timeoutMs.", true)), Math.min(ms, TIMER_MAX_MS));
      const passed = [...args];
      passed[at] = { ...given, signal: own.signal };
      let p: Promise<unknown>;
      try { p = Promise.resolve(go(passed)); } catch (e) { p = Promise.reject(e); }
      p.then((v) => { settle(); resolve(v); }, (e: unknown) => { settle(); reject(e); });
    });
  };
  const auth = guarded("auth");
  const triggers = guarded("triggers");
  // A source's reply path (§16.3.7): a registration, disposed with the plugin, for a source it contributes.
  triggers.onReply = (source, reply) => {
    live();
    if (!(declared.sources ?? []).some((s) => s.name === source)) throw new PluginError("forbidden", `${name} does not contribute the source ${String(source)} (§16.3)`);
    if (typeof reply !== "function") throw new PluginError("invalid", `triggers.onReply(${source}): reply is a function`);
    if (o.runtime === "process") throw new PluginError("unsupported", "triggers.onReply is in process only in protocol v1 (§16.3.7)");
    return contribute({ kind: "reply", source }, source, { kind: "reply", source, reply });
  };
  if (!o.services?.auth?.redact) (auth as { redact: (t: string) => string }).redact = (t: string) => { live(); return redact(t); };

  const log = (level: LogLevel, message: string, fields: Record<string, unknown> = {}) => {
    const a = activeCall(name);
    o.log?.({
      plugin: name, level, message: redact(String(message)), fields: deep(fields) as Record<string, unknown>,
      ...(a?.callId ? { runId: a.runId, agentId: a.agentId } : {}), ...(a ? { traceId: a.traceId, spanId: a.spanId } : {}),
    });
  };

  // A plugin's span attributes as written (§13.4): redacted like its log lines, `plugin` its own name, and never the
  // kernel's `relay.*` keys, which say which run's trace the span goes to.
  const spanAttributes = (a: Record<string, unknown>): Record<string, string | number | boolean> => {
    const out: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(a)) {
      if (k.startsWith("relay.") || k === "__proto__") continue;
      if (typeof v === "string") out[k] = redact(v);
      else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    }
    out.plugin = name;
    return out;
  };

  const ctx: PluginContext<C> = {
    plugin: { name, version: m.version, runtime: o.runtime, root: o.root, dataDir: o.dataDir, manifest: m },
    principal: { kind: "plugin", name, scopes },
    signal: abort.signal,
    config: {
      get: () => o.config,
      secret: (key) => o.secret ? o.secret(key) : Promise.reject(new PluginError("not_found", `no secret ${key}`)),
    },
    log: { log, debug: (msg, f) => log("debug", msg, f), info: (msg, f) => log("info", msg, f), warn: (msg, f) => log("warn", msg, f), error: (msg, f) => log("error", msg, f) },
    trace: {
      // §13.4: a child of the active hook call's span (or of the plugin span it runs in); what runs inside, its log
      // lines and spans, belongs to this one.
      async span(op, fn) {
        const attributes: Record<string, string | number | boolean> = { plugin: name };
        const events: string[] = [];
        const started = Date.now();
        const parent = activeCall(name);
        const frame: ActiveCall = { plugin: name, callId: parent?.callId ?? null, runId: parent?.runId ?? null, agentId: parent?.agentId ?? null, traceId: parent?.traceId ?? randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex") };
        const span: Span = { setAttributes: (a) => Object.assign(attributes, a), event: (n) => { events.push(n); }, end: () => {} };
        let ok = false;
        try { const r = await withActive(frame, () => fn(span)); ok = true; return r; } finally {
          o.span?.({ name: `plugin.${name}.${op}`, attributes: spanAttributes(attributes), events: events.map((e) => redact(String(e))), ms: Date.now() - started, ok, traceId: frame.traceId, spanId: frame.spanId, parentSpanId: parent?.spanId ?? null, runId: frame.runId, agentId: frame.agentId, startedAt: started });
        }
      },
    },
    hooks: { on: hooksOn as PluginContext["hooks"]["on"] },
    seams: { sandbox: seam("sandbox"), agent: seam("agent"), forge: seam("forge") },
    context: {
      register(impl) {
        live();
        const named = impl?.describe?.().name;
        const d = (declared.context ?? []).find((c) => c.name === named);
        if (!d) refuse(`context provider ${String(named)}`);
        if (["resolve", "index", "search", "get", "propose", "available", "classifyError"].some((k) => typeof (impl as unknown as Record<string, unknown>)[k] !== "function"))
          throw new PluginError("invalid", `context provider ${d!.name}: describe, available, classifyError, resolve, index, search, get and propose are functions (ADR-025 §3.2)`);
        return contribute({ kind: "context", name: d!.name }, d!.name, { kind: "context", kinds: d!.kinds, impl: counted("context", impl) });
      },
    },
    verifiers: {
      register(impl) {
        live();
        // A plugin's verifier is `<plugin>/<name>` (§4.7.6): the name the registry lists it by.
        const d0 = impl?.describe?.();
        const d = (declared.verifiers ?? []).find((v) => `${name}/${v.name}` === d0?.name);
        if (!d) refuse(`verifier ${String(d0?.name)}`);
        if (d0!.kind !== d!.kind) throw new PluginError("invalid", `verifier ${d0!.name} describes itself as ${String(d0!.kind)}, declared as ${d!.kind} (§4.7.6)`);
        if (typeof impl.applies !== "function" || typeof impl.run !== "function") throw new PluginError("invalid", `verifier ${d0!.name}: describe, applies and run are functions (§4.7.6)`);
        return contribute({ kind: "verifier", name: d0!.name }, d0!.name, { kind: "verifier", impl });
      },
    },
    cli: {
      command(spec) {
        live();
        if (!(declared.cli ?? []).some((c) => c.name === spec.name)) refuse(`CLI command ${spec.name}`);
        if (typeof spec.run !== "function" || !Array.isArray(spec.usage)) throw new PluginError("invalid", `CLI command ${spec.name}: run is a function and usage a list of lines`);
        return contribute({ kind: "cli", name: spec.name }, spec.name, { kind: "cli", spec });
      },
    },
    mcp: {
      tool(spec) {
        live();
        if (!(declared.mcp ?? []).some((t) => t.name === spec.name)) refuse(`MCP tool ${spec.name}`);
        const schema = spec.inputSchema as { type?: unknown } | null;
        if (!schema || typeof schema !== "object" || Array.isArray(schema) || schema.type !== "object") throw new PluginError("invalid", `MCP tool ${spec.name}: inputSchema is a JSON Schema of an object (type: "object", §4.7.2)`);
        if (typeof spec.run !== "function") throw new PluginError("invalid", `MCP tool ${spec.name} has no run function`);
        const full = mcpToolName(name, spec.name, !!o.kernelSurface);
        return contribute({ kind: "mcp", name: full }, full, { kind: "mcp", spec });
      },
      instructions(text) {
        live();
        return contribute({ kind: "instructions" }, name, { kind: "instructions", text: String(text) });
      },
    },
    api: {
      route(spec) {
        live();
        if (!(declared.api ?? []).some((r) => r.method === spec.method && r.path === spec.path && r.scope === spec.scope)) refuse(`API route ${spec.method} ${spec.path}`);
        const path = `/v1/x/${name}${spec.path}`;
        // A manifest that wasn't validated can still declare two routes that tie on one path: the second is refused.
        // The same route twice is the store's own conflict ("already registered").
        const tie = o.store.list("api").find((e) => e.plugin === name && e.value.spec.method === spec.method && e.value.spec.path !== spec.path && ambiguousRoutes(e.value.spec.path, spec.path) !== null);
        if (tie) throw new PluginError("conflict", `API route ${spec.method} ${spec.path} and ${spec.method} ${tie.value.spec.path} both match ${ambiguousRoutes(tie.value.spec.path, spec.path)} with as many parameters (§4.7.3)`);
        return contribute({ kind: "api", method: spec.method, path }, `${spec.method} ${path}`, { kind: "api", spec });
      },
      capability(flag, doc) {
        live();
        const full = `x.${name}.${flag}`;
        return contribute({ kind: "capability", name: full }, full, { kind: "capability", doc: String(doc) });
      },
    },
    ui: {
      descriptor(d) {
        live();
        if (!(declared.ui ?? []).some((u) => u.id === d.id && (u.kind === d.kind || (u.kind === "settings" && d.kind === "info") || (u.kind === "info" && d.kind === "settings")))) refuse(`UI ${d.kind} ${d.id}`);
        return contribute({ kind: "ui", id: d.id }, `${name}/${d.id}`, { kind: "ui", descriptor: d });
      },
    },
    events: {
      // Bounded like the guarded primitives (§8.2): its CallOptions are its second argument, replay's its third.
      emit: (...args: [EmittedEvent, CallOptions?]) => bounded("events.emit", 1, args, ([x]) => {
        const e = x as EmittedEvent;
        live();
        if (!scopes.includes("steer")) throw new PluginError("forbidden", `events.emit needs the steer scope (§11.1)`);
        if (!(declared.events ?? []).includes(e.type)) throw new PluginError("forbidden", `event type ${e.type} is not declared in contributes.events (§8.4)`);
        if (String(e.text).length > EVENT_TEXT_MAX) throw new PluginError("invalid", `event text is over ${EVENT_TEXT_MAX} characters`);
        const data = deep(e.data) as Record<string, unknown>;
        if (Buffer.byteLength(JSON.stringify(data)) > EVENT_DATA_MAX) throw new PluginError("invalid", "event data is over 64 KB");
        if (!o.emit) throw new PluginError("unsupported", "events.emit is not available to plugins yet");
        return o.emit({ ...e, type: pluginEventType(name, e.type), text: redact(String(e.text)), data });
      }) as Promise<{ seq: number }>,
      subscribe(stream, filter, handler) {
        live();
        if (!scopes.includes("read")) throw new PluginError("forbidden", "events.subscribe needs the read scope (§11.1)");
        const f = filter ?? {};
        if (f.types !== undefined && (!Array.isArray(f.types) || f.types.some((t) => typeof t !== "string"))) throw new PluginError("invalid", "events.subscribe: filter.types is a list of event types");
        if (f.after !== undefined && !(Number.isSafeInteger(f.after) && f.after >= 0)) throw new PluginError("invalid", "events.subscribe: filter.after is a seq (an integer ≥ 0)");
        if (typeof handler !== "function") throw new PluginError("invalid", "events.subscribe takes a handler function");
        if (!o.subscribe) throw new PluginError("unsupported", "events.subscribe is not available to plugins yet");
        // §8.4: the host calls `deliver` in order, one at a time; a handler that throws is logged and the event skipped,
        // and nothing reaches it once the subscription (or the plugin) is disposed. A delivery is no hook call's, even
        // when the plugin subscribed inside one (§13.3, §13.4): its logs and spans aren't tied to that call or its run.
        let on = true;
        const deliver = async (e: HarnessEventEnvelope) => {
          if (!on) return;
          try { await outsideCalls(() => handler(e)); } catch (err) {
            log("warn", "an events.subscribe handler threw; the event was skipped", { stream, type: e.type, seq: e.seq, error: err instanceof Error ? err.message : String(err) });
          }
        };
        const sub = o.subscribe(stream, { ...(f.types ? { types: [...f.types] } : {}), ...(f.after !== undefined ? { after: f.after } : {}) }, deliver);
        return register({ kind: "subscription", stream }, () => { on = false; void sub.dispose(); });
      },
      replay: (...args: [string, number, CallOptions?]) => bounded("events.replay", 2, args, ([stream, after]) => {
        live();
        if (!scopes.includes("read")) throw new PluginError("forbidden", "events.replay needs the read scope (§11.1)");
        if (!(Number.isSafeInteger(after) && (after as number) >= 0)) throw new PluginError("invalid", "events.replay: after is a seq (an integer ≥ 0)");
        if (!o.replay) throw new PluginError("unsupported", "events.replay is not available to plugins yet");
        return o.replay(stream as string, after as number);
      }) as Promise<HarnessEventEnvelope[]>,
    },
    storage: guarded("storage"),
    runs: guarded("runs"),
    agents: guarded("agents"),
    messages: guarded("messages"),
    gates: guarded("gates"),
    board: guarded("board"),
    kv: guarded("kv"),
    sandboxes: guarded("sandboxes"),
    profiles: guarded("profiles"),
    auth,
    jobs: guarded("jobs"),
    triggers,
    onDispose(fn) {
      live();
      return register({ kind: "onDispose" }, () => {}, fn);
    },
  };

  const registered = () => entries.map((e) => e.reg);
  return {
    ctx,
    registrations: registered,
    violations,
    get disposed() { return disposed; },
    missing() {
      const regs = registered();
      const has = (p: (r: Registration) => boolean) => regs.some(p);
      return [
        ...Object.keys(declared.hooks ?? {}).filter((h) => !has((r) => r.kind === "hook" && r.hook === h)).map((h) => `hook ${h}`),
        ...(declared.seams ?? []).filter((s) => !has((r) => r.kind === "seam" && r.seam === s.kind)).map((s) => `${s.kind} seam ${s.name}`),
        ...(declared.context ?? []).filter((c) => !has((r) => r.kind === "context" && r.name === c.name)).map((c) => `context provider ${c.name}`),
        ...(declared.verifiers ?? []).filter((v) => !has((r) => r.kind === "verifier" && r.name === `${name}/${v.name}`)).map((v) => `verifier ${v.name}`),
        ...(declared.cli ?? []).filter((c) => !has((r) => r.kind === "cli" && r.name === c.name)).map((c) => `CLI command ${c.name}`),
        ...(declared.mcp ?? []).filter((t) => !has((r) => r.kind === "mcp" && r.name.endsWith(`_${t.name}`))).map((t) => `MCP tool ${t.name}`),
        ...(declared.api ?? []).filter((a) => !has((r) => r.kind === "api" && r.method === a.method && r.path === `/v1/x/${name}${a.path}`)).map((a) => `API route ${a.method} ${a.path}`),
        ...(declared.ui ?? []).filter((u) => !has((r) => r.kind === "ui" && r.id === u.id)).map((u) => `UI ${u.kind} ${u.id}`),
      ];
    },
    async dispose(budgetMs = 10_000) {
      if (disposed) return { timedOut: false, remaining: [] };
      abort.abort(new PluginError("disposed", `${name} is disposing`));
      o.hooks.detach(name);
      const until = Date.now() + budgetMs;
      let timedOut = false;
      for (const e of [...entries].reverse()) {
        e.live = false;
        entries.splice(entries.indexOf(e), 1);
        // Removal is synchronous, so a registration is inert even when its callback is dropped over budget.
        try { e.remove(); } catch { /* a registry entry already gone */ }
        if (!e.finish || timedOut) continue;
        const left = until - Date.now();
        if (left <= 0) { timedOut = true; continue; }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const done = Promise.resolve().then(e.finish).then(() => true, (err: unknown) => { log("warn", "an onDispose callback threw", { error: err instanceof Error ? err.message : String(err) }); return true; });
        const over = await Promise.race([done, new Promise<false>((r) => { timer = setTimeout(() => r(false), left); })]);
        clearTimeout(timer);
        if (!over) timedOut = true;
      }
      disposed = true;
      return { timedOut, remaining: registered() };
    },
  };
}
