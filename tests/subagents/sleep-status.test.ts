// What a person sees when the lid opens: `capcomd status <run>`, `capcomd doctor` and `capcomd tree <run>` asked again
// and again from the moment of the wake, with an agent mid-turn, until that agent ends. The machine "slept" 40 s,
// longer than rivet-engine's 30 s lease, so the engine fences itself and exits on the wake and `capcomd serve` starts it
// again in place. Before, a status or tree asked in that window said "Rivet engine not reachable … Start the engine
// with `capcomd serve`" (and people did, and the second daemon fought the first over the ports), and nothing said the
// daemon was coming back. Now every answer in the window is either the run or "resuming after sleep"
// (src/utils/recovery.ts, src/cli/status-text.ts, assertEngine in src/core/relay.ts), and the state clears by itself.
//
// The sleep is emulated as in sleep-cycles.test.ts: SIGSTOP of the daemon (serve, its engine host), the engine's tree
// and the agent's driver, then SIGCONT. It is NOT a real sleep: under SIGSTOP every clock runs on, which is why serve
// tells a sleep by a late timer tick (src/utils/clock.ts). A real lid close can't be made by a test.
// Takes about two and a half minutes; it lives under tests/subagents, which only `bun run test:scenarios` runs.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine, serveRunnerPids } from "../helpers/test-engine";
import { capcomd, sleep, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

// Over the engine's 30 s lease (and over the 30 s envoy threshold of src/engine/engine-wrapper.sh).
const STOP_MS = 40_000;
// The fake agent's turn: it started a few seconds before the stop, so it ends about a minute after the wake.
const HOLD_S = 100;
const POLL_MS = 500;
// The recovery state is gone this long after the wake, at most (the task's bound: the engine is back in about 20 s
// and the state settles 30 s after that, src/utils/recovery.ts settleMs).
const CLEAR_MS = 90_000;
// Each polled command answers within this (the bound sleep-cycles.test.ts gives `tree` after a wake: three times the
// 19.9 s one engine restart took on the unmodified branch).
const ANSWER_MS = 60_000;
// The polls stop when the agent has ended and the state has cleared, or here.
const POLL_MAX_MS = 240_000;

let engine: Engine | undefined;
let env: Record<string, string> | undefined;
let dir = "", vm = "", dataDir = "", home = "", port = 0, runId = "";
const saved = { ...process.env };
const stopped = new Set<number>();
const T0 = Date.now();
const say = (s: string) => console.log(`    [+${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-sleep-status-"));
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
  engine = new Engine("sleep-status", { port, dataDir });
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
const daemonEvents = (): Array<{ at: number; type: string; text: string; data: any }> => {
  const p = join(home, "harness-state.json");
  try { return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")).daemonEvents ?? []) : []; } catch { return []; }
};

afterAll(async () => {
  // Whatever failed above: nothing stays stopped, nothing this file started stays alive, no temp data stays.
  for (const pid of stopped) try { process.kill(pid, "SIGCONT"); } catch {}
  for (const pid of runId ? driversOf(runId) : []) try { process.kill(pid, "SIGKILL"); } catch {}
  // The agent's "VM" (detached, as a real one), should the test have failed before the agent finished.
  for (const p of vm ? ps().filter((p) => p.command.includes(`${vm}/`)) : []) try { process.kill(p.pid, "SIGKILL"); } catch {}
  // The engine serve restarted in place (its pid file names it), should serve have died without stopping it.
  const left = dataDir ? enginePid() : 0;
  try { await engine?.stop(); } finally {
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
// No keys for `doctor`: it reports "no credential" for each agent without asking a provider's API (the daemon and its
// agent keep the fake key they started with).
const DOCTOR_ENV = { ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" };

/** One answer of one command: when it was asked and answered (ms after SIGCONT), and everything it printed. */
type Seen = { cmd: "status" | "doctor" | "tree"; asked: number; answered: number; code: number; text: string };
const RESUMING = /resuming after sleep/;
/** An engine that didn't answer, however it is worded (the engine's own codes, the CLI's, a refused connection). */
const ENGINE_ERROR = /deadline|engine_unreachable|engine_recovering|request_timeout|service_unavailable|connect_unavailable|not registered|ECONNREFUSED|ConnectionRefused|Unable to connect|fetch failed|Start the engine with/i;
const one = (s: Seen) => `+${(s.asked / 1000).toFixed(1)}s..+${(s.answered / 1000).toFixed(1)}s ${s.cmd} exit=${s.code}: ${s.cmd === "tree" && s.code === 0 ? `ok, agent ${[...s.text.replace(/\s+/g, "").matchAll(/"status":"(\w+)"/g)].map((m) => m[1]).join(",")}`
  : s.text.trim().split("\n").filter((l) => /Daemon:|daemon:|State:|✗|"error"|Error|recover|resum/.test(l)).map((l) => l.trim()).join(" | ").slice(0, 420) || s.text.trim().split("\n")[0]?.slice(0, 200)}`;

test(`the lid opens after ${STOP_MS / 1000} s: status, doctor and tree say "resuming after sleep", never "not found", and the state clears`, async () => {
  runId = (await cj(["run", "new"])).j?.runId;
  expect(runId).toMatch(/^run-/);
  const agent = (await cj(["spawn", runId, "--profile", "worker", "--task", `[hold:${HOLD_S}] make the failing test pass`, "--key", "w"])).j?.agentId;
  expect(agent).toMatch(/^agt-/);
  const hold = join(vm, agent, "hold.log");
  for (let i = 0; i < 150 && !existsSync(hold); i++) await sleep(200);
  expect(existsSync(hold)).toBe(true);
  expect((await cj(["tree", runId])).code).toBe(0);
  // Before the sleep: the run is there and nothing is recovering.
  const calm = await capcomd(["status", runId], env);
  expect(calm.code).toBe(0);
  expect(strip(calm.stdout)).toContain(`Run: ${runId}`);
  expect(strip(calm.stdout + calm.stderr)).not.toMatch(RESUMING);

  const serves = await serveRunnerPids(port);
  expect(serves.length).toBeGreaterThan(0);
  const first = enginePid();
  expect(alive(first)).toBe(true);
  // The whole daemon: serve's tree (serve, the engine host), the engine's tree, the agent's driver.
  const victims = [...new Set([...serves.flatMap(treeOf), ...treeOf(first), ...driversOf(runId).flatMap(treeOf)])].filter(alive);
  expect(victims).toEqual(expect.arrayContaining([...serves, first]));
  say(`port ${port}: serve ${serves.join(",")}, engine ${first}; SIGSTOP to ${victims.join(",")}`);
  for (const pid of victims) try { process.kill(pid, "SIGSTOP"); stopped.add(pid); } catch {}
  await sleep(STOP_MS);
  for (const pid of victims) try { process.kill(pid, "SIGCONT"); stopped.delete(pid); } catch {}
  const woke = Date.now();
  say(`SIGCONT after ${STOP_MS / 1000} s; serve ${serves.every(alive) ? "up" : "DEAD"}`);

  // From the wake on: each command asked again ~500 ms after its last answer, every output kept.
  const seen: Seen[] = [];
  let polling = true;
  const poll = async (cmd: Seen["cmd"], args: string[], extra: Record<string, string> = {}) => {
    while (polling) {
      const asked = Date.now() - woke;
      const x = await capcomd(args, { ...env, ...extra });
      seen.push({ cmd, asked, answered: Date.now() - woke, code: x.code, text: strip(x.stdout + (x.stderr ? `\n${x.stderr}` : "")) });
      await sleep(POLL_MS);
    }
  };
  const loops = [poll("status", ["status", runId]), poll("doctor", ["doctor"], DOCTOR_ENV), poll("tree", ["tree", runId, "--json"])];
  // Until the agent has ended (tree says so) and status and doctor both answered without the recovery row.
  // (The run has this one agent.)
  const agentEnded = () => seen.some((s) => { const t = s.text.replace(/\s+/g, ""); return s.cmd === "tree" && s.code === 0 && /"status":"(done|failed|cancelled)"/.test(t) && !t.includes('"status":"running"'); });
  const calmAgain = (cmd: Seen["cmd"]) => { const l = seen.filter((s) => s.cmd === cmd).at(-1); return !!l && !RESUMING.test(l.text) && !ENGINE_ERROR.test(l.text) && (cmd !== "status" || l.code === 0); };
  let clearedAt = 0;
  try {
    while (Date.now() - woke < POLL_MAX_MS) {
      await sleep(250);
      if (!clearedAt && seen.some((s) => RESUMING.test(s.text)) && calmAgain("status") && calmAgain("doctor")) clearedAt = Date.now() - woke;
      if (clearedAt && agentEnded()) break;
    }
  } finally { polling = false; await Promise.all(loops); }

  // What was seen, in order (a line each; the whole of a failing answer below).
  seen.sort((a, b) => a.asked - b.asked);
  const by = (cmd: Seen["cmd"]) => seen.filter((s) => s.cmd === cmd);
  say(`${seen.length} answers kept: ${by("status").length} status, ${by("doctor").length} doctor, ${by("tree").length} tree`);
  let prev = "";
  for (const s of seen) { const l = one(s), k = `${s.cmd} ${l.replace(/^\S+ /, "")}`; if (k !== prev) console.log(`      ${l}`); prev = k; }
  for (const l of serveLines()) console.log(`      ${l.slice(0, 220)}`);
  const events = daemonEvents();
  for (const e of events.filter((e) => /^(daemon\.(slept|resumed)|engine\.(restarted|ready))$/.test(e.type))) console.log(`      event +${((e.at - woke) / 1000).toFixed(1)}s ${e.type}: ${e.text}`);

  // (a) The run is never "not found", and no answer is an engine error that doesn't say the daemon is resuming.
  const notFound = seen.filter((s) => /not.?found/i.test(s.text));
  if (notFound.length) console.log(`    said "not found" (${notFound.length}):\n${notFound.slice(0, 3).map((s) => `${one(s)}\n${s.text}`).join("\n")}`);
  expect(notFound.map(one)).toEqual([]);
  const bare = seen.filter((s) => ENGINE_ERROR.test(s.text) && !RESUMING.test(s.text));
  if (bare.length) console.log(`    engine errors without the resuming text (${bare.length}):\n${bare.slice(0, 3).map((s) => `${one(s)}\n${s.text}`).join("\n")}`);
  expect(bare.map(one)).toEqual([]);
  // Nor does any answer tell the person to start the engine: the daemon is bringing it back, and a second one would
  // fight it over the ports.
  expect(seen.filter((s) => /Start the engine with|capcomd serve/.test(s.text)).map(one)).toEqual([]);
  // And status and tree, when they fail at all, fail saying so.
  expect(seen.filter((s) => s.cmd !== "doctor" && s.code !== 0 && !RESUMING.test(s.text)).map(one)).toEqual([]);

  // (b) While the engine was restarting, status or doctor said so, in recovery.ts's words: observed directly, from an
  // answer asked between the daemon's engine.restarted and engine.ready events.
  const types = events.map((e) => e.type);
  expect(types).toContain("daemon.slept");
  expect(types).toContain("daemon.resumed");
  expect(types).toContain("engine.restarted");
  expect(types).toContain("engine.ready");
  const restarted = events.find((e) => e.type === "engine.restarted")!, ready = events.find((e) => e.type === "engine.ready")!;
  expect(restarted.data.reason).toBe("sleep");
  expect(events.filter((e) => e.type === "engine.restarted").length).toBe(1);
  expect(events.find((e) => e.type === "daemon.resumed")!.text).toMatch(/^resumed after sleep \(slept \d+ s\)$/);
  expect(enginePid()).not.toBe(first);
  const said = seen.filter((s) => s.cmd !== "tree" && RESUMING.test(s.text));
  expect(said.length).toBeGreaterThan(0);
  const during = said.filter((s) => /resuming after sleep \(slept \d+ s\): engine restarting/.test(s.text));
  say(`engine restarting from +${((restarted.at - woke) / 1000).toFixed(1)}s to +${((ready.at - woke) / 1000).toFixed(1)}s; ${said.length} status/doctor answers said "resuming after sleep", ${during.length} of them "engine restarting"`);
  expect(during.length).toBeGreaterThan(0);
  expect(during.some((s) => s.answered >= restarted.at - woke && s.asked <= ready.at - woke)).toBe(true);
  expect(by("doctor").some((s) => /^\s*daemon: resuming after sleep \(slept \d+ s\)/m.test(s.text))).toBe(true);

  // status says it too, as its last row, when it is the answer that waited for the engine.
  expect(by("status").some((s) => s.code === 0 && /^Daemon: resuming after sleep \(slept \d+ s\)/m.test(s.text))).toBe(true);

  // Every answer came within ANSWER_MS of being asked.
  const slowest = seen.reduce((a, b) => (b.answered - b.asked > a.answered - a.asked ? b : a));
  say(`slowest answer: ${((slowest.answered - slowest.asked) / 1000).toFixed(1)} s (${slowest.cmd}, asked +${(slowest.asked / 1000).toFixed(1)}s)`);
  if (process.env.SHOW_OUTPUT) {
    const logs = join(dataDir, ".rivetkit", "var", "logs", "rivet-engine");
    console.log(`--- the daemon's log\n${strip(readFileSync(engine!.logPath, "utf8")).slice(-30_000)}`);
    for (const f of existsSync(logs) ? readdirSync(logs).sort().slice(-2) : []) console.log(`--- ${f}\n${strip(readFileSync(join(logs, f), "utf8")).slice(-30_000)}`);
  }
  expect(seen.filter((s) => s.answered - s.asked > ANSWER_MS).map(one)).toEqual([]);

  // (c) The state clears by itself: within CLEAR_MS of the wake status and doctor no longer say it, and the daemon is
  // healthy (doctor's report and the daemon's own health answer: nothing recovering).
  const lastSaid = Math.max(...said.map((s) => s.answered));
  say(`last "resuming after sleep" answered at +${(lastSaid / 1000).toFixed(1)}s; status and doctor both calm at +${(clearedAt / 1000).toFixed(1)}s`);
  expect(clearedAt).toBeGreaterThan(0);
  expect(clearedAt).toBeLessThan(CLEAR_MS);
  expect(lastSaid).toBeLessThan(CLEAR_MS);
  for (const cmd of ["status", "doctor"] as const) expect(by(cmd).filter((s) => s.asked > lastSaid && (RESUMING.test(s.text) || ENGINE_ERROR.test(s.text))).map(one)).toEqual([]);
  const status = await capcomd(["status", runId], env);
  expect(status.code).toBe(0);
  expect(strip(status.stdout)).toContain(`Run: ${runId}`);
  expect(strip(status.stdout + status.stderr)).not.toMatch(/Daemon:|resuming|recovering/);
  const doctor = await capcomd(["doctor"], { ...env, ...DOCTOR_ENV });
  expect(strip(doctor.stdout)).toContain("doctor: vm from");
  expect(strip(doctor.stdout + doctor.stderr)).not.toMatch(/daemon:|resuming|recovering/);
  const doctorJson = await capcomd(["doctor", "--json"], { ...env, ...DOCTOR_ENV });
  expect(JSON.parse(doctorJson.stdout.trim().split("\n").pop()!)).toMatchObject({ recovery: null });
  const health = (await (await fetch("http://localhost/v1/health", { unix: engine!.harnessSocket, signal: AbortSignal.timeout(5000) } as RequestInit)).json()) as Record<string, unknown>;
  expect(health).toMatchObject({ ok: true, api: "harness.v1", recovery: null });

  // (d) The same serve, never restarted, and the agent ends done with its commit.
  expect(serves.filter((p) => !alive(p))).toEqual([]);
  expect(await serveRunnerPids(port)).toEqual(serves);
  expect(serveLines().join("\n")).not.toMatch(/exiting/);
  const done = await cj(["await", runId, agent, "--timeout-ms", String((HOLD_S + 60) * 1000)]);
  const a = done.j?.agents?.[0];
  if (a?.status !== "done") { say(`await: exit=${done.code} ${strip(done.stderr || done.stdout).trim().slice(-300)}`); console.log(strip(readFileSync(engine!.logPath, "utf8")).slice(-4000)); }
  expect(a?.status).toBe("done");
  expect(a?.result?.commit).toMatch(/^[0-9a-f]{40}$/);
  say(`agent ${a?.status}, commit ${a?.result?.commit}; hold.log: ${readFileSync(hold, "utf8").trim().split("\n").join(", ")}`);
}, 600_000);
