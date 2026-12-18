// A verify whose check failed only by bun's per-test timeouts, through a daemon of this checkout's own code: its
// checks_pass evidence is inconclusive/timeout (the tests could not finish), every failing test is in failures.json,
// and what passes or merges is unchanged (state failed, as before). One real assertion among the timeouts keeps it a
// fail.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { world, newRun, type World } from "./harness";
import { evidenceStore } from "../../src/cli/commands/evidence";

/** The project's check: what bun test 1.4.3 prints when tests time out (and, with `mixed`, one assertion fails). */
const CHECK_SH = `echo "bun test v1.4.3 (c6da4a4d3)"
{ echo; echo "tests/a.test.ts:"
  i=0; while [ $i -lt 30 ]; do echo "(fail) slow > number $i [20000.41ms]"; echo "  ^ this test timed out after 20000ms."; i=$((i + 1)); done
  if [ "$1" = mixed ]; then echo "error: expect(received).toBe(expected)"; echo "(fail) math > adds [0.31ms]"; n=31; else n=30; fi
  echo; echo " 100 pass"; echo " $n fail"; echo "Ran $((100 + n)) tests across 1 file. [600.00s]"; } >&2
exit 1
`;

let w: World;
beforeAll(async () => {
  w = await world("verify-test-timeouts", { NODE_ENV: "test", CAPCOMD_CHECKS_REUSE: "0" });
  const g = w.repo.seed;
  writeFileSync(join(g.cwd, "check.sh"), CHECK_SH);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "the project's check"]);
  await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
}, 120_000);
afterAll(async () => { await w?.stop(); });

async function verified(name: string, check: string) {
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", name, "main"]);
  mkdirSync(join(g.cwd, "src"), { recursive: true });
  writeFileSync(join(g.cwd, "src", "p.txt"), `${name}\n`);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", name]);
  await g.ok(["push", "-q", "origin", name]);
  await g.ok(["checkout", "-q", "main"]);
  const run = await newRun(w);
  const v = (await w.cj(["verify", run, "--ref", name, "--checks", check, "--key", `v-${name}`])).j;
  if (!v?.result) console.log(JSON.stringify(v));
  const command = evidenceStore().listRecords(run, { vfyId: v.id }).find((r) => r.verifier.name === "command")!;
  const a = command.artifacts.find((x) => x.name === "failures.json");
  const failures = a ? JSON.parse(new TextDecoder().decode(evidenceStore().readBlob(a.digest)!)) : null;
  return { v, command, failures };
}

test("only timeouts: state failed as before; checks_pass inconclusive/timeout, outcome inconclusive, all 30 named", async () => {
  const { v, command, failures } = await verified("only-timeouts", "sh check.sh");
  expect(v).toMatchObject({ state: "failed", result: { pass: false, checks: { passed: false, status: "failed" }, outcome: "inconclusive", decision: { verdict: "hold", mode: "shadow" } } });
  expect(command).toMatchObject({ outcome: "inconclusive", cause: "timeout" });
  expect(command.summary).toContain("30 of 30 failing tests timed out");
  expect(command.artifacts.map((x) => x.name)).toEqual(["output.txt", "failures.json"]);
  expect(failures).toMatchObject({ cause: "timeout", timedOutFiles: ["tests/a.test.ts"], filesKnown: true });
  expect(failures.failures.map((f: { name: string }) => f.name)).toEqual(Array.from({ length: 30 }, (_, i) => `slow > number ${i}`));
}, 180_000);

test("one assertion among them: state failed, checks_pass fail naming it first, outcome failed", async () => {
  const { v, command, failures } = await verified("one-assertion", "sh check.sh mixed");
  expect(v).toMatchObject({ state: "failed", result: { pass: false, outcome: "failed", decision: { verdict: "deny" } } });
  expect(command.outcome).toBe("fail");
  expect(command.summary).toContain("(100 pass, 31 fail; 30 timed out): math > adds: error: expect(received).toBe(expected)");
  expect(failures).toMatchObject({ cause: "failure", failed: 31 });
}, 180_000);
