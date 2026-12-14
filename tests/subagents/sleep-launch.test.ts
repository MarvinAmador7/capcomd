// Agents launched by a daemon that has been up a long time must start and run: a new one, and a paused one resumed.
// 1. After a sleep, serve starts its engine again in place (src/cli/commands/serve.ts restartEngine): the sleep is
//    emulated as in sleep.test.ts, SIGSTOP of the daemon (serve, its engine host, the engine) for longer than the
//    engine's 30 s lease. (A guard: this worked before too.)
// 2. TMPDIR is cleaned under the running daemon (`find $TMPDIR -maxdepth 1 -name 'capcomd-*' -exec rm -rf {} +`, the
//    usual cleanup of leaked test folders; the OS cleans it too). Before, This Mac's `setsid` stand-in lived in a TMPDIR
//    folder the daemon made once: with it gone, the launch said "started" but run.sh never ran (no agent.pid), and the
//    agent stayed `running` with no process until the daemon was restarted (2026-12-14).
// The daemon gets a TMPDIR of its own (never the developer's: another daemon's files are there) and a PATH without
// any daemon's stand-ins (an agent running these tests has its own daemon's on PATH).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine, serveRunnerPids, tailFile } from "../helpers/test-engine";
import { capcomd, sleep, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

let engine: Engine | undefined;
let env: Record<string, string> = {};
let dir = "", vm = "", dataDir = "", port = 0, tmp = "";
const runs: string[] = [];
const saved = { ...process.env };
const stopped = new Set<number>();

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-sleep-launch-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    worker: { provider: "claude", auth: "apikey", maxTurns: 20 },
  } }));
  vm = join(dir, "vm");
  tmp = join(dir, "tmp");
  mkdirSync(tmp, { recursive: true });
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
    ANTHROPIC_API_KEY: "sk-ant-api03-SLEEPLAUNCH-abcdefghijklmnopqrstuvwxyz0123456789",
    CAPCOMD_ENV: "image",
    TMPDIR: tmp,
    PATH: (process.env.PATH ?? "").split(":").filter((p) => !/capcomd-hostshims-|\/host\/shims$/.test(p)).join(":"),
  };
  Object.assign(process.env, env);
  port = await testPort();
  dataDir = join(dir, "engine");
  engine = new Engine("sleep-launch", { port, dataDir });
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

afterAll(async () => {
  for (const pid of stopped) try { process.kill(pid, "SIGCONT"); } catch {}
  for (const pid of runs.flatMap(driversOf)) try { process.kill(pid, "SIGKILL"); } catch {}
  for (const p of vm ? ps().filter((p) => p.command.includes(`${vm}/`)) : []) try { process.kill(p.pid, "SIGKILL"); } catch {}
  await engine?.stop();
  for (const k of Object.keys(env)) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const cj = async (args: string[]) => {
  const x = await capcomd([...args, "--json"], env);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};

/** A launch before anything happens to the daemon (it has used its sandbox, as a daemon up for days has), and an agent
 *  paused before it started. */
async function before(): Promise<{ run: string; paused: string }> {
  const run = (await cj(["run", "new"])).j?.runId;
  expect(run).toMatch(/^run-/);
  runs.push(run);
  const first = (await cj(["spawn", run, "--profile", "worker", "--task", "plain job before", "--key", "w0"])).j?.agentId;
  expect((await cj(["await", run, first, "--timeout-ms", "90000"])).j?.agents?.[0]?.status).toBe("done");
  const paused = (await cj(["spawn", run, "--profile", "worker", "--task", "plain job paused", "--key", "w1", "--no-start"])).j?.agentId;
  expect(paused).toMatch(/^agt-/);
  expect((await cj(["pause", run])).j).toMatchObject({ paused: [paused] });
  return { run, paused };
}

/** Then a new agent launches and the paused one, resumed, launches too: both finish. */
async function after(run: string, paused: string): Promise<void> {
  const fresh = (await cj(["spawn", run, "--profile", "worker", "--task", "plain job after", "--key", "w2"])).j?.agentId;
  expect(fresh).toMatch(/^agt-/);
  expect((await cj(["resume", run])).j?.resumed).toEqual([paused]);
  const done = (await cj(["await", run, fresh, paused, "--timeout-ms", "120000"])).j?.agents ?? [];
  if (done.some((a: any) => a.status !== "done")) console.log(JSON.stringify(done.map((a: any) => ({ agentId: a.agentId, status: a.status, stuck: a.stuck, error: a.result?.error })), null, 1), tailFile(engine!.logPath, 3000));
  expect(done.map((a: any) => a.status)).toEqual(["done", "done"]);
}

test("after serve restarts its engine in place on a wake, a new agent and a resumed paused one launch and finish", async () => {
  const { run, paused } = await before();
  const [serve] = await serveRunnerPids(port);
  const was = enginePid();
  expect(alive(was)).toBe(true);
  const victims = [...new Set([...treeOf(serve!), ...treeOf(was)])];
  for (const pid of victims) try { process.kill(pid, "SIGSTOP"); stopped.add(pid); } catch {}
  await sleep(40_000);
  for (const pid of victims) try { process.kill(pid, "SIGCONT"); stopped.delete(pid); } catch {}

  let now = 0;
  for (let i = 0; i < 90 && !(now && now !== was && alive(now)); i++) { await sleep(1000); now = enginePid(); }
  expect(now).not.toBe(was);
  const answers = () => fetch(`${env.CAPCOMD_ENDPOINT}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  const woke = Date.now();
  while (!(await answers()) && Date.now() - woke < 90_000) await sleep(500);
  expect(tailFile(engine!.logPath, 40_000)).toContain(`capcomd serve: the engine on :${port} exited`);
  expect(alive(serve!)).toBe(true);
  await after(run, paused);
}, 360_000);

test("TMPDIR is cleaned under the running daemon: a new agent and a resumed paused one still launch and finish", async () => {
  const { run, paused } = await before();
  // The cleanup, on the daemon's TMPDIR; and capcomd's own stand-ins too, which come back by themselves.
  const gone = readdirSync(tmp).filter((n) => n.startsWith("capcomd-"));
  Bun.spawnSync(["sh", "-c", `find "$1" -maxdepth 1 -name 'capcomd-*' -exec rm -rf {} +`, "sh", tmp]);
  rmSync(join(env.CAPCOMD_HOME!, "host", "shims"), { recursive: true, force: true });
  console.log(`    removed from the daemon's TMPDIR: ${gone.map((n) => n.replace(/-[^-]+$/, "-*")).filter((n, i, a) => a.indexOf(n) === i).join(", ") || "nothing"}`);
  await after(run, paused);
}, 360_000);
