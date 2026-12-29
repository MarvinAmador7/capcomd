// The user writes to someone of the team by name: it reaches them and not the planner, in a new thread too, whomever the
// planner may bring in; their answer goes to the user, and the planner reads of it with its next message.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

let engine: Engine;
let env: Record<string, string>;
let dir = "";
const saved = { ...process.env };

/** Claude's side of `--input-format stream-json`: a turn per line, its reply in pieces, its total cost its process's. */
const CLI = `#!/usr/bin/env node
const fs = require("fs"), log = ${JSON.stringify("@LOG@")};
const args = process.argv.slice(2), at = (f) => { const i = args.indexOf(f); return i < 0 ? null : args[i + 1]; };
const say = (o) => fs.writeSync(1, JSON.stringify(o) + "\\n");
fs.appendFileSync(log, JSON.stringify({ start: process.pid, session: at("--session-id"), resume: at("--resume"), partial: args.includes("--include-partial-messages") }) + "\\n");
let n = 0;
say({ type: "system", subtype: "init", session_id: at("--session-id") || at("--resume") });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
require("readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  n++;
  fs.appendFileSync(log, JSON.stringify({ turn: n, pid: process.pid, text: String(JSON.parse(line).message.content).slice(-400), whole: String(JSON.parse(line).message.content) }) + "\\n");
  say({ type: "stream_event", event: { type: "message_start" } });
  say({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text", text: "" } } });
  for (const w of ["This ", "is ", "answer ", String(n)]) { say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: w } } }); await wait(120); }
  say({ type: "assistant", message: { id: "m" + process.pid + n, content: [{ type: "text", text: "This is answer " + n }] } });
  say({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.1 * n, result: "This is answer " + n });
}).on("close", () => { fs.appendFileSync(log, JSON.stringify({ end: process.pid }) + "\\n"); process.exit(0); });
`;
const log = () => join(dir, "cli.log");
const seen = (): any[] => (existsSync(log()) ? readFileSync(log(), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean, ms = 20_000) => { for (const t = Date.now() + ms; Date.now() < t && !ok();) await Bun.sleep(50); return ok(); };

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-direct-"));
  mkdirSync(join(dir, "home"));
  const bin = join(dir, "claude"), agentsFile = join(dir, "agents.json");
  writeFileSync(bin, CLI.replace("@LOG@", log()));
  chmodSync(bin, 0o755);
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    lead: { provider: "claude", auth: "apikey", toolMode: "orchestrate", children: { allowSpawn: true, maxDepth: 1, maxChildren: 3, allowedChildProfiles: ["alba"] } },
    alba: { provider: "claude", auth: "apikey", description: "Builds pages.", children: { allowSpawn: false } },
    nova: { provider: "claude", auth: "apikey", description: "Challenges claims.", children: { allowSpawn: false } },
  } }));
  env = {
    ...r.env,
    CAPCOMD_HOME: join(dir, "home"), CAPCOMD_AGENTS_FILE: agentsFile, CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_ANY_OS: "1",
    CAPCOMD_AGENT_CLAUDE_BIN: bin, CAPCOMD_SKIP_PREFLIGHT: "1", CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"), CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    ANTHROPIC_API_KEY: "sk-ant-api03-STAYS-abcdefghijklmnopqrstuvwxyz0123456789",
  };
  Object.assign(process.env, env);
  const port = await testPort();
  engine = new Engine("direct-message", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = process.env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
}, 120_000);

afterAll(async () => {
  for (const s of seen()) if (s.start && alive(s.start)) try { process.kill(s.start, "SIGKILL"); } catch { /* gone */ }
  await engine?.stop();
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const cj = async (args: string[]) => {
  const x = await capcomd([...args, "--json"], env);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};
const awaitOne = async (run: string, id: string) => (await cj(["await", run, id, "--timeout-ms", "60000"])).j?.agents?.[0];
const scope = async (run: string) => (await import("../../src/core/relay")).client().scope.getOrCreate([run]) as any;

const agents = async (run: string) => (await (await scope(run)).listAgents({})) as any[];
const items = async (run: string, id: string) => (await (await scope(run)).getItems({ agentId: id, after: 0, limit: 100 })) as any[];
const planner = async (run: string) => (await agents(run)).find((a) => !a.parent);
const turns = () => seen().filter((s) => s.turn);

test("a thread opened by writing to someone of the team: only they answer, and the planner stays free", async () => {
  const before = turns().length;
  const r = await cj(["run", "--planner", "lead", "--tag", "nova", "@nova you there?"]);
  expect(r.code, r.stderr + r.stdout).toBe(0);
  const run = (r.stdout + r.stderr).match(/run-\d+-\w+/)![0];
  const nova = (await agents(run)).find((a) => a.profile === "nova")!;
  const done = await awaitOne(run, nova.agentId);
  expect(done).toMatchObject({ status: "done" });
  const lead = await planner(run);
  // Not on the lead's own list of who it brings in: the user's word is enough.
  expect(nova.parent).toBe(lead.agentId);
  expect(lead).toMatchObject({ status: "done", profile: "lead" });
  // One turn in all: hers.
  expect(turns().length - before).toBe(1);
  expect(turns().at(-1)!.whole).toContain("you there?");
  // Her answer is in the thread, in reply to the user, whole and with nothing landed or missing.
  const back = (await items(run, lead.agentId)).filter((i) => i.kind === "handoff");
  expect(back).toHaveLength(1);
  expect(back[0].child).toMatchObject({ agentId: nova.agentId, replyTo: "operator", status: "done" });
  expect(back[0].text).toContain("This is answer 1");
  const said = (await (await scope(run)).inbox({ agentId: lead.agentId })) as any[];
  expect(said.filter((m) => m.from === "operator").map((m) => m.body)).toEqual(["@nova you there?"]);

  // Again, to someone already here: the same person goes on, and the planner isn't woken.
  const { writeTo, sendToAgent } = await import("../../src/primitives/ops");
  await writeTo(run, { tag: ["nova"], body: "@nova and now?", key: "again" });
  expect(await awaitOne(run, nova.agentId)).toMatchObject({ status: "done", epoch: 2 });
  await Bun.sleep(1500);
  expect(turns().length - before).toBe(2);
  expect((await agents(run)).length).toBe(2);
  expect((await planner(run)).epoch).toBe(lead.epoch);

  // The planner, written to at last, knows what was said, and to whom.
  await sendToAgent(run, { to: lead.agentId, from: "operator", body: "what did she say?", key: "lead" });
  const lately = await awaitOne(run, lead.agentId);
  expect(lately).toMatchObject({ status: "done" });
  expect(turns().length - before).toBe(3);
  const told = readFileSync(log(), "utf8").trim().split("\n").map((l) => JSON.parse(l)).findLast((s) => s.turn).whole as string;
  expect(told).toContain("what did she say?");
  expect(told).toContain("@nova and now?");
  expect(told).toContain("nova answered the user: This is answer 1");
  expect(told).not.toContain("couldn't be resumed");
  await cj(["run", "archive", run]);
}, 180_000);

test("teammates write to each other: the answer goes to who asked, and their leader isn't woken for it", async () => {
  const { sendToAgent, writeTo } = await import("../../src/primitives/ops");
  const { teammate } = await import("../../src/primitives/team");
  const r = await cj(["run", "--planner", "lead", "--tag", "nova", "@nova hi"]);
  const run = (r.stdout + r.stderr).match(/run-\d+-\w+/)![0];
  const lead = await planner(run);
  await writeTo(run, { tag: ["alba"], body: "@alba hi", key: "alba" });
  const by = async (p: string) => (await agents(run)).find((a) => a.profile === p)!;
  await awaitOne(run, (await by("nova")).agentId);
  await awaitOne(run, (await by("alba")).agentId);
  const alba = await by("alba"), nova = await by("nova");
  // By profile or by @; never themselves, nor someone who isn't in the thread.
  expect((await teammate(run, alba, "@Nova"))?.agentId).toBe(nova.agentId);
  expect(await teammate(run, alba, "alba")).toBeNull();
  expect(await teammate(run, alba, "lead")).toBeNull();
  await sendToAgent(run, { to: nova.agentId, from: alba.agentId, body: "which fig drops its fruit?", key: "peer" });
  expect(await awaitOne(run, nova.agentId)).toMatchObject({ status: "done", epoch: 2 });
  const back = (await items(run, lead.agentId)).filter((i) => i.kind === "handoff" && i.child.agentId === nova.agentId);
  expect(back.map((i) => i.child.replyTo)).toEqual(["operator", alba.agentId]);
  // Alba goes on with the answer; the leader only knows of it.
  for (let i = 0; i < 100 && (await by("alba")).epoch < 2; i++) await Bun.sleep(100);
  expect((await by("alba")).epoch).toBe(2);
  expect((await planner(run)).epoch).toBe(lead.epoch);
  await awaitOne(run, alba.agentId);
  // That is the end of it: what Alba says next is for whoever she works for, not one more thing for Nova to answer.
  await Bun.sleep(2500);
  expect((await by("nova")).epoch).toBe(2);
  expect((await by("alba")).epoch).toBe(2);
  const last = (await items(run, lead.agentId)).filter((i) => i.kind === "handoff" && i.child.agentId === alba.agentId);
  expect(last.at(-1)!.child.replyTo).toBe("operator");
  // An answer sent as a message, before the turn ends, is the same one answer.
  await sendToAgent(run, { to: nova.agentId, from: alba.agentId, body: "and which one keeps it?", key: "peer-2" });
  await sendToAgent(run, { to: alba.agentId, from: nova.agentId, body: "Celeste does.", key: "peer-3" });
  await awaitOne(run, nova.agentId);
  await awaitOne(run, alba.agentId);
  await Bun.sleep(2500);
  expect([(await by("alba")).epoch, (await by("nova")).epoch]).toEqual([3, 3]);
  // What counts toward going back and forth starts over when a person writes to either of them.
  const actor = await scope(run);
  const since = () => actor.saidSince({ from: alba.agentId, to: nova.agentId, leader: lead.agentId });
  expect(await since()).toBeGreaterThan(0);
  await writeTo(run, { tag: ["nova"], body: "@nova thanks", key: "nova-2" });
  expect(await since()).toBe(0);
  await awaitOne(run, nova.agentId);
  // To one agent by its id: that very one goes on, and an id the thread doesn't have is refused.
  await writeTo(run, { tag: [nova.agentId], body: "@nova, about line 2 of `FIG.md`: why?", key: "line" });
  expect(await awaitOne(run, nova.agentId)).toMatchObject({ status: "done", epoch: 5 });
  expect((await agents(run)).filter((a) => a.profile === "nova")).toHaveLength(1);
  await expect(writeTo(run, { tag: ["agt-nobody"], body: "hi", key: "nobody" })).rejects.toThrow("isn't someone to write to");
  await cj(["run", "archive", run]);
}, 180_000);

test("only the user's own message reaches past the leader's list", async () => {
  const { spawnAgent, writeTo } = await import("../../src/primitives/ops");
  const run = (await cj(["run", "new"])).j?.runId as string;
  await expect(spawnAgent({ runId: run, profile: "nova", task: "x", key: "forged", contract: { direct: true } })).rejects.toThrow("contract.direct");
  // No planner in this run, so no team thread.
  await expect(writeTo(run, { tag: ["nova"], body: "hi", key: "k" })).rejects.toThrow("no planner");
}, 60_000);

test("someone started alone may answer in words, and again when written to: no change is not a failure", async () => {
  const r = await capcomd(["run", "who are you?", "--profile", "alba", "--json"], env);
  const feed = r.stdout.trim().split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  expect(feed.find((l) => l.type === "run.completed")).toMatchObject({ landed: false, summary: "This is answer 1" });
  const runId = feed[0].runId, agent = async () => (await cj(["tree", runId])).j.tree[0];
  expect(await agent()).toMatchObject({ profile: "alba", status: "done" });
  // The task itself, not the short note somebody tagged in a team's thread gets.
  expect(seen().filter((s) => s.turn).at(-1).whole).toContain("who are you?");
  const { agentId } = await agent(), turns = () => seen().filter((s) => s.turn).length, before = turns();
  await cj(["send", runId, agentId, "thanks, and now?"]);
  expect(await until(() => turns() > before)).toBe(true);
  for (let i = 0; i < 100 && (await agent()).status === "running"; i++) await Bun.sleep(200);
  expect((await agent()).status).toBe("done");
}, 120_000);
