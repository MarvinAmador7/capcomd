// ADR-028 end to end on This Mac (macOS only): `capcomd run` started in the project's checkout, its agent (a fake codex
// with the real adapter) on CAPCOMD_SANDBOX=host. The agent works in a git worktree of that checkout (not a clone), as
// the user (their HOME: a scratch one here), with its own ports, none of capcomd's variables, and codex in its own
// workspace-write sandbox (no bypass flag). Its commit is pushed through the host, verified (checks in a fresh clone),
// merged; then nothing is left: no worktree, no branch in the checkout, no machine, no process.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { CLI, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

const mac = process.platform === "darwin";
const KEY = "sk-proj-HOSTE2E-abcdefghijklmnopqrstuvwxyz0123456789";
let PORT = 0;
let engine: Engine;
let r: Awaited<ReturnType<typeof bareRepo>>;
let env: Record<string, string>;
let seen: string;
let scratch: string;
const saved = { ...process.env };

beforeAll(async () => {
  if (!mac) return;
  r = await bareRepo({ mode: "direct", test: "grep -q 'a + b' src/sum.ts" });
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-host-e2e-")));
  seen = join(scratch, "seen");
  mkdirSync(seen);
  // A wrapper around the fake codex that writes down where it ran and what it got (outside its folder, which goes with
  // its machine).
  const fake = new URL("./fake-codex.sh", import.meta.url).pathname;
  const wrapper = join(scratch, "codex");
  writeFileSync(wrapper, `#!/bin/bash
{ echo "pwd=$PWD"; echo "common=$(git rev-parse --git-common-dir 2>/dev/null)"; echo "home=$HOME"; echo "port=$PORT"; echo "wt=$CAPCOMD_WORKTREE"
  echo "tag=$CAPCOMD_HOST_MACHINE"; env | sed 's/=.*//' | grep -E '^(CAPCOMD_RPC_KEY|CAPCOMD_ENDPOINT|CAPCOMD_REPO|BOXD_API_KEY|GIT_CONFIG_COUNT)$' | sed 's/^/leak=/'
  printf 'argv=%s\\n' "$*"; } > ${JSON.stringify(seen)}/agent-$$.txt
exec ${JSON.stringify(fake)} "$@"
`);
  chmodSync(wrapper, 0o755);
  const home = join(scratch, "home");
  mkdirSync(home);
  writeFileSync(join(scratch, "agents.json"), JSON.stringify({ schema: "capcomd.agents/v1", agents: { cx: { provider: "codex", auth: "apikey", maxTurns: 10, hostSandbox: "agent" }, "cx-full": { provider: "codex", auth: "apikey", maxTurns: 10, hostSandbox: "full" } } }));
  env = {
    ...r.env,
    CAPCOMD_AGENTS_FILE: join(scratch, "agents.json"),
    CAPCOMD_SANDBOX: "host",
    CAPCOMD_AGENT_BIN: wrapper,
    CAPCOMD_AGENT_POLL_MS: "100",
    CAPCOMD_TRACE_DIR: join(scratch, "traces"),
    CAPCOMD_AUTH_LEDGER: join(scratch, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(scratch, "envs.json"),
    CAPCOMD_HOME: join(scratch, "capcomd-home"),
    // The agent's HOME is the user's: a scratch one, so the fake's sessions never reach the real ~/.codex.
    HOME: home,
    OPENAI_API_KEY: KEY,
    CAPCOMD_SKIP_PREFLIGHT: "1",
  };
  Object.assign(process.env, env);
  PORT = await testPort();
  engine = new Engine("agent-e2e-host", { port: PORT, dataDir: join(scratch, "engine") });
  await engine.start(null);
}, 120_000);

afterAll(async () => {
  await engine?.stop();
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (r?.root) rmSync(r.root, { recursive: true, force: true });
});

/** The CLI in the project's checkout (the run records it: its agents' worktrees are of it). */
async function cli(args: string[], cenv: Record<string, string>) {
  const p = Bun.spawn(["bun", CLI, ...args], { cwd: r.seed.cwd, env: { ...process.env, ...cenv }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
}

describe.skipIf(!mac)("This Mac (host sandbox), end to end with a fake codex", () => {
  test("a worktree of the checkout as the user, codex in its own sandbox; pushed, verified, merged; nothing left", async () => {
    const runId = `run-host-e2e-${Date.now()}`;
    const cenv = { ...env, CAPCOMD_ENDPOINT: `http://127.0.0.1:${PORT}`, CAPCOMD_PLUGIN_RECIPE_HIERARCHICAL_ENABLED: "true" };
    const running = cli(["run", "--json", "--recipe", "--run-id", runId, "--profile", "cx", "make the failing test pass"], cenv);
    let approved = false;
    for (let i = 0; i < 120 && !approved; i++) {
      await Bun.sleep(500);
      approved = (await cli(["approve", runId, "task-1", "--json"], cenv)).code === 0;
    }
    if (!approved) {
      const st = await cli(["status", runId, "--json"], cenv);
      const ev = await cli(["events", runId, "--json", "--limit", "200"], cenv);
      console.error("STATUS", st.stdout.slice(-3000), st.stderr.slice(-1500), "\nEVENTS", ev.stdout.slice(-6000));
    }
    expect(approved).toBe(true);
    const res = await running;
    expect(res.stdout + res.stderr).not.toContain(KEY);
    expect(res.code).toBe(0);
    expect(await r.show("main", "src/sum.ts")).toContain("a + b");

    const notes = readdirSync(seen).map((f) => readFileSync(join(seen, f), "utf8"));
    const agent = notes.find((n) => n.includes("argv=exec"))!;
    expect(agent).toBeTruthy();
    const field = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(agent)?.[1] ?? "";
    // A git worktree of the project's checkout: its common git dir is the checkout's.
    expect(field("common")).toBe(join(realpathSync(r.seed.cwd), ".git"));
    expect(field("pwd")).toStartWith(join(env.CAPCOMD_HOME!, "host", "work"));
    expect(field("home")).toBe(env.HOME!);
    expect(Number(field("port"))).toBeGreaterThanOrEqual(41000);
    expect(field("wt")).toMatch(/^wt-[0-9a-f]+$/);
    expect(field("tag")).toMatch(/^relay-[0-9a-f]{16}$/);
    // None of capcomd's own variables, and none of its git policy, in the agent's environment.
    expect(agent).not.toContain("leak=");
    // Codex in its own workspace-write sandbox: never danger-full-access, never the bypass.
    expect(field("argv")).toContain("--sandbox workspace-write");
    expect(field("argv")).not.toContain("danger-full-access");
    expect(field("argv")).not.toContain("dangerously");

    // Nothing left: no worktree record or folder, no agent branch in the checkout, no machine.
    const { listRecords } = await import("../../src/worktrees/service");
    for (let i = 0; i < 60 && listRecords(env).length; i++) await Bun.sleep(500);
    expect(listRecords(env)).toEqual([]);
    const wts = Bun.spawnSync(["git", "worktree", "list", "--porcelain"], { cwd: r.seed.cwd, stdout: "pipe" }).stdout.toString();
    expect(wts.match(/^worktree /gm)?.length).toBe(1);
    const branches = Bun.spawnSync(["git", "branch", "--list", "capcomd/*"], { cwd: r.seed.cwd, stdout: "pipe" }).stdout.toString().trim();
    expect(branches).toBe("");
    const ledger = join(env.CAPCOMD_HOME!, "host", "machines.json");
    for (let i = 0; i < 60 && existsSync(ledger) && Object.keys(JSON.parse(readFileSync(ledger, "utf8"))).length; i++) await Bun.sleep(500);
    expect(existsSync(ledger) ? Object.keys(JSON.parse(readFileSync(ledger, "utf8"))) : []).toEqual([]);
    expect(readdirSync(join(env.CAPCOMD_HOME!, "host", "work")).filter((d) => d.startsWith("agt-") || d.startsWith("task-"))).toEqual([]);
  }, 240_000);

  test("a profile set to Full access on This Mac (its \"On This Mac\" setting): codex runs danger-full-access, as in a VM", async () => {
    rmSync(seen, { recursive: true, force: true });
    mkdirSync(seen);
    const runId = `run-host-full-${Date.now()}`;
    const cenv = { ...env, CAPCOMD_ENDPOINT: `http://127.0.0.1:${PORT}`, CAPCOMD_PLUGIN_RECIPE_HIERARCHICAL_ENABLED: "true" };
    const running = cli(["run", "--json", "--recipe", "--run-id", runId, "--profile", "cx-full", "make the failing test pass"], cenv);
    // The first test merged the fix: this run's agent changes nothing more, so it ends without a merge to approve.
    const res = await running;
    expect(res.stdout + res.stderr).not.toContain(KEY);
    const agent = readdirSync(seen).map((f) => readFileSync(join(seen, f), "utf8")).find((n) => n.includes("argv=exec"))!;
    expect(agent).toBeTruthy();
    const argv = /^argv=(.*)$/m.exec(agent)![1]!;
    expect(argv).toContain("--sandbox danger-full-access");
    expect(argv).not.toContain("workspace-write");
    // Still a worktree of the checkout, as the user.
    expect(/^common=(.*)$/m.exec(agent)![1]).toBe(join(realpathSync(r.seed.cwd), ".git"));
  }, 240_000);
});
