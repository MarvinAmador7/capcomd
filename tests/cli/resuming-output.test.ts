// What `capcomd status` and `capcomd doctor` print while the daemon recovers after a sleep: one row with the daemon's
// own words and what is still recovering; nothing more in the normal state.
import { expect, test } from "bun:test";
import { statusText } from "../../src/cli/status-text";
import { formatDoctor, type DoctorReport } from "../../src/env/doctor";
import type { RunStatus } from "../../src/core/relay";

const RESUMING = { phase: "resuming" as const, since: 1_800_000_000_000, sleptMs: 12 * 60_000, recovering: ["engine", "actors"], text: "resuming after sleep (slept 12 min): engine restarting" };
const run = { runId: "run-1", state: "running", goal: "ship it", budget: { spent: 0, maxCost: 1 }, tasks: [], awaitingApproval: [], pendingApprovals: [], startedAt: null, startedAtMs: null, scope: null, events: 3 } as RunStatus;
const scoped = { ...run, scope: { state: "running", agents: 2, byStatus: { running: 2 }, goal: "ship it", budget: {}, spent: {} } } as RunStatus;
const report: DoctorReport = { vm: "vm-1", fromSnapshot: "capcomd-env-abc", bootMs: 1200, agents: [] };

test("status: a row says the daemon is resuming after sleep, and what is recovering", () => {
  for (const s of [run, scoped]) {
    const lines = (statusText as (s: RunStatus, recovery?: unknown) => string[])(s, RESUMING);
    expect(lines).toContain("Daemon: resuming after sleep (slept 12 min): engine restarting (recovering: engine, actors)");
    expect(lines[0]).toBe("Run: run-1");
  }
});

test("status: no such row when nothing is recovering", () => {
  expect(statusText(run).join("\n")).not.toContain("Daemon:");
  expect((statusText as (s: RunStatus, recovery?: unknown) => string[])(scoped, null).join("\n")).not.toContain("Daemon:");
});

test("doctor: a row says the daemon is resuming after sleep, and what is recovering", () => {
  const lines = formatDoctor({ ...report, recovery: RESUMING } as DoctorReport).split("\n");
  expect(lines).toContain("  daemon: resuming after sleep (slept 12 min): engine restarting (recovering: engine, actors)");
  expect(lines[0]).toStartWith("doctor: vm from capcomd-env-abc");
});

test("doctor: no such row when nothing is recovering", () => {
  expect(formatDoctor(report)).not.toContain("daemon:");
  expect(formatDoctor({ ...report, recovery: null } as DoctorReport)).not.toContain("daemon:");
});
