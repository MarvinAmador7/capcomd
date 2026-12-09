import { currentRecovery, type Recovery } from "../utils/recovery";

export const SCHEMA = "relay.v1" as const;

export const EXIT = {
  ok: 0,
  run_failed: 1,
  usage: 2,
  not_found: 3,
  engine_unreachable: 4,
  engine_recovering: 5,
} as const;

/** `engine_recovering`: the engine is up but not answering yet (after the machine slept, or a restart): always
 *  retryable, and never a statement about whether the thing asked for exists. */
export type ErrorCode = "run_failed" | "usage" | "not_found" | "engine_unreachable" | "engine_recovering" | "conflict" | "config";

const EXIT_FOR: Record<ErrorCode, number> = {
  run_failed: EXIT.run_failed,
  usage: EXIT.usage,
  not_found: EXIT.not_found,
  engine_unreachable: EXIT.engine_unreachable,
  engine_recovering: EXIT.engine_recovering,
  conflict: EXIT.run_failed,
  config: EXIT.usage,
};

/** An error with a stable code, an exit code and a next step for the caller. */
export class RelayError extends Error {
  readonly code: ErrorCode;
  readonly hint: string;
  /** Additive detail (ADR-017): a finer reason (e.g. backpressure, deadlock, forbidden) and whether a retry may succeed. */
  readonly reason?: string;
  readonly retryable?: boolean;
  /** What the daemon was recovering from when this was thrown (src/utils/recovery.ts), when that is why. */
  readonly recovery?: Recovery;
  constructor(code: ErrorCode, message: string, hint: string, extra?: { code?: string; retryable?: boolean; recovery?: Recovery }) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.reason = extra?.code;
    this.retryable = extra?.retryable;
    this.recovery = extra?.recovery;
  }
  get exitCode(): number {
    return EXIT_FOR[this.code];
  }
  toJSON() {
    return { schema: SCHEMA, ok: false, error: { code: this.code, message: this.message, hint: this.hint, ...(this.reason ? { reason: this.reason } : {}), ...(this.retryable ? { retryable: true } : {}), ...(this.recovery ? { recovery: this.recovery } : {}) } };
  }
}

/** The engine's groups whose errors are about the engine itself (its storage, its gateway, the envoy that hosts
 *  capcomd's actors), never about what was asked. */
const ENGINE_GROUPS = new Set(["depot", "guard", "envoy"]);
/** The same failures when only their text arrives. */
const ENGINE_NOT_READY = /request_deadline_exceeded|request_timeout|service_unavailable|connect_unavailable|envoy (is )?not registered/i;

/**
 * Whether `error` is an engine that is up but not answering properly: its storage past a deadline
 * (`depot.request_deadline_exceeded`), its gateway timing out or unavailable (`guard.request_timeout`,
 * `guard.service_unavailable`), capcomd's actors not registered with it yet (`envoy.*`). Seen while it comes back after
 * the machine slept. Also when an actor's action met it (the action's failure carries the group and code in its
 * metadata, src/utils/actor-errors.ts). Never the engine's "no such actor", nor an action's own failure.
 */
export function isEngineRecovering(error: unknown): boolean {
  const x = error as { group?: unknown; code?: unknown; message?: unknown; metadata?: Record<string, unknown> } | null;
  if (!x || typeof x !== "object" || error instanceof RelayError) return false;
  const inner = x.metadata?.capcomdInternal === true ? x.metadata : null;
  const group = inner ? inner.group : x.group, code = inner ? inner.code : x.code;
  if (typeof group === "string") return ENGINE_GROUPS.has(group) && !/not_found/.test(String(code));
  return ENGINE_NOT_READY.test(String(x.message ?? ""));
}

/** The retryable "engine recovering" error for `error`. `recovery`: what the daemon says is recovering
 *  (src/utils/recovery.ts `text`), when it says. */
export function engineRecovering(error: unknown, recovery?: string | null): RelayError {
  const said = error instanceof Error ? error.message : String(error);
  return new RelayError("engine_recovering", `The engine is recovering${recovery ? ` (${recovery})` : ""} and didn't answer: ${said}`,
    "Retry in a few seconds: the daemon brings its engine and agents back by itself, and nothing was lost.", { retryable: true });
}

export function toRelayError(error: unknown): RelayError {
  if (error instanceof RelayError) return error;
  const message = error instanceof Error ? error.message : String(error);
  // An actor action's own failure, crossing with its text (src/utils/actor-errors.ts): the engine answered, so text such
  // as "fetch failed" or "ECONNREFUSED" there is about something the action called, never the engine being down.
  const fromEngine = (error as { metadata?: Record<string, unknown> } | null)?.metadata?.capcomdInternal === true;
  if (!fromEngine && /ECONNREFUSED|Unable to connect|fetch failed|ConnectionRefused|engine unreachable/i.test(message)) {
    return new RelayError("engine_unreachable", message, "Start the engine with `capcomd serve` and retry.");
  }
  if (isEngineRecovering(error)) return engineRecovering(error, currentRecovery()?.text);
  const lifecycle = error as { group?: unknown; code?: unknown } | null;
  if (/not.?found/i.test(message) || (lifecycle?.group === "actor" && lifecycle?.code === "not_found")) {
    return new RelayError("not_found", message, "Check the id with `capcomd status <runId>`.");
  }
  return new RelayError("run_failed", message, "Inspect `capcomd events <runId>` and `capcomd trace <runId>`.");
}
