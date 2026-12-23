// Checks on This Mac (the host sandbox, ADR-028) run as its agents do: in a real git checkout of the branch merged with
// the target, with the user's own HOME and PATH. A VM's checks keep the plain copy and the agent home's environment.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { initDependencies, resetDependencies } from "../../src/dependencies";
import { Git } from "../../src/merge/git";
import { runTests } from "../../src/merge/verify";
import { FakeProvider } from "../../src/providers/fake";
import { HostProvider } from "../../src/providers/host";

const saved = { ...process.env };
const restoreEnv = () => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); };
const commit = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
const exe = (file: string, body: string) => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); };

let root: string;
/** The user's own HOME and a folder only their PATH has; the agent home capcomd keeps for VMs' agents. */
let userHome: string, userBin: string, work: string, agentHome: string, npmRan: string;

/** A place of its own for each test: the folders, and an `npm` in the agent home and on the user's PATH that only
 *  records that it ran. */
function place() {
  root = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-hostchecks-")));
  userHome = join(root, "user-home");
  userBin = join(root, "user-bin");
  work = join(root, "capcomd", "host", "work");
  agentHome = join(work, "home");
  npmRan = join(root, "npm-ran");
  for (const d of [userHome, userBin, join(agentHome, "node", "bin")]) mkdirSync(d, { recursive: true });
  for (const npm of [join(agentHome, "node", "bin", "npm"), join(userBin, "npm")]) exe(npm, `echo "$0 $*" >> ${npmRan}; exit 1`);
  Object.assign(process.env, { CAPCOMD_ENDPOINT: "http://127.0.0.1:9", CAPCOMD_HOME: join(root, "capcomd"), CAPCOMD_AGENT_WORKDIR: work, CAPCOMD_ENV: "image", CAPCOMD_CHECKS_REUSE: "0" });
  delete process.env.CAPCOMD_CHECKS;
}

/** A project whose branch `feature` is merged onto `main` in a worktree of its own, as verify does: that worktree's git. */
async function merged(files: Record<string, string> = {}): Promise<Git> {
  const repo = join(root, "project");
  mkdirSync(repo);
  const g = new Git(repo);
  await g.ok(["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "README.md"), "# t\n");
  for (const [f, body] of Object.entries(files)) writeFileSync(join(repo, f), body);
  symlinkSync("README.md", join(repo, "link.md"));
  await g.ok(["add", "."]);
  await g.ok([...commit, "commit", "-q", "-m", "seed"]);
  await g.ok(["checkout", "-q", "-b", "feature"]);
  writeFileSync(join(repo, "feature.txt"), "from the branch\n");
  await g.ok(["add", "."]);
  await g.ok([...commit, "commit", "-q", "-m", "the branch's change"]);
  await g.ok(["checkout", "-q", "main"]);
  writeFileSync(join(repo, "target.txt"), "from the target\n");
  await g.ok(["add", "."]);
  await g.ok([...commit, "commit", "-q", "-m", "the target moved"]);
  const wt = join(root, "verify-worktree");
  await g.ok(["worktree", "add", "-q", "--detach", wt, "main"]);
  const m = new Git(wt);
  await m.ok([...commit, "merge", "-q", "--no-ff", "-m", "feature merged onto main", "feature"]);
  return m;
}

const ids = { CAPCOMD_RUN_ID: "run-h", CAPCOMD_TASK_ID: "agt-h", CAPCOMD_TARGET: "main" };
const checksFolders = () => (existsSync(work) ? readdirSync(work).filter((n) => n.startsWith("checks-")) : []);

describe("checks on This Mac (the host sandbox)", () => {
  let provider: HostProvider;
  beforeEach(() => {
    place();
    process.env.CAPCOMD_SANDBOX = "host";
    // The user's session, as the daemon has it: their HOME, and a PATH of their own (their tools, then the system's).
    provider = new HostProvider({ root: join(root, "capcomd", "host"), env: { ...process.env, HOME: userHome, CAPCOMD_HOST_PATH: `${userBin}:/usr/bin:/bin`, CAPCOMD_HOST_ANY_OS: "1" } });
    initDependencies({ provider });
  });
  afterEach(() => { resetDependencies(); restoreEnv(); rmSync(root, { recursive: true, force: true }); });

  test("stale cleanup and a duplicate allocation cannot affect a replacement directory", async () => {
    const { allocateCheck } = await import("../../src/merge/check-workspace");
    const input = { workspaceId: "1".repeat(32), subject: "tree" };
    const old = allocateCheck(work, input);
    expect(() => allocateCheck(work, input)).toThrow();
    renameSync(join(old.repo, ".."), join(work, "lost-allocation"));
    const replacement = allocateCheck(work, input);
    writeFileSync(replacement.archive, "new");
    writeFileSync(join(replacement.tmp, "left-by-runner"), "scratch");
    old.retire();
    old.retire();
    expect(await Bun.file(replacement.archive).text()).toBe("new");
    replacement.retire();
    replacement.retire();
    expect(checksFolders()).toEqual([]);
  });

  test("simultaneous checks of the same tree own different writable files until each exits", async () => {
    const git = await merged();
    const ready = join(userHome, "ready"), go = join(userHome, "go");
    const a = runTests(git, 'pwd; touch own && touch "$HOME/ready"; while [ ! -f "$HOME/go" ]; do sleep 0.02; done; test -f own && test -f README.md', ids);
    let b;
    try {
      // Wait for the sentinel, not an estimate of the check's startup time.
      const deadline = Date.now() + 10000;
      while (!existsSync(ready) && Date.now() < deadline) await Bun.sleep(20);
      if (existsSync(ready)) b = await runTests(git, "pwd; test -f README.md", { ...ids, CAPCOMD_TASK_ID: "other" });
    } finally { writeFileSync(go, ""); }
    const first = await a;
    expect(b?.passed).toBe(true);
    expect(first.passed).toBe(true);
    expect(first.output.trim()).not.toBe(b!.output.trim());
    expect(checksFolders()).toEqual([]);
    expect(await provider.list("")).toEqual([]);
  }, 30000);

  test("a project install setting hooks or writing refs cannot change the merge repository", async () => {
    const git = await merged();
    const sha = (await git.ok(["rev-parse", "HEAD"])).trim();
    const before = await git.ok(["config", "--local", "--list"]);
    const result = await runTests(git, [
      "git config core.hooksPath .githooks",
      "git branch from-install-hook",
      "git rev-parse HEAD HEAD^1 HEAD^2",
      "git config --local --get core.hooksPath",
    ].join(" && "), ids);
    expect(result.passed).toBe(true);
    expect(result.output).toContain(sha);
    expect(result.output).toContain(".githooks");
    expect(await git.ok(["config", "--local", "--list"])).toBe(before);
    expect((await git.run(["show-ref", "--verify", "refs/heads/from-install-hook"])).code).not.toBe(0);
    expect(checksFolders()).toEqual([]);
  }, 30_000);

  test("(a) a host check runs in a real git checkout of the branch merged onto the target, removed afterwards", async () => {
    const git = await merged();
    const r = await runTests(git, 'echo "inside=$(git rev-parse --is-inside-work-tree)"; echo "subject=$(git log -1 --format=%s)"; echo "dirty=[$(git status --porcelain)]"; test -f feature.txt && test -f target.txt && test -L link.md && echo both-sides', ids);
    expect(r.output).toContain("inside=true");
    expect(r.output).toContain("subject=feature merged onto main");
    expect(r.output).toContain("dirty=[]");
    expect(r.output).toContain("both-sides");
    expect(r).toMatchObject({ passed: true, where: "vm" });
    // Nothing is left of it: no folder, no worktree in the project's repository, no machine.
    const worktrees = async () => (await git.ok(["worktree", "list", "--porcelain"])).split("\n").filter((l) => l.startsWith("worktree "));
    expect(checksFolders()).toEqual([]);
    expect(await worktrees()).toHaveLength(2);
    expect(await provider.list("")).toEqual([]);
    // Nor when the check fails.
    const bad = await runTests(git, "git rev-parse --is-inside-work-tree; exit 3", ids);
    expect(bad).toMatchObject({ passed: false, where: "vm" });
    expect(bad.stage).toBeUndefined();
    expect(bad.output).toContain("true");
    expect(checksFolders()).toEqual([]);
    expect(await worktrees()).toHaveLength(2);
    expect(await provider.list("")).toEqual([]);
  }, 30_000);

  test("(b) a host check has the user's HOME, not capcomd's agent home", async () => {
    const git = await merged();
    const r = await runTests(git, 'printf "home=%s|" "$HOME"', ids);
    expect(r.output).toContain(`home=${userHome}|`);
    expect(r.output).not.toContain(agentHome);
    expect(r).toMatchObject({ passed: true, where: "vm" });
  }, 30_000);

  test("(c) a host check finds a program that is only on the user's PATH, and a bun project's dependencies are installed with the user's bun: no npm install", async () => {
    exe(join(userBin, "mytool"), "echo mytool-ran");
    exe(join(userBin, "bun"), 'case "$1" in install) mkdir -p node_modules && touch node_modules/.ok;; --version) echo 1.4.2;; esac');
    const git = await merged({ "bun.lock": "{}\n", ".bun-version": "1.4.2\n" });
    const r = await runTests(git, "mytool && test -f node_modules/.ok && echo deps-in-place", ids);
    expect(r.output).toContain("mytool-ran");
    expect(r.output).toContain("deps-in-place");
    expect(r).toMatchObject({ passed: true, where: "vm" });
    expect(existsSync(npmRan)).toBe(false);
  }, 30_000);

  test("(d) a bun project without bun on the user's PATH: the checks can't start, and it says what is missing and what fixes it on This Mac", async () => {
    const git = await merged({ "bun.lock": "{}\n", ".bun-version": "1.4.2\n" });
    const r = await runTests(git, "echo ran-anyway", ids);
    expect(r).toMatchObject({ passed: false, stage: "setup", where: "vm" });
    expect(r.output).not.toContain("ran-anyway");
    // Not a command This Mac refuses (it has no agent environment image to build), and nothing was installed for it.
    expect(r.output).not.toContain("capcomd env build");
    expect(r.output).not.toContain("agent environment image");
    expect(r.fix).toBeUndefined();
    expect(existsSync(npmRan)).toBe(false);
    // What is missing, where it is looked for, and what to do.
    expect(r.output).toContain("bun isn't on your PATH");
    expect(r.output).toContain("bun.lock");
    expect(r.output).toContain("Install bun on this Mac");
    expect(checksFolders()).toEqual([]);
  }, 30_000);

  test("the probe before a run on This Mac looks where its checks run: on the user's PATH, and bun is never installed for them", async () => {
    const V = await import("../../src/merge/verify");
    exe(join(userBin, "mytool"), "exit 0");
    const source = { ...process.env, HOME: userHome, CAPCOMD_HOST_PATH: `${userBin}:/usr/bin:/bin` };
    expect((await V.hostChecksPath(source)).split(":").slice(0, 3)).toEqual([userBin, "/usr/bin", "/bin"]);
    expect(await V.hostChecksPath(source)).not.toContain(agentHome);
    // mytool is only on the user's PATH; npm is on it too, but no bun is.
    expect(await V.hostChecksMissing({ unit: "mytool test", types: "bun run typecheck" }, source)).toEqual([{ check: "types", program: "bun", command: "bun run typecheck" }]);
  });
});

describe("checks in a VM", () => {
  beforeEach(() => {
    place();
    delete process.env.CAPCOMD_SANDBOX;
    process.env.CAPCOMD_CHECKS = "vm";
    process.env.HOME = userHome;
    initDependencies({ provider: new FakeProvider({ hostExec: true, hideTools: ["bun"] }) });
  });
  afterEach(() => { resetDependencies(); restoreEnv(); rmSync(root, { recursive: true, force: true }); });

  test("a VM's check keeps the plain copy of the tree (no .git) and the agent home's HOME and PATH", async () => {
    exe(join(userBin, "mytool"), "echo mytool-ran");
    const git = await merged();
    const r = await runTests(git, '[ ! -e .git ] && echo no-git; test -f feature.txt && test -f target.txt && echo both-sides; printf "home=%s|path=%s|" "$HOME" "$PATH"; command -v mytool || echo no-mytool', ids);
    expect(r).toMatchObject({ passed: true, where: "vm" });
    expect(r.output).toContain("no-git");
    expect(r.output).toContain("both-sides");
    expect(r.output).toContain(`home=${agentHome}|`);
    expect(r.output).toContain(`${agentHome}/node/bin:${agentHome}/npm/bin:${agentHome}/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`);
    expect(r.output).not.toContain(userBin);
    expect(r.output).toContain("no-mytool");
    // The verify worktree and the project: no worktree was added for the checks.
    expect((await git.ok(["worktree", "list", "--porcelain"])).split("\n").filter((l) => l.startsWith("worktree "))).toHaveLength(2);
  }, 30_000);

  test("a bun project on an image without bun still gets the image's own fix", async () => {
    const git = await merged({ "bun.lock": "{}\n", ".bun-version": "1.4.2\n" });
    const r = await runTests(git, "true", ids);
    expect(r).toMatchObject({ passed: false, stage: "setup", where: "vm" });
    expect(r.output).toContain("bun isn't in the agent environment image");
    expect(r.output).toContain("capcomd env build --sandbox");
    expect(existsSync(npmRan)).toBe(true); // the VM path tried to install it with the agent home's npm
  }, 30_000);
});
