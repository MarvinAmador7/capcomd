// What `capcomd serve` decides about its engine, kept apart from the processes it signals so a test can drive the time
// by hand (`fakeClock`, `createSleepLedger({ clock })`): whether an engine that exited is started again, and when an
// engine that doesn't answer is given up on. Every duration here is AWAKE time: the sleep ledger (src/utils/clock.ts)
// takes the time the machine slept out of it.
import type { SleepLedger } from "../utils/clock";
import type { EngineRestartReason } from "../utils/recovery";

/** How long after a detected resume an engine exit is still the sleep's doing, in awake ms. rivet-engine fences itself
 *  within milliseconds of the wake, or exits after its own 5 s stop timeout ("revoked singleton scope did not join
 *  within the stop timeout", measured 2026-12-08), and serve's probe (every 2 s, 2 s to time out) sees it at most 4 s
 *  later: 9 s in all. 60 s is over six times that, for a laptop that wakes loaded, and still far inside the 10-minute
 *  window a crash loop is counted in. */
export const RESUME_GRACE_MS = 60_000;
/** A crash loop: more than this many engine exits (none of them a sleep's) within RESTART_WINDOW_MS awake. */
export const RESTART_MAX = 5;
export const RESTART_WINDOW_MS = 600_000;
/** A restarted engine answers within this much awake time, or serve gives up (before: 45 probes 2 s apart). */
export const RESTART_WAIT_MS = 90_000;

/** What to do with an engine that exited: start it again (`sleep`: the machine slept and that is why; `exit`: by
 *  itself, counted), or give up because it is the `exits`-th counted exit in the window. */
export type ExitDecision =
	| { restart: true; reason: EngineRestartReason; sleptMs: number | null }
	| { restart: false; exits: number };

export type RestartBudgetOptions = { ledger: SleepLedger; now?: () => number; max?: number; windowMs?: number; graceMs?: number };

/**
 * The restart cap. An engine exit within `graceMs` awake of a resume is the sleep's (the engine's 30 s lease ran out
 * while the machine slept): it is restarted and not counted, ONCE per resume, since one sleep ends one engine; a
 * second exit after the same resume is a crash like any other. Every other exit is counted, and the `max + 1`-th within
 * `windowMs` of awake time is refused. So a lid closed all night (a dark wake every few minutes, each ending the
 * engine) never reaches the cap, and an engine that keeps exiting on its own still does.
 */
export function restartBudget(opts: RestartBudgetOptions) {
	const { ledger } = opts, now = opts.now ?? Date.now;
	const max = opts.max ?? RESTART_MAX, windowMs = opts.windowMs ?? RESTART_WINDOW_MS, graceMs = opts.graceMs ?? RESUME_GRACE_MS;
	const counted: number[] = []; // wall-clock stamps of the counted restarts
	let excused: number | null = null; // the resume (its `at`) whose one free restart is spent
	return {
		/** The engine exited: what now? */
		engineExited(): ExitDecision {
			const resume = ledger.lastResume();
			if (resume && resume.at !== excused && ledger.inGrace(graceMs)) {
				excused = resume.at;
				return { restart: true, reason: "sleep", sleptMs: resume.sleptMs };
			}
			while (counted.length && ledger.awakeElapsedSince(counted[0]!) > windowMs) counted.shift();
			if (counted.length >= max) return { restart: false, exits: counted.length + 1 };
			counted.push(now());
			return { restart: true, reason: "exit", sleptMs: null };
		},
		/** The counted restarts still in the window. */
		counted: () => counted.length,
	};
}

export type EngineWatchOptions = { ledger: SleepLedger; now?: () => number; firstAnswerMs?: number; maxMisses?: number };

/**
 * The verdict on an engine that doesn't answer serve's probe. Before its first answer it has `firstAnswerMs` of awake
 * time (90 s); after it, `maxMisses` probes in a row (10). A resume clears the misses: the ones before the sleep say
 * nothing about the engine now, and a probe that was in flight across the sleep failed because of the sleep.
 */
export function engineWatch(opts: EngineWatchOptions) {
	const { ledger } = opts, now = opts.now ?? Date.now;
	const firstAnswerMs = opts.firstAnswerMs ?? 90_000, maxMisses = opts.maxMisses ?? 10;
	const startedAt = now();
	let up = false, misses = 0;
	const off = ledger.onResume(() => { misses = 0; });
	return {
		/** It answered once. */
		up: () => up,
		/** The probe was answered. True the first time. */
		answered(): boolean { const first = !up; up = true; misses = 0; return first; },
		/** The probe wasn't answered. */
		missed(): "wait" | "never-answered" | "stopped-answering" {
			ledger.poke(); // the caller's own late tick may be the first to see the sleep
			if (!up) return ledger.awakeElapsedSince(startedAt) > firstAnswerMs ? "never-answered" : "wait";
			return ++misses >= maxMisses ? "stopped-answering" : "wait";
		},
		/** A new engine answers (after a restart): its predecessor's misses are forgotten. */
		clear() { misses = 0; },
		stop: off,
	};
}

/** True while less than `ms` of awake time has passed since the wall-clock stamp `since`. */
export const awakeWithin = (ledger: SleepLedger, since: number, ms: number) => ledger.awakeElapsedSince(since) < ms;

/** serve's own log lines carry the time (UTC, as the engine's do), so an "engine … exited" line can be set beside the
 *  engine's log and `pmset -g log`. */
export const serveTag = (at = Date.now()) => `${new Date(at).toISOString()} capcomd serve:`;
