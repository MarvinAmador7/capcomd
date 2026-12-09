// The machine reaper across a sleep (src/actors/worker.ts `reapIfExpired`, `reap`): an agent machine's idle lifetime
// counts awake time. The host sleeping for an hour jumps the wall clock past the lease; the alarm that fires on wake
// must not destroy the machine, and the runner gets a grace after the resume to renew. A parked machine's retention is
// an absolute time and stays one. The wall time recorded for an agent's attempt (`wallSecondsSince`, computed in
// pushBranch from its own start stamp) leaves the sleep out too. Time is a fake clock: `Date.now()` reads it, and so does the sleep ledger.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as workerModule from "../../src/actors/worker";
import { workerActor } from "../../src/actors/worker";
import { initDependencies, resetDependencies } from "../../src/dependencies";
import { FakeProvider } from "../../src/providers/fake";
import { createSleepLedger, fakeClock, setSleepLedgerForTests, type FakeClock, type SleepLedger } from "../../src/utils/clock";
import { setupLifecycleTables } from "../../src/utils/lifecycle";

const MIN = 60_000, HOUR = 3_600_000;
const WORKER = "agt-sleeper";

type Reaped = { reaped: boolean };
const actions = (workerActor as unknown as { config: { actions: Record<string, (c: unknown, p: unknown) => Promise<Reaped>> } }).config.actions;

let clock: FakeClock;
let ledger: SleepLedger;
let nowSpy: ReturnType<typeof spyOn>;
let destroyed: string[];
let alarms: Array<{ at: number; action: string }>;
let sql: Database;
let c: { db: unknown; key: string[]; schedule: { at: (at: number, action: string, args: unknown) => Promise<void> }; client: () => never };

beforeEach(async () => {
	clock = fakeClock(Date.now());
	ledger = createSleepLedger({ clock });
	setSleepLedgerForTests(ledger);
	nowSpy = spyOn(Date, "now").mockImplementation(() => clock.now());
	destroyed = [];
	alarms = [];
	const provider = new FakeProvider();
	provider.destroy = async (id) => { destroyed.push(String(id)); };
	initDependencies({ provider });
	sql = new Database(":memory:");
	const db = {
		execute: async (q: string, ...args: unknown[]) => {
			const s = sql.query(q);
			if (/^\s*select/i.test(q)) return s.all(...(args as never[]));
			s.run(...(args as never[]));
			return [];
		},
		transaction: async (f: (tx: unknown) => Promise<unknown>) => f(db),
	};
	c = { db, key: ["run-sleep", WORKER], schedule: { at: async (at, action) => { alarms.push({ at, action }); } }, client: () => { throw new Error("no engine in this test"); } };
	await setupLifecycleTables(db as never);
});
afterEach(() => {
	nowSpy.mockRestore();
	ledger.stop();
	setSleepLedgerForTests(null);
	resetDependencies();
	sql.close();
});

/** A worker with a machine, made now with a 1 h idle lifetime. */
function worker(state: "idle" | "parked" = "idle", extra: Record<string, unknown> = {}) {
	const context = { workerId: WORKER, vmId: "vm-1", createdAt: clock.now(), ttlMs: HOUR, ...extra };
	sql.query("INSERT INTO lifecycle (entity_id, machine, version, state, context, seq) VALUES (?, 'worker', 1, ?, ?, 1)").run(WORKER, state, JSON.stringify(context));
}
const state = () => (sql.query("SELECT state FROM lifecycle WHERE entity_id = ?").get(WORKER) as { state: string }).state;
const reapIfExpired = () => actions.reapIfExpired!(c, { workerId: WORKER });

test("control: an hour of AWAKE time past its creation, the alarm destroys the machine", async () => {
	worker();
	clock.advance(HOUR + MIN);
	expect(await reapIfExpired()).toMatchObject({ reaped: true });
	expect(destroyed).toEqual(["vm-1"]);
	expect(state()).toBe("destroyed");
});

test("control: before its lifetime is out the alarm looks again at the deadline", async () => {
	worker();
	const made = clock.now();
	clock.advance(10 * MIN);
	expect(await reapIfExpired()).toMatchObject({ reaped: false });
	expect(alarms).toEqual([{ at: made + HOUR, action: "reapIfExpired" }]);
});

test("the host slept for an hour: the alarm that fires on wake doesn't destroy the machine, and looks again later", async () => {
	worker();
	clock.advance(10 * MIN);
	clock.sleep(HOUR);
	clock.advance(2000);
	expect(await reapIfExpired()).toMatchObject({ reaped: false });
	expect(destroyed).toEqual([]);
	expect(state()).toBe("idle");
	// It had 50 minutes of its hour left when the host went to sleep: the alarm is set for when those are used up.
	expect(alarms.at(-1)!.action).toBe("reapIfExpired");
	expect(alarms.at(-1)!.at).toBeGreaterThan(clock.now() + 45 * MIN);
	expect(alarms.at(-1)!.at).toBeLessThanOrEqual(clock.now() + 50 * MIN);

	// Never renewed: once its hour of awake time is used up, it goes as before.
	clock.advance(50 * MIN);
	expect(await reapIfExpired()).toMatchObject({ reaped: true });
	expect(destroyed).toEqual(["vm-1"]);
});

test("a lease the runner renewed, expired only by the sleep, isn't reaped; `reap` with a `now` says the same", async () => {
	worker();
	clock.advance(30 * MIN);
	// The runner's renewal, as pushBranch records it (onRenew → worker_lease): an hour from now.
	sql.run("CREATE TABLE IF NOT EXISTS worker_lease (worker_id TEXT PRIMARY KEY, until INTEGER NOT NULL)");
	sql.query("INSERT INTO worker_lease (worker_id, until) VALUES (?, ?)").run(WORKER, clock.now() + HOUR);
	clock.advance(5 * MIN);
	clock.sleep(HOUR);
	clock.advance(2000);
	expect(await actions.reap!(c, { workerId: WORKER, now: clock.now() })).toMatchObject({ reaped: false });
	expect(await reapIfExpired()).toMatchObject({ reaped: false });
	expect(destroyed).toEqual([]);
});

test("a lease all but out when the host went to sleep: the runner has a grace after the resume to renew it", async () => {
	worker();
	clock.advance(59 * MIN);
	clock.sleep(HOUR);
	clock.advance(2 * MIN); // 61 awake minutes of its 60, 2 minutes after the resume
	expect(await reapIfExpired()).toMatchObject({ reaped: false });
	expect(destroyed).toEqual([]);
	// The alarm looks again when the grace is over, not at a deadline already past.
	expect(alarms.at(-1)!.at).toBeGreaterThan(clock.now());
	expect(alarms.at(-1)!.at).toBeLessThanOrEqual(clock.now() + 15 * MIN);

	// Nobody renewed it within the grace: it goes.
	clock.advance(15 * MIN);
	expect(await reapIfExpired()).toMatchObject({ reaped: true });
	expect(destroyed).toEqual(["vm-1"]);
});

test("control: a parked machine's retention is an absolute time: one that ran out while the host slept is deleted", async () => {
	const at = clock.now();
	worker("parked", { parked: { at, deleteAt: at + 30 * MIN } });
	clock.advance(10 * MIN);
	clock.sleep(HOUR);
	clock.advance(2000);
	expect(await reapIfExpired()).toMatchObject({ reaped: true });
	expect(destroyed).toEqual(["vm-1"]);
});

test("control: `reap` with terminal destroys the machine whatever the clock says", async () => {
	worker();
	clock.sleep(HOUR);
	clock.advance(2000);
	expect(await actions.reap!(c, { workerId: WORKER, terminal: true })).toMatchObject({ reaped: true });
	expect(destroyed).toEqual(["vm-1"]);
});

// The attempt's recorded wall time (PUSHED's `wallSeconds`) is computed in the worker from its own start stamp.
const wallSecondsSince = (startedAt: number, pausedMs?: number) => (workerModule as unknown as { wallSecondsSince: (startedAt: number, pausedMs?: number) => number }).wallSecondsSince(startedAt, pausedMs);

test("control: the recorded wall time is the awake time since the attempt started, less what its CLI slept between turns", () => {
	const started = clock.now();
	clock.advance(10 * MIN + 240);
	expect(wallSecondsSince(started)).toBe(600.2);
	expect(wallSecondsSince(started, 4 * MIN)).toBe(360.2);
	expect(wallSecondsSince(started, HOUR)).toBe(0);
});

test("the recorded wall time doesn't include an hour the host slept", () => {
	const started = clock.now();
	clock.advance(10 * MIN);
	clock.sleep(HOUR);
	clock.advance(5 * MIN);
	// 15 awake minutes; the ledger counts the whole late tick as slept, so up to one tick (2 s) less.
	const wall = wallSecondsSince(started);
	expect(wall).toBeGreaterThanOrEqual(898);
	expect(wall).toBeLessThanOrEqual(900);
});
