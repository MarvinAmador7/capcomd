// The sleep ledger (src/utils/clock.ts): a late tick is a sleep, and stored wall-clock stamps subtract it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSleepLedger, fakeClock, setSleepLedgerForTests, sleepLedger, SLEEPS_MAX, type FakeClock, type SleepInterval, type SleepLedger } from "../../src/utils/clock";

const HOUR = 3_600_000;
const T0 = 1_700_000_000_000;

let clock: FakeClock;
let ledger: SleepLedger;
beforeEach(() => {
	clock = fakeClock(T0);
	ledger = createSleepLedger({ clock });
});
afterEach(() => {
	ledger.stop();
	setSleepLedgerForTests(null);
});

describe("fakeClock", () => {
	test("advance fires the intervals that come due, in order, at their due time", () => {
		const seen: string[] = [];
		clock.setInterval(() => seen.push(`a${clock.now() - T0}`), 300);
		const b = clock.setInterval(() => seen.push(`b${clock.now() - T0}`), 200);
		clock.advance(650);
		expect(seen).toEqual(["b200", "a300", "b400", "a600", "b600"]);
		expect(clock.now()).toBe(T0 + 650);
		expect(clock.monotonic()).toBe(650);
		clock.clearInterval(b);
		clock.advance(300);
		expect(seen.slice(5)).toEqual(["a900"]);
	});

	test("sleep jumps the wall clock and fires nothing; the monotonic clock only jumps when asked", () => {
		let ticks = 0;
		clock.setInterval(() => ticks++, 1000);
		clock.sleep(HOUR);
		expect(ticks).toBe(0);
		expect(clock.now()).toBe(T0 + HOUR);
		expect(clock.monotonic()).toBe(0);
		clock.sleep(HOUR, { monotonic: true });
		expect(clock.monotonic()).toBe(HOUR);
		clock.advance(1000);
		expect(ticks).toBe(1);
	});
});

describe("createSleepLedger", () => {
	test("ordinary ticks record nothing", () => {
		const seen: SleepInterval[] = [];
		ledger.onResume((s) => seen.push(s));
		clock.advance(10 * 60_000);
		expect(ledger.sleeps()).toEqual([]);
		expect(seen).toEqual([]);
		expect(ledger.lastResume()).toBeNull();
		expect(ledger.inGrace(60_000)).toBe(false);
		expect(ledger.sleptMsBetween(T0)).toBe(0);
		expect(ledger.awakeElapsedSince(T0)).toBe(10 * 60_000);
	});

	test("a tick gap of 1 h is recorded once, with its interval", () => {
		const seen: SleepInterval[] = [];
		ledger.onResume((s) => seen.push(s));
		clock.advance(4000); // ticks at 2 s and 4 s
		clock.sleep(HOUR);
		clock.advance(60_000); // the late tick, then ordinary ones
		const sleep = { from: T0 + 4000, to: T0 + HOUR + 6000, sleptMs: HOUR + 2000 };
		expect(ledger.sleeps()).toEqual([sleep]);
		expect(seen).toEqual([sleep]);
		expect(ledger.lastResume()).toEqual({ at: sleep.to, sleptMs: sleep.sleptMs });
	});

	test("the gap is seen the same when the monotonic clock jumps too (SIGSTOP)", () => {
		clock.advance(4000);
		clock.sleep(HOUR, { monotonic: true });
		clock.advance(2000);
		expect(ledger.sleeps()).toHaveLength(1);
	});

	test("a gap at the threshold is not a sleep", () => {
		const short = createSleepLedger({ clock, tickMs: 1000, gapMs: 5000 });
		clock.sleep(4000);
		clock.advance(1000); // 5 s after the previous tick: not more than gapMs
		expect(short.sleeps()).toEqual([]);
		clock.sleep(4001);
		clock.advance(1000);
		expect(short.sleeps()).toHaveLength(1);
		short.stop();
	});

	test("sleptMsBetween: partial overlap and several sleeps", () => {
		clock.advance(4000);
		clock.sleep(HOUR);       // sleep 1: T0+4 s .. T0+1 h+6 s
		clock.advance(60_000);
		clock.sleep(2 * HOUR);   // sleep 2: T0+1 h+64 s .. T0+3 h+66 s
		clock.advance(60_000);
		const [a, b] = ledger.sleeps();
		expect(a).toEqual({ from: T0 + 4000, to: T0 + HOUR + 6000, sleptMs: HOUR + 2000 });
		expect(b).toEqual({ from: T0 + HOUR + 64_000, to: T0 + 3 * HOUR + 66_000, sleptMs: 2 * HOUR + 2000 });
		expect(ledger.sleptMsBetween(T0)).toBe(a!.sleptMs + b!.sleptMs);
		expect(ledger.sleptMsBetween(0, a!.to)).toBe(a!.sleptMs);
		expect(ledger.sleptMsBetween(a!.from + 1000, a!.from + 11_000)).toBe(10_000); // a window inside a sleep
		expect(ledger.sleptMsBetween(a!.to - 5000, b!.from + 7000)).toBe(12_000);     // the end of one, the start of the next
		expect(ledger.sleptMsBetween(a!.to, b!.from)).toBe(0);                        // the awake time between them
		expect(ledger.sleptMsBetween(b!.to, a!.from)).toBe(0);                        // a window backwards
	});

	test("awakeElapsedSince over a 1 h jump is only the awake part", () => {
		clock.advance(5000);
		const stamp = clock.now();
		clock.sleep(HOUR);
		clock.advance(3000);
		expect(clock.now() - stamp).toBe(HOUR + 3000);
		// 3 s awake; the whole tick gap counts as slept, so it may read up to one tick (2 s) short, never long.
		expect(ledger.awakeElapsedSince(stamp)).toBe(2000);
		clock.advance(60_000);
		expect(ledger.awakeElapsedSince(stamp)).toBe(62_000);
		expect(ledger.awakeElapsedSince(clock.now() + 5000)).toBe(0); // a stamp in the future: never negative
	});

	test("inGrace: true right after the resume, false after graceMs of awake time", () => {
		clock.advance(4000);
		clock.sleep(HOUR);
		clock.advance(2000);
		expect(ledger.inGrace(30_000)).toBe(true);
		clock.advance(29_999);
		expect(ledger.inGrace(30_000)).toBe(true);
		clock.advance(1);
		expect(ledger.inGrace(30_000)).toBe(false);
		clock.sleep(HOUR); // a second sleep opens a new window
		clock.advance(2000);
		expect(ledger.inGrace(30_000)).toBe(true);
	});

	test("poke records the gap before the ledger's tick, and never twice", () => {
		const seen: SleepInterval[] = [];
		ledger.onResume((s) => seen.push(s));
		clock.advance(4000);
		clock.sleep(HOUR);
		const sleep = { from: T0 + 4000, to: T0 + HOUR + 4000, sleptMs: HOUR };
		expect(ledger.poke()).toEqual(sleep);
		expect(ledger.poke()).toBeNull();
		clock.advance(60_000); // the ledger's own late tick sees nothing new
		expect(ledger.poke()).toBeNull();
		expect(ledger.sleeps()).toEqual([sleep]);
		expect(seen).toEqual([sleep]);
	});

	test("a query before the ledger's tick already knows the sleep", () => {
		clock.advance(4000);
		const stamp = clock.now();
		clock.sleep(HOUR); // no tick yet
		expect(ledger.awakeElapsedSince(stamp)).toBe(0);
		expect(ledger.inGrace(30_000)).toBe(true);
		expect(ledger.sleeps()).toHaveLength(1);
	});

	test("a throwing listener breaks neither the later listeners nor the ledger", () => {
		const seen: number[] = [];
		ledger.onResume(() => { throw new Error("boom"); });
		const off = ledger.onResume((s) => seen.push(s.sleptMs));
		clock.sleep(HOUR);
		clock.advance(2000);
		expect(seen).toEqual([HOUR + 2000]);
		off();
		clock.sleep(HOUR);
		clock.advance(2000);
		expect(seen).toHaveLength(1);
		expect(ledger.sleeps()).toHaveLength(2);
	});

	test("it remembers the last SLEEPS_MAX sleeps", () => {
		for (let i = 0; i < SLEEPS_MAX + 5; i++) { clock.sleep(60_000); clock.advance(2000); }
		expect(ledger.sleeps()).toHaveLength(SLEEPS_MAX);
		expect(ledger.sleeps()[0]!.from).toBe(T0 + 5 * 62_000);
	});

	test("stop: nothing new is detected, what was recorded stays", () => {
		clock.sleep(HOUR);
		clock.advance(2000);
		ledger.stop();
		clock.sleep(HOUR);
		clock.advance(60_000);
		expect(ledger.poke()).toBeNull();
		expect(ledger.sleeps()).toHaveLength(1);
	});
});

describe("sleepLedger", () => {
	test("the process-wide ledger can be swapped and restored", () => {
		const real = sleepLedger();
		expect(sleepLedger()).toBe(real);
		expect(real.sleeps()).toEqual([]);
		setSleepLedgerForTests(ledger);
		expect(sleepLedger()).toBe(ledger);
		setSleepLedgerForTests(null);
		expect(sleepLedger()).toBe(real);
	});
});
