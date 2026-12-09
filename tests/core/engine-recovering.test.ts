// After the machine sleeps the engine is up but answers errors for a while (depot.request_deadline_exceeded,
// guard.request_timeout, …). That is "the engine is recovering, retry", never "Run … not found": only the engine's own
// "no such actor" means a run doesn't exist. The engine's client is replaced here (rivetkit's createClient), so every
// call fails the way the test says; the endpoint is a server of this file's own, for assertEngine.
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { RivetError } from "rivetkit";
import * as rivetClient from "rivetkit/client";
import { RelayError, toRelayError } from "../../src/core/errors";
import { createRecoveryState, setRecoveryStateForTests } from "../../src/utils/recovery";

/** What the engine answers every call with, as rivetkit's client throws it. */
let failure: unknown = null;
const failing = () => Promise.reject(failure);
const handle = { resolve: failing, getRun: failing, getEvents: failing, archive: failing, restore: failing };
const kind = { get: () => handle, getOrCreate: () => handle, getForId: () => handle };
mock.module("rivetkit/client", () => ({ ...rivetClient, createClient: () => ({ run: kind, scope: kind, taskBoard: kind }) }));

const { getStatus } = await import("../../src/core/relay");
const { archiveRun, restoreRun } = await import("../../src/primitives/ops");

const deadline = () => new RivetError("depot", "request_deadline_exceeded", "The request deadline was exceeded.");
const timeout = () => new RivetError("guard", "request_timeout", "Request timed out.");
const unavailable = () => new RivetError("guard", "service_unavailable", "Service unavailable.");
const noEnvoy = () => new RivetError("envoy", "connect_unavailable", "envoy not registered; retry after 1000 ms");
const notFound = () => new RivetError("actor", "not_found", "The actor does not exist or was destroyed.");

let engine: ReturnType<typeof Bun.serve>;
const endpointBefore = process.env.CAPCOMD_ENDPOINT;
beforeAll(() => {
  engine = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  process.env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${engine.port}`;
});
afterEach(() => { failure = null; setRecoveryStateForTests(null); });
afterAll(() => {
  engine.stop(true);
  if (endpointBefore === undefined) delete process.env.CAPCOMD_ENDPOINT; else process.env.CAPCOMD_ENDPOINT = endpointBefore;
  mock.restore();
});

const thrown = async (run: () => Promise<unknown>) => toRelayError(await run().then(() => { throw new Error("it answered"); }, (e) => e));

test("toRelayError: an engine that is up but not answering is engine_recovering (retryable, its own exit code)", () => {
  for (const e of [deadline(), timeout(), unavailable(), noEnvoy()]) {
    const r = toRelayError(e);
    expect([e.code, r.code, r.retryable, r.exitCode]).toEqual([e.code, "engine_recovering", true, 5]);
    expect(r.message).toContain("recovering");
    expect(r.message).toContain(e.message);
    expect(r.hint).toMatch(/retry/i);
    expect(r.toJSON().error).toMatchObject({ code: "engine_recovering", retryable: true });
  }
  // The same failure met inside an actor's action crosses as the action's (src/utils/actor-errors.ts), its group and
  // code in the metadata.
  const crossed = Object.assign(new Error("The request deadline was exceeded."), { group: "user", code: "internal", metadata: { capcomdInternal: true, group: "depot", code: "request_deadline_exceeded" } });
  expect(toRelayError(crossed).code).toBe("engine_recovering");
});

test("toRelayError: the engine's own \"no such actor\" is not_found", () => {
  const e = toRelayError(notFound());
  expect([e.code, e.exitCode, e.retryable]).toEqual(["not_found", 3, undefined]);
});

test("toRelayError: what it said before, for everything else", () => {
  expect(toRelayError(new Error("Run run-x not found")).code).toBe("not_found");
  expect(toRelayError(new Error("fetch failed")).code).toBe("engine_unreachable");
  expect(toRelayError(new Error("boom")).code).toBe("run_failed");
  expect(toRelayError(new RivetError("user", "conflict", "already exists")).code).toBe("run_failed");
  // An action's own failure whose text mentions a timeout is the action's, not the engine recovering.
  expect(toRelayError(Object.assign(new Error("git push: request timeout"), { group: "user", code: "internal", metadata: { capcomdInternal: true, group: "capcomd", code: "internal" } })).code).toBe("run_failed");
  const own = new RelayError("conflict", "x", "y");
  expect(toRelayError(own)).toBe(own);
});

test("toRelayError: the message carries what the daemon says is recovering, inside the daemon", () => {
  const state = createRecoveryState({ clock: { now: () => 1_000_000 } });
  state.noteResumed({ sleptMs: 12 * 60_000, at: 1_000_000 });
  state.noteEngineRestarting({ reason: "sleep" });
  setRecoveryStateForTests(state);
  expect(toRelayError(deadline()).message).toContain("resuming after sleep (slept 12 min): engine restarting");
});

for (const [name, make] of [["depot.request_deadline_exceeded", deadline], ["guard.request_timeout", timeout]] as const) {
  test(`status: a run whose engine answers ${name} is not "not found"`, async () => {
    failure = make();
    const e = await thrown(() => getStatus("run-exists"));
    expect(e.code).not.toBe("not_found");
    expect(e.message).not.toMatch(/not found/i);
    expect([e.code, e.retryable, e.exitCode]).toEqual(["engine_recovering", true, 5]);
  });
}

test("status: the recovering error says what the daemon is recovering from", async () => {
  const state = createRecoveryState({ clock: { now: () => 1_000_000 } });
  state.noteResumed({ sleptMs: 12 * 60_000, at: 1_000_000 });
  state.noteEngineRestarting({ reason: "sleep" });
  setRecoveryStateForTests(state);
  failure = deadline();
  const e = await thrown(() => getStatus("run-exists"));
  expect(e.code).toBe("engine_recovering");
  expect(e.message).toContain("resuming after sleep (slept 12 min): engine restarting");
});

test("status: the engine's own \"no such actor\" is still not_found", async () => {
  failure = notFound();
  const e = await thrown(() => getStatus("run-missing"));
  expect([e.code, e.exitCode, e.message]).toEqual(["not_found", 3, "Run run-missing not found"]);
});

test("archive and restore: a recovering engine is not \"no such run\"", async () => {
  for (const op of [archiveRun, restoreRun]) {
    failure = deadline();
    const e = await thrown(() => op("run-exists"));
    expect([e.code, e.retryable]).toEqual(["engine_recovering", true]);
    failure = notFound();
    expect((await thrown(() => op("run-missing"))).code).toBe("not_found");
  }
});

// The engine's port is closed (serve is starting it again after a sleep, or nothing runs at all): assertEngine, the
// first thing `status`, `tree` and every other command do.
const closedPort = async <T>(run: () => Promise<T>): Promise<T> => {
  const gone = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const before = process.env.CAPCOMD_ENDPOINT;
  process.env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${gone.port}`;
  await gone.stop(true);
  try { return await run(); } finally { process.env.CAPCOMD_ENDPOINT = before; }
};

test("assertEngine: an engine that doesn't answer while the daemon restarts it says so, under the same code, and never \"start the engine\"", async () => {
  const { assertEngine } = await import("../../src/core/relay");
  const state = createRecoveryState({ clock: { now: () => 1_000_000 } });
  state.noteResumed({ sleptMs: 12 * 60_000, at: 1_000_000 });
  state.noteEngineRestarting({ reason: "sleep" });
  setRecoveryStateForTests(state);
  await closedPort(async () => {
    const e = await thrown(() => assertEngine());
    // The code old clients match on; retryable; the row `doctor` prints, whole.
    expect([e.code, e.exitCode, e.retryable]).toEqual(["engine_unreachable", 4, true]);
    expect(e.message).toMatch(/^Rivet engine not reachable at http:\/\/127\.0\.0\.1:\d+: the daemon is resuming after sleep \(slept 12 min\): engine restarting \(recovering: engine, actors\)$/);
    expect(e.hint).toBe("Retry in a few seconds: the daemon brings its engine and agents back by itself, and nothing was lost. Don't start another daemon.");
    expect(e.hint).not.toMatch(/capcomd serve|Start the engine/);
    expect(e.toJSON().error).toMatchObject({ code: "engine_unreachable", retryable: true, recovery: { phase: "resuming", sleptMs: 12 * 60_000, recovering: ["engine", "actors"], text: "resuming after sleep (slept 12 min): engine restarting" } });
    // And through a command: status says the same.
    const s = await thrown(() => getStatus("run-exists"));
    expect([s.code, s.retryable]).toEqual(["engine_unreachable", true]);
    expect(s.message).toContain("resuming after sleep (slept 12 min): engine restarting (recovering: engine, actors)");
  });
});

test("assertEngine: an engine that doesn't answer with no daemon recovering is engine_unreachable, as before", async () => {
  const { assertEngine } = await import("../../src/core/relay");
  setRecoveryStateForTests(createRecoveryState()); // nothing noted: nothing is recovering
  await closedPort(async () => {
    const e = await thrown(() => assertEngine());
    expect([e.code, e.exitCode, e.retryable]).toEqual(["engine_unreachable", 4, undefined]);
    expect(e.message).toMatch(/^Rivet engine not reachable at http:\/\/127\.0\.0\.1:\d+$/);
    expect(e.hint).toBe("Start the engine with `capcomd serve` (or set CAPCOMD_ENDPOINT) and retry.");
    // Byte for byte what it was.
    expect(JSON.stringify(e.toJSON())).toBe(`{"schema":"relay.v1","ok":false,"error":{"code":"engine_unreachable","message":"${e.message}","hint":"Start the engine with \`capcomd serve\` (or set CAPCOMD_ENDPOINT) and retry."}}`);
  });
});
