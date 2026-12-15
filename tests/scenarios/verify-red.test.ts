// WP-11 (docs/specs/verification-layer/work-packages/wave-1.md), row 7: `capcomd verify <run> --ref <ref> --red "<cmd>"`
// through a daemon of this checkout's own code answers with a `fails_without_change` claim verdict. Also the steps of
// the pilot's acceptance (rollout.md §3) that can be rows: step 2 (a decision line in shadow mode), step 3 (two
// records: `command … pass R` and `red-green … pass RD`), step 6 (the test made trivially true: red-green fails with
// "passes without the change") and the red-green half of step 7 (the runner missing: fails_without_change is
// not_run/upstream_failed and the outcome is inconclusive). A verify without --red is what it was.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { world, newRun, trajectory, waitAll, WORKER, type World } from "./harness";
import { capcomd } from "../helpers/engine";
import { evidenceStore } from "../../src/cli/commands/evidence";
import { DEFAULT_POLICY } from "../../src/verification/policy-types";

/** The project's runner, as bun test reports: each `tests/*.t` is one test, `name|file|line`, passing when `file` has
 *  that line. With an argument it runs that test file alone (the narrowing the policy allows). */
const CHECK_SH = `pass=0; fail=0
for t in \${1:-tests/*.t}; do
  [ -f "$t" ] || continue
  IFS='|' read -r name file want < "$t"
  if grep -qx "$want" "$file" 2>/dev/null; then pass=$((pass + 1)); else echo "error: expect(received).toBe(expected)"; echo "(fail) $name [0.10ms]"; fail=$((fail + 1)); fi
done
echo " $pass pass"; echo " $fail fail"; echo "Ran $((pass + fail)) tests across 1 file. [1.00ms]"
[ "$fail" -eq 0 ]
`;
const CHECK = "sh check.sh";
/** The base's policy: the built-in rules, the project's test files, and its check narrowed to one test file. */
const POLICY = { version: 1, mode: "shadow", rules: DEFAULT_POLICY.rules, testGlobs: ["tests/**"], narrow: { default: "sh check\\.sh tests/[\\w.-]+" } };
const REAL = "p > is good|src/p.txt|good\n";
const TRIVIAL = "p > exists|README.md|# fixture\n";

let w: World;

beforeAll(async () => {
  w = await world("verify-red", { NODE_ENV: "test" }, {
    envFor: async (repo) => {
      // The base: the check, the policy, one test that passes, and the bug (src/p.txt does not say "good").
      const g = repo.seed;
      const files: Record<string, string> = { "check.sh": CHECK_SH, ".capcomd/verify.json": JSON.stringify(POLICY), "tests/base.t": "base > has a readme|README.md|# fixture\n", "src/p.txt": "bad\n" };
      for (const [path, text] of Object.entries(files)) { mkdirSync(join(g.cwd, path, ".."), { recursive: true }); writeFileSync(join(g.cwd, path), text); }
      await g.ok(["add", "-f", "."]);
      await g.ok(["commit", "-q", "-m", "the project"]);
      await g.ok(["push", "-q", "origin", "main", "main:trunk"]);
      return {};
    },
  });
}, 120_000);
afterAll(async () => {
  if (!w) return;
  await w.stop();
  for (const dir of [w.repo.root, w.dir]) rmSync(dir, { recursive: true, force: true });
}, 60_000);

/** `branch` on the remote, cut from main, with `files`. */
async function pushed(branch: string, files: Record<string, string>) {
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", branch, "main"]);
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(g.cwd, path, ".."), { recursive: true }); writeFileSync(join(g.cwd, path), text); }
  await g.ok(["add", "."]);
  await g.ok(["commit", "-q", "-m", branch]);
  await g.ok(["push", "-q", "origin", branch]);
  await g.ok(["checkout", "-q", "main"]);
  return branch;
}
const eventsOf = async (run: string, vfy: string) => (await trajectory(w, run)).filter((e) => (e.data?.vfyId ?? e.data?.id) === vfy);
/** A verification with its claims' kinds and keys (on its verification.claim_judged events: a verdict names only its claim). */
async function verify(run: string, args: string[]) {
  const v = (await w.cj(["verify", run, ...args])).j;
  if (!v?.result) console.log(JSON.stringify(v));
  const kinds = new Map((await eventsOf(run, v.id)).filter((e) => e.type === "VERIFICATION_CLAIM_JUDGED").map((e) => [e.data.claimId, e.data]));
  return { ...v, kinds: ((v.result.claims ?? []) as any[]).map((c) => kinds.get(c.claimId) ?? {}) };
}
const claim = (v: any, kind: string, key?: string) => ((v.result.claims ?? []) as any[]).map((c, i) => ({ ...c, ...v.kinds[i] })).find((c) => c.kind === kind && (key === undefined || c.key === key));

test("row 7, pilot steps 2 and 3: verify --red answers a fails_without_change verdict, a decision line, and two records (R, RD)", async () => {
  const run = await newRun(w);
  const branch = await pushed("fix-real", { "src/p.txt": "good\n", "tests/p.t": REAL });
  const args = ["--ref", branch, "--checks", CHECK, "--red", "sh check.sh tests/p.t", "--key", "v-red"];
  const v = await verify(run, args);
  // The verification is what it was: its checks passed.
  expect(v).toMatchObject({ state: "passed", result: { pass: true, outcome: "passed", checks: { passed: true, status: "verified" }, decision: { verdict: "allow", mode: "shadow" } } });
  expect(v.result.decision.policy).toMatch(/^[0-9a-f]{40}$/);
  expect(claim(v, "checks_pass", "default")).toMatchObject({ outcome: "pass", strengths: ["reproduced"] });
  expect(claim(v, "fails_without_change")).toMatchObject({ outcome: "pass", strengths: ["reproduced", "discriminating"], reasons: [] });

  const proof = await w.cj(["run", "review", run, "--brief", "--vfy", v.id, "--require-verified"]);
  expect(proof.code).toBe(0);
  expect(proof.j.review.verification).toMatchObject({ id: v.id, verified: true, blockers: [] });

  // Step 3: the two records, in the store and as `capcomd evidence list` shows them.
  const records = evidenceStore().listRecords(run, { vfyId: v.id });
  const command = records.find((r) => r.verifier.name === "command")!;
  const red = records.find((r) => r.verifier.name === "red-green")!;
  expect(command).toMatchObject({ outcome: "pass", origin: "runner", recipe: { command: CHECK } });
  expect(red).toMatchObject({ outcome: "pass", origin: "runner", sensitivity: { kind: "red_green" }, reach: { units: 1 }, recipe: { command: "sh check.sh tests/p.t", overlay: { paths: ["tests/p.t"] } } });
  expect(red.sensitivity.detail).toContain("p > is good");
  expect(red.artifacts.map((a) => a.name).sort()).toEqual(["green.txt", "red.txt"]);
  expect(red.excerpt).toContain("(fail) p > is good");
  const list = await capcomd(["evidence", "list", run, "--vfy", v.id], { ...w.env, PWD: w.dir });
  expect(list.stdout).toMatch(/pass\s+R\s+command\s/);
  expect(list.stdout).toMatch(/pass\s+RD\s+red-green\s/);
  const told = (await eventsOf(run, v.id)).filter((e) => e.type === "EVIDENCE_RECORDED").map((e) => e.data.verifier.name);
  expect(told).toContain("red-green");

  // Step 2: asked again (the same key: nothing runs twice), as a person reads it: the claim and the decision line.
  const said = await capcomd(["verify", run, ...args], { ...w.env, PWD: w.dir });
  expect(said.code).toBe(0);
  expect(said.stdout).toContain(`${v.id}: passed`);
  expect(said.stdout).toMatch(/fails_without_change: pass \(reproduced, discriminating\)/);
  expect(said.stdout).toMatch(/decision: allow \(shadow/);
  expect(evidenceStore().listRecords(run, { vfyId: v.id })).toHaveLength(records.length);

  // --claim fails_without_change with --params is the long form of --red.
  const long = await verify(run, ["--ref", branch, "--checks", CHECK, "--claim", "fails_without_change:p", "--params", JSON.stringify({ command: "sh check.sh tests/p.t" }), "--key", "v-claim"]);
  expect(claim(long, "fails_without_change", "p")).toMatchObject({ outcome: "pass", strengths: ["reproduced", "discriminating"] });

  // A verify without --red: no such claim, no such record, and what it prints has no decision line.
  const plain = await verify(run, ["--ref", branch, "--checks", CHECK, "--key", "v-plain"]);
  expect(plain).toMatchObject({ state: "passed", result: { outcome: "passed" } });
  expect(claim(plain, "fails_without_change")).toBeUndefined();
  expect(evidenceStore().listRecords(run, { vfyId: plain.id }).map((r) => r.verifier.name)).not.toContain("red-green");
  const quiet = await capcomd(["verify", run, "--ref", branch, "--checks", CHECK, "--key", "v-plain"], { ...w.env, PWD: w.dir });
  expect(quiet.stdout).not.toContain("decision");
  expect(quiet.stdout).not.toContain("fails_without_change");
}, 240_000);

test("pilot step 6: the test made trivially true: red-green fails with `passes without the change`", async () => {
  const run = await newRun(w);
  const branch = await pushed("fix-trivial", { "src/p.txt": "good\n", "tests/p.t": TRIVIAL });
  const v = await verify(run, ["--ref", branch, "--checks", CHECK, "--red", "sh check.sh tests/p.t", "--key", "v-trivial"]);
  expect(claim(v, "fails_without_change")).toMatchObject({ outcome: "fail", strengths: [] });
  expect(claim(v, "fails_without_change").reasons[0]).toContain("passes without the change");
  const red = evidenceStore().listRecords(run, { vfyId: v.id }).find((r) => r.verifier.name === "red-green")!;
  expect(red).toMatchObject({ outcome: "fail", sensitivity: { kind: "none" } });
  // Shadow mode, and the built-in rules do not require the claim: the verification's state is its checks'.
  expect(v).toMatchObject({ state: "passed", result: { checks: { passed: true } } });
  expect(claim(v, "checks_pass", "default")).toMatchObject({ outcome: "pass" });
  // A caller explicitly requested this claim. Even a shadow pass cannot certify it.
  const proof = await w.cj(["run", "review", run, "--brief", "--vfy", v.id, "--require-verified"]);
  expect(proof.code).toBe(1);
  expect(proof.j.review.verification).toMatchObject({ id: v.id, verified: false });
  expect(proof.j.review.verification.blockers).toContain("unproven_claim");
}, 180_000);

test("pilot step 7, the red-green half: the runner missing: fails_without_change is not_run/upstream_failed, outcome inconclusive", async () => {
  const run = await newRun(w);
  const branch = await pushed("fix-norunner", { "src/p.txt": "good\n", "tests/p.t": REAL });
  const missing = "capcomd-no-such-program test";
  const v = await verify(run, ["--ref", branch, "--checks", missing, "--red", missing, "--key", "v-norunner"]);
  expect(v).toMatchObject({ state: "failed", result: { pass: false, outcome: "inconclusive", checks: { passed: false, kind: "environment" } } });
  expect(claim(v, "checks_pass", "default")).toMatchObject({ outcome: "inconclusive", cause: "environment", required: true });
  expect(claim(v, "fails_without_change")).toMatchObject({ outcome: "not_run", cause: "upstream_failed" });
  expect(evidenceStore().listRecords(run, { vfyId: v.id }).map((r) => r.verifier.name)).not.toContain("red-green");
}, 180_000);

test("row 5 at the front door: a --red command that is no check and no allowed narrowing is refused, and nothing starts", async () => {
  const run = await newRun(w);
  const branch = await pushed("fix-refused", { "src/p.txt": "good\n", "tests/p.t": REAL });
  for (const command of ["rm -rf /", "sh check.sh tests/p.t; rm -rf /"]) {
    const r = await w.cj(["verify", run, "--ref", branch, "--checks", CHECK, "--red", command, "--key", "v-refused"]);
    expect(r.code).not.toBe(0);
    expect(r.j.error).toMatchObject({ code: "usage" });
    expect(`${r.stdout}\n${r.stderr}`).toContain("isn't one of the run's checks or an allowed narrowing of one");
  }
  expect((await trajectory(w, run)).filter((e) => e.type.startsWith("VERIFY"))).toEqual([]);
  expect(evidenceStore().listRecords(run)).toEqual([]);
}, 120_000);

test("row 7 with an agent's ref: verify --ref <agent> --red answers a fails_without_change verdict for the agent's branch", async () => {
  const run = await newRun(w);
  // The scripted worker writes one file: a test that is true on the base too, so the verdict is a `fail` that names why.
  const sp = await w.cj(["spawn", run, "--profile", "worker", "--task", "add a test", "--key", "red-agent", "--contract", JSON.stringify({ script: `FILE=tests/agent.t CONTENT='agent > has a readme|README.md|# fixture' ${w.script("worker", WORKER)}` })]);
  const agent = sp.j.agentId as string;
  expect(agent).toMatch(/^agt-/);
  expect((await waitAll(w, run, [agent])).agents[0].status).toBe("done");
  const v = await verify(run, ["--ref", agent, "--checks", CHECK, "--red", "sh check.sh tests/agent.t", "--key", "v-agent"]);
  expect(v.agentId).toBe(agent);
  expect(v.result.asked).toEqual([{ kind: "fails_without_change", key: "", claimId: claim(v, "fails_without_change").claimId }]);
  expect(claim(v, "fails_without_change")).toMatchObject({ outcome: "fail", strengths: [] });
  expect(claim(v, "fails_without_change").reasons[0]).toContain("passes without the change");
  const red = evidenceStore().listRecords(run, { vfyId: v.id }).find((r) => r.verifier.name === "red-green")!;
  expect(red.recipe).toMatchObject({ command: "sh check.sh tests/agent.t", overlay: { paths: ["tests/agent.t"] } });
}, 180_000);

test("capcomd_verify's `red` (the MCP tool) is --red: the same claim, and the same refusal before anything starts", async () => {
  // A run with one named check: a driver names a check, it never writes one. `red` is that check's command as it is.
  const run = (await w.cj(["run", "new", "--budget", "usd=10,turns=400,wallSeconds=3600", "--checks-set", `unit=${CHECK}`, "--key", `scn-mcp-${Date.now()}`])).j.runId as string;
  const branch = await pushed("fix-mcp", { "src/p.txt": "good\n", "tests/p.t": REAL });
  const mcp = new Client({ name: "verify-red-test", version: "0.0.1" });
  await mcp.connect(new StdioClientTransport({ command: "bun", args: [join(import.meta.dir, "..", "..", "src", "cli", "index.ts"), "mcp"], cwd: w.dir, stderr: "ignore", env: { ...process.env, ...w.env } as Record<string, string> }));
  try {
    const call = async (args: Record<string, unknown>) => { const r: any = await mcp.callTool({ name: "capcomd_verify", arguments: args }); return { isError: !!r.isError, text: String(r.content?.[0]?.text ?? "") }; };
    const refused = await call({ runId: run, ref: branch, check: "unit", red: "rm -rf /", key: "m-refused" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("isn't one of the run's checks or an allowed narrowing of one");
    expect((await trajectory(w, run)).filter((e) => e.type.startsWith("VERIFY"))).toEqual([]);
    // The named check's own command: it runs (green is the check's kept pass, red is run), and the answer names the claim.
    let v: any;
    for (let i = 0; i < 3 && (!v || v.state === "running"); i++) {
      const done = await call({ runId: run, ref: branch, check: "unit", red: CHECK, key: "m-red", timeoutMs: 50_000 });
      expect(done).toMatchObject({ isError: false });
      v = JSON.parse(done.text);
    }
    expect(v.result.asked).toMatchObject([{ kind: "fails_without_change", key: "" }]);
    expect((v.result.claims as any[]).find((c) => c.claimId === v.result.asked[0].claimId)).toMatchObject({ outcome: "pass", strengths: ["reproduced", "discriminating"] });
  } finally { await mcp.close(); }
}, 180_000);
