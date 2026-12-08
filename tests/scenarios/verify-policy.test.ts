// WP-09, the pilot cut (docs/specs/verification-layer/work-packages/wave-1.md), row 1 and `run new`: the policy file
// of the run's base is pinned when the run starts (kv `_policy`), a worker's merge that changes the file on the goal
// branch changes nothing for the run, and an agent's token can't write the pin. Also: a retry keeps the pin, an invalid
// file refuses `run new`, and a run whose repository doesn't answer still starts, with the default policy and why.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { world, spawnRoot, waitAll, WORKER, type World } from "./harness";
import { capcomd } from "../helpers/engine";
import { DEFAULT_POLICY, Policy } from "../../src/verification/policy-types";
import { runPolicy } from "../../src/verification/policy";

const A = { version: 1, mode: "shadow", rules: [{ id: "always", when: {}, require: [{ claim: "checks_pass", key: "unit" }] }], narrow: { unit: "^bun test --isolate [\\w./-]+$" } };
const B = { version: 1, mode: "shadow", rules: [] };
const GOAL = "capcomd/scn-policy";
const BUDGET = ["--budget", "usd=10,turns=400,wallSeconds=3600"];

let w: World;
/** Put `.capcomd/verify.json` with `text` on `branch` of the remote (cut from main when new). */
async function policyOn(repo: World["repo"], branch: string, text: string) {
  const g = repo.seed;
  await g.ok(["checkout", "-q", "-B", branch, "main"]);
  mkdirSync(join(g.cwd, ".capcomd"), { recursive: true });
  writeFileSync(join(g.cwd, ".capcomd/verify.json"), text);
  await g.ok(["add", "-f", ".capcomd/verify.json"]);
  await g.ok(["commit", "-q", "-m", `policy on ${branch}`]);
  await g.ok(["push", "-q", "-f", "origin", branch]);
  await g.ok(["checkout", "-q", "main"]);
}

beforeAll(async () => {
  w = await world("verify-policy", {}, { envFor: async (repo) => { await policyOn(repo, "dev", JSON.stringify(A)); await policyOn(repo, "broken", JSON.stringify({ ...A, mode: "strict" })); return {}; } });
}, 120_000);
afterAll(async () => { await w?.stop(); });

test("row 1: the run keeps its base's policy after a worker's merge changed the file on the goal branch; an agent can't write _policy", async () => {
  const key = `policy-${Date.now()}`;
  const start = ["run", "new", ...BUDGET, "--key", key, "--goal", "Loosen the policy", "--goal-branch", GOAL, "--base", "dev"];
  const r = await w.cj(start);
  expect(r.code).toBe(0);
  const run = r.j.runId as string;
  const dev = (await w.repo.sha("dev"))!;
  const pin = (await w.cj(["kv", "get", run, "_policy"])).j;
  expect(pin.value).toMatchObject({ policy: Policy.parse(A), base: { branch: "dev", sha: dev } });
  expect(pin.value.source).toMatch(/^[0-9a-f]{40}$/);
  expect(pin.writer).toBe("operator");
  expect(await runPolicy(run)).toEqual(Policy.parse(A));

  // A worker writes policy B; the planner verifies and merges it onto the goal branch, then tries to write the pin.
  const content = JSON.stringify(JSON.stringify(B)); // a JSON string, so $S/json keeps the file's text as text
  writeFileSync(join(w.dir, "b.json"), content);
  const worker = w.script("policy-worker", `
data=$($S/json file="$($S/json path=.capcomd/verify.json content="$(cat ${JSON.stringify(join(w.dir, "b.json"))})")" spent="$($S/json turns=1)")
capcomd result --summary "wrote policy B" --data "$data" >/dev/null`);
  const planner = w.script("policy-planner", `
id=$(capcomd spawn --profile worker --task "loosen .capcomd/verify.json" --key b --budget turns=10 --children.maxChildren=0 --contract "$($S/json script="${worker}")" | $S/jget agentId)
capcomd await $id >/dev/null
v=$(capcomd verify --ref $id --key v-b)
m=$(capcomd merge --ref $id --require "$(echo "$v" | $S/jget id)" --key m-b)
echo "merge b: $(echo "$m" | $S/jget state)"
capcomd kv put _policy '${JSON.stringify({ policy: B, source: "default", base: null })}'; echo "put rc=$?"
capcomd kv del _policy; echo "del rc=$?"
capcomd result --summary "done" >/dev/null`);
  const root = await spawnRoot(w, run, "planner", planner, { task: "plan", args: ["--key", "planner"] });
  expect((await waitAll(w, run, [root])).agents[0].status).toBe("done");
  const logs = (await w.cj(["logs", run, root])).j.lines.map((l: any) => l.line).join("\n");
  expect(logs).toMatch(/merge b: merged/);
  expect(logs).toMatch(/kv → error forbidden: kv key "_policy" is reserved/);
  expect(logs).toMatch(/put rc=[1-9]/);
  expect(logs).toMatch(/del rc=[1-9]/);

  // B is on the goal branch now; the run's policy is still A.
  await w.repo.seed.ok(["fetch", "-q", "origin"]);
  expect(JSON.parse(await w.repo.seed.ok(["show", `origin/${GOAL}:.capcomd/verify.json`]))).toEqual(B);
  expect(await runPolicy(run)).toEqual(Policy.parse(A));
  expect((await w.cj(["kv", "get", run, "_policy"])).j).toMatchObject({ version: pin.version, value: { base: { sha: dev } } });

  // A retry of `run new` (same key) after the base moved keeps the first pin.
  await policyOn(w.repo, "dev2", JSON.stringify(B));
  await w.repo.seed.ok(["push", "-q", "-f", "origin", "dev2:dev"]);
  const again = await w.cj(start);
  expect(again.j?.runId ?? run).toBe(run);
  expect(await runPolicy(run)).toEqual(Policy.parse(A));
  expect((await w.cj(["kv", "get", run, "_policy"])).j.version).toBe(pin.version);
}, 120_000);

test("row 2 at run start: a base without the file pins the built-in default, from the repository's default target", async () => {
  const r = await w.cj(["run", "new", ...BUDGET, "--key", `policy-none-${Date.now()}`]);
  expect(r.code).toBe(0);
  const pin = (await w.cj(["kv", "get", r.j.runId, "_policy"])).j.value;
  expect(pin).toEqual({ policy: DEFAULT_POLICY, source: "default", base: { branch: "trunk", sha: (await w.repo.sha("trunk"))! } });
  expect(await runPolicy(r.j.runId)).toEqual(DEFAULT_POLICY);
}, 60_000);

test("an invalid policy file on the base refuses run new, naming the JSON pointer", async () => {
  const key = `policy-bad-${Date.now()}`;
  const r = await w.cj(["run", "new", ...BUDGET, "--key", key, "--target", "broken"]);
  expect(r.code).not.toBe(0);
  expect(`${r.stdout}\n${r.stderr}`).toContain(".capcomd/verify.json: /mode");
  expect(r.j.error).toMatchObject({ code: "config", reason: "policy" });
}, 60_000);

test("run new still works when the repository doesn't answer and there is no policy file: the default, with a note", async () => {
  const x = await capcomd(["run", "new", ...BUDGET, "--key", `policy-offline-${Date.now()}`, "--json"], { ...w.env, PWD: w.dir, CAPCOMD_REPO: join(w.repo.root, "unreachable.git") });
  expect(x.code).toBe(0);
  const run = JSON.parse(x.stdout.trim().split("\n").pop()!).runId as string;
  const pin = (await w.cj(["kv", "get", run, "_policy"])).j.value;
  expect(pin).toMatchObject({ policy: DEFAULT_POLICY, source: "default", base: null });
  expect(pin.note).toMatch(/couldn't read/);
  expect(await runPolicy(run)).toEqual(DEFAULT_POLICY);
}, 60_000);
