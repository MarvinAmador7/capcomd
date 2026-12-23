import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI, REPO } from "../../tests/helpers/engine";
import { Engine, testPort } from "../../tests/helpers/test-engine";

// A private daemon (its own port block, data dir, home and harness socket) and
// the board's real transport: the same scope actor call `capcomd task ...` makes
// (src/primitives/state.ts boardWork), made in-process so the measurement is the
// board and the engine, not a bun process start per call.
export type Daemon = Awaited<ReturnType<typeof startDaemon>>;
export class Refused extends Error {
  constructor(readonly code: string, message: string) { super(code + ": " + message); }
}

export async function startDaemon(label = "board-scale") {
  const port = await testPort();
  const root = mkdtempSync(join(tmpdir(), "board-scale-"));
  // One profile, only so the recovery case can create a real (never started) agent record.
  const agents = join(root, "agents.json");
  writeFileSync(agents, JSON.stringify({ schema: "capcomd.agents/v1", agents: { lead: { provider: "claude", auth: "subscription", maxTurns: 1 } } }));
  const env: Record<string, string> = {
    CAPCOMD_AGENTS_FILE: agents, CAPCOMD_SPAWN_EXEC: "script", CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_RPC_KEY: "board-scale-" + Math.random(),
    HOME: root, CAPCOMD_NO_CONFIG: "1", CAPCOMD_HOME: join(root, "home"),
    CAPCOMD_HARNESS_SOCKET: join(root, "h.sock"), CAPCOMD_ENDPOINT: "http://127.0.0.1:" + port,
    CAPCOMD_SANDBOX: "host", CAPCOMD_NO_ENGINE_AUTOSTART: "1", CAPCOMD_WORKDIR: join(root, "work"),
  };
  // This process is the board client: point it at the private daemon only, and
  // put back whatever it had when the daemon stops.
  const saved = new Map<string, string | undefined>();
  const scrub = Object.keys(process.env).filter(k => /^(CAPCOMD|RELAY)_/.test(k));
  for (const k of new Set([...scrub, ...Object.keys(env)])) saved.set(k, process.env[k]);
  for (const k of scrub) delete process.env[k];
  Object.assign(process.env, env);
  const engine = new Engine(label, { port, dataDir: join(root, "engine"), env });
  async function stop() {
    try { await engine.stop(); } finally {
      for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      rmSync(root, { recursive: true, force: true });
    }
  }
  try { await engine.start(null); } catch (error) { await stop(); throw error; }
  const S = await import("../../src/primitives/state");
  const { client } = await import("../../src/core/relay");

  /** `capcomd ARGS --json` against this daemon only. */
  async function cli(...args: string[]) {
    const proc = Bun.spawn(["bun", CLI, ...args, "--json"], {
      cwd: REPO, stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH!, ...env },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    assert.equal(code, 0, (stderr + stdout).slice(-500));
    return JSON.parse(stdout.trim().split("\n").pop()!);
  }
  const newRun = async (key: string) => (await cli("run", "new", "--sandbox", "host", "--key", key)).runId as string;
  /** A real agent record in the run (pending: `spawn --no-start`, so no agent process ever runs). */
  const spawnPending = async (runId: string, task: string) =>
    (await cli("spawn", runId, "--profile", "lead", "--task", task, "--no-start", "--contract", JSON.stringify({ script: "exit 0" }))).agentId as string;
  /** The daemon is killed (SIGKILL; or stopped, with crash false) and started again on the same data. */
  async function restart(crash = true) {
    const t = performance.now();
    if (crash) await engine.crash(); else await engine.stop();
    const down = performance.now() - t;
    await engine.start(null);
    return { crash, downMs: Math.round(down), upMs: Math.round(performance.now() - t - down) };
  }
  /** One board call as principal `who`, exactly as `task VERB RUN [TASK] --holder WHO --data JSON --key K`. */
  async function call(runId: string, who: string, action: string, task: string | undefined, data: object = {}, key?: string) {
    const cmd = S.boardCommand({ action, task, data, key });
    try {
      return await S.boardWork(runId, who, cmd, key) as Record<string, any>;
    } catch (e) {
      const err = e as { code?: string; message?: string };
      throw new Refused(String(err.code ?? "error"), String(err.message ?? e));
    }
  }
  /** The daemon's own event log for the run's scope (scope_events), in order. */
  async function events(runId: string) {
    return await client().scope.getOrCreate([runId]).getEvents({}) as { seq: number; type: string; data: Record<string, unknown> }[];
  }
  return { newRun, spawnPending, call, events, restart, stop, port };
}
