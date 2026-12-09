// ADR-019 §2: the stuck watch. A first window notifies, a second stops; doing something different clears it.
import { expect, test } from "bun:test";
import { StuckWatch } from "../../src/agents/stuck";
import { createSleepLedger, fakeClock } from "../../src/utils/clock";

const call = (c: string) => ({ type: "assistant", raw: {}, calls: [c] });
const result = (c: string, error?: string) => ({ type: "user", raw: {}, results: [{ call: c, ...(error !== undefined ? { error } : {}) }] });

test("idle: a notice after the window, a stop after twice the window, cleared by any event", () => {
  const w = new StuckWatch({ idleAfterMs: 1000, repeats: 3, stopIdle: true, stopRepeats: true }, 0);
  expect(w.check(999)).toBeNull();
  expect(w.check(1500)).toMatchObject({ kind: "idle", stop: false });
  expect(w.check(2001)).toMatchObject({ kind: "idle", stop: true });
  w.observe({ type: "assistant", raw: {}, text: "back" }, 1600);
  expect(w.check(1700)).toBeNull();
});

test("spinning: the same call K times in a row is a notice, 2K a stop; a different call resets it", () => {
  const w = new StuckWatch({ idleAfterMs: 60_000, repeats: 3, stopIdle: true, stopRepeats: true }, 0);
  for (let i = 0; i < 2; i++) { w.observe(call('Read {"f":"a"}'), i); w.observe(result('Read {"f":"a"}'), i); }
  expect(w.check(10)).toBeNull();
  w.observe(call('Read {"f":"a"}'), 3);
  expect(w.check(10)).toMatchObject({ kind: "spinning", detail: "the same Read call 3 times in a row", stop: false });
  // Text between the calls doesn't break the run of repeats.
  w.observe({ type: "assistant", raw: {}, text: "hmm" }, 4);
  for (let i = 0; i < 3; i++) w.observe(call('Read {"f":"a"}'), 5);
  expect(w.check(10)).toMatchObject({ kind: "spinning", stop: true });
  w.observe(call('Read {"f":"b"}'), 6);
  expect(w.check(10)).toBeNull();
});

test("failing: the same error (numbers aside) K times is a notice, 2K a stop; that call succeeding clears it", () => {
  const w = new StuckWatch({ idleAfterMs: 60_000, repeats: 3, stopIdle: true, stopRepeats: true }, 0);
  const t = 'Bash {"command":"bun test"}';
  for (let i = 1; i <= 3; i++) { w.observe(call(t), i); w.observe(call(`Edit {"n":${i}}`), i); w.observe(result(t, `x.test.ts:${i} expected 3, got ${i * 7} (${i}ms)`), i); }
  expect(w.check(10)).toMatchObject({ kind: "failing", stop: false });
  expect(w.check(10)!.detail).toStartWith("the same Bash error 3 times: x.test.ts:# expected #");
  // A different error from the same call is counted on its own.
  w.observe(result(t, "SyntaxError: unexpected token"), 4);
  for (let i = 4; i <= 6; i++) w.observe(result(t, `x.test.ts:${i} expected 3, got ${i} (1ms)`), i);
  expect(w.check(10)).toMatchObject({ kind: "failing", stop: true });
  w.observe(result(t), 7);
  expect(w.check(10)).toBeNull();
});

test("by default (no window set) a stuck agent is only noticed, never stopped", () => {
  const w = new StuckWatch({ idleAfterMs: 1000, repeats: 3, stopIdle: false, stopRepeats: false }, 0);
  expect(w.check(10_000)).toMatchObject({ kind: "idle", stop: false });
  w.observe(call('Read {"f":"a"}'), 10_000);
  for (let i = 0; i < 20; i++) w.observe(call('Read {"f":"a"}'), 10_000);
  expect(w.check(10_001)).toMatchObject({ kind: "spinning", stop: false });
});

test("no change in the workspace (opt-in): working but changing nothing is spinning, a change is progress", () => {
  const w = new StuckWatch({ idleAfterMs: 60_000, repeats: 8, stopIdle: false, stopRepeats: false, noChangeAfterMs: 1000 }, 0);
  const work = (i: number) => w.observe(call(`Read {"f":"${i}"}`), i * 100);
  w.observeTree("t1", 0);
  for (let i = 1; i <= 9; i++) work(i);
  expect(w.check(900)).toBeNull();
  for (let i = 10; i <= 15; i++) work(i);
  expect(w.check(1500)).toMatchObject({ kind: "spinning", stop: false });
  expect(w.check(1500)!.detail).toBe("no change in the workspace for 2s while it works");
  w.observeTree("t1", 1600); // the same tree: still nothing
  for (let i = 16; i <= 21; i++) work(i);
  expect(w.check(2100)).toMatchObject({ kind: "spinning", stop: true });
  w.observeTree("t2", 2200); // it changed something
  work(22);
  expect(w.check(2200)).toBeNull();
  // off without the window, and before the first tree report
  expect(new StuckWatch({ idleAfterMs: 60_000, repeats: 8, stopIdle: false, stopRepeats: false }, 0).check(30_000)).toBeNull();
});

// The machine sleeping: idle (and no change) count awake time. `advance` is awake time, `sleep` the wall clock jumping.
const MIN = 60_000;
const machine = (o: { noChangeAfterMs?: number } = {}) => {
  const clock = fakeClock();
  const sleeps = createSleepLedger({ clock });
  const w = new StuckWatch({ idleAfterMs: 30 * MIN, repeats: 8, stopIdle: true, stopRepeats: true, ...o, sleeps }, clock.now());
  return { clock, sleeps, w };
};

test("idle: an hour asleep isn't the agent's silence; its awake silence goes on from where it was", () => {
  const { clock, sleeps, w } = machine();
  clock.advance(20 * MIN); // 20 min quiet, awake
  clock.sleep(3_600_000);
  expect(w.check(clock.now())).toBeNull();
  clock.advance(10 * MIN);
  expect(w.check(clock.now())).toBeNull(); // 30 min of awake silence: at the window, not past it
  clock.advance(1 * MIN);
  expect(w.check(clock.now())).toEqual({ kind: "idle", detail: "no output from the agent for 1860s", stop: false });
  // What it says after the resume (for one in a remote sandbox, what it did meanwhile) clears it, as ever.
  w.observe({ type: "assistant", raw: {}, text: "back" }, clock.now());
  expect(w.check(clock.now())).toBeNull();
  sleeps.stop();
});

test("idle, control: an hour awake in silence is still idle, and stopped past twice the window", () => {
  const { clock, sleeps, w } = machine();
  clock.advance(3_600_000);
  expect(w.check(clock.now())).toEqual({ kind: "idle", detail: "no output from the agent for 3600s", stop: false });
  clock.advance(1000);
  expect(w.check(clock.now())).toMatchObject({ kind: "idle", stop: true });
  sleeps.stop();
});

test("idle: just after a resume it isn't said for 5 min, even past the window; then it is", () => {
  const { clock, sleeps, w } = machine();
  clock.advance(29 * MIN);
  clock.sleep(3_600_000);
  expect(w.check(clock.now())).toBeNull(); // (the look that notices the sleep: the 5 min count from it)
  clock.advance(2 * MIN); // 31 min of awake silence, 2 min after the resume
  expect(w.check(clock.now())).toBeNull();
  clock.advance(3 * MIN);
  expect(w.check(clock.now())).toMatchObject({ kind: "idle", detail: "no output from the agent for 2040s", stop: false });
  sleeps.stop();
});

test("no change in the workspace: an hour asleep doesn't count; an hour awake does; repeats don't count time at all", () => {
  for (const how of ["sleep", "advance"] as const) {
    const { clock, sleeps, w } = machine({ noChangeAfterMs: 30 * MIN });
    w.observeTree("t1", clock.now());
    clock.advance(20 * MIN);
    clock[how](3_600_000);
    w.observe(call("Bash a"), clock.now()); // it works (not idle), the tree is the same
    expect(w.check(clock.now())).toEqual(how === "sleep" ? null : { kind: "spinning", detail: "no change in the workspace for 4800s while it works", stop: true });
    sleeps.stop();
  }
  // Spinning counts repeats: said in the grace after a resume like at any other time.
  const { clock, sleeps, w } = machine();
  clock.sleep(3_600_000);
  for (let i = 0; i < 8; i++) w.observe(call("Read x"), clock.now());
  expect(w.check(clock.now())).toMatchObject({ kind: "spinning", stop: false });
  sleeps.stop();
});
