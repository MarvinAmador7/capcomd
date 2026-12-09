// What the daemon is recovering from, right now: the state `capcomd status` and `doctor` show while the engine and
// the actors come back after a sleep or an engine exit. In memory only and pure (no I/O): whoever supervises the
// engine notes what happens, and readers ask `currentRecovery()`.
//
// The names and `data` shapes of the daemon events that tell the same story durably are defined here too; they are
// recorded with `harnessStore.recordDaemonEvent({ type, entity, text, data })` (src/api/state.ts).
import type { Clock } from "./clock";

/** The machine slept (recorded when the resume is detected: nothing runs while asleep). Data: DaemonSleptData. */
export const DAEMON_SLEPT = "daemon.slept";
/** The daemon is running again after a sleep. Data: DaemonResumedData. */
export const DAEMON_RESUMED = "daemon.resumed";
/** The daemon restarted its engine. Data: EngineRestartedData. */
export const ENGINE_RESTARTED = "engine.restarted";
/** The engine answers again after a restart. Data: EngineReadyData. */
export const ENGINE_READY = "engine.ready";

/** Why the engine is being restarted: it died because the machine slept, or it exited by itself. */
export type EngineRestartReason = "sleep" | "exit";

/** `from`..`to`: the wall-clock window (ms) the daemon was not running in, as the sleep ledger recorded it. */
export type DaemonSleptData = { from: number; to: number; sleptMs: number };
/** `at`: when the resume was detected (wall-clock ms). */
export type DaemonResumedData = { at: number; sleptMs: number };
/** `exitCode` / `signal`: how the engine process ended, when known. `sleptMs`: the sleep before it, for "sleep". */
export type EngineRestartedData = { reason: EngineRestartReason; exitCode?: number | null; signal?: string | null; sleptMs?: number | null };
/** `downMs`: how long the engine was down (from the restart to its first answer), when known. */
export type EngineReadyData = { reason: EngineRestartReason | null; downMs: number | null };

/** What is recovering. `recovering` lists what isn't back yet ("engine", "actors"); it is empty right after a resume,
 *  while it isn't known yet whether the engine survived. `since`: wall-clock ms. `sleptMs`: the last sleep, or null
 *  when no sleep started this (an engine exit). */
export type Recovery = { phase: "resuming"; since: number; sleptMs: number | null; recovering: string[]; text: string };

export interface RecoveryState {
	/** The daemon woke from a sleep of `sleptMs`, detected at `at` (wall-clock ms). */
	noteResumed(resume: { sleptMs: number; at: number }): void;
	/** The engine is being restarted. Its actors go down with it, so both are recovering from here. */
	noteEngineRestarting(restart: { reason: EngineRestartReason }): void;
	/** The engine answers again. The actors are still coming back. */
	noteEngineReady(): void;
	/** The actors are back: the recovery is over. Ignored while the engine is still restarting. */
	noteActorsReady(): void;
	/** What is recovering now, or null when nothing is. */
	currentRecovery(): Recovery | null;
	/** Forgets everything. */
	reset(): void;
}

export type RecoveryOptions = {
	/** Only `now()` is read. Default: `Date.now`. */
	clock?: Pick<Clock, "now">;
	/** How long a state nobody closes lasts, so it can never stick: a resume with no engine restart reads as
	 *  "resuming" for this long, and the actors count as back this long after the engine is ready when
	 *  `noteActorsReady` never comes. Default 30 000. */
	settleMs?: number;
};

/** "45 s", "12 min", "1 h 14 min". */
export function formatSlept(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s} s`;
	const min = Math.round(s / 60);
	if (min < 60) return `${min} min`;
	return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
}

/** A recovery state of its own (tests; the daemon uses the process-wide one through the functions below). */
export function createRecoveryState(opts: RecoveryOptions = {}): RecoveryState {
	const now = () => (opts.clock ? opts.clock.now() : Date.now());
	const settleMs = opts.settleMs ?? 30_000;
	let since: number | null = null;       // when this recovery began
	let resumedAt: number | null = null;   // the last resume in it
	let sleptMs: number | null = null;
	let afterSleep = false;                // a sleep is part of it (decides the text)
	let engineDown = false;
	let actorsDownSince: number | null = null; // set at the restart; the settle window counts from the engine's ready
	let engineReadyAt: number | null = null;

	const reset = () => { since = resumedAt = sleptMs = actorsDownSince = engineReadyAt = null; afterSleep = engineDown = false; };
	const state: RecoveryState = {
		noteResumed(resume) {
			state.currentRecovery(); // a recovery that has ended is forgotten first: this one starts its own
			since ??= resume.at;
			resumedAt = resume.at;
			sleptMs = resume.sleptMs;
			afterSleep = true;
		},
		noteEngineRestarting(restart) {
			state.currentRecovery();
			const at = now();
			since ??= at;
			if (restart.reason === "sleep") afterSleep = true;
			engineDown = true;
			actorsDownSince ??= at;
			engineReadyAt = null;
		},
		noteEngineReady() {
			if (!engineDown) return;
			engineDown = false;
			engineReadyAt = now();
		},
		noteActorsReady() {
			if (!engineDown && actorsDownSince !== null) reset(); // the restart is over, and the recovery with it
		},
		currentRecovery() {
			const at = now();
			if (actorsDownSince !== null && !engineDown && engineReadyAt !== null && at - engineReadyAt >= settleMs) reset();
			const recovering = [...(engineDown ? ["engine"] : []), ...(actorsDownSince !== null ? ["actors"] : [])];
			const justResumed = resumedAt !== null && at - resumedAt < settleMs;
			if (!recovering.length && !justResumed) { reset(); return null; }
			const what = afterSleep ? `resuming after sleep${sleptMs === null ? "" : ` (slept ${formatSlept(sleptMs)})`}` : "recovering after an engine exit";
			const doing = engineDown ? ": engine restarting" : actorsDownSince !== null ? ": actors restarting" : "";
			return { phase: "resuming", since: since ?? at, sleptMs, recovering, text: what + doing };
		},
		reset,
	};
	return state;
}

let shared: RecoveryState | null = null;
let replaced: RecoveryState | null = null;

/** The process-wide recovery state. */
export function recoveryState(): RecoveryState {
	return replaced ?? (shared ??= createRecoveryState());
}

/** Tests: make the process-wide state `state`; null restores the real one. */
export function setRecoveryStateForTests(state: RecoveryState | null): void {
	replaced = state;
}

// The process-wide state, as plain functions.
export function noteResumed(resume: { sleptMs: number; at: number }): void { recoveryState().noteResumed(resume); }
export function noteEngineRestarting(restart: { reason: EngineRestartReason }): void { recoveryState().noteEngineRestarting(restart); }
export function noteEngineReady(): void { recoveryState().noteEngineReady(); }
export function noteActorsReady(): void { recoveryState().noteActorsReady(); }
export function currentRecovery(): Recovery | null { return recoveryState().currentRecovery(); }
