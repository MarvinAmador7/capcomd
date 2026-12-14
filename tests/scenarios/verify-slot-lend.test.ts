// An agent that waits for its own verify or check lends that check its machine slot (src/actors/verifier.ts
// checkSlot): the agent holds a slot while it waits, so a check that waited for another one could deadlock with it.
// Here every slot of the place (the fakes', two) is held by an agent that waits for its check: a router for the verify
// of its finished child, and another root agent for its check of trunk. Each check runs on its asker's slot, at once,
// and both pass; none waits for a slot that only its own asker could give back.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { PROFILES, world, newRun, spawnRoot, waitAll, WORKER, type World } from "./harness";

let w: World;
let dir: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "capcomd-verify-slot-lend-"));
  const agents = join(dir, "agents.json");
  writeFileSync(agents, JSON.stringify({ ...PROFILES, agents: { ...PROFILES.agents, router: { ...PROFILES.agents.planner, toolMode: "orchestrate" } } }));
  // Two slots (2 GB at 1 GB per agent), and a slot wait short enough that a deadlock shows as its expiry (6 s).
  w = await world("verify-slot-lend", { CAPCOMD_AGENTS_FILE: agents, CAPCOMD_TEST_COMMAND: "echo check-ran-$CAPCOMD_TASK_ID", CAPCOMD_FAKE_MEMORY_MB: "2048", CAPCOMD_ADMIT_RETRY_MS: "300", CAPCOMD_CHECK_SLOT_POLL_MS: "200", CAPCOMD_CHECK_SLOT_WAIT_MS: "6000" });
}, 120_000);
afterAll(async () => {
  try { await w?.stop(); } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
});

test("every slot held by an agent waiting for its own verify or check: each check runs on its asker's slot", async () => {
  const run = await newRun(w);
  const rReady = join(dir, "router-ready"), cReady = join(dir, "checker-ready");
  const worker = w.script("worker", WORKER);
  // The router's child runs on the second slot and ends; then the checker takes that slot, and both ask at once.
  const router = w.script("router", `W=${JSON.stringify(worker)}
a=$(capcomd spawn --profile worker --task "write a" --key a --children.maxChildren=0 --contract "$($S/json script="FILE=src/a.txt CONTENT=a $W")" | $S/jget agentId)
capcomd await $a >/dev/null || exit 1
touch ${rReady}
while [ ! -e ${cReady} ]; do sleep 0.2; done
v=$(capcomd verify --ref $a --key v-lend)
echo "lend-verify-state: $(printf "%s" "$v" | $S/jget state)"
echo "lend-verify-reason: $(printf "%s" "$v" | $S/jget result.checks.reason)"
echo "lend-verify-output: $(printf "%s" "$v" | $S/jget result.checks.output)"
capcomd result --summary routed >/dev/null`);
  // A planner (it lands a file of its own, so it ends done) asks for a check of trunk.
  const checker = w.script("checker", `W=${JSON.stringify(worker)}
while [ ! -e ${rReady} ]; do sleep 0.2; done
touch ${cReady}
c=$(capcomd check trunk --key c-lend)
echo "lend-check-pass: $(printf "%s" "$c" | $S/jget result.pass)"
echo "lend-check-text: $(printf "%s" "$c" | $S/jget result.text)"
FILE=src/c.txt CONTENT=c SUMMARY=checked $W`);
  const r = await spawnRoot(w, run, "router", router);
  for (let i = 0; i < 900 && !existsSync(rReady); i++) await sleep(100);
  expect(existsSync(rReady)).toBe(true);
  const c = await spawnRoot(w, run, "planner", checker);
  const t0 = Date.now();
  const done = (await waitAll(w, run, [r, c])).agents;
  const logsOf = async (id: string) => (await w.cj(["logs", run, id])).j.lines.map((l: any) => l.line).join("\n");
  const [rl, cl] = [await logsOf(r), await logsOf(c)];
  if (done.some((a: any) => a.status !== "done")) console.log(rl, cl, JSON.stringify(done.map((a: any) => [a.agentId, a.status, a.result?.error])));
  expect(rl).toContain("lend-verify-state: passed");
  expect(rl).toMatch(/lend-verify-output: check-ran-/);
  expect(cl).toContain("lend-check-pass: true");
  expect(cl).toMatch(/lend-check-text: checks ran on trunk at [0-9a-f]{12}: pass/);
  // Neither waited out the slot wait (6 s each): they ran on the slots their askers held.
  expect(Date.now() - t0).toBeLessThan(60_000);
  expect(done.map((a: any) => a.status)).toEqual(["done", "done"]);
}, 180_000);
