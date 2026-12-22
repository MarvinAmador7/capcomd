import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { world, newRun, spawnRoot, waitAll, type World } from "./harness";

let w: World;
beforeAll(async () => {
  w = await world("contracts", { CAPCOMD_STRICT_EVENTS: "1" });
}, 120000);
afterAll(async () => {
  if (!w) return;
  try {
    await w.stop();
  } finally {
    for (const dir of [w.repo.root, w.dir]) rmSync(dir, { recursive: true, force: true });
  }
}, 60000);

async function cli(args: string[], fail = false) {
  const r = await w.cj(args);
  if (!r.j || (r.code !== 0) !== fail) throw new Error(JSON.stringify({ args, ...r }));
  return r.j;
}
const data = (x: unknown) => ["--data", JSON.stringify(x)];
const item = (task: string) => ({
  task,
  title: "Login",
  workers: ["driver"],
  outcomes: [
    { id: "sample", expect: "One valid example" },
    { id: "live", expect: "Real response" },
  ],
});
const current = { outcome: "sample", revision: 1 };

test("atomic plans, bounded resume, independent handoff, restart and revocation", async () => {
  const run = await newRun(w);
  const plan = (...tasks: unknown[]) => ["task", "plan", run, ...data({ version: 2, tasks }), "--key", "batch"];
  const a = { ...item("wrk-api"), workers: ["driver", "agt-lead"], peers: ["agt-peer"] },
    b = { ...item("wrk-ui"), outcomes: [{ id: "ui", expect: "Show error", requires: ["wrk-api.sample"] }] };
  await cli(plan({ ...a, after: ["wrk-ui"] }, b), true);
  expect((await cli(["task", "work", run])).tasks).toEqual([]);
  const first = await cli(plan(a, b));
  expect(first.tasks).toHaveLength(2);
  await cli(plan(a), true);
  const brief = await cli(["task", "work", run, "--brief", "--next", "claim"]);
  expect(brief.tasks).toEqual([{ taskId: a.task, title: a.title, cursor: first.tasks[0].cursor, status: "open", next: ["claim"] }]);
  expect(brief.untrusted).toBe(true);
  expect(brief.cursor).toBe(first.tasks[1].cursor);
  expect(brief.more).toBe(false);
  await cli(["task", "work", run, "--next", "typo"], true);
  const page = await cli(["task", "work", run, "--limit", "1"]);
  expect(page.more).toBe(true);
  expect((await cli(["task", "work", run, "--since-seq", String(page.cursor)])).tasks[0].taskId).toBe(b.task);
  const task = (verb: string, fields: unknown, fail = false) => cli(["task", verb, run, a.task, ...data(fields)], fail);
  await task("claim", {});
  await task("need", { ...current, epoch: 1, ask: "Circular?", source: "wrk-ui.ui" }, true);
  const leased = await cli(["task", "work", run, "--brief", "--next", "claim", "--holder", "agt-lead"]);
  expect(leased.tasks).toEqual([]);
  expect(leased.refreshAt).toBeGreaterThan(Date.now());
  const second = await task("need", { outcome: "live", revision: 1, epoch: 1, ask: "Example date?", to: "agt-peer" });
  const peer = await cli(["task", "work", run, "--holder", "agt-peer"]);
  const addressed = await cli(["task", "work", run, "--holder", "agt-peer", "--brief", "--next", "respond"]);
  expect(addressed.tasks).toEqual([{ taskId: a.task, cursor: second.cursor, next: ["respond"] }]);
  expect(peer.tasks[0].requests[0].need).toBe(second.need);
  expect(peer.tasks[0].outcomes).toBeUndefined();
  await cli(["task", "history", run, a.task, "--holder", "agt-peer"], true);
  const restricted = await cli(["task", "match", run, a.task, "--holder", "agt-peer", ...data({ capabilities: ["browser"] })], true);
  expect(restricted.error.reason).toBe("board_forbidden");
  const n = await task("need", { outcome: "live", revision: 1, epoch: 1, ask: "Which host?" });
  const r = await task("respond", { outcome: "live", revision: 1, need: n.id, text: "staging" });
  await task("submit", { outcome: "live", revision: 1, epoch: 1, artifact: "blocked" }, true);
  const sub = await task("submit", { ...current, epoch: 1, artifact: "fixture.json" });
  const decisions = await cli(["task", "work", run, "--brief", "--next", "decision"]);
  expect(decisions.tasks).toMatchObject([{ taskId: a.task, decisions: { count: 2, outcomes: 2 } }]);
  expect(decisions.tasks[0].decisions.items).toContainEqual(expect.objectContaining({ submission: sub.id, required: "reason" }));
  await task("accept", { ...current, submission: sub.id, reason: "compared fields" });
  await cli(["task", "done", run, a.task, "--holder", "driver", "--epoch", "1"], true);
  const scope = async () => (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
  const pre = (await task("show", {})).task;
  const filter = { kind: "events", types: ["TASK_CHANGED"], workId: a.task, after: pre.cursor };
  const arm = { agentId: "agt-lead", filter, at: Date.now() + 180000, key: "reply" };
  expect((await (await scope()).wakeArm(arm)).wake.state).toBe("armed");
  await w.restart();
  expect(await cli(plan(a, b))).toEqual(first);
  const mcp = new Client({ name: "board-test", version: "1" }, { capabilities: {} });
  try {
    await mcp.connect(
      new StdioClientTransport({
        command: "bun",
        args: [join(import.meta.dir, "../../src/cli/index.ts"), "mcp"],
        cwd: w.dir,
        stderr: "ignore",
        env: { ...process.env, ...w.env } as Record<string, string>,
      }),
    );
    const queue: any = await mcp.callTool({
      name: "capcomd_task", arguments: { runId: run, action: "work", data: { brief: true, next: "decision" } },
    });
    expect(JSON.parse(queue.content[0].text).tasks).toMatchObject([{ taskId: a.task, decisions: {
      count: 1, items: [{ actions: ["resolve"], need: n.id, offer: r.offer }],
    } }]);
    const delta: any = await mcp.callTool({
      name: "capcomd_task",
      arguments: { runId: run, action: "work", data: { brief: true, next: "claim", since: brief.cursor } },
    });
    const changed = JSON.parse(delta.content[0].text).tasks;
    expect(changed).toHaveLength(1);
    expect(changed[0].taskId).toBe(b.task);
    expect(changed[0].outcomes).toBeUndefined();
    const found: any = await mcp.callTool({
      name: "capcomd_task", arguments: { runId: run, action: "wait", data: { next: "claim", timeoutMs: 1000 } },
    });
    expect(JSON.parse(found.content[0].text)).toMatchObject({ changed: true, taskId: b.task });
    const acquired: any = await mcp.callTool({
      name: "capcomd_task", arguments: { runId: run, action: "take", key: "take-ui" },
    });
    expect(JSON.parse(acquired.content[0].text)).toMatchObject({ taken: true, task: { taskId: b.task, epoch: 1 } });
    const call: any = await mcp.callTool({ name: "capcomd_task", arguments: { runId: run, action: "show", task: b.task } });
    const outcome = JSON.parse(call.content[0].text).task.outcomes[0];
    expect(outcome.inputs[0].submission).toBe(sub.id);
    expect(outcome.submit.data.inputs).toEqual([sub.id]);
    expect(outcome.submit.required).toContain("inputs");
  } finally {
    await mcp.close();
  }
  const ui = (verb: string, fields: unknown) => cli(["task", verb, run, b.task, ...data(fields)]);
  const lease = await cli(["task", "take", run, "--key", "take-ui"]);
  const draft = (await ui("work", {})).tasks[0].outcomes[0].submit;
  expect(draft.data).toEqual({ outcome: "ui", revision: 1, inputs: [sub.id] });
  await cli(
    ["task", "submit", run, b.task, ...data({ outcome: "ui", revision: 1, epoch: 1, artifact: "view", inputs: ["wrong"] })],
    true,
  );
  const normalized = { action: "submit", task: b.task, epoch: lease.epoch, ...draft.data, artifact: "view" };
  const send = ["task", "submit", run, b.task, "--epoch", String(lease.epoch), "--key", "from-schema"];
  for (const mismatch of [{ action: "accept" }, { task: a.task }, { epoch: lease.epoch + 1 }, { epoch: String(lease.epoch) }]) {
    const error = await cli([...send, ...data({ ...normalized, ...mismatch })], true);
    expect(error.error.message).toContain("Conflicting data field");
  }
  const rendered = await cli([...send, ...data({ ...draft.data, artifact: "view" })]);
  expect(await cli([...send, ...data(normalized)])).toEqual(rendered);
  const decision = (await ui("show", {})).task.outcomes[0].accept;
  expect(decision.data.submission).toBe(rendered.id);
  expect(decision.required).toContain("reason");
  await ui("accept", { ...decision.data, reason: "reviewed" });
  const resumed = await scope();
  expect(await resumed.inbox({ agentId: "agt-lead" })).toHaveLength(0);
  const reply = [
    "task",
    "respond",
    run,
    a.task,
    "--holder",
    "agt-peer",
    "--key",
    "date",
    ...data({ outcome: "live", revision: 1, need: second.need, text: "ISO" }),
  ];
  const date = await cli(reply);
  expect(await cli(reply)).toEqual(date);
  expect((await resumed.wakeArm(arm)).wake.state).toBe("fired");
  expect((await resumed.wakeArm({ ...arm, key: "new-transport-id" })).replayed).toBe(true);
  expect(await resumed.inbox({ agentId: "agt-lead" })).toHaveLength(1);
  await task("resolve", { outcome: "live", revision: 1, need: second.need, offer: date.offer });
  await task("resolve", { outcome: "live", revision: 1, need: n.id, offer: r.id });
  await task("revise", { ...current, replacement: { id: "sample", expect: "Include timeout" }, reason: "new case" });
  expect((await ui("show", {})).task.outcomes[0]).toMatchObject({ revision: 2, state: "waiting" });
  expect((await task("show", {})).task.outcomes[1]).toMatchObject({ revision: 1, state: "ready" });
  expect((await task("history", { limit: 2 })).more).toBe(true);
}, 120000);

test("acceptance checks a live named receipt, the full commit and requirement revision", async () => {
  const run = (
    await cli(["run", "new", "--key", "evidence", "--checks-set", "unit=test -f schema.txt", "--checks-set", "other=true"])
  ).runId;
  const g = w.repo.seed;
  await g.ok(["checkout", "-q", "-B", "schema", "main"]);
  writeFileSync(join(g.cwd, "schema.txt"), "ok");
  await g.ok(["add", "schema.txt"]);
  await g.ok(["commit", "-qm", "candidate"]);
  await g.ok(["push", "-q", "origin", "schema"]);
  const commit = (await g.ok(["rev-parse", "HEAD"])).trim();
  const task = (action: string, fields: unknown, fail = false) => cli(["task", action, run, "wrk-schema", ...data(fields)], fail);
  const spec = { id: "sample", expect: "Schema", verify: { ref: "schema", target: "trunk", check: "unit" } };
  const prior = await spawnRoot(w, run, "planner", w.script("prior", 'capcomd result --summary "prepared"'));
  await waitAll(w, run, [prior]);
  await cli(["task", "plan", run, "--holder", prior, ...data({ version: 2, tasks: [{ ...item("wrk-schema"), outcomes: [spec] }] })]);
  await task("claim", {});
  const draft = (await task("work", {})).tasks[0].outcomes[0].submit;
  expect(draft.required).toEqual(["outcome", "revision", "artifact", "commit"]);
  const sub = await task("submit", { ...draft.data, epoch: 1, artifact: "schema.txt", commit });
  const decision = (await task("show", {})).task.outcomes[0].accept;
  expect(decision.required).toContain("vfy");
  const accept = decision.data;
  expect(accept.submission).toBe(sub.id);
  await task("accept", { ...accept, reason: "trust me" }, true);
  const verify = (check: string) => cli(["verify", run, "--ref", "schema", "--check", check, "--key", check]);
  const recover = (vfy?: string) => task("recover", { outcome: "sample", vfy });
  const before = await task("history", {});
  expect(await recover()).toMatchObject({ action: "verify", verify: { ref: "schema", check: "unit", target: "trunk" } });
  expect(await task("history", {})).toEqual(before);
  const wrong = (await verify("other")).id;
  await task("accept", { ...accept, vfy: wrong }, true);
  expect(await recover(wrong)).toMatchObject({ action: "select_verification", vfy: null });
  expect((await recover()).action).toBe("verify");
  const vfy = (await verify("unit")).id;
  const ready = await recover();
  expect(ready).toMatchObject({ action: "accept", vfy, commit, blockers: [], accept: { data: { ...accept, vfy } } });
  expect(ready.timeline.at(-1).action).toBe("submit");
  // A new planner with exactly the same profile starts without the previous
  // owner's authority. Transfer after verification and restart before review.
  const next = await spawnRoot(w, run, "planner", w.script("next", "exit 0"), { args: ["--no-start"] });
  const decide = (holder: string, fields: unknown, fail = false) =>
    cli(["task", "accept", run, "wrk-schema", "--holder", holder, ...data(fields)], fail);
  await decide(next, ready.accept.data, true);
  const preview = await task("transfer", { to: next, reason: "Continue review" });
  expect(preview).toMatchObject({ preview: true, from: prior, to: next, count: 1 });
  const send = ["task", "transfer", run, "wrk-schema", ...data(preview.confirm.data), "--key", "handoff"];
  const receipt = await cli(send);
  await w.restart();
  expect(await cli(send)).toEqual(receipt);
  await decide(prior, ready.accept.data, true);
  const pending = (agent: string) => cli(["task", "work", run, "--holder", agent, "--brief", "--next", "decision"]);
  expect((await pending(prior)).tasks).toHaveLength(0);
  expect((await pending(next)).tasks).toMatchObject([{ taskId: "wrk-schema", decisions: {
    items: [{ submission: accept.submission, required: "vfy" }],
  } }]);
  await decide(next, { ...accept, vfy: wrong }, true);
  expect((await cli(["task", "work", run, "--holder", next, "--next", "accept"])).tasks[0].taskId).toBe("wrk-schema");
  expect((await decide(next, ready.accept.data)).status).toBe("done");
  expect((await pending(next)).tasks).toHaveLength(0);
  await task("recover", { outcome: "sample" }, true);
  expect((await task("show", {})).task.outcomes[0].accepted.receipt).toMatchObject({ commit, id: vfy, check: "unit" });
  await task("revise", { ...current, replacement: { ...spec, publishTo: ["driver"] }, reason: "recheck" });
  await task("claim", {});
  const again = await task("submit", { ...current, revision: 2, epoch: 2, artifact: "schema.txt", commit });
  await task("accept", { ...current, revision: 2, submission: again.id, vfy, ruling: "v2" }, true);
  expect(await recover()).toMatchObject({ action: "verify", blockers: ["stale_verification"] });
  await task("claim", {}, true);
  const stats = ["task", "stats", run, ...data({ scope: "run" })];
  const summary = await cli(stats);
  expect(await cli(stats)).toEqual(summary);
  expect(summary).toMatchObject({
    scope: "run",
    effort: { claims: 2, firstClaims: 1, claimFailures: 1, submissions: 2, accepted: 1, verified: 1, recoveries: 5 },
    perAccepted: { calls: summary.effort.calls, boardBytes: summary.effort.boardBytes },
    verification: { attempts: 2, repeats: 0, repeatPasses: 0 },
  });
  expect(summary.effort.recoveryContextBytes).toBeGreaterThan(0);
  await cli(["verify", run, "--ref", "schema", "--check", "unit", "--key", "recheck"]);
  expect((await cli(stats)).verification).toMatchObject({ attempts: 3, repeats: 1, repeatPasses: 1 });

  // Same commit, new evidence requirement. Even a previously valid pass is too old.
  const previous = await recover();
  expect(previous.action).toBe("accept");
  const evidenceRequest = "Show the schema fixture";
  await task("reject", { ...current, revision: 2, submission: again.id, reason: "Missing example", evidenceRequest });
  const evidenceRef = "schema.txt";
  const repairDraft = (await task("show", {})).task.outcomes[0].submit.data;
  expect(repairDraft.repairOf).toBe(again.id);
  const fixed = await task("submit", { ...repairDraft, epoch: 2, artifact: "schema.txt", commit, evidenceRef });
  const stale = await task("recover", { vfy: previous.vfy });
  expect(stale).toMatchObject({ action: "verify", blockers: ["stale_verification"], repair: { request: evidenceRequest, evidenceRef } });
  expect(stale.accept).toBeUndefined();
  await task("accept", { ...current, revision: 2, submission: fixed.id, vfy: previous.vfy, ruling: "v2" }, true);
  const fresh = await cli(["verify", run, "--ref", "schema", "--check", "unit", "--key", "after-request"]);
  const reviewed = await task("recover", { vfy: fresh.id });
  expect(reviewed).toMatchObject({ action: "accept", repair: { request: evidenceRequest, evidenceRef } });
  expect(reviewed.accept.required).toEqual(["ruling"]);
  await task("accept", reviewed.accept.data, true);
  expect((await task("accept", { ...reviewed.accept.data, ruling: "v2" })).status).toBe("done");
}, 120000);

test("sandbox worker can wait across a response, retain a checkpoint and cannot grant itself owner powers", async () => {
  const run = await newRun(w);
  const agent = await spawnRoot(
    w,
    run,
    "worker",
    w.script(
      "client",
      `
set -e
for i in $(seq 1 300); do test -f "$S/start" && break; sleep .1; done
if capcomd task plan --data "$(printf '{"version":2,"tasks":[{"task":"wrk-intrusion","title":"out of scope","workers":["%s"],"outcomes":[{"id":"example","expect":"test","publishTo":["agt-stranger"]}]}]}' "$CAPCOMD_AGENT_ID")" > "$S/outside" 2>&1; then exit 4; fi
grep -q 'published rulings' "$S/outside"
capcomd task work --brief --next claim > "$S/discovery"
capcomd task take --next claim --key mine --lease-ms 120000 > "$S/claim"
capcomd task wait --next submit --wake --key mine-ready > "$S/available"
capcomd inbox > "$S/immediate"
capcomd task stats > "$S/counters"
if capcomd task stats --data '{"scope":"run"}'; then exit 3; fi
capcomd task work wrk-worker > "$S/worker-view"
capcomd task checkpoint wrk-worker --epoch 1 --data '{"note":"keep this"}'
capcomd task need wrk-worker --epoch 1 --key request --data '{"outcome":"sample","revision":1,"ask":"Example?"}' > "$S/tmp"
mv "$S/tmp" "$S/request"
if capcomd task assign wrk-worker --data '{"version":4,"workers":["driver"]}'; then exit 2; fi
cursor=$($S/jget cursor < "$S/request")
capcomd task wait wrk-worker --since-seq "$cursor" --timeout-ms 20000 > "$S/update"
capcomd task wait wrk-worker --since-seq "$cursor" --wake --key late > "$S/late"
capcomd inbox >/dev/null
capcomd result --summary "heard"
`,
    ),
  );
  const peer = await spawnRoot(
    w,
    run,
    "worker",
    w.script(
      "peer",
      `
set -e
for i in $(seq 1 450); do test -f "$S/routed" && break; sleep .1; done
capcomd inbox > "$S/inbox"
capcomd task wait --next decision --wake --key peer-ready > "$S/peer-wake"
capcomd task work --next decision > "$S/peer-read"
need=$($S/jget tasks.0.requests.0.need < "$S/peer-read")
capcomd task respond wrk-worker --key answer --data "$($S/json need="$need" revision=1 outcome=sample text=example)" > "$S/response"
capcomd result --summary "offered"
`,
    ),
  );
  const file = (n: string) => join(w.dir, "s", n);
  const read = (n: string) => JSON.parse(readFileSync(file(n), "utf8"));
  const t = "wrk-worker";
  await cli(["task", "plan", run, ...data({ version: 2, tasks: [{ ...item(t), workers: [agent], peers: [peer] }] })]);
  writeFileSync(file("start"), "ok");
  for (let n = 0; n < 300 && !existsSync(file("request")); n++) await Bun.sleep(100);
  const need = read("request").need;
  expect(read("claim").task.outcomes[0].submit.data).toEqual(current);
  expect(read("available").wakeState).toBe("fired");
  expect(read("counters").counts).toMatchObject({ taken: 1, subscriptions: 1, matches: 1 });
  expect(read("discovery").tasks[0].taskId).toBe(t);
  expect(read("discovery").tasks[0].outcomes).toBeUndefined();
  expect(read("worker-view").tasks[0].outcomes[0].submit.data).toEqual(current);
  await cli(["send", run, agent, "progress only"]);
  const held = (await cli(["task", "show", run, t])).task.outcomes[0];
  expect(held.state).toBe("waiting");
  expect(held.needs[0].resolution).toBeUndefined();
  const route = ["task", "route", run, t, "--key", "to-peer", ...data({ ...current, need, to: peer })];
  await cli(route);
  await cli(route);
  writeFileSync(file("routed"), "ok");
  await waitAll(w, run, [agent, peer], 60000);
  expect(read("inbox").messages.filter((m: any) => m.from === "board")).toHaveLength(1);
  expect(read("peer-wake").wakeState).toBe("fired");
  expect(read("peer-read").tasks[0].decisions.items).toMatchObject([{ need, actions: ["respond"] }]);
  expect(read("peer-read").tasks[0].checkpoint).toBeUndefined();
  expect(read("peer-read").tasks[0].outcomes).toBeUndefined();
  const offer = read("response").offer;
  expect(offer).toBeTruthy();
  await cli(["task", "resolve", run, t, ...data({ ...current, need, offer })]);
  expect(read("update").changed).toBe(true);
  expect(read("late").wakeState).toBe("fired");
  const show = async () => (await cli(["task", "show", run, t])).task;
  const version = (await show()).version;
  await cli(["task", "assign", run, t, ...data({ version, workers: ["driver"] })]);
  await cli(["task", "claim", run, t]);
  expect((await show()).checkpoint.note).toBe("keep this");
  await cli(["task", "checkpoint", run, t, "--holder", agent, "--epoch", "1", ...data({ note: "stale" })], true);
}, 120000);

test("action sleepers survive restart, wake once per claim and recheck a renewed lease on expiry", async () => {
  const run = await newRun(w);
  const scope = async () => (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
  const filter = { kind: "events", types: ["TASK_CHANGED"], boardAction: "claim", after: 0 };
  const [a, b] = ["agt-first", "agt-second"] as const;
  const arm = (agentId: string) => ({ agentId, filter, at: Date.now() + 120000, key: "idle" });
  const initial = await scope();
  for (const agentId of [a, b]) expect((await initial.wakeArm(arm(agentId))).wake.state).toBe("armed");
  await cli(["task", "plan", run, ...data({ version: 2, tasks: [item("wrk-unrelated")] })]);
  expect(await initial.wakeList({ state: "fired" })).toHaveLength(0);
  await w.restart();
  const s = await scope();
  const task = "wrk-shared";
  await cli(["task", "plan", run, ...data({ version: 2, tasks: [{ ...item(task), workers: [a, b] }] })]);
  const fired = await s.wakeList({ state: "fired" });
  expect(fired).toHaveLength(1);
  const first = fired[0]!.agentId;
  const other = first === a ? b : a;
  expect((await s.wakeArm(arm(first))).replayed).toBe(true);
  expect(await s.inbox({ agentId: first })).toHaveLength(1);
  const lease = await cli(["task", "take", run, "--holder", first, "--lease-ms", "3000", "--key", "take"]);
  expect(lease.taskId).toBe(task);
  const renewed = await cli(["task", "renew", run, task, "--holder", first, "--epoch", "1", "--lease-ms", "6000"]);
  expect(renewed.leaseUntil).toBeGreaterThan(lease.leaseUntil);
  const match = await cli(["task", "wait", run, "--holder", other, "--next", "claim", "--timeout-ms", "20000"]);
  expect(match).toMatchObject({ taskId: task, changed: true, cursor: renewed.cursor });
  for (let i = 0; i < 100 && (await s.wakeList({ state: "armed" })).length; i++) await Bun.sleep(100);
  const wake = (await s.wakeList({ agentId: other }))[0]!;
  expect(wake.state).toBe("fired");
  expect(wake.firedAt!).toBeGreaterThanOrEqual(renewed.leaseUntil);
  expect(wake.firedSeq).toBe(renewed.cursor);
  expect(await s.inbox({ agentId: other })).toHaveLength(1);
  const taken = await cli(["task", "take", run, "--holder", other, "--key", "take"]);
  expect(taken.epoch).toBe(2);
  await cli(["task", "take", run, "--holder", first, "--lease-ms", "3000", "--key", "take"], true);
  expect((await cli(["task", "stats", run, "--holder", other])).counts).toMatchObject({ taken: 1, subscriptions: 1, matches: 1 });
}, 120000);

test("competing takes fence a single assignment and action deadlines cannot deliver twice", async () => {
  const run = await newRun(w);
  const task = "wrk-race";
  const workers = ["agt-left", "agt-right"];
  await cli(["task", "plan", run, ...data({ version: 2, tasks: [{ ...item(task), workers }] })]);
  const take = (id: string) => cli(["task", "take", run, "--holder", id, "--key", "race"]);
  const results = await Promise.all(workers.map(take));
  expect(results.filter((r) => r.taken)).toHaveLength(1);
  for (const [i, id] of workers.entries()) expect(await take(id)).toEqual(results[i]);
  const s = (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
  const agentId = "agt-unrelated";
  const filter = { kind: "events", types: ["TASK_CHANGED"], boardAction: "accept", after: 0 };
  const { wake } = await s.wakeArm({ agentId, filter, key: "deadline", at: Date.now() + 1000 });
  for (let i = 0; i < 100 && (await s.wakeList({ state: "armed" })).length; i++) await Bun.sleep(100);
  expect((await s.wakeTimer({ wakeId: wake.wakeId })).fired).toBe(false);
  expect(await s.inbox({ agentId })).toHaveLength(1);
  expect((await cli(["task", "stats", run, "--holder", agentId])).counts).toMatchObject({ taken: 0, deadlines: 1, matches: 0 });
  expect(await cli(["task", "wait", run, "--next", "accept", "--timeout-ms", "50"])).toMatchObject({ changed: false });
}, 60000);

test("an oversized sandbox take still returns the receipt needed to release the lease", async () => {
  const run = await newRun(w);
  const scope = (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
  const { WorkCommand } = await import("../../src/primitives/collaboration");
  const board = (args: object) => scope.board({ who: "driver", cmd: WorkCommand.parse(args) });
  const task = "wrk-source";
  const outputs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: "part" + i, expect: "Example" }));
  const outcomes = outputs(5);
  await board({ action: "plan", version: 2, tasks: [{ ...item(task), outcomes }] });
  await board({ action: "claim", task });
  for (const { id: outcome } of outcomes) {
    const spec = { task, outcome, revision: 1 };
    const { submission } = await board({ action: "submit", ...spec, epoch: 1, artifact: "x".repeat(2048) });
    await board({ action: "accept", ...spec, submission, reason: "Reviewed" });
  }
  // Each outcome expands all five accepted inputs, exceeding the 256 KiB RPC limit.
  const worker = await spawnRoot(w, run, "worker", w.script("large-read", `
set -e
for i in $(seq 1 300); do test -f "$S/large-ready" && break; sleep .1; done
capcomd task take --key bulk > "$S/bulk"
capcomd task release wrk-bulk --epoch "$($S/jget epoch < "$S/bulk")"
capcomd result --summary "released"
`));
  await board({ action: "plan", version: 2, tasks: [
    { ...item("wrk-bulk"), workers: [worker], after: [task], outcomes: outputs(32) },
  ] });
  writeFileSync(join(w.dir, "s", "large-ready"), "ok");
  await waitAll(w, run, [worker], 60000);
  const receipt = JSON.parse(readFileSync(join(w.dir, "s", "bulk"), "utf8"));
  expect(receipt).toMatchObject({ taken: true, taskId: "wrk-bulk", epoch: 1, truncated: [{ field: "task", kept: 0 }] });
  expect(receipt.task).toBeUndefined();
  expect((await cli(["task", "work", run, "--brief", "--next", "claim", "--holder", worker])).tasks[0].taskId).toBe("wrk-bulk");
}, 120000);

test("a failed check suggests repair and a later pass exposes the conflicting evidence through CLI and MCP", async () => {
  const run = (await cli(["run", "new", "--checks-set", "lint=false", "--checks-set", "unit=true"])).runId;
  const g = w.repo.seed;
  const ref = "recovery";
  await g.ok(["checkout", "-q", "-B", ref, "main"]);
  writeFileSync(join(g.cwd, "recover.txt"), "candidate");
  await g.ok(["add", "recover.txt"]);
  await g.ok(["commit", "-qm", "recovery candidate"]);
  await g.ok(["push", "-q", "origin", ref]);
  const commit = (await g.ok(["rev-parse", "HEAD"])).trim();
  const task = "wrk-checked";
  const outcomes = ["lint", "unit"].map(check => ({ id: check, expect: check, verify: { ref, target: "trunk", check } }));
  await cli(["task", "plan", run, ...data({ version: 2, tasks: [{ ...item(task), outcomes }] })]);
  await cli(["task", "claim", run, task]);
  for (const { id: outcome } of outcomes) await cli(["task", "submit", run, task, ...data({
    outcome, revision: 1, epoch: 1, commit, artifact: "recover.txt",
  })]);
  const verify = (name: string, fail = false) => cli(["verify", run, "--ref", ref, "--check", name, "--key", name], fail);
  const failed = await verify("lint", true);
  const repair = await cli(["task", "recover", run, task, "--vfy", failed.id]);
  expect(repair.outcome).toBe("lint");
  expect(repair).toEqual(await cli(["task", "recover", run, task, ...data({ outcome: "lint" })]));
  expect(repair).toMatchObject({ action: "repair", vfy: failed.id, reject: { required: ["reason"], optional: ["evidenceRequest"] } });
  expect(repair.accept).toBeUndefined();
  const reason = "The lint check failed on the submitted file.";
  const evidenceRequest = "Reference the lint regression test.";
  await cli(["task", "reject", run, task, ...data({ ...repair.reject.data, reason, evidenceRequest })]);
  const rejected = (await cli(["task", "show", run, task])).task.outcomes[0];
  expect(rejected).toMatchObject({
    state: "repair", verify: { check: "lint" },
    rejection: { submission: repair.submission, reason, evidenceRequest, previous: { artifact: "recover.txt", commit, by: "driver", epoch: 1 } },
  });
  expect(rejected.candidate).toBeUndefined();
  expect(rejected.accept).toBeUndefined();
  expect(rejected.submit.required).toContain("evidenceRef");
  const options = { outcome: "lint", capabilities: ["lint"] };
  const choices = await cli(["task", "options", run, task, ...data(options)]);
  expect(choices).toMatchObject({
    state: "repair", retry: null, escalate: { via: "operator" },
    recentChecks: [{ vfy: failed.id, state: "failed" }],
    assignment: { holder: "driver", siblings: [{ outcome: "unit", state: "submitted" }] },
  });
  const resubmit = { ...rejected.submit.data, epoch: 1, artifact: "recover.txt", commit };
  await cli(["task", "submit", run, task, ...data(resubmit)], true);
  const passed = await verify("unit");
  const conflict = { vfy: failed.id, check: "lint", evidence: failed.result.checks.evidence.evidenceId };
  const review = await cli(["run", "review", run, "--brief", "--vfy", passed.id, "--require-verified"], true);
  expect(review.review.verification.recovery).toMatchObject({ action: "inspect_conflict", conflicts: [conflict] });
  expect(review.review.next.slice(0, 2).map((a: string[]) => a[3])).toEqual([passed.result.checks.evidence.evidenceId, conflict.evidence]);
  const mcp = new Client({ name: "recover-test", version: "1" }, { capabilities: {} });
  try {
    await mcp.connect(new StdioClientTransport({
      command: "bun", args: [join(import.meta.dir, "../../src/cli/index.ts"), "mcp"],
      cwd: w.dir, stderr: "ignore", env: { ...process.env, ...w.env } as Record<string, string>,
    }));
    const call: any = await mcp.callTool({
      name: "capcomd_task", arguments: { runId: run, task, action: "recover", data: { vfy: passed.id } },
    });
    const shown: any = await mcp.callTool({
      name: "capcomd_task", arguments: { runId: run, task, action: "show" },
    });
    expect(JSON.parse(shown.content[0].text).task.outcomes[0]).toEqual(rejected);
    const routed: any = await mcp.callTool({
      name: "capcomd_task", arguments: { runId: run, task, action: "options", data: options },
    });
    // A later check on the same commit, but a different contract, is not an attempt on lint.
    const throughMcp = JSON.parse(routed.content[0].text);
    expect({ ...throughMcp, observedAt: choices.observedAt }).toEqual(choices);
    const blocked = JSON.parse(call.content[0].text);
    expect(blocked).toMatchObject({ outcome: "unit", action: "inspect_conflict", conflicts: [conflict], vfy: passed.id });
    expect(blocked.accept).toBeUndefined();
    expect(blocked.verify).toBeUndefined();
    await cli(["task", "accept", run, task, ...data({
      outcome: "unit", revision: 1, submission: blocked.submission, vfy: passed.id,
    })], true);
  } finally {
    await mcp.close();
  }
}, 120000);

test("deep sourced needs reject only a path back to the requesting outcome", async () => {
  const run = await newRun(w);
  const worker = "agt-source";
  const root = { ...item("wrk-root"), workers: [worker] };
  const chain = Array.from({ length: 5 }, (_, i) => ({
    ...item("wrk-step" + i), workers: i === 4 ? [worker] : ["driver"],
    outcomes: [{ id: "sample", expect: "Copy", requires: [i ? "wrk-step" + (i - 1) + ".sample" : "wrk-root.sample"] }],
  }));
  await cli(["task", "plan", run, ...data({ version: 2, tasks: [root, ...chain] })]);
  await cli(["task", "claim", run, root.task, "--holder", worker]);
  const need = (outcome: string) => [
    "task", "need", run, root.task, "--holder", worker,
    ...data({ outcome, revision: 1, epoch: 1, ask: "Use this result?", source: "wrk-step4.sample" }),
  ];
  const rejected = await cli(need("sample"), true);
  expect(rejected.error.reason).toBe("board_cycle");
  expect(JSON.stringify(rejected)).not.toContain("wrk-step3");
  await cli(need("live"));
  await cli(["task", "revise", run, root.task, ...data({
    ...current, replacement: { id: "sample", expect: "New sample" }, reason: "Change format",
  })]);
  const show = await cli(["task", "show", run, root.task]);
  expect(show.task.outcomes.map((o: { revision: number }) => o.revision)).toEqual([2, 2]);
  expect((await cli(["task", "show", run, "wrk-step4"])).task.outcomes[0].revision).toBe(2);
}, 60_000);

test("workers advertise as themselves, the driver discovers them before assignment, and reports end with the turn", async () => {
  const run = await newRun(w);
  const roster = (query = {}) => cli(["task", "roster", run, ...data(query)]);
  expect((await roster()).workers).toEqual([]);
  const file = (name: string) => join(w.dir, "s", "roster-" + name);
  const read = (name: string) => JSON.parse(readFileSync(file(name), "utf8"));
  const worker = await spawnRoot(w, run, "worker", w.script("advertiser", `
set -e
capcomd task advertise --data '{"report":{"capabilities":["browser"],"capacity":1,"needs":["staging"]}}' --key ready > "$S/roster-receipt"
for i in $(seq 1 300); do test -f "$S/roster-other" && break; sleep .1; done
capcomd task roster > "$S/roster-self"
capcomd task match --data '{"capabilities":["browser","login"]}' > "$S/roster-shortlist"
capcomd task roster --data "{\\"agent\\":\\"$(cat "$S/roster-other")\\"}" > "$S/roster-hidden"
if capcomd task advertise --data '{"agent":"driver","report":{"capacity":2}}'; then exit 3; fi
capcomd task take --key no-assignment > "$S/roster-take"
touch "$S/roster-seen"
for i in $(seq 1 300); do test -f "$S/roster-stop" && break; sleep .1; done
capcomd result --summary "reported"
`));
  const other = await spawnRoot(w, run, "worker", w.script("other-advertiser", `
set -e
capcomd task advertise --data '{"report":{"capacity":0,"unavailable":["browser"]}}' --key busy > "$S/roster-busy"
for i in $(seq 1 300); do test -f "$S/roster-stop" && break; sleep .1; done
capcomd result --summary "busy"
`));
  try {
    writeFileSync(file("other"), other);
    for (let i = 0; i < 300 && (!existsSync(file("seen")) || !existsSync(file("busy"))); i++) await Bun.sleep(100);
    expect(read("receipt")).toMatchObject({ version: 1, agentId: worker });
    expect(read("self").workers.map((x: any) => x.agentId)).toEqual([worker]);
    expect(read("hidden").workers).toEqual([]);
    expect(read("shortlist").workers).toMatchObject([
      { agentId: worker, reported: ["browser"], unknown: ["login"], capacity: 1, needs: ["staging"] },
    ]);
    expect(read("take").taken).toBe(false);
    await cli(["task", "advertise", run, "--holder", worker, ...data({ version: 1, report: null })], true);
    const page = await roster({ limit: 1 });
    expect(page.more).toBe(true);
    const rest = await roster({ after: page.after });
    expect(rest.more).toBe(false);
    expect([...page.workers, ...rest.workers].map(x => x.agentId)).toEqual([worker, other].sort());
    expect((await roster({ agent: worker })).workers).toMatchObject([{
      agentId: worker, state: "current", version: 1, report: { capacity: 1, capabilities: ["browser"], needs: ["staging"] },
    }]);
    expect((await roster({ agent: other })).workers[0].report).toMatchObject({ capacity: 0, unavailable: ["browser"] });
    const query = { capabilities: ["browser"], preferred: ["login"] };
    const shortlist = await cli(["task", "match", run, ...data(query)]);
    expect(shortlist).toMatchObject({ untrusted: true, more: false, workers: [
      { agentId: worker, reported: ["browser"], unknown: [], preferred: [], needs: ["staging"] },
    ] });
    const assigned = { ...item("wrk-match"), workers: [other] };
    await cli(["task", "plan", run, ...data({ version: 2, tasks: [assigned] })]);
    const matchTask = ["task", "match", run, assigned.task, ...data(query)];
    expect((await cli(matchTask)).workers).toEqual([]);
    await cli([...matchTask, "--holder", worker], true);
    const show = ["task", "show", run, assigned.task];
    const before = (await cli(show)).task;
    await cli(["task", "assign", run, assigned.task, ...data({ version: before.version, workers: [worker] })]);
    const after = (await cli(show)).task;
    expect((await cli(matchTask)).workers).toEqual(shortlist.workers);
    expect((await cli(show)).task).toEqual(after);
    const mcp = new Client({ name: "roster-test", version: "1" }, { capabilities: {} });
    try {
      await mcp.connect(new StdioClientTransport({
        command: "bun", args: [join(import.meta.dir, "../../src/cli/index.ts"), "mcp"],
        cwd: w.dir, stderr: "ignore", env: { ...process.env, ...w.env } as Record<string, string>,
      }));
      const call: any = await mcp.callTool({
        name: "capcomd_task", arguments: { runId: run, action: "roster", data: { agent: worker } },
      });
      expect(JSON.parse(call.content[0].text).workers).toEqual((await roster({ agent: worker })).workers);
      const matched: any = await mcp.callTool({
        name: "capcomd_task", arguments: { runId: run, action: "match", task: assigned.task, data: query },
      });
      expect(JSON.parse(matched.content[0].text).workers).toEqual(shortlist.workers);
      const ack: any = await mcp.callTool({
        name: "capcomd_task", arguments: { runId: run, action: "advertise", key: "driver-ready", data: { report: { capacity: 1 } } },
      });
      expect(JSON.parse(ack.content[0].text)).toMatchObject({ agentId: "driver", version: 1 });
      expect((await roster({ agent: "driver" })).workers[0].report.capacity).toBe(1);
    } finally {
      await mcp.close();
    }
  } finally {
    writeFileSync(file("stop"), "done");
  }
  await waitAll(w, run, [worker, other]);
  expect((await roster()).workers.map((x: any) => x.agentId)).toEqual(["driver"]);
}, 120000);

test("one owner publishes a ruling after restart, a different owner's MCP client resolves its own need", async () => {
  const run = await newRun(w);
  const owner = "agt-policy";
  const host = (verb: string, payload: object) =>
    cli(["task", verb, run, "wrk-policy", "--holder", owner, ...data(payload)]);
  const policy = { ...item("wrk-policy"), workers: [owner],
    outcomes: [{ id: "sample", expect: "Choose time", publishTo: ["driver"] }] };
  await cli(["task", "plan", run, "--holder", owner, ...data({version: 2, tasks: [policy]})]);
  await cli(["task", "plan", run, ...data({version: 2, tasks: [item("wrk-report")]})]);
  const decision = { output: "wrk-policy.sample", revision: 1 };
  const local = await cli(["task", "need", run, "wrk-report", ...data({ ...current, ask: "Which clock?", decision })]);
  await host("claim", {});
  const proposal = await host("submit", { ...current, epoch: 1, artifact: "internal.md" });
  await w.restart();
  const result = await host("accept", { ...current, submission: proposal.id, reason: "see internal.md", ruling: "Use event time" });
  const mcp = new Client({ name: "shared-decisions", version: "1" }, { capabilities: {} });
  try {
    await mcp.connect(new StdioClientTransport({
      command: "bun", args: [join(import.meta.dir, "../../src/cli/index.ts"), "mcp"],
      cwd: w.dir, stderr: "ignore", env: { ...process.env, ...w.env } as Record<string, string>,
    }));
    const tool = async (action: string, fields: object) => {
      const resp: any = await mcp.callTool({name: "capcomd_task", arguments: {runId: run, action, ...fields}});
      expect(resp.isError).not.toBe(true);
      return JSON.parse(resp.content[0].text);
    };
    const task = "wrk-report";
    expect(await tool("wait", { data: { next: "decision", timeoutMs: 500 } })).toMatchObject({ changed: true, taskId: task });
    const detail = await tool("show", { task });
    expect(JSON.stringify(detail)).not.toContain("internal.md");
    expect(detail.task.outcomes[0].needs[0]).toMatchObject({ decision, offers: [{ id: result.id, text: "Use event time" }] });
    await tool("resolve", {task, data: { ...current, need: local.need, offer: result.id }});
    expect((await tool("show", {task})).task.outcomes[0].state).toBe("ready");
    await host("revise", { ...current, replacement: policy.outcomes[0], reason: "New policy" });
    expect((await tool("show", {task})).task.outcomes[0]).toMatchObject({state: "waiting", revision: 2});
  } finally { await mcp.close(); }
}, 90000);

test("a green integration must include the handback, even after restart, repair and replay", async () => {
  const run = (
    await cli([
      "run",
      "new",
      "--key",
      "handbacks",
      "--checks-set",
      "local=test -f part.txt",
      "--checks-set",
      "integration=test -f assembled.txt",
    ])
  ).runId;
  const g = w.repo.seed;
  async function push(branch: string) {
    await g.ok(["push", "-q", "origin", branch]);
    return (await g.ok(["rev-parse", "HEAD"])).trim();
  }
  async function make(branch: string, file: string) {
    await g.ok(["checkout", "-q", "-B", branch, "main"]);
    writeFileSync(join(g.cwd, file), "ok");
    await g.ok(["add", file]);
    await g.ok(["commit", "-qm", file]);
    return push(branch);
  }
  const child = await make("part", "part.txt");
  const incomplete = await make("assembled", "assembled.txt");
  const lead = "agt-local",
    output = "wrk-part.sample";
  const task = (id: string, verb: string, fields: object, who = lead, fail = false, key?: string) =>
    cli(
      [
        "task",
        verb,
        run,
        ...(verb === "plan" ? [] : [id]),
        "--holder",
        who,
        ...data(fields),
        ...(key ? ["--key", key] : []),
      ],
      fail,
    );
  const verify = (ref: string, check: string, key: string) =>
    cli(["verify", run, "--ref", ref, "--target", "trunk", "--check", check, "--key", key]);
  const parent = "wrk-integration",
    part = "wrk-part";
  for (const [id, owner, ref, check] of [
    [part, lead, "part", "local"],
    [parent, "driver", "assembled", "integration"],
  ] as const) {
    const contract = { ref, target: "trunk", check, ...(id === parent ? { handbacks: [{ output, check: "local" }] } : {}) };
    await task(
      id,
      "plan",
      {
        version: 2,
        tasks: [{ ...item(id), workers: [lead], outcomes: [{ id: "sample", expect: ref, verify: contract }] }],
      },
      owner,
    );
    await task(id, "claim", {});
  }
  const local = await task(part, "submit", { ...current, epoch: 1, artifact: "private notes", commit: child });
  const approval = await verify("part", "local", "child");
  await task(part, "accept", { ...current, submission: local.id, vfy: approval.id });
  const handbacks = [{ output, revision: 1, submission: local.id }];
  const submit = (commit: string) =>
    task(parent, "submit", { ...current, epoch: 1, artifact: "combined", handbacks, commit }, lead, false, commit);
  const first = await submit(incomplete);
  const wrong = await verify("assembled", "integration", "incomplete");
  expect(wrong.state).toBe("passed");
  await w.restart();
  const recover = (vfy: string) => task(parent, "recover", { outcome: "sample", vfy }, "driver");
  const blocked = await recover(wrong.id);
  expect(blocked).toMatchObject({
    eligible: false,
    action: "repair",
    handbackIssues: [{ output, blocker: "handback_not_integrated" }],
  });
  await task(parent, "accept", { ...current, submission: first.id, vfy: wrong.id }, "driver", true);
  await task(parent, "reject", { ...blocked.reject.data, reason: "include child" }, "driver");
  await g.ok(["merge", "-q", "--no-edit", "part"]);
  const full = await push("assembled");
  const complete = await submit(full);
  expect(await submit(full)).toEqual(complete);
  const fresh = await verify("assembled", "integration", "complete");
  const ready = await recover(fresh.id);
  expect(ready).toMatchObject({
    eligible: true,
    accept: { data: { submission: complete.id } },
    handbacks: [{ output, commit: child, vfy: approval.id, submission: local.id }],
  });
  expect(JSON.stringify(ready)).not.toContain("private notes");
  const accept = () => task(parent, "accept", ready.accept.data, "driver", false, "approved");
  const result = await accept();
  expect(result.status).toBe("done");
  expect(await accept()).toEqual(result);
  await task(part, "revise", { ...current, reason: "new contract", replacement: { id: "sample", expect: "different" } });
  const reopened = (await task(parent, "show", {}, "driver")).task;
  expect(reopened).toMatchObject({ status: "open", outcomes: [{ revision: 2 }] });
  expect(reopened.outcomes[0].accepted).toBeUndefined();
}, 150000);
