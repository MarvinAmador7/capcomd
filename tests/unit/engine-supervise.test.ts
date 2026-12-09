// serve's decisions about its engine (src/engine/supervise.ts), on a clock moved by hand: the restart cap counts awake
// time and never an exit that a sleep caused, and an engine that doesn't answer is judged on awake time only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createSleepLedger, fakeClock, type FakeClock, type SleepLedger } from "../../src/utils/clock";
import { awakeWithin, engineWatch, restartBudget, RESUME_GRACE_MS, serveTag } from "../../src/engine/supervise";

let clock: FakeClock, ledger: SleepLedger;
beforeEach(() => { clock = fakeClock(); ledger = createSleepLedger({ clock }); });
afterEach(() => { ledger.stop(); });

/** The machine sleeps `ms`, then runs `awakeMs` (the ledger's late tick comes in that time). */
const sleepThenAwake = (ms: number, awakeMs: number) => { clock.sleep(ms); clock.advance(awakeMs); };

test("6 engine exits, each right after a 35 s sleep, don't exhaust the cap", () => {
  const budget = restartBudget({ ledger, now: clock.now });
  for (let i = 0; i < 6; i++) {
    sleepThenAwake(35_000, 4000); // a dark wake: the engine fenced itself and serve's probe saw it gone
    expect(budget.engineExited()).toEqual({ restart: true, reason: "sleep", sleptMs: expect.any(Number) });
    clock.advance(4000); // the rest of the 8 s awake
  }
  expect(budget.counted()).toBe(0);
  // Nor do 60 of them (a lid closed for hours).
  for (let i = 0; i < 60; i++) { sleepThenAwake(700_000, 4000); expect(budget.engineExited().restart).toBe(true); }
  expect(budget.counted()).toBe(0);
});

test("6 exits with no sleep do: the sixth in 10 minutes is refused", () => {
  const budget = restartBudget({ ledger, now: clock.now });
  for (let i = 1; i <= 5; i++) {
    clock.advance(20_000);
    expect(budget.engineExited()).toEqual({ restart: true, reason: "exit", sleptMs: null });
    expect(budget.counted()).toBe(i);
  }
  clock.advance(20_000);
  expect(budget.engineExited()).toEqual({ restart: false, exits: 6 });
});

test("a sleep excuses one exit, not a crash loop that follows it", () => {
  const budget = restartBudget({ ledger, now: clock.now });
  sleepThenAwake(35_000, 4000);
  expect(budget.engineExited()).toMatchObject({ restart: true, reason: "sleep" });
  // The same resume again: these are the engine's own exits.
  for (let i = 0; i < 5; i++) { clock.advance(2000); expect(budget.engineExited()).toMatchObject({ restart: true, reason: "exit" }); }
  clock.advance(2000);
  expect(budget.engineExited()).toEqual({ restart: false, exits: 6 });
});

test("an exit long after a resume is counted (the grace is awake time)", () => {
  const budget = restartBudget({ ledger, now: clock.now });
  sleepThenAwake(35_000, RESUME_GRACE_MS + 2000);
  expect(budget.engineExited()).toMatchObject({ restart: true, reason: "exit" });
});

test("the 10-minute window is awake time: sleeping doesn't forgive the exits before it", () => {
  const budget = restartBudget({ ledger, now: clock.now });
  for (let i = 0; i < 5; i++) { clock.advance(10_000); budget.engineExited(); }
  expect(budget.counted()).toBe(5);
  // An hour asleep, then (past the grace) a sixth exit: 50 s + 62 s awake since the first, not an hour.
  sleepThenAwake(3_600_000, RESUME_GRACE_MS + 2000);
  expect(budget.engineExited()).toEqual({ restart: false, exits: 6 });
});

test("the window does pass: 10 awake minutes later the old exits are forgotten", () => {
  const budget = restartBudget({ ledger, now: clock.now });
  for (let i = 0; i < 5; i++) { clock.advance(10_000); budget.engineExited(); }
  clock.advance(601_000);
  expect(budget.engineExited()).toEqual({ restart: true, reason: "exit", sleptMs: null });
  expect(budget.counted()).toBe(1);
});

test("an hour's sleep isn't an hour of not answering: before the first answer", () => {
  const watch = engineWatch({ ledger, now: clock.now });
  clock.advance(30_000);
  expect(watch.missed()).toBe("wait");
  sleepThenAwake(3_600_000, 2000);
  expect(watch.missed()).toBe("wait"); // 30 s awake of its 90 (the ledger counts the tick the sleep was seen in as slept)
  clock.advance(50_000);
  expect(watch.missed()).toBe("wait"); // 80 s
  clock.advance(12_000);
  expect(watch.missed()).toBe("never-answered"); // 92 s awake
  watch.stop();
});

test("an hour's sleep isn't an hour of not answering: the misses before a sleep are forgotten", () => {
  const watch = engineWatch({ ledger, now: clock.now });
  expect(watch.answered()).toBe(true);
  expect(watch.answered()).toBe(false);
  for (let i = 0; i < 9; i++) { clock.advance(2000); expect(watch.missed()).toBe("wait"); }
  // The sleep is first seen by the watch's own probe (the ledger's tick hasn't come yet): 9 misses + 1 isn't 10.
  clock.sleep(3_600_000);
  expect(watch.missed()).toBe("wait");
  // Awake and still silent: 10 in a row end it.
  for (let i = 0; i < 8; i++) { clock.advance(2000); expect(watch.missed()).toBe("wait"); }
  clock.advance(2000);
  expect(watch.missed()).toBe("stopped-answering");
  watch.stop();
});

test("no sleep: 10 misses in a row are a hung engine, and an answer in between starts the count again", () => {
  const watch = engineWatch({ ledger, now: clock.now });
  watch.answered();
  for (let i = 0; i < 9; i++) { clock.advance(2000); expect(watch.missed()).toBe("wait"); }
  watch.answered();
  for (let i = 0; i < 9; i++) { clock.advance(2000); expect(watch.missed()).toBe("wait"); }
  clock.advance(2000);
  expect(watch.missed()).toBe("stopped-answering");
  watch.stop();
});

test("a restarted engine's time to answer is awake time", () => {
  const at = clock.now();
  clock.advance(40_000);
  sleepThenAwake(3_600_000, 2000);
  expect(awakeWithin(ledger, at, 90_000)).toBe(true); // 40 s awake
  clock.advance(52_000);
  expect(awakeWithin(ledger, at, 90_000)).toBe(false);
});

test("serve's log lines start with the time", () => {
  expect(serveTag(Date.UTC(2026, 11, 8, 23, 45, 25, 572))).toBe("2026-12-08T23:45:25.572Z capcomd serve:");
});
