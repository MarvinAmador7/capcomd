// The daemon's "what is recovering" state (src/utils/recovery.ts).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fakeClock, type FakeClock } from "../../src/utils/clock";
import {
	createRecoveryState, currentRecovery, DAEMON_RESUMED, DAEMON_SLEPT, ENGINE_READY, ENGINE_RESTARTED, formatSlept, noteActorsReady,
	noteEngineReady, noteEngineRestarting, noteResumed, recoveryState, setRecoveryStateForTests, type RecoveryState,
} from "../../src/utils/recovery";

const MIN = 60_000;
const T0 = 1_700_000_000_000;

let clock: FakeClock;
let state: RecoveryState;
beforeEach(() => {
	clock = fakeClock(T0);
	state = createRecoveryState({ clock });
});
afterEach(() => setRecoveryStateForTests(null));

test("the event names", () => {
	expect([DAEMON_SLEPT, DAEMON_RESUMED, ENGINE_RESTARTED, ENGINE_READY]).toEqual(["daemon.slept", "daemon.resumed", "engine.restarted", "engine.ready"]);
});

test("formatSlept", () => {
	expect(formatSlept(0)).toBe("0 s");
	expect(formatSlept(45_000)).toBe("45 s");
	expect(formatSlept(59_400)).toBe("59 s");
	expect(formatSlept(59_600)).toBe("1 min");
	expect(formatSlept(12 * MIN)).toBe("12 min");
	expect(formatSlept(74 * MIN)).toBe("1 h 14 min");
	expect(formatSlept(120 * MIN)).toBe("2 h");
	expect(formatSlept(-5)).toBe("0 s");
});

describe("recovery state", () => {
	test("nothing is recovering at first", () => {
		expect(state.currentRecovery()).toBeNull();
		state.noteEngineReady();
		state.noteActorsReady();
		expect(state.currentRecovery()).toBeNull();
	});

	test("a sleep that kills the engine: resumed, engine restarting, actors restarting, done", () => {
		state.noteResumed({ sleptMs: 12 * MIN, at: T0 });
		expect(state.currentRecovery()).toEqual({ phase: "resuming", since: T0, sleptMs: 12 * MIN, recovering: [], text: "resuming after sleep (slept 12 min)" });
		clock.advance(2000);
		state.noteEngineRestarting({ reason: "sleep" });
		expect(state.currentRecovery()).toEqual({ phase: "resuming", since: T0, sleptMs: 12 * MIN, recovering: ["engine", "actors"], text: "resuming after sleep (slept 12 min): engine restarting" });
		clock.advance(5 * MIN); // a slow restart stays "recovering" for as long as it takes
		state.noteActorsReady(); // not while the engine is down
		expect(state.currentRecovery()?.recovering).toEqual(["engine", "actors"]);
		state.noteEngineReady();
		expect(state.currentRecovery()).toEqual({ phase: "resuming", since: T0, sleptMs: 12 * MIN, recovering: ["actors"], text: "resuming after sleep (slept 12 min): actors restarting" });
		clock.advance(5000);
		state.noteActorsReady();
		expect(state.currentRecovery()).toBeNull();
	});

	test("a short sleep the engine survives settles by itself", () => {
		state.noteResumed({ sleptMs: 45_000, at: T0 });
		clock.advance(29_999);
		expect(state.currentRecovery()?.text).toBe("resuming after sleep (slept 45 s)");
		clock.advance(1);
		expect(state.currentRecovery()).toBeNull();
	});

	test("an engine exit without a sleep", () => {
		clock.advance(1000);
		state.noteEngineRestarting({ reason: "exit" });
		expect(state.currentRecovery()).toEqual({ phase: "resuming", since: T0 + 1000, sleptMs: null, recovering: ["engine", "actors"], text: "recovering after an engine exit: engine restarting" });
		state.noteEngineReady();
		expect(state.currentRecovery()?.text).toBe("recovering after an engine exit: actors restarting");
		state.noteActorsReady();
		expect(state.currentRecovery()).toBeNull();
	});

	test("the actors count as back settleMs after the engine when nobody says so", () => {
		const quick = createRecoveryState({ clock, settleMs: 1000 });
		quick.noteEngineRestarting({ reason: "sleep" });
		expect(quick.currentRecovery()?.text).toBe("resuming after sleep: engine restarting");
		clock.advance(10_000);
		expect(quick.currentRecovery()?.recovering).toEqual(["engine", "actors"]);
		quick.noteEngineReady();
		clock.advance(999);
		expect(quick.currentRecovery()?.recovering).toEqual(["actors"]);
		clock.advance(1);
		expect(quick.currentRecovery()).toBeNull();
	});

	test("a second sleep during a recovery keeps its start and shows the last sleep", () => {
		state.noteResumed({ sleptMs: 12 * MIN, at: T0 });
		state.noteEngineRestarting({ reason: "sleep" });
		clock.advance(MIN);
		state.noteResumed({ sleptMs: 74 * MIN, at: clock.now() });
		expect(state.currentRecovery()).toEqual({ phase: "resuming", since: T0, sleptMs: 74 * MIN, recovering: ["engine", "actors"], text: "resuming after sleep (slept 1 h 14 min): engine restarting" });
	});

	test("a recovery that ended is forgotten: the next one starts clean", () => {
		state.noteResumed({ sleptMs: 12 * MIN, at: T0 });
		clock.advance(10 * MIN); // settled, and nobody asked in between
		state.noteEngineRestarting({ reason: "exit" });
		expect(state.currentRecovery()).toEqual({ phase: "resuming", since: T0 + 10 * MIN, sleptMs: null, recovering: ["engine", "actors"], text: "recovering after an engine exit: engine restarting" });
		state.reset();
		expect(state.currentRecovery()).toBeNull();
	});

	test("the process-wide state, through the plain functions", () => {
		setRecoveryStateForTests(state);
		expect(recoveryState()).toBe(state);
		noteResumed({ sleptMs: 12 * MIN, at: T0 });
		noteEngineRestarting({ reason: "sleep" });
		expect(currentRecovery()?.text).toBe("resuming after sleep (slept 12 min): engine restarting");
		noteEngineReady();
		noteActorsReady();
		expect(currentRecovery()).toBeNull();
		setRecoveryStateForTests(null);
		expect(recoveryState()).not.toBe(state);
		expect(currentRecovery()).toBeNull();
	});
});
