// A verify whose check failed only by bun's per-test timeouts re-runs, once and automatically, each file whose tests
// timed out, alone, with the check's own runner flags (here `--timeout=1000`, not bun's 5 s default), in the same
// worktree; through a daemon of this checkout's own code. Every such file passing alone (and nothing else failing)
// passes the verify, with both attempts on record; one timing out again leaves it unable to finish (not a pass, not
// the branch's failure); an assertion anywhere is a fail and nothing is re-run; a test whose answer changed between the
// attempts is recorded as a disagreement. The tests time out only on their first run, by a marker file in the worktree.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { world, newRun, type World } from "./harness";
import { evidenceStore } from "../../src/cli/commands/evidence";

/** The project's check: a setup step, then bun test with its own per-test limit, through `bun run` as a project has it. */
const PACKAGE = { name: "scn", private: true, scripts: { check: "bun run prep && bun run t", prep: "echo prep ran", t: "bun test --isolate --timeout=1000 tests" } };
/** The check as the run names it. BUN_OPTIONS is emptied for it: the test guard's BUN_OPTIONS (a --preload, which this
 *  daemon inherits) makes bun 1.4.3 print its usage for any subcommand and exit 0. The re-run keeps the assignment. */
const CHECK = "BUN_OPTIONS= bun run check";
const SLOW_ONCE = (mark: string, name: string) => `test(${JSON.stringify(name)}, async () => { if (!existsSync(${JSON.stringify(mark)})) { writeFileSync(${JSON.stringify(mark)}, ""); await new Promise(() => {}); } });\n`;
const HEAD = `import { expect, test } from "bun:test";\nimport { existsSync, writeFileSync } from "fs";\n`;

let w: World;
beforeAll(async () => {
  w = await world("verify-timeout-rerun", { NODE_ENV: "test", CAPCOMD_CHECKS_REUSE: "0" });
  const g = w.repo.seed;
  writeFileSync(join(g.cwd, "package.json"), JSON.stringify(PACKAGE, null, 2));
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "the project's check"]);
  await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
}, 120_000);
afterAll(async () => { await w?.stop(); });

async function verified(name: string, files: Record<string, string>) {
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", name, "main"]);
  rmSync(join(g.cwd, "tests"), { recursive: true, force: true });
  mkdirSync(join(g.cwd, "tests"), { recursive: true });
  for (const [f, body] of Object.entries(files)) writeFileSync(join(g.cwd, "tests", f), HEAD + body);
  await g.ok(["add", "-A", "."]);
  await g.ok(["commit", "-q", "-m", name]);
  await g.ok(["push", "-q", "origin", name]);
  await g.ok(["checkout", "-q", "main"]);
  const run = await newRun(w);
  const v = (await w.cj(["verify", run, "--ref", name, "--checks", CHECK, "--key", `v-${name}`])).j;
  if (!v?.result) console.log(JSON.stringify(v));
  const records = evidenceStore().listRecords(run, { vfyId: v.id }).filter((r) => r.verifier.name === "command");
  const blob = (r: (typeof records)[number] | undefined, n: string) => {
    const a = r?.artifacts.find((x) => x.name === n);
    return a ? new TextDecoder().decode(evidenceStore().readBlob(a.digest)!) : null;
  };
  const rerun = blob(records[1], "rerun.json");
  return { v, records, rerun: rerun ? JSON.parse(rerun) : null, output2: blob(records[1], "output.txt") };
}

test("only timeouts, the file passes alone: the verify passes, both attempts on record, the re-run named", async () => {
  const { v, records, rerun, output2 } = await verified("recovers", { "slow.test.ts": SLOW_ONCE(".mark-slow", "slow > first time only"), "ok.test.ts": `test("ok > fine", () => {});\n` });
  expect(v).toMatchObject({ state: "passed", result: { pass: true, checks: { passed: true, status: "verified" } } });
  // Never a clean first pass: the checks' output says it was re-run.
  expect(v.result.checks.output).toContain("re-run alone");
  expect(records.map((r) => [r.attempt, r.outcome, r.cause ?? null])).toEqual([[1, "inconclusive", "timeout"], [2, "pass", null]]);
  expect(records[1]!.summary).toContain("re-run alone (attempt 2)");
  expect(records[1]!.attemptsAgree).toBe(true);
  // Only the file that timed out, alone, with the check's own flags; on this Mac the worktree keeps what the prep step did, so it is not run again.
  expect(rerun).toMatchObject({ attempt: 2, outcome: "pass", agree: true, files: [{ file: "tests/slow.test.ts", outcome: "pass" }] });
  expect(rerun.files[0].command).toBe("BUN_OPTIONS= bun test --isolate --timeout=1000 ./tests/slow.test.ts");
  expect(rerun.tests).toEqual([{ name: "slow > first time only", file: "tests/slow.test.ts", first: "timed out", second: "passed" }]);
  expect(output2).toContain("1 pass");
}, 180_000);

test("an assertion among the timeouts: fail, and nothing is re-run", async () => {
  const { v, records, rerun } = await verified("assertion", { "slow.test.ts": SLOW_ONCE(".mark-slow", "slow > first time only"), "bad.test.ts": `test("bad > adds", () => { expect(1 + 1).toBe(3); });\n` });
  expect(v).toMatchObject({ state: "failed", result: { pass: false, outcome: "failed", checks: { passed: false, reason: "tests failed on branch merged with latest target" } } });
  expect(records.map((r) => [r.attempt, r.outcome])).toEqual([[1, "fail"]]);
  expect(rerun).toBeNull();
}, 180_000);

test("the re-run times out again (the check's 1 s limit is kept): could not finish, not a pass, not the branch failing", async () => {
  const { v, records, rerun } = await verified("again", { "slow.test.ts": `test("slow > always", async () => { await Bun.sleep(1500); });\n` });
  expect(v).toMatchObject({ state: "failed", result: { pass: false, outcome: "inconclusive", checks: { passed: false } } });
  expect(v.result.checks.reason).toContain("could not finish");
  expect(v.result.checks.reason).not.toContain("tests failed");
  expect(records.map((r) => [r.attempt, r.outcome, r.cause ?? null])).toEqual([[1, "inconclusive", "timeout"], [2, "inconclusive", "timeout"]]);
  expect(rerun.tests).toEqual([{ name: "slow > always", file: "tests/slow.test.ts", first: "timed out", second: "timed out" }]);
}, 180_000);

test("a test whose answer changed between the attempts: recorded as a disagreement, and the assertion fails it", async () => {
  const { v, records, rerun } = await verified("differs", { "flip.test.ts": `test("flip > answers", () => { expect(existsSync(".mark-flip")).toBe(false); });\n${SLOW_ONCE(".mark-flip", "flip > slow first time")}` });
  expect(v).toMatchObject({ state: "failed", result: { pass: false, outcome: "failed" } });
  expect(records.map((r) => [r.attempt, r.outcome])).toEqual([[1, "inconclusive"], [2, "fail"]]);
  expect(records[1]!.attemptsAgree).toBe(false);
  expect(records[1]!.summary).toContain("flip > answers");
  expect(rerun).toMatchObject({ outcome: "fail", agree: false, disagreements: ["flip > answers"] });
  expect(rerun.tests).toContainEqual({ name: "flip > answers", file: "tests/flip.test.ts", first: "passed", second: "failed" });
  expect(rerun.tests).toContainEqual({ name: "flip > slow first time", file: "tests/flip.test.ts", first: "timed out", second: "passed" });
}, 180_000);
