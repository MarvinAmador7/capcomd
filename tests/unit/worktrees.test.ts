// Worktrees for agents (ADR-028 §2): src/worktrees/model.ts's rules, and src/worktrees/service.ts on throwaway git
// repositories: create (outside the checkout, ports, env, shared clones, copies, setup), selectors, set, notes, rm and
// the sweep (never an unmerged branch), and the bridge's push through the host's mirror to a local bare remote.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { allocatePorts, parseSelector, parseSettings, sweepDecision, worktreeEnv } from "../../src/worktrees/model";
import * as S from "../../src/worktrees/service";

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "capcomd-worktrees-test-")));
const saved = { ...process.env };
let n = 0;
let env: Record<string, string | undefined>;
let main: string;

const sh = (cwd: string, cmd: string) => {
  const r = Bun.spawnSync(["sh", "-c", cmd], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

beforeEach(() => {
  const dir = join(ROOT, `t${++n}`);
  main = join(dir, "app");
  mkdirSync(main, { recursive: true });
  env = { ...process.env, CAPCOMD_HOME: join(dir, "home"), CAPCOMD_WORKTREES_DIR: "" };
  process.env.CAPCOMD_HOME = env.CAPCOMD_HOME;
  delete process.env.CAPCOMD_WORKTREES_DIR;
  sh(main, "git init -q -b main . && printf 'node_modules/\\n.env\\n' > .gitignore && echo hi > README.md && git add -A && git commit -qm init");
  mkdirSync(join(main, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(main, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(main, ".env"), "SECRET=local\n");
  mkdirSync(join(main, ".capcomd"));
  writeFileSync(join(main, ".capcomd", "config.json"), JSON.stringify({ worktrees: { setup: "echo \"port=$PORT name=$CAPCOMD_WORKTREE_NAME\" > setup.out", ports: { base: 42000, size: 5 }, apple: false } }));
  sh(main, "git add .capcomd && git commit -qm config");
});
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("model", () => {
  test("ports: the lowest block nobody holds, in steps of the block size", () => {
    expect(allocatePorts([], {})).toEqual({ base: 41000, count: 10 });
    expect(allocatePorts([{ base: 41000, count: 10 }, { base: 41020, count: 10 }], {})).toEqual({ base: 41010, count: 10 });
    expect(allocatePorts([{ base: 5003, count: 3 }], { ports: { base: 5000, size: 5 } })).toEqual({ base: 5010, count: 5 });
  });
  test("selectors", () => {
    expect(parseSelector("current")).toEqual({ by: "current" });
    expect(parseSelector("active")).toEqual({ by: "current" });
    expect(parseSelector("branch:fix/a")).toEqual({ by: "branch", value: "fix/a" });
    expect(parseSelector("wt-1")).toEqual({ by: "any", value: "wt-1" });
  });
  test("settings: wrong values are dropped, paths outside the repository refused", () => {
    expect(parseSettings({ shared: ["node_modules", "../x", ".git/hooks"], ports: { base: 80, size: 5 }, ttlHours: -1, apple: "yes" })).toEqual({ shared: ["node_modules"], ports: { size: 5 } });
  });
  test("the sweep never deletes an unmerged branch or uncommitted work", () => {
    const old = { expiresAt: 1, status: "active" as const };
    expect(sweepDecision({ ...old, expiresAt: 10 }, { exists: true, dirty: false, unmerged: 0 }, 5).do).toBe("keep");
    expect(sweepDecision(old, { exists: true, dirty: true, unmerged: 0 }, 5).do).toBe("keep");
    expect(sweepDecision(old, { exists: true, dirty: false, unmerged: 2 }, 5)).toMatchObject({ do: "remove", deleteBranch: false });
    expect(sweepDecision(old, { exists: true, dirty: false, unmerged: 0 }, 5)).toMatchObject({ do: "remove", deleteBranch: true });
    expect(sweepDecision(old, { exists: true, dirty: false, unmerged: null }, 5).do).toBe("keep");
  });
  test("Apple env: DerivedData, a simulator set and the module cache inside the worktree", () => {
    const e = worktreeEnv({ id: "wt-1", name: "fix/a", path: "/w/fix-a", project: "app", ports: { base: 41000, count: 10 }, apple: true });
    expect(e).toMatchObject({ PORT: "41000", CAPCOMD_DERIVED_DATA: "/w/fix-a/.capcomd-worktree/DerivedData", CAPCOMD_SIM_SET: "/w/fix-a/.capcomd-worktree/simulators", CAPCOMD_SIM_DEVICE: "capcomd-app-fix-a" });
  });
});

describe("service", () => {
  test("create: a git worktree outside the checkout, with its ports, env, shared deps, copied env file and setup", async () => {
    const r = await S.createWorktree({ name: "fix/login", project: main, links: { runId: "run-x" }, note: "start", env });
    expect(r.path).toBe(join(env.CAPCOMD_HOME!, "worktrees", "app", "fix-login"));
    expect(sh(r.path, "git rev-parse --abbrev-ref HEAD")).toBe("fix/login");
    expect(sh(r.path, "git rev-parse --git-common-dir")).toBe(join(main, ".git"));
    expect(r.base).toEqual({ ref: "main", sha: sh(main, "git rev-parse HEAD") });
    expect(r.ports).toEqual({ base: 42000, count: 5 });
    expect(r.shared).toEqual(["node_modules"]);
    expect(readFileSync(join(r.path, "node_modules", "dep", "index.js"), "utf8")).toContain("module.exports");
    expect(r.copied).toEqual([".env"]);
    expect(r.setup).toMatchObject({ ran: true, ok: true, code: 0 });
    expect(readFileSync(join(r.path, "setup.out"), "utf8").trim()).toBe("port=42000 name=fix/login");
    expect(readFileSync(join(r.path, ".capcomd-worktree", "env"), "utf8")).toContain("export PORT='42000'");
    // Its own data never shows in git; only what the setup made does.
    expect(sh(r.path, "git status --porcelain")).toBe("?? setup.out");
    expect(r.notes[0]).toMatchObject({ text: "start", sha: r.base.sha });
    expect(S.listRecords(env).map((x) => x.id)).toEqual([r.id]);
  });

  test("a second worktree gets the next ports; a child starts from its parent's branch; names are unique per project", async () => {
    const a = await S.createWorktree({ name: "feat/a", project: main, noSetup: true, env });
    sh(a.path, "echo a > a.txt && git add a.txt && git commit -qm a");
    const b = await S.createWorktree({ name: "feat/b", parent: `id:${a.id}`, noSetup: true, env });
    expect(b.ports.base).toBe(42005);
    expect(b.parent).toBe(a.id);
    expect(b.base).toEqual({ ref: "feat/a", sha: sh(a.path, "git rev-parse HEAD") });
    await expect(S.createWorktree({ name: "feat/a", project: main, env })).rejects.toThrow(/already has a worktree named feat\/a/);
    await expect(S.createWorktree({ name: "../x", project: main, env })).rejects.toThrow(/isn't a worktree name/);
  });

  test("selectors find one; set and note change it; a note is a checkpoint", async () => {
    const r = await S.createWorktree({ name: "fix/sel", project: main, noSetup: true, env });
    for (const sel of [r.id, `id:${r.id}`, "name:fix/sel", "branch:fix/sel", `path:${join(r.path, "src")}`]) expect(S.findWorktree(sel, { env }).id).toBe(r.id);
    expect(S.findWorktree("current", { cwd: r.path, env }).id).toBe(r.id);
    expect(() => S.findWorktree("nope", { env })).toThrow(/no worktree matches/);
    const s = S.setWorktree(r.id, { status: "review", links: { pr: "https://github.com/o/r/pull/1" } }, { env });
    expect(s).toMatchObject({ status: "review", links: { pr: "https://github.com/o/r/pull/1" } });
    sh(r.path, "echo x > x.txt && git add x.txt && git commit -qm x");
    const noted = await S.noteWorktree(r.id, "parser done, printer next", { env });
    expect(noted.notes.at(-1)).toMatchObject({ text: "parser done, printer next", sha: sh(r.path, "git rev-parse HEAD") });
  });

  test("rm: refuses uncommitted work, keeps an unmerged branch, deletes a merged one", async () => {
    const dirty = await S.createWorktree({ name: "fix/dirty", project: main, noSetup: true, env });
    writeFileSync(join(dirty.path, "wip.txt"), "wip");
    await expect(S.removeWorktree(dirty.id, { env })).rejects.toThrow(/uncommitted changes/);
    expect((await S.removeWorktree(dirty.id, { force: true, env })).branchDeleted).toBe(true); // no commits: merged
    expect(existsSync(dirty.path)).toBe(false);

    const work = await S.createWorktree({ name: "fix/work", project: main, noSetup: true, env });
    sh(work.path, "echo w > w.txt && git add w.txt && git commit -qm w");
    const res = await S.removeWorktree(work.id, { env });
    expect(res).toMatchObject({ removed: true, branchDeleted: false });
    expect(sh(main, "git branch --list fix/work")).toContain("fix/work");
    await expect(S.removeWorktree(work.id, { env })).rejects.toThrow(/no worktree/);
    expect(S.listRecords(env)).toEqual([]);
  });

  test("sweep: past its lifetime, a clean worktree goes and its unmerged branch stays; uncommitted work stays", async () => {
    const t0 = Date.now();
    const clean = await S.createWorktree({ name: "old/clean", project: main, noSetup: true, env, now: t0 });
    sh(clean.path, "echo c > c.txt && git add c.txt && git commit -qm c");
    const dirty = await S.createWorktree({ name: "old/dirty", project: main, noSetup: true, env, now: t0 });
    writeFileSync(join(dirty.path, "wip.txt"), "wip");
    const fresh = await S.createWorktree({ name: "new/one", project: main, noSetup: true, env, now: t0 + 1000 * 3600_000 });
    const later = t0 + 200 * 3600_000;
    const out = await S.sweepWorktrees({ env, now: later });
    expect(out.find((x) => x.id === clean.id)).toMatchObject({ action: "removed" });
    expect(out.find((x) => x.id === dirty.id)).toMatchObject({ action: "kept", why: "it has uncommitted changes" });
    expect(out.find((x) => x.id === fresh.id)).toBeUndefined();
    expect(existsSync(clean.path)).toBe(false);
    expect(sh(main, "git branch --list old/clean")).toContain("old/clean");
    expect(existsSync(dirty.path)).toBe(true);
  });

  test("push: the committed branch reaches the remote through the host's mirror; uncommitted work is refused", async () => {
    const remote = join(ROOT, `remote-${n}.git`);
    sh(ROOT, `git init -q --bare ${remote} && git -C ${main} push -q ${remote} main`);
    const r = await S.createWorktree({ name: "feat/push", project: main, noSetup: true, env });
    sh(r.path, "echo p > p.txt && git add p.txt && git commit -qm p");
    const h = { remote: `file://${remote}`, workdir: join(env.CAPCOMD_HOME!, "host-git") };
    const p = await S.pushWorktree(r.id, { env, remote: h, runId: "run-test" });
    expect(sh(ROOT, `git --git-dir=${remote} rev-parse refs/heads/feat/push`)).toBe(p.sha);
    expect(S.findWorktree(r.id, { env }).pushed).toMatchObject({ sha: p.sha, runId: "run-test" });
    writeFileSync(join(r.path, "wip.txt"), "wip");
    await expect(S.pushWorktree(r.id, { env, remote: h })).rejects.toThrow(/uncommitted changes/);
  });
});

test("a host machine ending leaves staged, unstaged and new files in its registered checkout", async () => {
  const { HostProvider, hostWorkdir } = await import("../../src/providers/host");
  const p = new HostProvider({ env: { ...env, CAPCOMD_HOST_ANY_OS: "1" } });
  const { id } = await p.ensure({ idemKey: "retained", egressAllow: ["*"], isolated: true, ttlSeconds: 60, labels: {} });
  const dir = join(hostWorkdir(env), "agt-recover");
  await p.upload(id, join(dir, "prompt.txt"), new TextEncoder().encode("prompt"));
  const r = await S.createWorktree({ name: "fix/retain", project: main, path: join(dir, "repo"), noSetup: true, createdBy: "host-sandbox", links: { machine: id, runId: "r", agentId: "agt-recover" }, env });
  sh(r.path, "echo staged > README.md && git add README.md && echo local > README.md && echo new > new.txt");
  await p.destroy(id);
  await p.destroy(id);
  expect(sh(r.path, "git show :README.md")).toBe("staged");
  expect(sh(r.path, "cat README.md new.txt")).toBe("local\nnew");
  expect(S.findWorktree("id:" + r.id, { env }).path).toBe(r.path);
});
