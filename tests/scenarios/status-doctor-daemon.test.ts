// `capcomd status <run>` and `capcomd doctor` against a real daemon of this file's own (its home, socket and port), in
// the normal state: the daemon answers GET /v1/health with `recovery: null`, so neither prints a "resuming after
// sleep" row; a run that doesn't exist is "not found" (exit 3), as before. The recovering state is unit-tested
// (tests/core/engine-recovering.test.ts, tests/api/health-recovery.test.ts, tests/cli/resuming-output.test.ts).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, sleep, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

let engine: Engine;
let env: Record<string, string>;
let dir = "";
const saved = { ...process.env };

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-status-doctor-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: { worker: { provider: "claude", auth: "apikey", maxTurns: 20 } } }));
  env = {
    ...r.env,
    CAPCOMD_HOME: join(dir, "home"),
    CAPCOMD_AGENTS_FILE: agentsFile,
    CAPCOMD_SANDBOX: "fake-host",
    CAPCOMD_AGENT_CLAUDE_BIN: new URL("../agents/fake-claude.sh", import.meta.url).pathname,
    CAPCOMD_AGENT_WORKDIR: join(dir, "vm"),
    CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    // No keys: doctor reports "no credential" for each agent without asking a provider's API.
    ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "",
    CAPCOMD_ENV: "image",
  };
  Object.assign(process.env, env);
  const port = await testPort();
  engine = new Engine("status-doctor", { port, dataDir: join(dir, "engine"), env: { CAPCOMD_HARNESS_SOCKET: join(dir, "h.sock") } });
  await engine.start(null);
  // Engine.start probes the actor endpoint. The daemon binds its Unix socket separately, after the actors
  // answer. Wait only for the listener, leaving the first HTTP response and its contents to the test.
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const socket = await Bun.connect({
        unix: engine.harnessSocket,
        socket: { data() {} },
      });
      socket.end();
      break;
    } catch (error) {
      if (Date.now() >= deadline || !["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await sleep(50);
    }
  }
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

afterAll(async () => {
  await engine?.stop();
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const last = (s: string) => JSON.parse(s.trim().split("\n").pop()!);
const show = (what: string, x: { code: number; stdout: string; stderr: string }) => { if (process.env.SHOW_OUTPUT) console.log(`--- ${what} (exit ${x.code})\n${x.stdout}${x.stderr ? `[stderr]\n${x.stderr}` : ""}`); };

test("status and doctor against a real daemon that isn't recovering", async () => {
  // The daemon is asked: its health answer has the field, null.
  const health = (await (await fetch("http://localhost/v1/health", { unix: engine.harnessSocket } as RequestInit)).json()) as Record<string, unknown>;
  expect(health).toMatchObject({ ok: true, api: "harness.v1", recovery: null });

  const runId = last((await capcomd(["run", "new", "--json"], env)).stdout).runId as string;
  expect(runId).toMatch(/^run-/);

  const human = await capcomd(["status", runId], env);
  show(`capcomd status ${runId}`, human);
  expect(human.code).toBe(0);
  expect(human.stdout).toContain(`Run: ${runId}`);
  expect(human.stdout).not.toContain("Daemon:");
  expect(human.stdout + human.stderr).not.toContain("resuming after sleep");

  const json = await capcomd(["status", runId, "--json"], env);
  show(`capcomd status ${runId} --json`, json);
  expect(last(json.stdout)).toMatchObject({ ok: true, run: { runId }, recovery: null });

  // A run the engine never had is still "not found".
  const missing = await capcomd(["status", "run-0-nosuch", "--json"], env);
  show("capcomd status run-0-nosuch --json", missing);
  expect([missing.code, last(missing.stdout).error.code]).toEqual([3, "not_found"]);

  const doctor = await capcomd(["doctor"], env);
  show("capcomd doctor", doctor);
  expect(doctor.stdout).toContain("doctor: vm from");
  expect(doctor.stdout + doctor.stderr).not.toContain("daemon:");
  const doctorJson = await capcomd(["doctor", "--json"], env);
  show("capcomd doctor --json", doctorJson);
  expect(last(doctorJson.stdout)).toMatchObject({ recovery: null });
}, 120_000);
