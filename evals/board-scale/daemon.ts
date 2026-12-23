import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI, REPO } from "../../tests/helpers/engine";
import { Engine, testPort } from "../../tests/helpers/test-engine";
import { RUN_SANDBOX_KV } from "../../src/providers/run-sandbox";

// A private daemon (its own port block, data dir, home and harness socket) and
// the board's real transport: the same scope actor call `capcomd task ...` makes
// (src/primitives/state.ts boardWork), made in-process so the measurement is the
// board and the engine, not a bun process start per call.
export type Daemon = Awaited<ReturnType<typeof startDaemon>>;
export class Refused extends Error {
  constructor(readonly code: string, message: string) { super(code + ": " + message); }
}

/** The run's sandbox: the built-in in-memory test sandbox (src/plugins/builtin/sandbox-fake.ts), on every platform
 *  (`host` is macOS only). No agent is ever started here, so nothing runs in it. */
export const SANDBOX = "fake";

export async function startDaemon(label = "board-scale") {
  const port = await testPort();
  const root = mkdtempSync(join(tmpdir(), "board-scale-"));
  // One profile, only so the recovery case can create a real (never started) agent record.
  const agents = join(root, "agents.json");
  writeFileSync(agents, JSON.stringify({ schema: "capcomd.agents/v1", agents: { lead: { provider: "claude", auth: "subscription", maxTurns: 1 } } }));
  const env: Record<string, string> = {
    CAPCOMD_AGENTS_FILE: agents, CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_RPC_KEY: "board-scale-" + Math.random(),
    HOME: root, CAPCOMD_NO_CONFIG: "1", CAPCOMD_HOME: join(root, "home"),
    CAPCOMD_HARNESS_SOCKET: join(root, "h.sock"), CAPCOMD_ENDPOINT: "http://127.0.0.1:" + port,
    CAPCOMD_SANDBOX: SANDBOX, CAPCOMD_NO_ENGINE_AUTOSTART: "1", CAPCOMD_WORKDIR: join(root, "work"),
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
  const scope = (runId: string) => client().scope.getOrCreate([runId]);
  /** A run on the portable sandbox, recorded with it (its `_sandbox` kv), never on the daemon's or the host's. */
  async function newRun(key: string) {
    const r = await cli("run", "new", "--sandbox", SANDBOX, "--key", key);
    const runId = r.runId as string;
    const kv = await scope(runId).kvGet({ k: RUN_SANDBOX_KV }) as { value?: { name?: string } } | null;
    assert.equal(r.sandbox?.name, SANDBOX, "run new chose " + JSON.stringify(r.sandbox));
    assert.equal(kv?.value?.name, SANDBOX, "the run recorded " + JSON.stringify(kv));
    return runId;
  }
  /** A real agent record in the run, left pending: `spawn --no-start` creates it and never starts it (no contract
   *  script, no process, no machine). */
  async function spawnPending(runId: string, task: string) {
    const agentId = (await cli("spawn", runId, "--profile", "lead", "--task", task, "--no-start")).agentId as string;
    const a = await agent(runId, agentId);
    assert.equal(a?.status, "pending", "spawn --no-start left " + JSON.stringify(a?.status));
    assert.equal((a?.contract as Record<string, unknown> | null)?.script, undefined, "the replacement lead has a script contract");
    return agentId;
  }
  /** The daemon's record of an agent (scope getAgent), or null. */
  async function agent(runId: string, agentId: string) {
    return await scope(runId).getAgent({ agentId }) as { agentId: string; status: string; contract: unknown } | null;
  }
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
    return await scope(runId).getEvents({}) as { seq: number; type: string; data: Record<string, unknown> }[];
  }
  return { newRun, spawnPending, agent, call, events, restart, stop, port };
}
