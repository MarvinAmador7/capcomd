// A direct verify's check takes the machine slot `capcomd check` takes (src/actors/verifier.ts `runCheck`): where the
// place has a cap (here the fakes', one slot), the command waits its turn with the agents, holds the slot while it
// runs, and the wait is the evidence's `queuedMs`, not the check's duration. Nothing waits when nothing runs (no
// command, a reused pass). A slot that never comes free ends the verification saying so: it fails as checks that
// couldn't run (`environment`), never as the branch's tests, and the command never runs.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { world, newRun, spawnRoot, type World } from "./harness";
import { evidenceStore } from "../../src/cli/commands/evidence";

let w: World;
let dir: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "capcomd-verify-slot-"));
  // One slot (1 GB at 1 GB per agent), quick asks, and a slot wait that gives up after 12 s. No repository command, so
  // a verify without --checks has nothing to run.
  w = await world("verify-slot", { CAPCOMD_FAKE_MEMORY_MB: "1024", CAPCOMD_ADMIT_RETRY_MS: "300", CAPCOMD_CHECK_SLOT_POLL_MS: "200", CAPCOMD_CHECK_SLOT_WAIT_MS: "12000", CAPCOMD_TEST_COMMAND: "" });
}, 120_000);
afterAll(async () => {
  try { await w?.stop(); } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
});

/** An agent that holds the only slot: it says it started, holds it `secs`, then says it is done and ends. */
async function holder(run: string, name: string, secs: number) {
  const started = join(dir, `${name}-started`), done = join(dir, `${name}-done`);
  const id = await spawnRoot(w, run, "worker", w.script(name, `touch ${started}; sleep ${secs}; touch ${done}; capcomd result --summary held >/dev/null`));
  for (let i = 0; i < 600 && !existsSync(started); i++) await sleep(100);
  expect(existsSync(started)).toBe(true);
  return { id, done };
}

/** `branch` on the remote, one commit on main. */
async function pushed(branch: string) {
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", branch, "main"]);
  await Bun.write(join(g.cwd, "src", `${branch}.txt`), `${branch}\n`);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", branch]);
  await g.ok(["push", "-q", "origin", branch]);
  await g.ok(["checkout", "-q", "main"]);
  return branch;
}

const commandRecord = (run: string, vfyId: string) => evidenceStore().listRecords(run, { vfyId }).find((r) => r.verifier.name === "command");

test("a direct verify's check waits for the slot an agent holds, and the wait is its evidence's queuedMs", async () => {
  const run = await newRun(w);
  const branch = await pushed("slot-wait");
  const h = await holder(run, "hold-short", 4);
  // The check says whether the holder had ended (and so given its slot back) when the command ran.
  const checks = `if [ -e ${h.done} ]; then echo ran-after-holder; else echo ran-while-holder-held-the-slot; fi`;
  const t0 = Date.now();
  const v = (await w.cj(["verify", run, "--ref", branch, "--checks", checks, "--key", "v-wait"])).j;
  if (!v?.result) console.log(JSON.stringify(v));
  expect(v).toMatchObject({ state: "passed", result: { pass: true, checks: { passed: true, status: "verified" } } });
  expect(String(v.result.checks.output)).toContain("ran-after-holder");
  const rec = commandRecord(run, v.id)!;
  expect(rec.outcome).toBe("pass");
  // Queued until the holder ended; the check itself (an echo) took far less than that.
  expect(rec.queuedMs).toBeGreaterThan(1000);
  expect(rec.queuedMs).toBeLessThan(Date.now() - t0);
  expect(rec.durationMs).toBeLessThan(rec.queuedMs);
}, 120_000);

test("nothing waits when nothing runs; a slot that never frees fails the verify as checks that couldn't run", async () => {
  const run = await newRun(w);
  const branch = await pushed("slot-full");
  // A pass to reuse: the same tree and command, checked while the slot is free.
  const first = (await w.cj(["verify", run, "--ref", branch, "--checks", "echo first", "--key", "v-first"])).j;
  expect(first).toMatchObject({ state: "passed" });
  const h = await holder(run, "hold-long", 60);
  try {
    // No command (none configured, none named): it passes saying so, at once.
    const t1 = Date.now();
    const none = (await w.cj(["verify", run, "--ref", branch, "--key", "v-none"])).j;
    expect(none).toMatchObject({ state: "passed", result: { pass: true } });
    // The pass of the same tree and command: reused, at once.
    const again = (await w.cj(["verify", run, "--ref", branch, "--checks", "echo first", "--key", "v-again"])).j;
    expect(again).toMatchObject({ state: "passed", result: { pass: true } });
    expect(String(again.result.checks.output)).toContain("not run again");
    expect(Date.now() - t1).toBeLessThan(10_000);

    // A command that would run: it waits 12 s for the only slot, gives up, and never runs.
    const marks = join(dir, "ran");
    const v = (await w.cj(["verify", run, "--ref", branch, "--checks", `echo ran > ${marks}`, "--key", "v-full"])).j;
    if (!v?.result) console.log(JSON.stringify(v));
    expect(existsSync(marks)).toBe(false);
    expect(v).toMatchObject({ state: "failed", result: { pass: false, checks: { passed: false, status: "failed", kind: "environment" } } });
    expect(v.result.checks.reason).toMatch(/^checks couldn't run: no machine slot came free on \S+ in 1 minute\(s\) \(1 of 1 in use\)/);
    expect(v.result.checks.reason).not.toContain("tests failed");
    // Nothing says the checks ran: no combined-code line, no run time.
    expect(v.result.combined).toBeUndefined();
    expect(v.result.timings.checksRunMs).toBeUndefined();
    expect(String(v.result.checks.output)).toContain("so the checks didn't run");
    const rec = commandRecord(run, v.id)!;
    expect(rec).toMatchObject({ outcome: "inconclusive", cause: "environment" });
    expect(rec.queuedMs).toBeGreaterThanOrEqual(12_000);
    expect(v.result.outcome).toBe("inconclusive");
  } finally {
    await w.cj(["cancel", run, h.id, "--reason", "test over"]);
  }
}, 120_000);
