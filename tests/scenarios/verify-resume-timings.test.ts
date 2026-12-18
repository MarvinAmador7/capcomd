// A verification resumed after the process that ran it died, through a daemon of this checkout's own code: its check
// is on record, so the resumed call reads it instead of running it again. Its timings never mix the stored run's time
// with this call's as if they were one: the total is from the verification's start, every part fits in it, and the
// result says it was resumed and that the check's times are the earlier call's. The state is what the check said.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { world, newRun, trajectory, type World } from "./harness";

/** The project's check: 8 s of work, then one assertion fails. */
const CHECK_SH = `sleep 8
echo "bun test v1.4.3 (c6da4a4d3)"
{ echo; echo "tests/math.test.ts:"; echo "error: expect(received).toBe(expected)"; echo "(fail) math > adds [0.31ms]"
  echo; echo " 1 pass"; echo " 1 fail"; echo "Ran 2 tests across 1 file. [8.00s]"; } >&2
exit 1
`;

let w: World;
beforeAll(async () => {
  // The first verification's process dies right before its end is recorded (src/primitives/ops.ts runVerify).
  w = await world("verify-resume-timings", { NODE_ENV: "test", CAPCOMD_CHECKS_REUSE: "0" }, { killpoint: "verify.before_finish" });
  const g = w.repo.seed;
  // Persist one mark per actual execution outside the check workspace, across a daemon crash.
  writeFileSync(join(g.cwd, "check.sh"), `echo ran >> ${JSON.stringify(join(w.dir, "check-runs"))}
${CHECK_SH}`);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "the project's check"]);
  await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
}, 120_000);
afterAll(async () => {
  if (!w) return;
  await w.stop();
  for (const dir of [w.repo.root, w.dir]) rmSync(dir, { recursive: true, force: true });
}, 60_000);

test("resumed after a crash: state failed as before; total from the verify's start, the check's times labeled as the earlier call's", async () => {
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", "slow-fail", "main"]);
  mkdirSync(join(g.cwd, "src"), { recursive: true });
  writeFileSync(join(g.cwd, "src", "p.txt"), "slow-fail\n");
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "slow-fail"]);
  const commit = (await g.ok(["rev-parse", "HEAD"])).trim();
  await g.ok(["push", "-q", "origin", "slow-fail"]);
  await g.ok(["checkout", "-q", "main"]);
  const run = await newRun(w);
  const args = ["verify", run, "--ref", "slow-fail", "--checks", "sh check.sh", "--key", "v-slow"];
  // The first call: its process dies after the check, before the verification's end is recorded.
  const first = await w.cj(args);
  expect(first.j?.state).not.toBe("failed");
  expect(await w.waitForKillpoint()).toBe(true);
  await w.restart(1000, null);
  // Observe only the log until the daemon itself finishes recovery. Reissuing verify
  // sooner could drive the operation and mask a broken startup sweep.
  const deadline = Date.now() + 90_000;
  const failures = () => trajectory(w, run, e => e.type === "VERIFY_FAILED");
  let recovered = await failures();
  while (!recovered.length && Date.now() < deadline) {
    await Bun.sleep(500);
    recovered = await failures();
  }
  expect(recovered).toHaveLength(1);
  // A retry now returns that same terminal result.
  const v = (await w.cj(args)).j;
  if (!v?.result) console.log(JSON.stringify(v));
  expect(v).toMatchObject({ state: "failed", result: { pass: false, commit: null, checks: { passed: false, status: "failed" } } });
  expect(v.id).toBe(recovered[0]!.data.id);
  const t = v.result.timings;
  // No part is longer than the whole.
  for (const k of ["checksMs", "checksRunMs", "integrateMs", "callMs"]) if (t[k] !== undefined) expect([k, t.totalMs >= t[k], t]).toEqual([k, true, t]);
  expect(v.result.checks.cause).toBe("failure");
  expect(v.result.checks.failures).toEqual([{ name: "math > adds", file: "tests/math.test.ts", firstLine: "error: expect(received).toBe(expected)", timedOut: false, ms: 0.31 }]);
  expect(v.result.subject.commit).toBe(commit);
  expect(v.result.subject.combinedSha).toMatch(/^[0-9a-f]{40}$/);
  expect(v.result.subject.combinedTree).toMatch(/^[0-9a-f]{40}$/);
  expect(t).toMatchObject({ resumed: true, checksFrom: "earlier_call" });
  // The stored check ran 8 s; this call only read it.
  expect(t.checksRunMs).toBeGreaterThanOrEqual(8000);
  expect(t.callMs).toBeLessThan(t.checksRunMs);
  expect(t.checksMs).toBeGreaterThanOrEqual(t.checksRunMs);
  // The integrate step and the check run as the earlier call recorded them, in order, both before this call began.
  expect(t.stages).toMatchObject({ integrate: { call: "earlier" }, checks: { call: "earlier" } });
  expect(Date.parse(t.stages.checks.startedAt)).toBeGreaterThanOrEqual(Date.parse(t.stages.integrate.endedAt));
  expect(Date.parse(t.stages.checks.endedAt)).toBeLessThanOrEqual(Date.now() - t.callMs);
  expect(t.integrateMs).toBe(t.stages.integrate.ms);
  expect(t.checksRunMs).toBe(t.stages.checks.ms);
  // The event says the same.
  const ended = (await trajectory(w, run)).filter((e) => e.type === "VERIFY_FAILED" && e.data?.id === v.id);
  expect(ended.length).toBe(1);
  expect(ended[0]!.data.timings).toEqual(t);
  expect(readFileSync(join(w.dir, "check-runs"), "utf8")).toBe("ran\n");
}, 240_000);
