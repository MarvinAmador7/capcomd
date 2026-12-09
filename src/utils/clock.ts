// Sleep awareness: a clock that can be injected, and a ledger of the times this process was not running.
//
// Why a ledger and not a "monotonic" clock: when the machine sleeps (or the process is SIGSTOPped, which is how the
// tests emulate a sleep) the wall clock jumps ahead and every `Date.now() - stamp` comparison suddenly sees an hour of
// "elapsed" time in which nothing could have happened. Which clock `performance.now()` follows across a real macOS
// sleep is unproven, and under SIGSTOP it keeps running like the wall clock, so it can't be the signal. The one signal
// that holds in both cases is a TICK GAP: a periodic timer that sees its own tick arrive much later than its period.
// The ledger records each such gap as a sleep, and code that holds a stored wall-clock stamp subtracts the sleeps:
//
//   const awake = sleepLedger().awakeElapsedSince(startedAt);   // instead of Date.now() - startedAt
//   if (sleepLedger().inGrace(60_000)) return;                  // just woke: declare nothing lost yet
//
// What the ledger cannot know:
// - A sleep that ended before the ledger started (a daemon restart, or the first `sleepLedger()` call coming late):
//   code that must survive a restart keeps its own persisted stamp, as src/plugins/watchdog.ts does.
// - Why the process wasn't running: a sleep, a SIGSTOP and an event loop blocked for longer than `gapMs` all look the
//   same, and for a caller they are the same (no awake time passed for this process).
// - More than the last SLEEPS_MAX sleeps: older ones are forgotten and count as awake time again.
// The whole gap between two ticks is counted as slept, so each sleep over-counts by at most one tick (`tickMs`).

/** What `Clock.setInterval` answers; only good for `Clock.clearInterval`. */
export type ClockTimer = unknown;

/** The time source the sleep-aware code reads, so a test can drive time by hand (`fakeClock`). */
export interface Clock {
	/** Wall-clock milliseconds since the epoch (`Date.now()`): jumps ahead across a sleep. */
	now(): number;
	/** Milliseconds from an arbitrary origin that never go backwards (`performance.now()`). Whether it includes the
	 *  time asleep is UNPROVEN on macOS and it does under SIGSTOP: never use it alone to tell a sleep. */
	monotonic(): number;
	/** Calls `fn` every `ms`. */
	setInterval(fn: () => void, ms: number): ClockTimer;
	clearInterval(timer: ClockTimer): void;
}

/** The real clock. */
export const systemClock: Clock = {
	now: () => Date.now(),
	monotonic: () => performance.now(),
	setInterval: (fn, ms) => setInterval(fn, ms),
	clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
};

/** A clock a test moves by hand. */
export interface FakeClock extends Clock {
	/** Awake time passes: the wall and monotonic clocks move `ms` ahead and every interval that comes due fires, in
	 *  order, each seeing the time it was due at. */
	advance(ms: number): void;
	/** The machine sleeps for `ms`: the wall clock jumps and NO interval fires during the jump. Each interval's next
	 *  tick comes after the awake time it still had left (so `advance(tickMs)` after a `sleep` always delivers the late
	 *  tick). `monotonic: true` makes the monotonic clock jump too, as under SIGSTOP; by default it stands still. */
	sleep(ms: number, opts?: { monotonic?: boolean }): void;
}

/** A fake clock for tests, starting at wall time `startWallMs`. */
export function fakeClock(startWallMs = 1_700_000_000_000): FakeClock {
	let wall = startWallMs, mono = 0, awake = 0, nextId = 1;
	const timers = new Map<number, { fn: () => void; every: number; due: number }>();
	const pass = (ms: number) => { wall += ms; mono += ms; awake += ms; };
	return {
		now: () => wall,
		monotonic: () => mono,
		setInterval(fn, ms) {
			const every = Math.max(1, ms);
			timers.set(nextId, { fn, every, due: awake + every });
			return nextId++;
		},
		clearInterval(timer) { timers.delete(timer as number); },
		advance(ms) {
			const target = awake + Math.max(0, ms);
			for (;;) {
				let next: { fn: () => void; every: number; due: number } | undefined;
				for (const t of timers.values()) if (t.due <= target && (!next || t.due < next.due)) next = t;
				if (!next) break;
				pass(next.due - awake);
				next.due += next.every;
				next.fn();
			}
			pass(target - awake);
		},
		sleep(ms, opts) {
			wall += Math.max(0, ms);
			if (opts?.monotonic) mono += Math.max(0, ms);
		},
	};
}

/** One detected sleep, in wall-clock milliseconds: `from` is the last tick seen before it, `to` the moment it was
 *  detected, `sleptMs` is `to - from`. */
export type SleepInterval = { from: number; to: number; sleptMs: number };

/** How many sleeps a ledger remembers. */
export const SLEEPS_MAX = 200;

export interface SleepLedger {
	/** Total detected sleep, in ms, overlapping the wall-clock window `fromWallMs..toWallMs` (to: now). */
	sleptMsBetween(fromWallMs: number, toWallMs?: number): number;
	/** Awake milliseconds since the wall-clock stamp `wallMs`: `now - wallMs - sleptMsBetween(wallMs)`, never negative. */
	awakeElapsedSince(wallMs: number): number;
	/** The last detected resume (`at`: when it was detected, wall clock), or null when none was seen. */
	lastResume(): { at: number; sleptMs: number } | null;
	/** True for `graceMs` of awake time after the last resume: don't declare anything lost in that window. */
	inGrace(graceMs: number): boolean;
	/** Calls `listener` with each sleep as it is detected; the answer unsubscribes. A listener's throw is swallowed. */
	onResume(listener: (sleep: SleepInterval) => void): () => void;
	/** Checks for a gap now, without waiting for the ledger's next tick, and answers the sleep it recorded (null when
	 *  there was none). For a caller whose own timer fired late. The same gap is never recorded twice. The queries
	 *  above do this check themselves, so they are right even when asked before the ledger's tick. */
	poke(): SleepInterval | null;
	/** The remembered sleeps, oldest first (at most SLEEPS_MAX). */
	sleeps(): readonly SleepInterval[];
	/** Stops the timer. The recorded sleeps stay readable; nothing new is detected. */
	stop(): void;
}

export type SleepLedgerOptions = {
	/** Default: `systemClock`. */
	clock?: Clock;
	/** The ledger's tick period. Default 2000. */
	tickMs?: number;
	/** A tick (or a `poke`) arriving more than this after the previous one is a sleep. Default 10 000. */
	gapMs?: number;
};

/** A ledger that starts ticking now. Its timer never keeps the process alive. */
export function createSleepLedger(opts: SleepLedgerOptions = {}): SleepLedger {
	const clock = opts.clock ?? systemClock, tickMs = opts.tickMs ?? 2000, gapMs = opts.gapMs ?? 10_000;
	const sleeps: SleepInterval[] = [];
	const listeners = new Set<(sleep: SleepInterval) => void>();
	let lastTick = clock.now(), stopped = false;

	const check = (): SleepInterval | null => {
		if (stopped) return null;
		const now = clock.now(), from = lastTick;
		lastTick = now; // before the listeners run: one of them asking the ledger must not see the same gap again
		if (now - from <= gapMs) return null;
		const sleep: SleepInterval = { from, to: now, sleptMs: now - from };
		sleeps.push(sleep);
		if (sleeps.length > SLEEPS_MAX) sleeps.splice(0, sleeps.length - SLEEPS_MAX);
		for (const f of [...listeners]) try { f(sleep); } catch { /* a listener's failure isn't the ledger's */ }
		return sleep;
	};
	const timer = clock.setInterval(check, tickMs);
	(timer as { unref?: () => void } | null)?.unref?.();

	const slept = (from: number, to: number): number => {
		let total = 0;
		for (const s of sleeps) total += Math.max(0, Math.min(s.to, to) - Math.max(s.from, from));
		return total;
	};
	const ledger: SleepLedger = {
		sleptMsBetween(fromWallMs, toWallMs) { check(); return slept(fromWallMs, toWallMs ?? clock.now()); },
		awakeElapsedSince(wallMs) { check(); const now = clock.now(); return Math.max(0, now - wallMs - slept(wallMs, now)); },
		lastResume() {
			check();
			const last = sleeps[sleeps.length - 1];
			return last ? { at: last.to, sleptMs: last.sleptMs } : null;
		},
		inGrace(graceMs) {
			const last = ledger.lastResume();
			return !!last && ledger.awakeElapsedSince(last.at) < graceMs;
		},
		onResume(listener) {
			const f = (sleep: SleepInterval) => listener(sleep); // its own identity: the same function may subscribe twice
			listeners.add(f);
			return () => { listeners.delete(f); };
		},
		poke: check,
		sleeps: () => sleeps,
		stop() { stopped = true; clock.clearInterval(timer); },
	};
	return ledger;
}

let shared: SleepLedger | null = null;
let replaced: SleepLedger | null = null;

/** The process-wide ledger, on the system clock. It starts on the first call and knows nothing of a sleep before
 *  that: a long-lived process calls it once at startup. */
export function sleepLedger(): SleepLedger {
	return replaced ?? (shared ??= createSleepLedger());
}

/** Tests: make `sleepLedger()` answer `ledger`; null restores the real one. */
export function setSleepLedgerForTests(ledger: SleepLedger | null): void {
	replaced = ledger;
}
