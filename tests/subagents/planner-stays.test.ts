// This Mac: the planner's CLI stays running between messages (src/agents/warm.ts). The next message is the same
// process's next turn; each turn's spend is its own; a CLI that is gone is started again and
// gets the message; and archiving the run ends it. Its words reach the run's stream while it writes them (src/agents/live-items.ts).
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
  fs.appendFileSync(log, JSON.stringify({ turn: n, pid: process.pid, text: String(JSON.parse(line).message.content).slice(-400) }) + "\\n");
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
  dir = mkdtempSync(join(tmpdir(), "capcomd-stays-"));
  mkdirSync(join(dir, "home"));
  const bin = join(dir, "claude"), agentsFile = join(dir, "agents.json");
  writeFileSync(bin, CLI.replace("@LOG@", log()));
  chmodSync(bin, 0o755);
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    lead: { provider: "claude", auth: "apikey", toolMode: "orchestrate", children: { allowSpawn: true, maxDepth: 1, maxChildren: 1, allowedChildProfiles: ["lead"] } },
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
  engine = new Engine("planner-stays", { port, dataDir: join(dir, "engine") });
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

test("a message is the same process's next turn; one that is gone is started again; archiving ends it", async () => {
  const run = (await cj(["run", "new"])).j?.runId as string;
  const id = (await cj(["spawn", run, "--profile", "lead", "--task", "say hello", "--key", "planner"])).j?.agentId as string;
  const one = await awaitOne(run, id);
  expect(one).toMatchObject({ status: "done" });
  const start = seen().find((s) => s.start)!;
  expect(start.partial).toBe(true);
  // Its turn is over (the agent is done) and its process is still there.
  expect(alive(start.start)).toBe(true);

  expect((await cj(["send", run, id, "and now?", "--key", "two"])).j).toMatchObject({ continued: true, epoch: 2 });
  const two = await awaitOne(run, id);
  expect(two).toMatchObject({ status: "done", epoch: 2 });
  expect(two.result.summary).toBe("This is answer 2");
  expect(seen().filter((s) => s.start)).toHaveLength(1);
  expect(seen().filter((s) => s.turn).map((s) => s.pid)).toEqual([start.start, start.start]);
  expect(seen().findLast((s) => s.turn).text).toContain("and now?");
  // Its process has spent 0.2 in all, 0.1 of it in this turn.
  expect(two.result.costUsd).toBeCloseTo(0.1, 5);
  // What was shown while it was written is one stored item, closed.
  const says = ((await (await scope(run)).getItems({ agentId: id, after: 0, limit: 50 })) as any[]).filter((i) => i.kind === "say");
  expect(says.map((i) => [i.text, i.status])).toEqual([["This is answer 1", "done"], ["This is answer 2", "done"]]);

  // Gone behind capcomd's back: a new process.
  process.kill(start.start, "SIGKILL");
  await until(() => !alive(start.start));
  await cj(["send", run, id, "still there?", "--key", "three"]);
  expect(await awaitOne(run, id)).toMatchObject({ status: "done", epoch: 3 });
  const starts = seen().filter((s) => s.start);
  expect(starts).toHaveLength(2);
  // (This CLI saves no session to resume, so its new process is given the conversation.)
  expect(seen().findLast((s) => s.turn).text).toContain("still there?");
  expect(alive(starts[1].start)).toBe(true);

  expect((await cj(["run", "archive", run])).j).toMatchObject({ changed: true });
  expect(await until(() => !alive(starts[1].start))).toBe(true);
}, 180_000);

test("someone added to the project while a thread runs: told with the next message, and usable at once", async () => {
  const agentsFile = env.CAPCOMD_AGENTS_FILE!;
  const file = JSON.parse(readFileSync(agentsFile, "utf8"));
  const run = (await cj(["run", "new"])).j?.runId as string;
  const id = (await cj(["spawn", run, "--profile", "lead", "--task", "say hello", "--key", "planner"])).j?.agentId as string;
  expect(await awaitOne(run, id)).toMatchObject({ status: "done" });
  // Nothing changed: the message goes as it is.
  await cj(["send", run, id, "still the same?", "--key", "same"]);
  await awaitOne(run, id);
  expect(seen().findLast((s) => s.turn).text).not.toContain("your team changed");

  file.agents.nova = { provider: "claude", auth: "apikey", description: "Write independent tests." };
  file.agents.lead.children.allowedChildProfiles = ["lead", "nova"];
  writeFileSync(agentsFile, JSON.stringify(file));
  await cj(["send", run, id, "who is new?", "--key", "new"]);
  await awaitOne(run, id);
  const told = seen().findLast((s) => s.turn).text as string;
  expect(told).toContain("New, yours to bring in: nova: Write independent tests.");
  expect(told).toContain("who is new?");
  const a = await (await scope(run)).getAgent({ agentId: id });
  expect(a.limits.allowedChildProfiles).toEqual(["lead", "nova"]);
  // Its instructions already had the team it started with, by name and with whose it is.
  await cj(["send", run, id, "and now?", "--key", "again"]);
  await awaitOne(run, id);
  expect(seen().findLast((s) => s.turn).text).not.toContain("your team changed");
  await cj(["run", "archive", run]);
}, 180_000);
