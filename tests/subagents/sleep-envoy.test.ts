// `capcomd serve` pauses for 20 s with an agent mid-turn (a short sleep, a busy machine) while its engine keeps
// running. rivetkit starts the engine with RIVET__PEGBOARD__NODE_LOST_THRESHOLD=7000, and the engine tells the envoy
// inside serve that value: after more than 7 s without a ping the envoy stops ALL its actors when it reconnects
// ("reconnected after the envoy lost threshold without a ping; stopping all actors"), which closes the agent's
// database mid-turn ("attempt 1 failed (push_failed): Database is closed") and reloads everything. The engine wrapper
// (src/engine/engine-wrapper.sh) now raises the threshold, and with it the engine's ping timeout (15 s by default:
// past it the engine closes the envoy's connection, and a SQLite commit the agent's actor makes before the envoy has
// reconnected fails as "indeterminate", which closes its database too). A pause of that length then costs nothing.
// The pause is SIGSTOP of serve's process tree only (serve and the engine host, not the rivet-engine), then SIGCONT.
// Slow (about a minute): it lives under tests/subagents, which only `bun run test:scenarios` runs.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine, serveRunnerPids, tailFile } from "../helpers/test-engine";
import { capcomd, sleep, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

// Under the wrapper's 30 s threshold (its default: longer costs that long after every daemon restart), well over the
// 7 s and 15 s the engine had before.
const STOP_MS = 20_000;
let engine: Engine;
let env: Record<string, string>;
let dir = "", vm = "", dataDir = "", runId = "";
let port = 0;
const saved = { ...process.env };
const stopped = new Set<number>();

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-sleep-envoy-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    worker: { provider: "claude", auth: "apikey", maxTurns: 20 },
  } }));
  vm = join(dir, "vm");
  env = {
    ...r.env,
    CAPCOMD_HOME: join(dir, "home"),
    CAPCOMD_HARNESS_SOCKET: join(dir, "home", "harness.sock"),
    CAPCOMD_AGENTS_FILE: agentsFile,
    CAPCOMD_SANDBOX: "fake-host",
    CAPCOMD_AGENT_CLAUDE_BIN: new URL("../agents/fake-claude.sh", import.meta.url).pathname,
    CAPCOMD_AGENT_WORKDIR: vm,
    CAPCOMD_AGENT_POLL_MS: "100",
    CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    ANTHROPIC_API_KEY: "sk-ant-api03-SLEEP-abcdefghijklmnopqrstuvwxyz0123456789",
    CAPCOMD_ENV: "image",
  };
  Object.assign(process.env, env);
  // The wrapper's default is what ships: an operator's override in this shell must not decide the test.
  delete process.env.CAPCOMD_ENGINE_NODE_LOST_THRESHOLD_MS;
  port = await testPort();
  dataDir = join(dir, "engine");
  // info: the envoy's "received init … ProtocolMetadata { envoy_lost_threshold: … }" line is logged at that level.
  engine = new Engine("sleep-envoy", { port, dataDir, env: { RIVET_LOG_LEVEL: "info" } });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

const ps = () => Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,command="]).stdout.toString().split("\n").flatMap((l) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
  return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }] : [];
});
const treeOf = (root: number) => {
  const table = ps(), out = [root];
  for (let i = 0; i < out.length; i++) for (const p of table) if (p.ppid === out[i] && !out.includes(p.pid)) out.push(p.pid);
  return out;
};
const driversOf = (run: string) => ps().filter((p) => p.command.includes(`agent-drive ${run} `)).map((p) => p.pid);
const enginePid = () => { try { return Number(readFileSync(join(dataDir, "engine.pid"), "utf8").trim()) || 0; } catch { return 0; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

afterAll(async () => {
  // Whatever failed above: nothing stays stopped, nothing this file started stays alive, no temp data stays.
  for (const pid of stopped) try { process.kill(pid, "SIGCONT"); } catch {}
  for (const pid of runId ? driversOf(runId) : []) try { process.kill(pid, "SIGKILL"); } catch {}
  for (const p of vm ? ps().filter((p) => p.command.includes(`${vm}/`)) : []) try { process.kill(p.pid, "SIGKILL"); } catch {}
  try { await engine?.stop(); } catch {}
  for (const k of new Set([...Object.keys(env ?? {}), "CAPCOMD_ENGINE_NODE_LOST_THRESHOLD_MS"])) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const cj = async (args: string[]) => {
  const x = await capcomd([...args, "--json"], env);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};

test("serve pauses 20 s with an agent mid-turn: the envoy keeps its actors and the agent's first attempt finishes", async () => {
  runId = (await cj(["run", "new"])).j?.runId;
  expect(runId).toMatch(/^run-/);
  const agent = (await cj(["spawn", runId, "--profile", "worker", "--task", "[hold:45] make the failing test pass", "--key", "w"])).j?.agentId;
  expect(agent).toMatch(/^agt-/);
  const hold = join(vm, agent, "hold.log");
  for (let i = 0; i < 150 && !existsSync(hold); i++) await sleep(200);
  expect(existsSync(hold)).toBe(true);
  expect((await cj(["tree", runId])).code).toBe(0);

  // What the engine told the envoy: the threshold the wrapper gave it, not rivetkit's 7000 (asserted at the end, so a
  // failing run also shows what the pause did).
  const inits = strip(readFileSync(engine.logPath, "utf8")).split("\n").filter((l) => l.includes("received init"));
  const told = inits.map((l) => Number(/envoy_lost_threshold: (\d+)/.exec(l)?.[1]));
  console.log(`    envoy_lost_threshold the envoy was told: ${told.join(", ") || "(no 'received init' line)"}`);

  // The pause: serve's own tree only. The rivet-engine (its own process group) runs on, and so does the agent's "VM".
  const [serve] = await serveRunnerPids(port);
  expect(serve).toBeGreaterThan(1);
  const before = enginePid();
  expect(alive(before)).toBe(true);
  const engineTree = treeOf(before);
  const victims = treeOf(serve!).filter((p) => !engineTree.includes(p));
  expect(victims).toContain(serve!);
  const logAt = readFileSync(engine.logPath, "utf8").length;
  for (const pid of victims) try { process.kill(pid, "SIGSTOP"); stopped.add(pid); } catch {}
  await sleep(STOP_MS);
  for (const pid of victims) try { process.kill(pid, "SIGCONT"); stopped.delete(pid); } catch {}
  const woke = Date.now();

  // The API answers within 5 s of the wake (the unmodified branch answered at +0.4 s; 5 s allows for a loaded laptop).
  let answered = 0;
  while (!answered && Date.now() - woke < 5000) {
    const x = await Promise.race([cj(["tree", runId]), sleep(5000 - (Date.now() - woke)).then(() => null)]);
    if (x?.code === 0) answered = Date.now() - woke; else await sleep(200);
  }
  console.log(`    'tree' answered ${answered ? `${(answered / 1000).toFixed(1)} s` : "NOT within 5 s"} after SIGCONT`);
  expect(answered).toBeGreaterThan(0);
  expect(alive(serve!)).toBe(true);
  expect(enginePid()).toBe(before);   // the engine was never stopped: it is the same one

  // The agent finishes, on its first attempt.
  const done = await cj(["await", runId, agent, "--timeout-ms", "150000"]);
  const a = done.j?.agents?.[0];
  if (a?.status !== "done") console.log(done.stdout, done.stderr, tailFile(engine.logPath, 4000));
  expect(a?.status).toBe("done");
  expect(a?.result?.commit).toMatch(/^[0-9a-f]{40}$/);

  const log = strip(readFileSync(engine.logPath, "utf8").slice(logAt));
  const bad = log.split("\n").filter((l) => /stopping all actors|starting a fresh envoy|attempt \d+ failed|couldn't record its end/.test(l));
  if (bad.length) console.log(`    daemon log since the stop:\n${bad.map((l) => `      ${l.slice(0, 300)}`).join("\n")}`);
  expect(told.length).toBeGreaterThan(0);
  for (const ms of told) expect(ms).toBe(30_000);
  expect(log).not.toContain("reconnected after the envoy lost threshold without a ping; stopping all actors");
  expect(log).not.toContain("stopping all actors");   // also "… after losing the engine connection or registration"
  expect(log).not.toContain("starting a fresh envoy under a new key");
  expect(log).not.toMatch(/attempt 1 failed/);
  console.log(`    hold.log: ${readFileSync(hold, "utf8").trim().split("\n").join(", ")}`);
  for (let i = 0; i < 60 && driversOf(runId).length; i++) await sleep(500);
  expect(driversOf(runId)).toEqual([]);
}, 300_000);
