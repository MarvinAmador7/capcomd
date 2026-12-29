// Plugin API §16.1 (ADR-024 `tools.mode`): an orchestrate agent works through the agents it spawns and has no work of
// its own. A scripted router (toolMode: orchestrate) spawns a worker, verifies and merges it; after it finishes, the
// operator's verify and merge of the router's own ref are refused (from its VM its ref is outside its subtree anyway).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { PROFILES, world, newRun, spawnRoot, waitAll, WORKER, type World } from "./harness";

let w: World;
let profileDir: string;
beforeAll(async () => {
  profileDir = mkdtempSync(join(tmpdir(), "capcomd-scn-orchestrate-"));
  const agents = join(profileDir, "agents.json");
  const router = { ...PROFILES.agents.planner, toolMode: "orchestrate" };
  writeFileSync(agents, JSON.stringify({ ...PROFILES, agents: {
    ...PROFILES.agents, router, "codex-router": { ...router, provider: "codex" },
  } }));
  w = await world("orchestrate", { CAPCOMD_AGENTS_FILE: agents });
}, 120_000);
afterAll(async () => {
  try { await w?.stop(); } finally {
    if (profileDir) rmSync(profileDir, { recursive: true, force: true });
    if (w?.repo.root) rmSync(w.repo.root, { recursive: true, force: true });
    if (w?.dir) rmSync(w.dir, { recursive: true, force: true });
  }
});

test("an orchestrate agent's own ref is never verified or merged; its children's work lands", async () => {
  const run = await newRun(w);
  const worker = w.script("worker", WORKER);
  const router = w.script("router", `W=${JSON.stringify(worker)}
id=$(capcomd spawn --profile worker --task "write a" --key a --budget turns=5 --children.maxChildren=0 --contract "$($S/json script="FILE=src/a.txt CONTENT=a $W")" | $S/jget agentId)
capcomd await $id >/dev/null || exit 1
v=$(capcomd verify --ref $id --key v-a)
capcomd merge --ref $id --require "$(echo "$v" | $S/jget id)" --key m-a | $S/jget state
capcomd result --summary routed >/dev/null`);
  const root = await spawnRoot(w, run, "router", router);
  const done = (await waitAll(w, run, [root])).agents[0];
  const logs = (await w.cj(["logs", run, root])).j.lines.map((l: any) => l.line).join("\n");
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  // The worker's change merged.
  expect(logs).toMatch(/^merged$/m);

  // The operator is refused, for a verify and for an unverified merge.
  const v = await w.cj(["verify", run, "--ref", root]);
  expect(v.code).not.toBe(0);
  expect(`${v.stdout}${v.stderr}`).toContain("an orchestrate agent has no work of its own");
  const m = await w.cj(["merge", run, "--ref", root, "--operator"]);
  expect(m.code).not.toBe(0);
  expect(`${m.stdout}${m.stderr}`).toContain("an orchestrate agent has no work of its own");
}, 120_000);

test("a Codex router waiting on A can answer B and start C while A is still running", async () => {
  const run = await newRun(w);
  const slow = w.script("slow", 'while [ ! -f "$S/release" ]; do sleep 0.1; done\n' + WORKER);
  const asking = w.script("asking", `
while [ ! -f "$S/ask" ]; do sleep 0.1; done
capcomd ask "Which time source?" --recommend "event time" --why "both exist" --key clock >/dev/null
while [ ! -f "$S/release" ]; do sleep 0.1; done
${WORKER}`);
  const worker = w.script("fresh", WORKER);
  const router = w.script("interrupt", `
a=$(capcomd spawn --profile worker --task slow --key slow --contract "$($S/json script=${JSON.stringify(slow)})" | $S/jget agentId)
b=$(capcomd spawn --profile worker --task decision --key decision --contract "$($S/json script=${JSON.stringify(asking)})" | $S/jget agentId)
out=$(capcomd wait-any "$a" --timeout-ms 15000)
after=$(echo "$out" | $S/jget inbox.after)
msgs=$(capcomd inbox --after "$after")
answer=$(capcomd answer "$b" --recommended | $S/jget answer)
c=$(capcomd spawn --profile worker --task fresh --key fresh --contract "$($S/json script=${JSON.stringify(worker)})" | $S/jget agentId)
status=$(capcomd status "$a" | $S/jget agents.0.status)
touch "$S/release"
capcomd await "$a" "$b" "$c" >/dev/null
capcomd result --summary responsive --data "$($S/json wait="$out" msgs="$msgs" answer="$answer" c="$c" slow="$status")" >/dev/null`);
  const root = await spawnRoot(w, run, "codex-router", router);
  const scope = (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
  try {
    // Signal B only once the wait on A is registered. No timing guess about agent startup.
    const deadline = Date.now() + 45_000;
    while (!(await scope.listAwaits({})).some(edge => edge.waiter === root)) {
      if (Date.now() > deadline) throw new Error("router did not start waiting");
      await Bun.sleep(100);
    }
    writeFileSync(join(w.dir, "s", "ask"), "");
    const done = (await waitAll(w, run, [root])).agents[0];
    const data = done.result.data;
    expect(data.wait).toMatchObject({ done: false, interrupted: "inbox", inbox: { after: 0 } });
    expect(data.wait.timeout).toBeUndefined();
    expect(JSON.stringify(data.wait)).not.toContain("Which time source?");
    expect(data.msgs.messages[0].seq).toBe(data.wait.inbox.seq);
    expect(data.msgs.messages[0].body.text).toContain("Which time source?");
    expect(data.answer).toBe("event time");
    expect(data.c).toMatch(/^agt-/);
    expect(data.slow).toBe("running");
    expect(await scope.listAwaits({})).toHaveLength(0);
  } finally {
    writeFileSync(join(w.dir, "s", "release"), "");
  }
}, 120_000);
