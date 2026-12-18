// A verification that fails keeps what is needed to judge it later, through a daemon of this checkout's own code: in
// its result and its VERIFY_FAILED event, the subject it tested (the agent's commit, the target commit and tree, the
// combined commit and tree, how they were combined), where each stage began and ended, the checks' cause (timeouts only,
// or a failure) and every failing test, with the evidence record that holds the whole output. What passes or fails is
// what it was: a pass, an assertion failure, timeouts only and a check that could not start each keep their state.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { world, newRun, trajectory, type World } from "./harness";
import { evidenceStore } from "../../src/cli/commands/evidence";

/** The project's check, as bun test 1.4.3 prints it: `pass`, `mixed` (two timeouts in one file, an assertion in
 *  another) or `timeouts` (two timeouts only). */
const CHECK_SH = `echo "bun test v1.4.3 (c6da4a4d3)"
if [ "$1" = pass ]; then echo " 3 pass"; echo " 0 fail"; echo "Ran 3 tests across 1 file. [1.00ms]"; exit 0; fi
{ echo; echo "tests/slow.test.ts:"
  echo "(fail) slow > first [20000.41ms]"; echo "  ^ this test timed out after 20000ms."
  echo "(fail) slow > second [20001.02ms]"; echo "  ^ this test timed out after 20000ms."
  if [ "$1" = mixed ]; then echo; echo "tests/math.test.ts:"; echo "error: expect(received).toBe(expected)"; echo "(fail) math > adds [0.31ms]"; n=3; else n=2; fi
  echo; echo " 10 pass"; echo " $n fail"; echo "Ran $((10 + n)) tests across 2 files. [40.00s]"; } >&2
exit 1
`;
const HEX = /^[0-9a-f]{40}$/;

let w: World;
beforeAll(async () => {
  w = await world("verify-failure-facts", { NODE_ENV: "test", CAPCOMD_CHECKS_REUSE: "0" });
  const g = w.repo.seed;
  writeFileSync(join(g.cwd, "check.sh"), CHECK_SH);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "the project's check"]);
  await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
}, 120_000);
afterAll(async () => { await w?.stop(); }, 60_000);

async function verified(name: string, check: string) {
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", name, "main"]);
  mkdirSync(join(g.cwd, "src"), { recursive: true });
  writeFileSync(join(g.cwd, "src", "p.txt"), `${name}\n`);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", name]);
  const commit = (await g.ok(["rev-parse", "HEAD"])).trim();
  await g.ok(["push", "-q", "origin", name]);
  await g.ok(["checkout", "-q", "main"]);
  const run = await newRun(w);
  const v = (await w.cj(["verify", run, "--ref", name, "--checks", check, "--key", `v-${name}`])).j;
  if (!v?.result) console.log(JSON.stringify(v));
  const ended = (await trajectory(w, run)).find((e) => (e.type === "VERIFY_FAILED" || e.type === "VERIFY_PASSED") && e.data?.id === v.id);
  return { v, run, commit, ended };
}

/** The subject, read back from git: every field a commit or tree of the clone the test pushed from. */
async function expectSubject(s: any, commit: string) {
  const g = w.repo.seed;
  await g.ok(["fetch", "-q", "origin"]);
  // (No asymmetric matcher in toMatchObject here: bun 1.4.3 writes it into the object it is matched against.)
  expect(s.commit).toBe(commit);
  expect(typeof s.how).toBe("string");
  for (const k of ["targetSha", "targetTree", "combinedSha", "combinedTree"]) expect(s[k]).toMatch(HEX);
  expect(s.targetSha).toBe((await g.ok(["rev-parse", "origin/trunk"])).trim());
  expect(s.targetTree).toBe((await g.ok(["rev-parse", "origin/trunk^{tree}"])).trim());
  // The combined commit is the run's own (in its clone), not pushed anywhere: its tree is the subject's tree.
  expect(s.combinedSha).not.toBe(commit);
}

/** Every stage this call ran, in order, each inside the verification's total. */
function expectStages(t: any, stages: string[]) {
  expect(Object.keys(t.stages)).toEqual(stages);
  for (const k of stages) {
    const s = t.stages[k];
    expect(s).toMatchObject({ call: "this" });
    expect(Date.parse(s.endedAt) - Date.parse(s.startedAt)).toBe(s.ms);
    expect(s.ms).toBeLessThanOrEqual(t.totalMs);
  }
  expect(t).toMatchObject({ resumed: false, checksFrom: "this_call" });
  expect(t.totalMs).toBeGreaterThanOrEqual(t.checksMs);
  expect(t.checksMs).toBeGreaterThanOrEqual(t.checksRunMs);
}

test("an assertion among timeouts: state failed as before; subject, stages, cause failure and every failing test kept", async () => {
  const { v, run, commit, ended } = await verified("assertion", "sh check.sh mixed");
  expect(v).toMatchObject({ state: "failed", result: { pass: false, commit: null, checks: { passed: false, status: "failed", reason: "tests failed on branch merged with latest target" } } });
  expect(v.result.tested).toBeUndefined();
  expect(v.result.checks).toMatchObject({
    cause: "failure", failed: 3, errors: 0, timedOutFiles: ["tests/slow.test.ts"],
    failures: [
      { name: "slow > first", file: "tests/slow.test.ts", firstLine: "this test timed out after 20000ms.", timedOut: true, ms: 20000.41 },
      { name: "slow > second", file: "tests/slow.test.ts", firstLine: "this test timed out after 20000ms.", timedOut: true, ms: 20001.02 },
      { name: "math > adds", file: "tests/math.test.ts", firstLine: "error: expect(received).toBe(expected)", timedOut: false, ms: 0.31 },
    ],
  });
  await expectSubject(v.result.subject, commit);
  expectStages(v.result.timings, ["integrate", "checks"]);
  const failed = await w.cj(["run", "review", run, "--brief", "--vfy", v.id]);
  expect(failed.j.review.verification.recovery).toMatchObject({ action: "repair", failureCounts: { reported: 3, timedOut: 2 } });
  expect(JSON.stringify(failed.j.review.verification.recovery)).not.toContain("math > adds");
  // Where the whole output is: the command verifier's record, with its artifacts.
  const ev = v.result.checks.evidence;
  expect(ev.evidenceId).toMatch(/^evd-/);
  expect(ev).toMatchObject({ outcome: "fail", artifacts: [{ name: "output.txt", kept: "full" }, { name: "failures.json", kept: "full", mediaType: "application/json" }] });
  for (const a of ev.artifacts) { expect(a.digest).toMatch(/^sha256:/); expect(a.bytes).toBeGreaterThan(0); }
  const record = evidenceStore().listRecords(run, { vfyId: v.id }).find((r) => r.evidenceId === ev.evidenceId)!;
  expect(record).toMatchObject({ verifier: { name: "command" }, subject: { tree: v.result.subject.combinedTree, commit, targetSha: v.result.subject.targetSha } });
  expect(record.artifacts.map((a) => a.digest)).toEqual(ev.artifacts.map((a: any) => a.digest));
  // The 2000 characters old clients read stay.
  expect(typeof v.result.checks.output).toBe("string");
  // The event says the same.
  expect(ended?.type).toBe("VERIFY_FAILED");
  expect(ended!.data.subject).toEqual(v.result.subject);
  expect(ended!.data.checks.failures).toEqual(v.result.checks.failures);
  expect(ended!.data.timings.stages).toEqual(v.result.timings.stages);
}, 180_000);

test("timeouts only: state failed as before; cause timeout, both tests timed out, subject kept", async () => {
  const { v, commit, run } = await verified("timeouts", "sh check.sh timeouts");
  const failed = await w.cj(["run", "review", run, "--brief", "--vfy", v.id]);
  expect(failed.j.review.verification.recovery).toMatchObject({ action: "inspect_timeout", cause: "timeout" });
  expect(v).toMatchObject({ state: "failed", result: { pass: false, commit: null, checks: { passed: false, status: "failed" } } });
  await expectSubject(v.result.subject, commit);
  expect(v.result.checks).toMatchObject({ cause: "timeout", failed: 2, timedOutFiles: ["tests/slow.test.ts"] });
  expect(v.result.checks.failures.map((f: any) => [f.name, f.timedOut])).toEqual([["slow > first", true], ["slow > second", true]]);
  expect(v.result.checks.evidence).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
}, 180_000);

test("the check could not start: state failed, environment, as before; subject kept, no failing tests", async () => {
  const { v, commit } = await verified("nostart", "capcomd-no-such-program test");
  expect(v).toMatchObject({ state: "failed", result: { pass: false, commit: null, checks: { passed: false, status: "failed", kind: "environment" } } });
  await expectSubject(v.result.subject, commit);
  expect(v.result.checks.cause).toBeNull();
  expect(v.result.checks.failures).toBeUndefined();
  expect(v.result.checks.evidence).toMatchObject({ outcome: "inconclusive", cause: "environment", artifacts: [{ name: "output.txt" }] });
}, 180_000);

test("a pass: state passed, commit and tested as before; the subject is what tested says", async () => {
  const { v, commit, ended } = await verified("passes", "sh check.sh pass");
  expect(v).toMatchObject({ state: "passed", result: { pass: true, commit, checks: { passed: true, status: "verified" }, combined: { checked: true, passed: true } } });
  expect(v.result.tested.sha).toMatch(HEX);
  expect(v.result.tested.targetSha).toMatch(HEX);
  await expectSubject(v.result.subject, commit);
  expect(v.result.subject).toMatchObject({ combinedSha: v.result.tested.sha, targetSha: v.result.tested.targetSha });
  // Its judges were asked (the reviewer gate listens to verify.judging), after the checks.
  expectStages(v.result.timings, ["integrate", "checks", "judges"]);
  expect(Date.parse(v.result.timings.stages.judges.startedAt)).toBeGreaterThanOrEqual(Date.parse(v.result.timings.stages.checks.endedAt));
  expect(v.result.checks.cause).toBeUndefined();
  expect(v.result.checks.evidence).toMatchObject({ outcome: "pass" });
  expect(ended?.type).toBe("VERIFY_PASSED");
}, 180_000);

test("simultaneous requests share only the same verification, including before its first write", async () => {
  const { verifyRef, whenRecorded } = await import("../../src/primitives/ops");
  const runId = await newRun(w);
  const request = { runId, ref: "main", checks: "sh check.sh pass", id: "vfy-concurrent" };
  const first = verifyRef(request);
  const joined = verifyRef(request);
  const other = { ...request, checks: "sh check.sh mixed" };
  const conflict = verifyRef(other);
  const results = await Promise.allSettled([first, joined, conflict, whenRecorded(runId, request.id, conflict, other)]);
  expect(results[0]).toMatchObject({ status: "fulfilled", value: { id: request.id, state: "passed" } });
  expect(results[1]).toEqual(results[0]);
  for (const r of results.slice(2)) {
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.reason.message).toContain("different parameters (checks)");
  }
  expect((await trajectory(w, runId)).filter(e => e.type === "VERIFY_STARTED")).toHaveLength(1);
}, 120_000);

test("review binds a check receipt to live refs and a cursor never caches a verification", async () => {
  const { v, run, commit } = await verified("reviewed-proof", "sh check.sh pass");
  const args = ["run", "review", run, "--vfy", v.id];
  for (const invalid of [["--ref", "reviewed-proof"], ["--inspect-only"], ["--vfy", ""], ["--vfy", v.id, "--inspect-only", "--require-verified"]])
    expect((await w.cj(["run", "review", run, ...invalid])).code).toBe(2);
  const current = await w.cj(args);
  expect(current.j.review?.verification).toMatchObject({ id: v.id, verified: true, blockers: [], caseCoverage: "unknown" });
  expect(current.code).toBe(0);
  const cases = await w.cj([...args, "--require-cases"]);
  expect(cases.code).toBe(1);
  expect(cases.j.review.verification.blockers).toContain("case_coverage_unknown");
  const snapshot = current.j.review;
  expect(snapshot.operations.find((o: any) => o.id === v.id)).toMatchObject({ commit, combinedSha: v.result.tested.sha, evidence: v.result.checks.evidence.evidenceId });
  expect(JSON.stringify(snapshot)).not.toContain("sh check.sh");
  const summary = (await w.cj(["run", "review", run, "--brief"])).j.review;
  expect(summary).toMatchObject({ brief: true, revision: snapshot.revision, latestVerification: v.id, pendingApprovals: 0, runningOps: 0 });
  expect(summary).not.toHaveProperty("operations");
  expect(summary).not.toHaveProperty("agents");
  const brief = await w.cj([...args, "--brief"]);
  expect(brief.code).toBe(0);
  expect(brief.j.review.verification).toEqual(snapshot.verification);
  expect(brief.j.review.subject).toMatchObject({ id: v.id, commit, combinedSha: v.result.tested.sha });
  const cursor = ["run", "review", run, "--since-seq", String(snapshot.revision)];
  const same = await w.cj([...cursor, "--timeout-ms", "40"]);
  expect(same.j.review).toEqual({ runId: run, revision: snapshot.revision, changed: false });
  expect((await w.cj([...args, "--since-seq", String(snapshot.revision)])).code).toBe(2);
  const { stateDir } = await import("../../src/utils/home");
  const { readFileSync, writeFileSync } = await import("fs");
  const path = stateDir() + "/evidence/runs/" + run + "/records.ndjson";
  const original = readFileSync(path, "utf8");
  try {
    const changed = original.trim().split("\n").map(line => {
      const e = JSON.parse(line);
      return e.evidenceId === v.result.checks.evidence.evidenceId ? JSON.stringify({ ...e, summary: "edited" }) : line;
    });
    writeFileSync(path, changed.join("\n") + "\n");
    const invalid = await w.cj(args);
    expect(invalid.code).toBe(1);
    expect(invalid.j.review.verification.blockers).toContain("invalid_check_record");
  } finally { writeFileSync(path, original); }
  await w.repo.seed.ok(["push", "origin", "reviewed-proof:trunk"]);
  const stale = await w.cj(args);
  expect(stale.code).toBe(1);
  expect(stale.j.ok).toBe(false);
  const inspect = await w.cj([...args, "--inspect-only"]);
  expect(inspect.code).toBe(0);
  expect(inspect.j.review.verification).toEqual(stale.j.review.verification);
  expect(stale.j.review.verification.blockers).toContain("target_moved");
  const briefStale = await w.cj([...args, "--brief"]);
  expect(briefStale.code).toBe(1);
  expect(briefStale.j.review.verification).toEqual(stale.j.review.verification);
}, 120_000);
