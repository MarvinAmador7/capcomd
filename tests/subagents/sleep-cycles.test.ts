// A laptop's lid stays closed with an agent running: macOS wakes it for a few seconds every few minutes ("dark wakes")
// and puts it back to sleep. Each sleep outlasts rivet-engine's 30 s topology lease, so on every wake the engine fences
// itself and exits, and `capcomd serve` starts it again in place. Before, serve allowed 5 such restarts per 10 minutes
// of wall clock and exited on the sixth ("the engine on :N exited 6 times in 10 minutes; exiting"): the daemon was dead
// when the lid opened (reproduced 2026-12-08 on six cycles of 35 s asleep, 8 s awake). Now an engine exit that follows
// a resume is the sleep's and isn't counted: the same serve is still there, the API answers, the agent finishes.
//
// The sleep is emulated as in sleep.test.ts: SIGSTOP of the daemon (serve, its engine host, the current engine) for
// longer than the lease, then SIGCONT. A real sleep can't be made by a test; under SIGSTOP every clock runs on, which
// is why serve tells a sleep by a late timer tick (src/utils/clock.ts) and not by comparing clocks.
// Takes about 6 minutes (6 x 35 s stopped, 5 x 8 s awake, then the agent's turn ends).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine, serveRunnerPids } from "../helpers/test-engine";
import { execFileSync, spawn } from "child_process";
import { CLI, REPO, capcomd, sleep, testPort } from "../helpers/engine";
import { privateHarnessSocket } from "../helpers/harness-socket";
import { bareRepo } from "../merge/gitfixture";

const CYCLES = 6, STOP_MS = 35_000, AWAKE_MS = 8000;
// The fake agent holds its turn past the last wake (6 x 35 s + 5 x 8 s = 250 s).
const HOLD_S = 300;
// How long after the last wake `tree` must answer. One restart took 19.9 s until the API answered on the unmodified
// branch (a single 30 s stop, this laptop, 2026-12-08): three times that, for a loaded machine.
const API_BACK_MS = 60_000;

let engine: Engine | undefined;
let env: Record<string, string> | undefined;
let dir = "", vm = "", dataDir = "", home = "", port = 0, runId = "";
const saved = { ...process.env };
const stopped = new Set<number>();
/** What the second test started (serve process groups, engines), killed in teardown whatever happened. */
const strays = { groups: new Set<number>(), pids: new Set<number>(), dirs: new Set<string>() };
const T0 = Date.now();
const say = (s: string) => console.log(`    [+${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-sleep-cycles-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    worker: { provider: "claude", auth: "apikey", maxTurns: 20 },
  } }));
  vm = join(dir, "vm");
  home = join(dir, "home");
  env = {
    ...r.env,
    CAPCOMD_HOME: home,
    CAPCOMD_HARNESS_SOCKET: join(home, "harness.sock"),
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
  port = await testPort();
  dataDir = join(dir, "engine");
  engine = new Engine("sleep-cycles", { port, dataDir });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

const ps = () => Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,command="]).stdout.toString().split("\n").flatMap((l) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
  return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }] : [];
});
const treeOf = (root: number) => {
  if (!root) return [];
  const table = ps(), out = [root];
  for (let i = 0; i < out.length; i++) for (const p of table) if (p.ppid === out[i] && !out.includes(p.pid)) out.push(p.pid);
  return out;
};
// The detached driver processes (`capcomd agent-drive <run> <agt>`) of a run, by pid.
const driversOf = (run: string) => ps().filter((p) => p.command.includes(`agent-drive ${run} `)).map((p) => p.pid);
const enginePid = () => { try { return Number(readFileSync(join(dataDir, "engine.pid"), "utf8").trim()) || 0; } catch { return 0; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
/** What serve itself said (its "capcomd serve: …" lines), from this daemon's log. */
const serveLines = () => { try { return strip(readFileSync(engine!.logPath, "utf8")).split("\n").filter((l) => l.includes("capcomd serve:")); } catch { return []; } };
/** The daemon's own events (harness-state.json in its home). */
const daemonEvents = (): Array<{ type: string; text: string; data: any }> => {
  const p = join(home, "harness-state.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")).daemonEvents ?? []) : [];
};

afterAll(async () => {
  for (const pid of stopped) try { process.kill(pid, "SIGCONT"); } catch {}
  for (const pid of runId ? driversOf(runId) : []) try { process.kill(pid, "SIGKILL"); } catch {}
  // And the agent's "VM" (detached, as a real one), should the test have failed before the agent finished.
  for (const p of vm ? ps().filter((p) => p.command.includes(`${vm}/`)) : []) try { process.kill(p.pid, "SIGKILL"); } catch {}
  // The engine serve restarted in place (its pid file names it), should serve have died without stopping it.
  const left = dataDir ? enginePid() : 0;
  for (const g of strays.groups) try { process.kill(-g, "SIGKILL"); } catch {}
  for (const pid of strays.pids) try { process.kill(pid, "SIGKILL"); } catch {}
  try { await engine?.stop(); } finally {
    for (const d of strays.dirs) rmSync(d, { recursive: true, force: true });
    if (left && alive(left) && ps().some((p) => p.pid === left && p.command.includes(`${dataDir}/`))) try { process.kill(left, "SIGKILL"); } catch {}
    for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

const cj = async (args: string[]) => {
  const x = await capcomd([...args, "--json"], env);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};
const brief = (x: { code: number; stdout: string; stderr: string; j: any }) =>
  x.j?.error ? `exit=${x.code} ${x.j.error.code}: ${x.j.error.message}` : `exit=${x.code} ${strip(x.stderr || x.stdout).trim().split("\n").pop()?.slice(0, 200)}`;

test(`the lid stays closed: ${CYCLES} dark wakes (${STOP_MS / 1000} s asleep, ${AWAKE_MS / 1000} s awake) and the daemon, the run and its agent are still there`, async () => {
  runId = (await cj(["run", "new"])).j?.runId;
  expect(runId).toMatch(/^run-/);
  const agent = (await cj(["spawn", runId, "--profile", "worker", "--task", `[hold:${HOLD_S}] make the failing test pass`, "--key", "w"])).j?.agentId;
  expect(agent).toMatch(/^agt-/);
  const hold = join(vm, agent, "hold.log");
  for (let i = 0; i < 150 && !existsSync(hold); i++) await sleep(200);
  expect(existsSync(hold)).toBe(true);
  expect((await cj(["tree", runId])).code).toBe(0);

  const serves = await serveRunnerPids(port);
  expect(serves.length).toBeGreaterThan(0);
  const first = enginePid();
  expect(alive(first)).toBe(true);
  // The daemon as it is now (serve, the engine host), then each cycle the engine of the moment: serve starts a new one
  // after every wake.
  const daemon = [...new Set(serves.flatMap(treeOf))].filter((p) => !treeOf(first).includes(p));
  say(`port ${port}: serve ${serves.join(",")}, engine ${first}`);

  for (let c = 1; c <= CYCLES; c++) {
    const now = [...new Set([...daemon.filter(alive), ...treeOf(enginePid()).filter(alive), ...driversOf(runId).flatMap(treeOf)])];
    for (const pid of now) try { process.kill(pid, "SIGSTOP"); stopped.add(pid); } catch {}
    say(`cycle ${c}/${CYCLES}: SIGSTOP to ${now.join(",")}`);
    await sleep(STOP_MS);
    for (const pid of now) try { process.kill(pid, "SIGCONT"); stopped.delete(pid); } catch {}
    say(`cycle ${c}/${CYCLES}: SIGCONT; serve ${serves.every(alive) ? "up" : "DEAD"}`);
    if (c < CYCLES) await sleep(AWAKE_MS);
  }
  const woke = Date.now();

  // The lid opens. `tree` answers within API_BACK_MS, from the same serve.
  let tree = await cj(["tree", runId]);
  while (tree.code !== 0 && Date.now() - woke < API_BACK_MS) { await sleep(1000); tree = await cj(["tree", runId]); }
  const backMs = Date.now() - woke;
  say(tree.code === 0 ? `tree answered ${(backMs / 1000).toFixed(1)} s after the last wake` : `tree after ${(backMs / 1000).toFixed(1)} s: ${brief(tree)}`);
  for (const l of serveLines()) console.log(`      ${l.slice(0, 220)}`);
  expect(serves.filter((p) => !alive(p))).toEqual([]); // the same serve, never restarted
  expect(serveLines().join("\n")).not.toMatch(/exiting/);
  expect(tree.code).toBe(0);
  expect(tree.j?.error).toBeUndefined();

  // The run is there: `status` shows it, and never says it doesn't exist.
  const status = await cj(["status", runId]);
  if (status.code !== 0) say(`status: ${brief(status)}`);
  expect(strip(status.stdout + status.stderr)).not.toMatch(/not found/i);
  expect(status.code).toBe(0);
  expect(status.j?.run?.runId).toBe(runId);

  // serve said what happened, on the daemon's stream: it resumed, and it restarted its engine because of the sleep.
  const events = daemonEvents();
  const types = events.map((e) => e.type);
  expect(types).toContain("daemon.slept");
  expect(types).toContain("daemon.resumed");
  expect(types).toContain("engine.restarted");
  expect(types).toContain("engine.ready");
  const restarts = events.filter((e) => e.type === "engine.restarted");
  say(`daemon events: ${events.filter((e) => e.type === "daemon.resumed").length} daemon.resumed, ${restarts.length} engine.restarted (${restarts.map((e) => e.data.reason).join(",")})`);
  expect(restarts.every((e) => e.data.reason === "sleep")).toBe(true);
  expect(events.find((e) => e.type === "daemon.resumed")!.text).toMatch(/^resumed after sleep \(slept \d+ s\)$/);
  expect(enginePid()).not.toBe(first);

  // The agent's turn ends after the last wake: it finishes with its commit.
  const done = await cj(["await", runId, agent, "--timeout-ms", String((HOLD_S + 150) * 1000)]);
  const a = done.j?.agents?.[0];
  if (a?.status !== "done") { say(`await: ${brief(done)}`); console.log(strip(readFileSync(engine!.logPath, "utf8")).slice(-4000)); }
  expect(a?.status).toBe("done");
  expect(a?.result?.commit).toMatch(/^[0-9a-f]{40}$/);
  say(`agent ${a?.status}, commit ${a?.result?.commit}; hold.log: ${readFileSync(hold, "utf8").trim().split("\n").join(", ")}`);
  expect(serves.filter((p) => !alive(p))).toEqual([]);
}, 900_000);

// A serve that dies without stopping its engine (killed, or rivetkit's own process.exit) leaves that engine holding the
// ports. Before, the serve launchd started next checked the ports first and exited 1 ("already in use"), again and
// again while the old engine lived; the stale-engine stop came only after that check. Now it stops the orphaned engine
// its pid file names first.
test("a serve started while its previous, orphaned engine still holds the ports stops that engine and starts", async () => {
  const p = await testPort();
  const data = mkdtempSync(join(tmpdir(), "capcomd-sleep-cycles-stale-"));
  strays.dirs.add(data);
  const pidFile = join(data, "engine.pid");
  const pidOf = () => { try { return Number(readFileSync(pidFile, "utf8").trim()) || 0; } catch { return 0; } };
  const start = () => {
    const child = spawn(process.execPath, [CLI, "serve", "--port", String(p)], { cwd: REPO, env: { ...process.env, CAPCOMD_TEST_ENGINE_DATA: data, CAPCOMD_ENGINE_PIDFILE: pidFile, CAPCOMD_HARNESS_SOCKET: privateHarnessSocket() }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    strays.groups.add(child.pid!);
    const s = { child, out: "", code: undefined as number | null | undefined };
    child.stdout!.on("data", (d) => (s.out += d)); child.stderr!.on("data", (d) => (s.out += d));
    child.on("exit", (c) => { s.code = c; });
    return s;
  };
  const upWithin = async (s: ReturnType<typeof start>, ms: number) => { const t = Date.now(); while (!s.out.includes("Rivet engine running") && s.code === undefined && Date.now() - t < ms) await sleep(250); return s.out.includes("Rivet engine running"); };

  const s1 = start();
  expect(await upWithin(s1, 90_000)).toBe(true);
  const old = pidOf();
  expect(old).toBeGreaterThan(1);
  strays.pids.add(old);
  // The premise: the engine is in a group of its own (rivetkit starts it so on macOS), so it outlives a serve killed
  // with its group. On Linux CI it died with serve (shard 6, 2026-12-09: alive(old) false 2 s after the kill): there is
  // no orphan to stop there, so say so and end, rather than fail on a premise that doesn't hold.
  const groupOf = (pid: number) => { try { return Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim()) || 0; } catch { return 0; } };
  const engineGroup = groupOf(old);
  say(`engine pid ${old} is in process group ${engineGroup}; serve's group is ${s1.child.pid}`);
  if (engineGroup === s1.child.pid) { console.log("the engine shares serve's process group here, so killing serve's group takes it too: no orphan to test"); s1.child.kill("SIGKILL"); return; }
  // serve dies hard (its whole group); the engine, in a group of its own, lives on and keeps the ports.
  process.kill(-s1.child.pid!, "SIGKILL");
  for (let i = 0; i < 40 && s1.code === undefined; i++) await sleep(100);
  expect(alive(old)).toBe(true);

  const s2 = start();
  const up = await upWithin(s2, 90_000);
  if (!up) console.log(strip(s2.out).slice(-1500));
  expect(strip(s2.out)).not.toContain("already in use");
  expect(up).toBe(true);
  expect(strip(s2.out)).toMatch(/\d{4}-\d\d-\d\dT[\d:.]+Z capcomd serve: stopping the engine an earlier serve left on :\d+ \(pid \d+\)/);
  expect(alive(old)).toBe(false);
  const fresh = pidOf();
  expect(fresh).not.toBe(old);
  strays.pids.add(fresh);
  // A graceful stop takes its own engine with it.
  s2.child.kill("SIGTERM");
  for (let i = 0; i < 200 && s2.code === undefined; i++) await sleep(100);
  expect(s2.code).toBe(0);
  expect(alive(fresh)).toBe(false);
}, 240_000);
