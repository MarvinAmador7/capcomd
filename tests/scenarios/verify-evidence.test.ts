// A verification runs the pipeline in shadow mode,
// through a daemon of this checkout's own code. It writes evidence, emits evidence.recorded, verification.claim_judged
// and verification.decided, attaches `outcome`, `claims`, `decision` and `evidence` to its result, and its `state` is
// what it was before. Also two steps of the pilot's acceptance (rollout.md §3) as rows: step 5 (the fix reverted, the
// test kept: checks_pass fails) and step 7 (the check's program is missing: checks_pass is inconclusive/environment,
// the outcome is inconclusive, the state failed, and no reviewer is spawned).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { world, newRun, spawnRoot, waitAll, trajectory, agentsOf, WORKER, type World } from "./harness";
import type { Recorded } from "../plugins/fixtures/hook-recorder/index";
import { evidenceStore } from "../../src/cli/commands/evidence";

const RECORDER = join(import.meta.dir, "..", "plugins", "fixtures", "hook-recorder");
/** The project's one test, as bun test reports it: it passes when the fix (src/p.txt says "good") is there. */
const CHECK_SH = `if grep -qx good src/p.txt; then echo " 1 pass"; echo " 0 fail"; echo "Ran 1 tests across 1 file. [1.00ms]"
else echo "error: expect(received).toBe(expected)"; echo "(fail) p > is good [0.10ms]"; echo " 0 pass"; echo " 1 fail"; echo "Ran 1 tests across 1 file. [1.00ms]"; exit 1; fi
`;
const CHECK = "sh check.sh";
const EVENTS = ["EVIDENCE_RECORDED", "VERIFICATION_CLAIM_JUDGED", "VERIFICATION_DECIDED"];

let w: World;
let logDir: string | undefined;
let log: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const calls = (): Recorded[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Recorded) : []);

beforeAll(async () => {
  logDir = mkdtempSync(join(tmpdir(), "capcomd-verify-evidence-"));
  log = join(logDir, "hooks.ndjson");
  // CAPCOMD_SCRIPT_REVIEWER: a reviewer that would pass anything, so a row can tell "not spawned" from "said no".
  w = await world("verify-evidence", { CAPCOMD_TEST_PLUGINS: RECORDER, CAPCOMD_TEST_HOOK_LOG: log, NODE_ENV: "test", CAPCOMD_CHECKS_REUSE: "0",
    CAPCOMD_SCRIPT_REVIEWER: `capcomd result --summary ok --data '{"passed":true,"reasons":["fine"]}' >/dev/null` });
  for (let i = 0; i < 300 && !calls().some((c) => c.hook === "daemon.started"); i++) await sleep(100);
  // The check is the target's: a branch can't bring its own.
  const g = w.repo.seed;
  writeFileSync(join(g.cwd, "check.sh"), CHECK_SH);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "the project's check"]);
  await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
}, 120_000);
afterAll(async () => {
  try { await w?.stop(); } finally { if (logDir) rmSync(logDir, { recursive: true, force: true }); }
});

/** `branch` on the remote with src/p.txt saying `content`: cut from main when new, else one more commit on it. */
async function pushed(branch: string, content: string, o: { more?: boolean; file?: string } = {}) {
  const g = w.repo.seed;
  await g.ok(o.more ? ["checkout", "-q", branch] : ["checkout", "-q", "-B", branch, "main"]);
  const file = join(g.cwd, o.file ?? "src/p.txt");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${content}\n`);
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", `${branch}: ${content}`]);
  await g.ok(["push", "-q", "origin", branch]);
  await g.ok(["checkout", "-q", "main"]);
  return branch;
}
const verify = async (run: string, ref: string, key: string, more: string[] = [], checks = CHECK) => {
  const v = (await w.cj(["verify", run, "--ref", ref, "--checks", checks, "--key", key, ...more])).j;
  if (!v?.result) console.log(JSON.stringify(v));
  return v;
};
const eventsOf = async (run: string, vfy: string) => (await trajectory(w, run)).filter((e) => (e.data?.vfyId ?? e.data?.id) === vfy);
/** One verdict of a verification `judged` read, by its claim's kind and key. */
const claim = (v: any, kind: string, key?: string) => ((v.result.claims ?? []) as any[]).map((c, i) => ({ ...c, ...v.kinds[i] })).find((c) => c.kind === kind && (key === undefined || c.key === key));
/** A verification with its claims' kinds and keys, which are on its verification.claim_judged events (a verdict names only its claim). */
async function judged(run: string, v: any) {
  const kinds = new Map((await eventsOf(run, v.id)).filter((e) => e.type === "VERIFICATION_CLAIM_JUDGED").map((e) => [e.data.claimId, e.data]));
  return { ...v, kinds: ((v.result.claims ?? []) as any[]).map((c) => kinds.get(c.claimId) ?? {}) };
}

test("a passing verify: evidence.recorded, verification.claim_judged and verification.decided; state passed, as before", async () => {
  const run = await newRun(w);
  const v = await judged(run, await verify(run, await pushed("fix-pass", "good"), "v-pass"));
  // What it was before the pipeline, field for field.
  expect(v).toMatchObject({ state: "passed", result: { pass: true, checks: { passed: true, status: "verified" }, combined: { checked: true, passed: true } } });
  // (No asymmetric matcher in toMatchObject here: bun 1.4.3 writes it into the object it is matched against.)
  expect(v.result.tested.sha).toMatch(/^[0-9a-f]{40}$/);
  expect(v.result.tested.targetSha).toMatch(/^[0-9a-f]{40}$/);
  expect(v.result.checks.output).toContain("1 pass");
  expect(v.result.checks.kind).toBeUndefined();
  console.log(`verify-evidence: a passing verify took ${v.result.timings.totalMs} ms (checks ${v.result.timings.checksMs} ms)`);
  // What the pipeline adds.
  // Its records: the merge, the check, and one per verify.judging listener (the built-in plugins' judges).
  const judges = (v.result.judges?.plugins ?? []) as string[];
  expect(v.result).toMatchObject({ outcome: "passed", decision: { verdict: "allow", mode: "shadow", policy: "default", reasons: [] }, evidence: { count: 2 + judges.length } });
  expect(claim(v, "merges_cleanly")).toMatchObject({ outcome: "pass", required: true });
  expect(claim(v, "checks_pass", "default")).toMatchObject({ outcome: "pass", required: true, strengths: ["reproduced"] });

  const events = await eventsOf(run, v.id);
  const types = events.map((e) => e.type);
  expect(types.filter((t) => t === "EVIDENCE_RECORDED")).toHaveLength(2 + judges.length);
  expect(types.filter((t) => t === "VERIFICATION_DECIDED")).toHaveLength(1);
  expect(types.filter((t) => t === "VERIFICATION_CLAIM_JUDGED")).toHaveLength(v.result.claims.length);
  // In order: the records, the verdicts, the decision, then the verification ends.
  expect(types.filter((t) => EVENTS.includes(t) || t === "VERIFY_PASSED").filter((t, i, a) => a[i - 1] !== t)).toEqual([...EVENTS, "VERIFY_PASSED"]);
  expect(events.find((e) => e.type === "VERIFICATION_DECIDED")!.data).toEqual({ vfyId: v.id, verdict: "allow", policy: "default", mode: "shadow", reasons: [] });
  // The records are in the store, sealed, with the whole output; the event names the record and carries no excerpt.
  const store = evidenceStore();
  const records = store.listRecords(run, { vfyId: v.id });
  expect(records.map((r) => r.verifier.name).sort()).toEqual(["command", ...judges.map(() => "legacy-judge"), "merge-up"]);
  for (const p of judges) expect(claim(v, "checks_pass", `judge:${p}`)).toMatchObject({ outcome: "pass", required: true });
  const command = records.find((r) => r.verifier.name === "command")!;
  expect(command).toMatchObject({ origin: "runner", outcome: "pass", reach: { units: 1 }, recipe: { command: CHECK }, environment: { envId: "unprobed", checkout: "worktree" }, subject: { targetSha: v.result.tested.targetSha } });
  expect(store.verifySeal(command)).toBe(true);
  expect(command.artifacts[0]).toMatchObject({ name: "output.txt" });
  const recorded = events.find((e) => e.type === "EVIDENCE_RECORDED" && e.data.evidenceId === command.evidenceId)!.data;
  expect(recorded).toMatchObject({ vfyId: v.id, verifier: { name: "command" }, origin: "runner", outcome: "pass", claimIds: command.claimIds });
  expect(recorded.excerpt).toBeUndefined();
  // Asked again by its id: the record as it is, nothing run or written twice.
  const again = (await w.cj(["verify", run, "--ref", "fix-pass", "--key", "v-pass"])).j;
  expect(again).toMatchObject({ state: "passed", result: { outcome: "passed" } });
  expect(store.listRecords(run, { vfyId: v.id })).toHaveLength(2 + judges.length);
}, 180_000);

test("pilot step 5: the fix reverted, the test kept: checks_pass fails; state failed, outcome failed", async () => {
  const run = await newRun(w);
  const branch = await pushed("fix-reverted", "good");
  expect(await verify(run, branch, "v-before")).toMatchObject({ state: "passed", result: { outcome: "passed" } });
  await pushed(branch, "bad", { more: true });
  const v = await judged(run, await verify(run, branch, "v-reverted"));
  expect(v).toMatchObject({ state: "failed", result: { pass: false, outcome: "failed", checks: { passed: false, status: "failed", reason: "tests failed on branch merged with latest target" }, decision: { verdict: "deny", mode: "shadow" } } });
  expect(v.result.checks.kind).toBeUndefined(); // the check ran and failed: not an environment failure
  expect(v.result.checks.output).toContain("1 fail");
  expect(claim(v, "checks_pass", "default")).toMatchObject({ outcome: "fail", required: true });
  expect(claim(v, "checks_pass", "default").reasons[0]).toContain("p > is good");
  expect(claim(v, "merges_cleanly")).toMatchObject({ outcome: "pass" });
  expect((await eventsOf(run, v.id)).map((e) => e.type)).toEqual(expect.arrayContaining([...EVENTS, "VERIFY_FAILED"]));
}, 180_000);

test("pilot step 7: the check's program is missing: inconclusive/environment, outcome inconclusive, state failed, no reviewer spawned", async () => {
  const run = await newRun(w);
  const v = await judged(run, await verify(run, await pushed("fix-noprogram", "good"), "v-noprogram", ["--review-profile", "reviewer"], "capcomd-no-such-program test"));
  // As before: failed, said to be the environment's.
  expect(v).toMatchObject({ state: "failed", result: { pass: false, checks: { passed: false, status: "failed", kind: "environment" } } });
  expect(v.result.checks.output).toContain("capcomd-no-such-program isn't on the PATH");
  expect(v.result.review).toBeUndefined();
  // New: it could not tell.
  expect(v.result).toMatchObject({ outcome: "inconclusive", decision: { verdict: "hold", mode: "shadow" } });
  expect(claim(v, "checks_pass", "default")).toMatchObject({ outcome: "inconclusive", cause: "environment", required: true });
  expect(claim(v, "accepted_by_judge")).toMatchObject({ outcome: "not_run", cause: "upstream_failed", required: true });
  // No reviewer was started for it, and none is left running.
  await sleep(500);
  expect((await agentsOf(run)).filter((a: any) => a.contract?.review)).toEqual([]);
  // The same branch with the check that can run: the reviewer is asked, and its review is accepted_by_judge.
  const ok = await judged(run, await verify(run, "fix-noprogram", "v-reviewed", ["--review-profile", "reviewer"]));
  expect(ok).toMatchObject({ state: "passed", result: { pass: true, outcome: "passed", review: { passed: true }, decision: { verdict: "allow" } } });
  expect(claim(ok, "accepted_by_judge")).toMatchObject({ outcome: "pass", required: true });
  expect((await agentsOf(run)).filter((a: any) => a.contract?.review?.vfyId === ok.id)).toHaveLength(1);
}, 180_000);

test("a conflict: state failed as before, merges_cleanly inconclusive/conflict, outcome inconclusive", async () => {
  const run = await newRun(w);
  const branch = await pushed("fix-conflict", "theirs", { file: "shared.txt" });
  // The target changes the same lines after the branch was cut.
  const g = w.repo.seed;
  writeFileSync(join(g.cwd, "shared.txt"), "ours\n");
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "the target moved"]);
  await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
  const v = await judged(run, await verify(run, branch, "v-conflict"));
  expect(v).toMatchObject({ state: "failed", result: { pass: false, outcome: "inconclusive", checks: { passed: false, status: "conflict", files: ["shared.txt"] }, decision: { verdict: "hold" } } });
  expect(claim(v, "merges_cleanly")).toMatchObject({ outcome: "inconclusive", cause: "conflict" });
  expect(claim(v, "checks_pass", "default")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
}, 180_000);

test("a verify the daemon serves: verify.changed tells the evidence and the decision, and each judge is a claim", async () => {
  // An agent can't name a command: the run's named check, pinned to the worker at spawn.
  const r = await w.cj(["run", "new", "--budget", "usd=10,turns=400,wallSeconds=3600", "--key", `ve-${Date.now()}`, "--checks-set", `unit=${CHECK}`]);
  expect(r.code).toBe(0);
  const run = r.j.runId as string;
  const worker = w.script("worker", WORKER);
  const planner = w.script("planner", `W=${JSON.stringify(worker)}
id=$(capcomd spawn --profile worker --task "write p" --key a --budget turns=5 --children.maxChildren=0 --check unit --contract "$($S/json script="FILE=src/p.txt CONTENT=good $W")" | $S/jget agentId)
capcomd await $id >/dev/null || exit 1
v=$(capcomd verify --ref $id --key v-a)
# printf: the record carries the check's output, whose line ends echo would turn into real ones.
echo "verify state=$(printf '%s' "$v" | $S/jget state) outcome=$(printf '%s' "$v" | $S/jget result.outcome) id=$(printf '%s' "$v" | $S/jget id)"
capcomd merge --ref $id --require "$(printf '%s' "$v" | $S/jget id)" --key m-a | $S/jget state
capcomd result --summary done >/dev/null`);
  const root = await spawnRoot(w, run, "planner", planner);
  const done = (await waitAll(w, run, [root], 120_000)).agents[0];
  const logs = (await w.cj(["logs", run, root])).j.lines.map((l: any) => l.line).join("\n");
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  const vfy = /verify state=passed outcome=passed id=(vfy-\S+)/.exec(logs)?.[1];
  expect(logs).toContain("verify state=passed outcome=passed");
  // The merge after it takes the verified commit, as before.
  expect(logs).toMatch(/^merged$/m);
  for (let i = 0; i < 50 && !calls().some((c) => c.hook === "verify.changed" && c.subject === vfy && c.change === "finished"); i++) await sleep(100);
  const changes = calls().filter((c) => c.hook === "verify.changed" && c.subject === vfy).map((c) => c.change);
  const op = await (await import("../../src/core/relay")).client().scope.getOrCreate([run]).getOp({ opId: vfy! });
  const v = await judged(run, { id: op!.id, state: op!.state, result: op!.result });
  // One per record (the merge, the check, one per judge: the recorder among them), each told once; the decision before the end.
  const judges = v.result.judges.plugins as string[];
  expect(judges).toContain("hook-recorder");
  expect(changes.filter((c) => c === "evidence")).toHaveLength(2 + judges.length);
  expect(changes.filter((c) => c === "decided")).toHaveLength(1);
  expect(changes.filter((c, i, a) => a[i - 1] !== c && c !== "evidence" && c !== "judged")).toEqual(["started", "checked", "decided", "finished"]);
  expect(changes.indexOf("checked")).toBeLessThan(changes.indexOf("judged"));
  expect(claim(v, "checks_pass", "unit")).toMatchObject({ outcome: "pass", required: true, strengths: ["reproduced"] });
  expect(claim(v, "checks_pass", "judge:hook-recorder")).toMatchObject({ outcome: "pass", required: true });
  expect(v.result).toMatchObject({ outcome: "passed", decision: { verdict: "allow", mode: "shadow" }, evidence: { count: 2 + judges.length }, judges: { passed: true } });
}, 240_000);

// Last: it moves the target on.
test("a change that drops a test or leaves its task's files: said, sealed and never a refusal", async () => {
  const g = w.repo.seed;
  // The tests before this one landed work on the target.
  await g.ok(["fetch", "-q", "origin"]);
  await g.ok(["checkout", "-q", "main"]);
  await g.ok(["merge", "-q", "--no-edit", "origin/trunk"]);
  mkdirSync(join(g.cwd, "tests"), { recursive: true });
  writeFileSync(join(g.cwd, "tests/p.test.ts"), 'test("keeps p", () => { expect(p).toBe(1); });\ntest("keeps q", () => { expect(q).toBe(2); });\n');
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", "two tests"]);
  await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
  // A scripted worker lands one file: here the test file, short of one test, which isn't among the files it owns.
  const worker = w.script("strays", `
capcomd result --summary done --data "$($S/json file="$($S/json path=tests/p.test.ts content='test("keeps p", () => { expect(p).toBe(1); });')")" >/dev/null`);
  const planner = w.script("owns", `
a=$(capcomd spawn --profile worker --task "write p" --key p --owns 'src/, docs/**' --contract "$($S/json script="${worker}")" | $S/jget agentId)
capcomd await $a >/dev/null
bad=$(capcomd spawn --profile worker --task x --key bad --owns ../other 2>&1); echo "bad rc=$? $bad"
capcomd kv put a "$a" >/dev/null
capcomd result --summary done >/dev/null`);
  const run = await newRun(w);
  const root = await spawnRoot(w, run, "planner", planner);
  expect((await waitAll(w, run, [root], 90_000)).agents[0].status).toBe("done");
  const a = (await agentsOf(run)).find((x: any) => x.parent === root)! as any;
  expect(a.contract.owns).toEqual(["src/", "docs/**"]);
  const v = await judged(run, await verify(run, a.agentId, "v-strays", [], "true"));
  expect(v).toMatchObject({ state: "passed", result: { pass: true, outcome: "passed", decision: { verdict: "allow", reasons: [] } } });
  expect(claim(v, "tests_not_weakened")).toMatchObject({ outcome: "fail", required: false });
  expect(claim(v, "scope_respected")).toMatchObject({ outcome: "fail", required: false });
  const records = evidenceStore().listRecords(run, { vfyId: v.id });
  const of = (name: string) => records.find((r) => r.verifier.name === name)!;
  expect(of("tests-kept")).toMatchObject({ origin: "runner", outcome: "fail", excerpt: 'Test removed: "keeps q" (tests/p.test.ts)' });
  expect(of("scope")).toMatchObject({ outcome: "fail", excerpt: "Outside its task: tests/p.test.ts" });
  // The receipt a merge asks for is not held back by either.
  expect((await w.cj(["merge", run, "--ref", a.agentId, "--require", v.id, "--key", "m-strays"])).j.state).toBe("merged");
}, 180_000);
