// GET /v1/health says what the daemon is recovering from (src/utils/recovery.ts), null when nothing is: `capcomd
// status` and `capcomd doctor` ask it there (src/cli/daemon.ts daemonRecovery). The recovery daemon events are on the
// daemon feed like any other.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addClient, loadClients } from "../../src/api/clients";
import { harnessApp } from "../../src/api/server";
import { serveHarnessSocket } from "../../src/api/socket";
import { harnessState } from "../../src/api/state";
import { memorySource } from "../../src/api/source";
import { pluginsSnapshotPath } from "../../src/plugins/snapshot";
import { DAEMON_RESUMED, ENGINE_READY, ENGINE_RESTARTED, createRecoveryState, setRecoveryStateForTests, type RecoveryState } from "../../src/utils/recovery";

const dir = mkdtempSync(join(tmpdir(), "health-recovery-"));
const clients = join(dir, "clients.json");
const reader = addClient("reader", ["read"], clients).token;
const NOW = 1_800_000_000_000;

let recovery: RecoveryState;
let state: ReturnType<typeof harnessState>;
let app: ReturnType<typeof harnessApp>;
beforeEach(() => {
	recovery = createRecoveryState({ clock: { now: () => NOW } });
	setRecoveryStateForTests(recovery);
	state = harnessState(null);
	app = harnessApp({ source: memorySource(), clients: () => loadClients(clients), state });
});
afterEach(() => { setRecoveryStateForTests(null); rmSync(pluginsSnapshotPath(), { force: true }); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const health = async () => (await (await app.request("/v1/health")).json()) as Record<string, unknown>;
const RESUMING = { phase: "resuming", since: NOW, sleptMs: 12 * 60_000, recovering: ["engine", "actors"], text: "resuming after sleep (slept 12 min): engine restarting" };

test("health: recovery is null when nothing is recovering", async () => {
	const h = await health();
	expect(h).toHaveProperty("recovery");
	expect(h.recovery).toBeNull();
});

test("health: recovery is what the daemon is recovering from, until it is over", async () => {
	recovery.noteResumed({ sleptMs: 12 * 60_000, at: NOW });
	recovery.noteEngineRestarting({ reason: "sleep" });
	expect((await health()).recovery).toEqual(RESUMING);
	recovery.noteEngineReady();
	expect((await health()).recovery).toMatchObject({ recovering: ["actors"], text: "resuming after sleep (slept 12 min): actors restarting" });
	recovery.noteActorsReady();
	recovery.reset();
	expect((await health()).recovery).toBeNull();
});

test("the CLI asks the daemon that hosts its engine, and gets null when there is none", async () => {
	const { daemonRecovery } = await import("../../src/cli/daemon");
	expect(await daemonRecovery()).toBeNull(); // no daemon runs
	const sock = join(dir, "h.sock");
	const server = await serveHarnessSocket(sock, app.fetch);
	try {
		mkdirSync(dirname(pluginsSnapshotPath()), { recursive: true });
		writeFileSync(pluginsSnapshotPath(), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), plugins: [], socket: sock, endpoint: process.env.CAPCOMD_ENDPOINT }));
		expect(await daemonRecovery()).toBeNull(); // it runs, and nothing is recovering
		recovery.noteResumed({ sleptMs: 12 * 60_000, at: NOW });
		recovery.noteEngineRestarting({ reason: "sleep" });
		expect(await daemonRecovery()).toEqual(RESUMING as any);
		// A daemon that hosts another engine isn't asked.
		writeFileSync(pluginsSnapshotPath(), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), plugins: [], socket: sock, endpoint: "http://127.0.0.1:1" }));
		expect(await daemonRecovery()).toBeNull();
	} finally { server.close(); }
});

test("the recovery events are on the daemon feed with their types", async () => {
	state.recordDaemonEvent({ type: DAEMON_RESUMED, entity: "daemon", text: "resumed after sleep (slept 12 min)", data: { at: NOW, sleptMs: 12 * 60_000 } });
	state.recordDaemonEvent({ type: ENGINE_RESTARTED, entity: "daemon", text: "engine restarted after sleep", data: { reason: "sleep", sleptMs: 12 * 60_000 } });
	state.recordDaemonEvent({ type: ENGINE_READY, entity: "daemon", text: "engine ready", data: { reason: "sleep", downMs: 4000 } });
	const r = await app.request("/v1/events?scope=daemon", { headers: { authorization: `Bearer ${reader}` } });
	expect(r.status).toBe(200);
	const events = (await r.json()) as Array<{ type: string; text: string }>;
	expect(events.map((e) => e.type)).toEqual(["daemon.resumed", "engine.restarted", "engine.ready"]);
	expect(events[0]!.text).toBe("resumed after sleep (slept 12 min)");
});
