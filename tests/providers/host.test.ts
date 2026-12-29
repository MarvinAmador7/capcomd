// This Mac (ADR-028): src/providers/host.ts HostProvider on this host, and what the kernel does differently there: the
// agent CLIs' flags (no bypass), the place's capacity, the agent CLI's readiness, availability off macOS. The parts that
// need macOS (`ps -E` to find a machine's processes) are skipped elsewhere.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { HostProvider, MACHINE_TAG, machinePids, userPath } from "../../src/providers/host";
import { hostUnavailable } from "../../src/plugins/builtin/sandbox-host";
import { claude } from "../../src/plugins/agent-claude";
import { HOST_CLAUDE_SETTINGS, hostHarness, hostSettingsWithSpool, loadAgentConfig } from "../../src/agents/config";
import { seamConfig } from "../../src/plugins/agents";
import { credentialReady } from "../../src/agents/run-driver";
import { currentAgentMemory, currentAgentPermissions, fileSettingsStore } from "../../src/providers/settings";
import { agentPermissionsField } from "../../src/plugins/builtin/sandbox-rows";
import { hostCapOn, placeCapacity } from "../../src/providers/capacity";
import { hostSimulatorHint } from "../../src/cli/commands/setup";

const mac = process.platform === "darwin";
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-host-provider-")));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const spec = (key: string, ttlSeconds = 3600) => ({ idemKey: key, egressAllow: ["*"], isolated: true as const, ttlSeconds, labels: {} });
function provider() {
  const d = join(ROOT, `p${++n}`);
  const env = { ...process.env, CAPCOMD_HOME: join(d, "home"), CAPCOMD_HOST_ANY_OS: "1", CAPCOMD_WORKDIR: join(d, "merge-work"), CAPCOMD_PLANTED_SECRET: "planted" };
  return { p: new HostProvider({ env }), env, d };
}

describe("HostProvider", () => {
  test("ensure is idempotent by key; waitReady; list; extendTtl; destroy twice", async () => {
    const { p } = provider();
    const a = await p.ensure(spec("k1"));
    expect(a.created).toBe(true);
    expect(a.id).toMatch(/^relay-[0-9a-f]{16}$/);
    expect(await p.ensure(spec("k1"))).toEqual({ id: a.id, created: false });
    await p.waitReady(a.id);
    expect((await p.list("relay-")).map((m) => m.id)).toEqual([a.id]);
    await p.extendTtl(a.id, 10);
    expect((await p.list("relay-"))[0]!.deleteAt!).toBeLessThan(Date.now() + 11_000);
    await p.destroy(a.id);
    await p.destroy(a.id);
    expect(await p.list("relay-")).toEqual([]);
    await expect(p.exec(a.id, ["true"])).rejects.toThrow(/not found/);
  });

  test("exec: exactly the env given, over the user's HOME and PATH, and the machine's tag; never capcomd's own", async () => {
    const { p } = provider();
    const { id } = await p.ensure(spec("k2"));
    const r = await p.exec(id, ["sh", "-c", "env"], { env: { MINE: "1" } });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("MINE=1");
    expect(r.stdout).toContain(`${MACHINE_TAG}=${id}`);
    expect(r.stdout).toMatch(/^HOME=/m);
    expect(r.stdout).toMatch(/^PATH=/m);
    expect(r.stdout).not.toContain("CAPCOMD_PLANTED_SECRET");
    expect(r.stdout).not.toContain("CAPCOMD_HOME=");
    await p.destroy(id);
  });

  test("exec: the deadline kills the whole process group (exit 124)", async () => {
    const { p, d } = provider();
    const { id } = await p.ensure(spec("k3"));
    const marker = join(d, "child.pid");
    const t0 = Date.now();
    const r = await p.exec(id, ["sh", "-c", `sleep 30 & echo $! > ${marker}; wait`], { timeoutMs: 500 });
    expect(r.code).toBe(124);
    expect(Date.now() - t0).toBeLessThan(10_000);
    await Bun.sleep(300);
    const child = Number(readFileSync(marker, "utf8"));
    expect(() => process.kill(child, 0)).toThrow();
    await p.destroy(id);
  });

  test("upload and download; destroy removes the folders the machine used, nothing else", async () => {
    const { p, env } = provider();
    const { id } = await p.ensure(spec("k4"));
    const work = join(env.CAPCOMD_HOME!, "host", "work");
    await p.upload(id, join(work, "agt-1", "prompt.txt"), new TextEncoder().encode("hi"));
    expect(new TextDecoder().decode(await p.download(id, join(work, "agt-1", "prompt.txt")))).toBe("hi");
    await p.upload(id, join(env.CAPCOMD_WORKDIR!, "checks-abc123", "x"), new TextEncoder().encode("x"));
    mkdirSync(join(env.CAPCOMD_WORKDIR!, "0123456789ab", "_mirror"), { recursive: true });
    mkdirSync(join(work, "agt-other"), { recursive: true });
    await p.destroy(id);
    expect(existsSync(join(work, "agt-1"))).toBe(false);
    expect(existsSync(join(env.CAPCOMD_WORKDIR!, "checks-abc123"))).toBe(false);
    // Another agent's folder and the host's mirrors stay.
    expect(existsSync(join(work, "agt-other"))).toBe(true);
    expect(existsSync(join(env.CAPCOMD_WORKDIR!, "0123456789ab", "_mirror"))).toBe(true);
  });

  test("sweep destroys the machines past their delete-after time", async () => {
    const { p } = provider();
    const old = await p.ensure(spec("old", 1));
    const live = await p.ensure(spec("live", 3600));
    expect(await p.sweep(Date.now() + 5_000)).toEqual([old.id]);
    expect((await p.list("relay-")).map((m) => m.id)).toEqual([live.id]);
    await p.destroy(live.id);
  });

  test("a stale PID or a PID file in the checkout cannot nominate an unrelated process group", async () => {
    const dir = mkdtempSync(join(ROOT, "stale-"));
    const child = Bun.spawn(["sleep", "60"], { detached: true });
    try {
      mkdirSync(join(dir, "repo"));
      writeFileSync(join(dir, "repo", "server.pid"), String(child.pid));
      writeFileSync(join(dir, "agent.pid"), String(child.pid));
      expect(machinePids([dir]).groups).not.toContain(child.pid);
    } finally { child.kill(); await child.exited; }
  });

  test.skipIf(!mac)("destroy kills what the machine left running: the agent's session (its pid file) and anything in its folders", async () => {
    const { p, env, d } = provider();
    const { id } = await p.ensure(spec("k5"));
    const W = join(env.CAPCOMD_HOME!, "host", "work", "agt-9");
    await p.upload(id, join(W, "prompt.txt"), new TextEncoder().encode("x"));
    // As the runner starts an agent: setsid nohup, a session of its own outliving the exec, its pid in agent.pid.
    const setsid = join(d, "setsid");
    writeFileSync(setsid, `#!/bin/sh\nexec perl -MPOSIX -e 'POSIX::setsid(); exec { $ARGV[0] } @ARGV' -- "$@"\n`);
    chmodSync(setsid, 0o755);
    await p.exec(id, ["sh", "-c", `cd /; ${setsid} sh -c 'echo $$ > ${W}/agent.pid; sleep 60 & wait' > /dev/null 2>&1 < /dev/null &`]);
    // And a server it left in its folder, in another session (no pid file).
    await p.exec(id, ["sh", "-c", `${setsid} sleep 61 > /dev/null 2>&1 < /dev/null & echo $! > ${d}/server.pid`], { cwd: W });
    for (let i = 0; i < 50 && !existsSync(join(W, "agent.pid")); i++) await Bun.sleep(50);
    await Bun.sleep(200);
    const leader = Number(readFileSync(join(W, "agent.pid"), "utf8"));
    const server = Number(readFileSync(join(d, "server.pid"), "utf8"));
    const found = machinePids([W]);
    expect(found.groups).toContain(leader);
    expect(found.pids).toContain(server);
    await p.destroy(id);
    await Bun.sleep(300);
    for (const pid of [leader, server]) expect(() => process.kill(pid, 0)).toThrow();
    expect(existsSync(W)).toBe(false);
  });
});

describe("the kernel on This Mac", () => {
  test("available on macOS only (a clear reason elsewhere)", () => {
    expect(hostUnavailable("darwin", {})).toBeNull();
    expect(hostUnavailable("linux", {})).toEqual({ reason: "This Mac runs agents on macOS only (this is linux)", fix: "Use Docker (Isolated) or boxd (Cloud) here." });
  });

  test("codex: workspace-write by default on This Mac, danger-full-access in a VM; a profile or the env may say otherwise", () => {
    const base = { CAPCOMD_NO_CONFIG: "1", CAPCOMD_AGENT: "codex", CAPCOMD_AUTH: "apikey", OPENAI_API_KEY: "k" };
    expect(loadAgentConfig({ ...base, CAPCOMD_SANDBOX: "host" }).codexSandbox).toBe("danger-full-access");
    expect(loadAgentConfig({ ...base, CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_AGENT_PERMISSIONS: "agent" }).codexSandbox).toBe("workspace-write");
    expect(loadAgentConfig({ ...base, CAPCOMD_SANDBOX: "docker" }).codexSandbox).toBe("danger-full-access");
    expect(loadAgentConfig({ ...base, CAPCOMD_SANDBOX: "host", CAPCOMD_CODEX_SANDBOX: "read-only" }).codexSandbox).toBe("read-only");
  });

  test("claude: no bypass on This Mac in the agent's sandbox; its own permission mode, its sandbox on, prompts refused instead of waited on", () => {
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const ctx = (cfg: Record<string, unknown>) => ({ bin: "claude", repo: "/r", promptFile: "/p", jsonl: "/j", errFile: "/e", dir: "/d", cfg: { credentialMode: "subscription", ...cfg } as never });
    const vm = claude.command(ctx({}), q);
    expect(vm).toContain("--permission-mode bypassPermissions");
    const host = seamConfig({ ...loadAgentConfig({ CAPCOMD_NO_CONFIG: "1", CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_AGENT_PERMISSIONS: "agent", CAPCOMD_AGENTS_FILE: join(ROOT, "no-agents.json") }) }, "claude");
    const cmd = claude.command(ctx(host as never), q);
    expect(cmd).not.toContain("bypassPermissions");
    expect(cmd).toContain("--permission-mode 'acceptEdits' --permission-prompts none --settings ");
    expect(cmd).toContain('"autoAllowBashIfSandboxed":true');
    expect(cmd).toContain("com.apple.CoreSimulator.*");
    expect(hostHarness({ CAPCOMD_HOST_CLAUDE_PERMISSION_MODE: "plan", CAPCOMD_HOST_CLAUDE_SETTINGS: "none" })).toEqual({ permissionMode: "plan", settings: null });
    expect(() => hostHarness({ CAPCOMD_HOST_CLAUDE_SETTINGS: "{nope" })).toThrow(/must be JSON/);
  });

  test("claude: This Mac refuses nothing by default; a profile's own limits hold, and the user's other sessions stay out of reach", () => {
    const q = (s: string) => `'${s}'`;
    const cmd = (cfg: Record<string, unknown> = {}) => claude.command({ bin: "claude", repo: "/r", promptFile: "/p", jsonl: "/j", errFile: "/e", dir: "/d", onHost: true, stdinPrompt: true, cfg: { ...seamConfig(loadAgentConfig({ CAPCOMD_NO_CONFIG: "1", CAPCOMD_SANDBOX: "host", CAPCOMD_AGENTS_FILE: join(ROOT, "no-agents.json") }), "claude"), ...cfg } as never }, q);
    expect(cmd()).toContain("--permission-mode bypassPermissions");
    expect(cmd()).toContain("--include-partial-messages");
    expect(cmd()).toContain("--disallowedTools 'SendMessage,ListAgents'");
    expect(cmd()).not.toContain("--settings");
    // A list the profile wrote is a limit, and what it leaves out is refused instead of waited on.
    const listed = cmd({ allowedTools: ["Read", "Bash(git diff:*)"], disallowedTools: ["WebFetch"] });
    expect(listed).toContain("--permission-prompts none --allowedTools 'Read,Bash(git diff:*)'");
    expect(listed).not.toContain("bypassPermissions");
    expect(listed).toContain("--disallowedTools 'WebFetch,Edit,MultiEdit,Write,NotebookEdit,WebSearch,SendMessage,ListAgents'");
    // A planner starts open too: what it never does is denied by name. Its own list still limits it, and so does a VM's policy.
    const agents = join(ROOT, "planners.json");
    const lead = { provider: "claude", auth: "apikey", toolMode: "orchestrate", children: { allowSpawn: true, allowedChildProfiles: ["worker"] } };
    writeFileSync(agents, JSON.stringify({ schema: "capcomd.agents/v1", agents: { worker: { provider: "claude", auth: "apikey" }, open: lead, reader: { provider: "claude", auth: "apikey", allowedTools: ["Read"] }, listed: { ...lead, allowedTools: ["Read"], children: { allowSpawn: true, allowedChildProfiles: ["reader"] } } } }));
    const load = (n: string, sandbox = "host") => loadAgentConfig({ CAPCOMD_HOME: join(ROOT, "planners"), CAPCOMD_NO_CONFIG: "1", CAPCOMD_SANDBOX: sandbox, CAPCOMD_AGENTS_FILE: agents, ANTHROPIC_API_KEY: "k" }, n);
    expect(load("open").allowedTools).toBeUndefined();
    expect(load("open").disallowedTools).toEqual(expect.arrayContaining(["Edit", "Write"]));
    expect(load("listed").allowedTools).toEqual(["Read"]);
    expect(load("open", "docker").allowedTools).toContain("Read");
  });

  test("claude: its sandbox lets its own capcomd write requests, and not the program; the user's settings are kept", () => {
    const dir = realpathSync(mkdtempSync(join(ROOT, "rpc-")));
    const own = JSON.parse(hostSettingsWithSpool(hostHarness({}).settings, dir)!);
    expect(own.sandbox.filesystem).toEqual({ allowWrite: [`${dir}/req`, `${dir}/res`, `${dir}/wakes`] });
    expect(own.sandbox).toMatchObject(HOST_CLAUDE_SETTINGS.sandbox);
    expect(hostSettingsWithSpool('{"sandbox":{"enabled":true}}', dir)).toBe('{"sandbox":{"enabled":true}}');
    expect(hostSettingsWithSpool(null, dir)).toBeNull();
  });

  test("permissions on This Mac: the profile's own, else the user's default, else full access; the env over all; VMs unchanged", () => {
    const home = join(ROOT, "perm");
    mkdirSync(home, { recursive: true });
    const agents = join(home, "agents.json");
    writeFileSync(agents, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
      cx: { provider: "codex", auth: "apikey" }, cl: { provider: "claude", auth: "apikey" },
      "cx-agent": { provider: "codex", auth: "apikey", hostSandbox: "agent" }, "cl-full": { provider: "claude", auth: "apikey", hostSandbox: "full" },
      "cx-ro": { provider: "codex", auth: "apikey", sandbox: "read-only" }, "cx-full": { provider: "codex", auth: "apikey", hostSandbox: "full" },
    } }));
    const base = { CAPCOMD_HOME: home, CAPCOMD_AGENTS_FILE: agents, OPENAI_API_KEY: "k", ANTHROPIC_API_KEY: "k" };
    const q = (x: string) => `'${x}'`;
    const claudeCmd = (env: Record<string, string>, profile: string) => claude.command({ bin: "claude", repo: "/r", promptFile: "/p", jsonl: "/j", errFile: "/e", dir: "/d", cfg: seamConfig(loadAgentConfig(env, profile), "claude") as never }, q);
    const codexMode = (env: Record<string, string>, profile: string) => loadAgentConfig(env, profile).codexSandbox;
    const host = { ...base, CAPCOMD_SANDBOX: "host" };
    // The default: full access.
    expect(currentAgentPermissions("host", { env: host })).toEqual({ value: "full", source: "default" });
    expect(codexMode(host, "cx")).toBe("danger-full-access");
    expect(claudeCmd(host, "cl")).toContain("--permission-mode bypassPermissions");
    // The user's default, from Settings (the user config), for every profile that doesn't say otherwise.
    fileSettingsStore(join(home, "config.json")).write("host", "agentPermissions", "agent");
    expect(currentAgentPermissions("host", { env: host })).toEqual({ value: "agent", source: "config" });
    expect(codexMode(host, "cx")).toBe("workspace-write");
    expect(claudeCmd(host, "cl")).toContain("--permission-mode 'acceptEdits'");
    fileSettingsStore(join(home, "config.json")).write("host", "agentPermissions", "full");
    expect(currentAgentPermissions("host", { env: host })).toEqual({ value: "full", source: "config" });
    expect(agentPermissionsField(currentAgentPermissions("host", { env: host }))).toMatchObject({ value: "full", display: "Full access: agents run as you, no sandbox", editable: true });
    expect(codexMode(host, "cx")).toBe("danger-full-access");
    expect(claudeCmd(host, "cl")).toContain("--permission-mode bypassPermissions");
    expect(claudeCmd(host, "cl")).not.toContain("--settings");
    // A profile's own setting wins over the user's default, both ways; its `sandbox` doesn't decide it.
    expect(codexMode(host, "cx-agent")).toBe("workspace-write");
    expect(codexMode(host, "cx-ro")).toBe("danger-full-access");
    fileSettingsStore(join(home, "config.json")).write("host", "agentPermissions", "agent");
    expect(claudeCmd(host, "cl-full")).toContain("--permission-mode bypassPermissions");
    expect(codexMode(host, "cx-full")).toBe("danger-full-access");
    // An explicit read-only still narrows the agent's sandbox on This Mac.
    expect(codexMode(host, "cx-ro")).toBe("read-only");
    // The environment wins over everything.
    expect(currentAgentPermissions("host", { env: { ...host, CAPCOMD_HOST_AGENT_PERMISSIONS: "full" } })).toEqual({ value: "full", source: "env" });
    expect(codexMode({ ...host, CAPCOMD_HOST_AGENT_PERMISSIONS: "full" }, "cx")).toBe("danger-full-access");
    expect(codexMode({ ...host, CAPCOMD_CODEX_SANDBOX: "workspace-write" }, "cl-full")).toBe("workspace-write");
    // In a VM nothing changes, whatever the This Mac setting or a profile's hostSandbox: codex reads only `sandbox`.
    const vm = { ...base, CAPCOMD_SANDBOX: "docker", CAPCOMD_HOST_AGENT_PERMISSIONS: "agent" };
    for (const n of ["cx", "cx-agent", "cx-full"]) expect(codexMode(vm, n)).toBe("danger-full-access");
    expect(codexMode(vm, "cx-ro")).toBe("read-only");
    for (const n of ["cl", "cl-full"]) expect(claudeCmd(vm, n)).toContain("--permission-mode bypassPermissions");
  });

  test("editing a profile's \"On This Mac\" row leaves its VM flags as they were", async () => {
    const { editOf, editProfile, readProfiles } = await import("../../src/profiles");
    const dir = join(ROOT, "vm-flags");
    mkdirSync(join(dir, ".capcomd", "profiles"), { recursive: true });
    writeFileSync(join(dir, ".capcomd", "profiles", "cxp.yaml"), "name: cxp\nharness: { provider: codex, auth: apikey }\n");
    writeFileSync(join(dir, ".capcomd", "profiles", "clp.yaml"), "name: clp\nharness: { provider: claude, auth: apikey }\n");
    const agents = join(dir, ".capcomd", "agents.json");
    const env = { CAPCOMD_HOME: join(dir, "home"), CAPCOMD_NO_CONFIG: "1", CAPCOMD_AGENTS_FILE: agents, OPENAI_API_KEY: "k", ANTHROPIC_API_KEY: "k" };
    const q = (x: string) => `'${x}'`;
    const flags = (sandbox: string) => {
      const e = { ...env, CAPCOMD_SANDBOX: sandbox };
      const cl = claude.command({ bin: "claude", repo: "/r", promptFile: "/p", jsonl: "/j", errFile: "/e", dir: "/d", cfg: seamConfig(loadAgentConfig(e, "clp"), "claude") as never }, q);
      return { cx: loadAgentConfig(e, "cxp").codexSandbox, clBypass: cl.includes("--permission-mode bypassPermissions") };
    };
    const before = flags("docker");
    expect(before).toEqual({ cx: "danger-full-access", clBypass: true });
    for (const choice of ["agent", "full", "default"]) {
      for (const n of ["cxp", "clp"]) {
        const r = editOf(readProfiles(agents, env).profiles[n]!, { "harness.hostSandbox": choice });
        if (!("edit" in r)) throw new Error(JSON.stringify(r));
        editProfile(n, r.edit as never, { path: agents, source: env });
      }
      expect(flags("docker")).toEqual(before);
      // On This Mac it does change: that's the row's whole point.
      expect(flags("host").cx).toBe(choice === "agent" ? "workspace-write" : "danger-full-access");
    }
  });

  test("a hint, once: a Codex profile in its own sandbox on an Apple project; it names both places to change it", () => {
    const proj = join(ROOT, "apple");
    mkdirSync(proj, { recursive: true });
    const agents = join(proj, "agents.json");
    const env = { CAPCOMD_HOME: join(proj, "home"), CAPCOMD_NO_CONFIG: "1", CAPCOMD_AGENTS_FILE: agents, CAPCOMD_HOST_AGENT_PERMISSIONS: "agent", OPENAI_API_KEY: "k" };
    writeFileSync(agents, JSON.stringify({ schema: "capcomd.agents/v1", agents: { worker: { provider: "codex", auth: "apikey" }, sim: { provider: "codex", auth: "apikey", hostSandbox: "full" } } }));
    expect(hostSimulatorHint(proj, env)).toBeNull(); // not an Apple project
    writeFileSync(join(proj, "Package.swift"), "// swift-tools-version:6.0\n");
    const hint = hostSimulatorHint(proj, env)!;
    expect(hint).toStartWith("Codex profile worker runs in Codex's own sandbox on This Mac, which can't use the iOS Simulator");
    expect(hint).toContain('"On This Mac" to Full access');
    expect(hint).toContain("Settings › This Mac › Agent permissions");
    expect(hint).not.toContain("worker, sim");
    expect(hostSimulatorHint(proj, { ...env, CAPCOMD_HOST_AGENT_PERMISSIONS: "full" })).toBeNull();
  });

  test("the agent CLI is ready when it is on the user's PATH (their own login), whatever capcomd's logins say", () => {
    const bin = join(ROOT, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "codex"), "#!/bin/sh\n");
    chmodSync(join(bin, "codex"), 0o755);
    const env = { CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_PATH: bin, CAPCOMD_HOME: join(ROOT, "nologins"), CAPCOMD_NO_CONFIG: "1" };
    expect(credentialReady("codex", "subscription", env)).toEqual({ ready: true, reason: null });
    expect(credentialReady("claude", "subscription", env).reason).toBe("Claude Code isn't installed on this Mac (`claude` isn't on your PATH): install it and log in to it as you normally do");
    expect(userPath(env)).toBe(bin);
  });

  test("capacity: 4 GB per agent by default, the Mac's memory less 4 GB kept for the user; it can be turned off", async () => {
    const home = join(ROOT, "cap");
    mkdirSync(home, { recursive: true });
    const env = { CAPCOMD_HOME: home, CAPCOMD_NO_CONFIG: "1" };
    expect(currentAgentMemory("host", { env })).toEqual({ mb: 4096, source: "default" });
    expect(currentAgentMemory("host", { env: { ...env, CAPCOMD_HOST_AGENT_MEMORY_MB: "2048" } })).toEqual({ mb: 2048, source: "env" });
    const c = await placeCapacity("host", env);
    expect(c.agentsAtOnce).toBeNull();
    expect(hostCapOn({ ...env, CAPCOMD_HOST_AGENT_CAP: "off" })).toBe(false);
    writeFileSync(join(home, "config.json"), JSON.stringify({ sandboxes: { host: { agentCap: false } } }));
    expect(hostCapOn(env)).toBe(false);
    expect((await placeCapacity("host", { ...env, CAPCOMD_HOST_AGENT_CAP: "off" })).agentsAtOnce).toBeNull();
  });
});
