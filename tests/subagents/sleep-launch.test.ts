// After a sleep, serve starts its engine again in place (src/cli/commands/serve.ts restartEngine). Agents launched
// after that must start and run: a new one, and a paused one that is resumed. The sleep is emulated as in
// sleep.test.ts: SIGSTOP of the daemon (serve, its engine host, the engine) for longer than the engine's 30 s lease.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine, serveRunnerPids, tailFile } from "../helpers/test-engine";
import { capcomd, sleep, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

let engine: Engine | undefined;
let env: Record<string, string> = {};
let dir = "", vm = "", dataDir = "", port = 0, runId = "";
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
  for (const pid of runId ? driversOf(runId) : []) try { process.kill(pid, "SIGKILL"); } catch {}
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

test("after serve restarts its engine in place on a wake, a new agent and a resumed paused one launch and finish", async () => {
  const run = (runId = (await cj(["run", "new"])).j?.runId);
  expect(run).toMatch(/^run-/);
  // A launch before the sleep, so the daemon has used its sandbox already (as a daemon that ran for days has).
  const first = (await cj(["spawn", run, "--profile", "worker", "--task", "plain job before", "--key", "w0"])).j?.agentId;
  expect((await cj(["await", run, first, "--timeout-ms", "90000"])).j?.agents?.[0]?.status).toBe("done");
  const paused = (await cj(["spawn", run, "--profile", "worker", "--task", "plain job paused", "--key", "w1", "--no-start"])).j?.agentId;
  expect(paused).toMatch(/^agt-/);
  expect((await cj(["pause", run])).j).toMatchObject({ paused: [paused] });

  const [serve] = await serveRunnerPids(port);
  const before = enginePid();
  expect(alive(before)).toBe(true);
  const victims = [...new Set([...treeOf(serve!), ...treeOf(before)])];
  for (const pid of victims) try { process.kill(pid, "SIGSTOP"); stopped.add(pid); } catch {}
  await sleep(40_000);
  for (const pid of victims) try { process.kill(pid, "SIGCONT"); stopped.delete(pid); } catch {}

  let after = 0;
  for (let i = 0; i < 90 && !(after && after !== before && alive(after)); i++) { await sleep(1000); after = enginePid(); }
  expect(after).not.toBe(before);
  const answers = () => fetch(`${env.CAPCOMD_ENDPOINT}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  const woke = Date.now();
  while (!(await answers()) && Date.now() - woke < 90_000) await sleep(500);
  expect(tailFile(engine!.logPath, 40_000)).toContain(`capcomd serve: the engine on :${port} exited`);
  expect(alive(serve!)).toBe(true);

  const fresh = (await cj(["spawn", run, "--profile", "worker", "--task", "plain job after", "--key", "w2"])).j?.agentId;
  expect(fresh).toMatch(/^agt-/);
  expect((await cj(["resume", run])).j?.resumed).toEqual([paused]);
  const done = (await cj(["await", run, fresh, paused, "--timeout-ms", "120000"])).j?.agents ?? [];
  if (done.some((a: any) => a.status !== "done")) console.log(JSON.stringify(done, null, 1).slice(0, 3000), tailFile(engine!.logPath, 4000));
  expect(done.map((a: any) => a.status)).toEqual(["done", "done"]);
}, 360_000);
