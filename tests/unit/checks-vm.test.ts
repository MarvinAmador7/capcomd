// Checks in a VM: with real agents the tree under test is agent-written code, so verify runs the check
// command in a throwaway VM (here: FakeProvider in hostExec mode, so "VM" paths are host temp dirs).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { FakeProvider } from "../../src/providers/fake";
import { initDependencies, resetDependencies } from "../../src/dependencies";
import { Git } from "../../src/merge/git";
import { checksMode, runTests } from "../../src/merge/verify";

const saved = { ...process.env };
let git: Git;
let provider: FakeProvider;
const log: Array<{ cmd: string[]; envKeys: string[] }> = [];

beforeAll(async () => {
  const repo = mkdtempSync(join(tmpdir(), "capcomd-checks-repo-"));
  git = new Git(repo);
  await git.ok(["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "ok.sh"), "echo checked-ok\n");
  writeFileSync(join(repo, "README.md"), "# t\n");
  await git.ok(["add", "."]);
  await git.ok(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed"]);
  provider = new FakeProvider({ hostExec: true, log, hideTools: ["bun", "codex"] });
  initDependencies({ provider });
  // No engine: a run's own sandbox is looked up on CAPCOMD_ENDPOINT, which must never be the user's daemon (:6420).
  Object.assign(process.env, { CAPCOMD_ENDPOINT: "http://127.0.0.1:9", CAPCOMD_CHECKS: "vm", CAPCOMD_AGENT_WORKDIR: mkdtempSync(join(tmpdir(), "capcomd-checks-vm-")), CAPCOMD_ENV: "image", CAPCOMD_CHECKS_HOST_SECRET: "sk-ant-api03-must-not-leak-0123456789" });
});
afterAll(() => { resetDependencies(); for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });

describe("checks in a VM", () => {
  test("mode: boxd → vm, fakes → host, CAPCOMD_CHECKS overrides", () => {
    expect(checksMode({ CAPCOMD_SANDBOX: "boxd" })).toBe("vm");
    expect(checksMode({ CAPCOMD_SANDBOX: "fake" })).toBe("host");
    expect(checksMode({})).toBe("host");
    expect(checksMode({ CAPCOMD_SANDBOX: "boxd", CAPCOMD_CHECKS: "host" })).toBe("host");
    expect(checksMode({ CAPCOMD_CHECKS: "vm" })).toBe("vm");
  });

  test("runs the command on the archived tree (no .git), only the ids in its env, and destroys the VM", async () => {
    const ids = { CAPCOMD_RUN_ID: "run-x", CAPCOMD_TASK_ID: "agt-x", CAPCOMD_TARGET: "main" };
    const ok = await runTests(git, 'sh ok.sh && [ ! -d .git ] && [ "$CAPCOMD_TASK_ID" = agt-x ] && [ -z "$CAPCOMD_CHECKS_HOST_SECRET" ] && echo isolated', ids);
    expect(ok).toMatchObject({ passed: true, where: "vm" });
    expect(ok.output).toContain("checked-ok");
    expect(ok.output).toContain("isolated");
    const bad = await runTests(git, "echo nope >&2; exit 3", ids);
    expect(bad).toMatchObject({ passed: false, where: "vm" });
    expect(bad.output).toContain("nope");
    // Every checks VM was created isolated with registry-only egress, and destroyed.
    const checksVms = [...(provider as any).vms.values()].filter((v: any) => /^capcomd-checks-run-x-agt-x-/.test(v.spec.idemKey));
    expect(checksVms.length).toBe(2);
    for (const v of checksVms) {
      expect(v.spec).toMatchObject({ isolated: true, egressAllow: ["github.com", "registry.npmjs.org", "nodejs.org"] });
      expect(v.state).toBe("destroyed");
    }
    expect((await provider.list("")).length).toBe(0); // nothing left running
    expect(log.every((l) => !l.envKeys.includes("CAPCOMD_CHECKS_HOST_SECRET"))).toBe(true);
  }, 30_000);

  test("the env image's context bundles (another project's brains) are gone before the tree under test runs", async () => {
    const { mkdirSync } = await import("fs");
    const ctx = join(process.env.CAPCOMD_AGENT_WORKDIR!, "context");
    mkdirSync(join(ctx, "groundray", "acme", "knowledge"), { recursive: true });
    writeFileSync(join(ctx, "groundray", "acme", "knowledge", "pay.md"), "ACME-ONLY\n");
    const ids = { CAPCOMD_RUN_ID: "run-c", CAPCOMD_TASK_ID: "agt-c", CAPCOMD_TARGET: "main" };
    const r = await runTests(git, `if [ -e '${ctx}' ]; then cat '${ctx}/groundray/acme/knowledge/pay.md'; exit 1; fi; echo no-bundles`, ids);
    expect(r.output).not.toContain("ACME-ONLY");
    expect(r).toMatchObject({ passed: true, where: "vm" });
    expect(r.output).toContain("no-bundles");
  }, 30_000);

  test("a bun project on an image without bun: the pinned bun is installed first; when it can't be, a setup failure says what to run", async () => {
    const repo = mkdtempSync(join(tmpdir(), "capcomd-checks-bun-"));
    const g = new Git(repo);
    await g.ok(["init", "-q", "-b", "main"]);
    writeFileSync(join(repo, "bun.lock"), "{}\n");
    writeFileSync(join(repo, ".bun-version"), "1.4.2\n");
    await g.ok(["add", "."]);
    await g.ok(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed"]);
    const home = join(process.env.CAPCOMD_AGENT_WORKDIR!, "home");
    const { mkdirSync, chmodSync } = await import("fs");
    mkdirSync(join(home, "node/bin"), { recursive: true });
    const npm = (body: string) => { writeFileSync(join(home, "node/bin/npm"), `#!/bin/sh\n${body}\n`); chmodSync(join(home, "node/bin/npm"), 0o755); };
    // A fake npm whose `install -g --prefix P bun@V` writes a bun that "installs" by making node_modules/.ok.
    npm(`prefix=; pkg=; while [ $# -gt 0 ]; do case "$1" in --prefix) prefix="$2"; shift 2;; bun@*) pkg="$1"; shift;; *) shift;; esac; done
mkdir -p "$prefix/bin"; printf '#!/bin/sh\\ncase "$1" in install) mkdir -p node_modules && touch node_modules/.ok;; --version) echo %s;; esac\\n' "\${pkg#bun@}" > "$prefix/bin/bun"; chmod +x "$prefix/bin/bun"`);
    const ids = { CAPCOMD_RUN_ID: "run-b", CAPCOMD_TASK_ID: "agt-b", CAPCOMD_TARGET: "main" };
    const ok = await runTests(g, "test -f node_modules/.ok && echo deps-in-place", ids);
    expect(ok).toMatchObject({ passed: true, where: "vm" });
    expect(ok.output).toContain("deps-in-place");
    // No bun, and none can be installed: not a test failure, and it names the command that fixes it.
    const { rmSync } = await import("fs");
    rmSync(join(home, "npm"), { recursive: true, force: true });
    npm("exit 1");
    const bad = await runTests(g, "true", ids);
    expect(bad).toMatchObject({ passed: false, stage: "setup" });
    expect(bad.output).toContain("bun isn't in the agent environment image");
    expect(bad.output).toContain("capcomd env build --sandbox");
    const { checksFailReason } = await import("../../src/merge/verify");
    expect(checksFailReason(bad)).toContain("checks couldn't run");
    expect(checksFailReason({})).toBe("tests failed on branch merged with latest target");
  }, 30_000);

  // A dogfood run's trace (finding F4): a checks sandbox without the check's program reported an ordinary failed check.
  test("a check whose first program isn't in its sandbox can't start: a setup failure that names it; one that ran and failed is not", async () => {
    const { checksFailReason } = await import("../../src/merge/verify");
    const ids = { CAPCOMD_RUN_ID: "run-m", CAPCOMD_TASK_ID: "agt-m", CAPCOMD_TARGET: "main" };
    for (const where of ["vm", "host"] as const) {
      process.env.CAPCOMD_CHECKS = where;
      try {
        const missing = await runTests(git, "capcomd-no-such-tool run typecheck && sh ok.sh", ids);
        expect(missing).toMatchObject({ passed: false, stage: "setup", where });
        expect(missing.output).toContain("capcomd-no-such-tool");
        expect(missing.output).not.toContain("checked-ok"); // nothing of the check ran
        expect(checksFailReason(missing)).toContain("checks couldn't run");
        // It started and failed (its own exit, or a program it reaches for later): the check's failure, as before.
        for (const cmd of ["sh ok.sh && exit 3", "sh ok.sh && capcomd-no-such-tool", "X=1 sh -c 'exit 4'"]) {
          const failed = await runTests(git, cmd, ids);
          expect(failed).toMatchObject({ passed: false, where });
          expect(failed.stage).toBeUndefined();
          expect(checksFailReason(failed)).toBe("tests failed on branch merged with latest target");
        }
      } finally { process.env.CAPCOMD_CHECKS = "vm"; }
    }
  }, 30_000);

  test("the first program of a check command, and the probe a run on This Mac makes of each project check", async () => {
    const V = await import("../../src/merge/verify");
    expect(V.firstProgram("bun run typecheck && bun run test:fast")).toBe("bun");
    expect(V.firstProgram("  CI=1 NODE_ENV=test npm test")).toBe("npm");
    expect(V.firstProgram("make;echo done")).toBe("make");
    // Not a program looked up on PATH (a path, a subshell, a quoted or computed word): nothing to probe.
    for (const c of ["./scripts/check.sh", "scripts/check.sh --all", "(cd app && make)", "\"my tool\" x", "$TOOL test", "! grep -q x f", ""]) expect(V.firstProgram(c)).toBeNull();
    // Each check's first program, looked up on the PATH given: the missing ones, with their check and command.
    const bin = mkdtempSync(join(tmpdir(), "capcomd-probe-bin-"));
    writeFileSync(join(bin, "mytool"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const checks = { unit: "mytool test", types: "capcomd-no-such-tool --noEmit", shell: "cd app && capcomd-no-such-tool", path: "./run.sh" };
    expect(await V.missingCheckPrograms(checks, `${bin}:/usr/bin:/bin`)).toEqual([{ check: "types", program: "capcomd-no-such-tool", command: "capcomd-no-such-tool --noEmit" }]);
    expect(await V.missingCheckPrograms({ unit: "mytool test" }, "/usr/bin:/bin")).toEqual([{ check: "unit", program: "mytool", command: "mytool test" }]);
  });

  test("a check that outlives CAPCOMD_CHECKS_TIMEOUT_MS fails with its output and says so, even where the exec rejects past its deadline (boxd)", async () => {
    const ids = { CAPCOMD_RUN_ID: "run-t", CAPCOMD_TASK_ID: "agt-t", CAPCOMD_TARGET: "main" };
    process.env.CAPCOMD_CHECKS_TIMEOUT_MS = "2000";
    try {
      // The in-VM limit stops it: a failed check (never a throw, which made the verifier run it again on every poll).
      const slow = await runTests(git, "echo started-slow; sleep 30; echo $((40 + 2))", ids);
      expect(slow).toMatchObject({ passed: false, where: "vm" });
      expect(slow.output).toContain("started-slow");
      expect(slow.output).not.toContain("42");
      expect(slow.output).toContain("didn't finish within 2 s");
      // A provider that rejects an exec past its deadline (boxd's SDK: "exec timed out after N ms"): the same failed check.
      const real = provider.exec.bind(provider);
      provider.exec = (async (id: string, cmd: string[], o?: { timeoutMs?: number }) => {
        if (cmd.join(" ").includes("sleep 31")) throw Object.assign(new Error(`exec failed (vm ${id}): exec timed out after ${o?.timeoutMs}ms`), { kind: "timeout" });
        return real(id, cmd, o as any);
      }) as any;
      try {
        const rejected = await runTests(git, "sleep 31", ids);
        expect(rejected).toMatchObject({ passed: false, where: "vm" });
      } finally { provider.exec = real; }
      // An outage is still thrown (the verifier tries it again), and a command's own exit 124 is its own failure.
      const quick = await runTests(git, "exit 124", ids);
      expect(quick).toMatchObject({ passed: false, where: "vm" });
      expect(quick.output).not.toContain("didn't finish");
    } finally { delete process.env.CAPCOMD_CHECKS_TIMEOUT_MS; }
    const { execTimedOut } = await import("../../src/merge/verify");
    expect(execTimedOut(Object.assign(new Error("exec failed (vm x): exec timed out after 1200000ms"), { kind: "timeout" }))).toBe(true);
    expect(execTimedOut(Object.assign(new Error("x"), { kind: "exec_timeout" }))).toBe(true);
    expect(execTimedOut(Object.assign(new Error("machines.exec failed: Deadline exceeded after 60.000s"), { kind: "timeout" }))).toBe(false);
    expect(execTimedOut(Object.assign(new Error("connect ECONNREFUSED"), { kind: "unavailable" }))).toBe(false);
  }, 60_000);

  test("host mode keeps the old behavior (the worktree itself, on the host)", async () => {
    process.env.CAPCOMD_CHECKS = "host";
    try {
      const r = await runTests(git, "[ -d .git ] && echo on-host", {});
      expect(r).toMatchObject({ passed: true, where: "host" });
    } finally { process.env.CAPCOMD_CHECKS = "vm"; }
  });
});
