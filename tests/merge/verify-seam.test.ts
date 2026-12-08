// WP-46: verify as two steps. `integrate` puts the branch on the target in a private worktree that stays until it is
// released; `runCheck` runs a check there and says how it ended (exit code, stage, time limit, the whole output).
// `verify` is built from the two and answers as it did before the split (RECORDED: its outcomes on the base commit).
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import { bareRepo, withoutEngine } from "./gitfixture";
import { mergeTask } from "../../src/merge/service";
import { integrate, releaseWorktree, runCheck } from "../../src/merge/direct";
import { produceFakeWork } from "../../src/merge/fakework";
import { taskBranch } from "../../src/merge/config";
import { cloneDir } from "../../src/merge/repo";
import { hostGit } from "../../src/merge/host-git";

type Repo = Awaited<ReturnType<typeof bareRepo>>;

const req = (runId: string, taskId: string, extra: object = {}) => ({ runId, taskId, branch: taskBranch(runId, taskId), target: "main", ...extra });
const clone = (runId: string) => `${runId}-merge`;
/** The verify worktrees left in the run's clone: the folders under `<clone>.wt` and the worktrees git still lists. */
async function worktreesLeft(r: Repo, runId: string): Promise<string[]> {
  const dir = cloneDir(r.cfg, clone(runId));
  const folders = existsSync(`${dir}.wt`) ? readdirSync(`${dir}.wt`) : [];
  const listed = existsSync(join(dir, ".git")) ? (await hostGit(dir).ok(["worktree", "list", "--porcelain"])).split("\n").filter((l) => l.startsWith("worktree ")).slice(1) : [];
  return [...folders, ...listed];
}

/** An outcome with what differs from one run to the next taken out: durations, and commits by their role. */
function normalize(outcome: unknown, names: Record<string, string>): string {
  const text = JSON.stringify(outcome, (k, v) => (typeof v === "number" && /Ms$/.test(k) ? "<ms>" : v));
  return text.replace(/\b[0-9a-f]{40}\b/g, (sha) => names[sha] ?? "<sha>");
}

/** What `mergeTask({ testOnly: true })` (all the verifier actor's `verify` action computes) answered for these three
 *  cases on the base commit bbb3a1e7, before the split, normalized as above. */
const RECORDED = {
  pass: '{"status":"verified","sha":"<sha>","output":"checked-ok\\n","taskSha":"<task>","targetSha":"<target>","how":"squash","timings":{"fetchMs":"<ms>","integrateMs":"<ms>","checksMs":"<ms>","checksWhere":"host"}}',
  fail: '{"status":"failed","reason":"tests failed on branch merged with latest target","output":"to-stdout\\nboom\\n","timings":{"fetchMs":"<ms>","integrateMs":"<ms>","checksMs":"<ms>","checksWhere":"host"}}',
  conflict: '{"status":"conflict","files":["shared.txt"],"targetSha":"<target>","taskSha":"<task>","timings":{"fetchMs":"<ms>","integrateMs":"<ms>"}}',
};

withoutEngine();
const saved = { checks: process.env.CAPCOMD_CHECKS, limit: process.env.CAPCOMD_CHECKS_TIMEOUT_MS };
const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
// The checks run on this host whatever sandbox the shell that runs the tests names.
beforeAll(() => { process.env.CAPCOMD_CHECKS = "host"; });
afterAll(() => { restore("CAPCOMD_CHECKS", saved.checks); restore("CAPCOMD_CHECKS_TIMEOUT_MS", saved.limit); });

let made: Array<{ r: Repo; runId: string }> = [];
let held: string[] = [];
let files: string[] = [];
async function fixture(runId: string, o: { test?: string; conflict?: boolean } = {}) {
  const r = await bareRepo({ test: o.test ?? "true" });
  made.push({ r, runId });
  const taskSha = await produceFakeWork(r.cfg, { ...req(runId, "t"), epoch: 1, ...(o.conflict ? { path: "shared.txt", content: "the task's line\n" } : {}) });
  if (o.conflict) await r.pushToMain("shared.txt", "someone else's line\n");
  else await r.pushToMain("later.txt", "later\n");
  return { r, taskSha, targetSha: (await r.sha("main"))! };
}
/** A clean branch integrated, its worktree released after the test. */
async function integrated(runId: string) {
  const f = await fixture(runId);
  const i = await integrate(f.r.cfg, req(runId, "t"), clone(runId));
  if (!i.ok) throw new Error(`integrate: ${JSON.stringify(i)}`);
  held.push(i.worktree);
  return { ...f, i };
}
afterEach(async () => {
  const left: string[] = [];
  try {
    for (const w of held) await releaseWorktree(w);
    // Reviewer check: no verify worktree outlives a test, whatever path it took.
    for (const { r, runId } of made) left.push(...(await worktreesLeft(r, runId)));
  } finally {
    for (const f of files) rmSync(f, { force: true });
    for (const { r } of made) rmSync(r.root, { recursive: true, force: true });
    made = []; held = []; files = [];
  }
  expect(left).toEqual([]);
});

describe("verify seam: integrate and run-check as two steps", () => {
  test("1. integrate on a clean branch returns the merged tree and a worktree that holds the merged files", async () => {
    const { r, taskSha, targetSha } = await fixture("seam-clean");
    const i = await integrate(r.cfg, req("seam-clean", "t"), clone("seam-clean"));
    if (i.ok) held.push(i.worktree);
    expect(i).toMatchObject({ ok: true, targetSha, taskSha, how: "squash" });
    if (!i.ok) return;
    expect(i.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(i.sha).not.toBe(targetSha);
    // The tree is the merged commit's, and the worktree is at that commit with both sides' files.
    const main = hostGit(cloneDir(r.cfg, clone("seam-clean")));
    expect(i.tree).toBe(await main.ok(["rev-parse", `${i.sha}^{tree}`]));
    expect(existsSync(i.worktree)).toBe(true);
    expect(await hostGit(i.worktree).ok(["rev-parse", "HEAD"])).toBe(i.sha);
    expect(readFileSync(join(i.worktree, "tasks/t.md"), "utf8")).toContain("run seam-clean");
    expect(readFileSync(join(i.worktree, "later.txt"), "utf8")).toBe("later\n");
    // It stays until it is released, and is gone after (a second release is nothing).
    expect(await worktreesLeft(r, "seam-clean")).not.toEqual([]);
    await releaseWorktree(i.worktree);
    expect(existsSync(i.worktree)).toBe(false);
    expect(await worktreesLeft(r, "seam-clean")).toEqual([]);
    await releaseWorktree(i.worktree);
  });

  test("2. integrate on a conflict returns ok: false with the files, and keeps no worktree", async () => {
    const { r, taskSha, targetSha } = await fixture("seam-conflict", { conflict: true });
    const i = await integrate(r.cfg, req("seam-conflict", "t"), clone("seam-conflict"));
    expect(i).toMatchObject({ ok: false, conflictFiles: ["shared.txt"], targetSha, taskSha });
    expect(i.ok ? null : i.outcome).toEqual({ status: "conflict", files: ["shared.txt"], targetSha, taskSha });
    expect("worktree" in i).toBe(false);
    expect(await worktreesLeft(r, "seam-conflict")).toEqual([]);
  });

  test("3. runCheck with a script that exits 3 returns code 3, timedOut false and a file with all 20,000 characters it printed", async () => {
    const { i } = await integrated("seam-exit3");
    const c = await runCheck(i.worktree, req("seam-exit3", "t", { testCommand: `printf A; awk 'BEGIN { for (n = 0; n < 19998; n++) printf "x" }'; printf Z; exit 3` }));
    if (c.outputFile) files.push(c.outputFile);
    expect(c).toMatchObject({ passed: false, code: 3, timedOut: false, where: "host" });
    expect(c.stage).toBeUndefined();
    // The outcome keeps the output's end, as before; the file has all of it.
    expect(c.output).toBe(`${"x".repeat(3999)}Z`);
    const whole = readFileSync(c.outputFile!, "utf8");
    expect(whole.length).toBe(20_000);
    expect(whole).toBe(`A${"x".repeat(19_998)}Z`);
  });

  test("4. runCheck with a script past the limit returns timedOut: true, with what it printed until then", async () => {
    const { i } = await integrated("seam-timeout");
    process.env.CAPCOMD_CHECKS_TIMEOUT_MS = "1000";
    const t0 = Date.now();
    let c;
    try { c = await runCheck(i.worktree, req("seam-timeout", "t", { testCommand: "echo started-slow; sleep 30; echo late-$((40 + 2))" })); }
    finally { restore("CAPCOMD_CHECKS_TIMEOUT_MS", saved.limit); }
    if (c.outputFile) files.push(c.outputFile);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(c).toMatchObject({ passed: false, timedOut: true, code: 124, where: "host" });
    expect(c.output).toContain("started-slow");
    expect(c.output).not.toContain("late-42");
    expect(c.output).toContain("didn't finish within 1 s");
    // A check that ends in time, and one that exits 124 of its own, did not time out.
    const own = await runCheck(i.worktree, req("seam-timeout", "t", { testCommand: "exit 124" }));
    if (own.outputFile) files.push(own.outputFile);
    expect(own).toMatchObject({ passed: false, code: 124, timedOut: false });
  });

  test("5. runCheck with a missing first program returns stage: setup (the command never started)", async () => {
    const { i } = await integrated("seam-setup");
    const c = await runCheck(i.worktree, req("seam-setup", "t", { testCommand: "capcomd-no-such-tool --all && echo ran" }));
    if (c.outputFile) files.push(c.outputFile);
    expect(c).toMatchObject({ passed: false, stage: "setup", code: null, timedOut: false, where: "host" });
    expect(c.output).toContain("capcomd-no-such-tool isn't on the PATH");
    expect(readFileSync(c.outputFile!, "utf8")).toBe(c.output);
  });

  test("runCheck passes with code 0, runs only in a worktree integrate made, and uses the target's check command", async () => {
    const { r, i } = await integrated("seam-pass");
    // The command is the repository's as the target has it (resolved when the branch was integrated).
    const c = await runCheck(i.worktree, req("seam-pass", "t"));
    if (c.outputFile) files.push(c.outputFile);
    expect(c).toMatchObject({ passed: true, code: 0, timedOut: false, where: "host" });
    const quiet = await runCheck(i.worktree, req("seam-pass", "t", { testCommand: "echo no-file" }), {}, { outputFile: false });
    expect(quiet.outputFile).toBeUndefined();
    await expect(runCheck(r.root, req("seam-pass", "t"))).rejects.toThrow(/integrate/);
    await releaseWorktree(i.worktree);
    await expect(runCheck(i.worktree, req("seam-pass", "t"))).rejects.toThrow(/integrate/);
  });

  test("verify that ends before the checks (no branch, a moved branch, no target) leaves no worktree", async () => {
    const { r } = await fixture("seam-early");
    expect(await mergeTask({ ...req("seam-early", "t", { testOnly: true }), branch: "capcomd/seam-early/none" }, r.cfg)).toMatchObject({ status: "failed", reason: expect.stringContaining("not found") });
    expect(await mergeTask(req("seam-early", "t", { testOnly: true, expectSha: "0".repeat(40) }), r.cfg)).toMatchObject({ status: "failed", reason: expect.stringContaining("moved since verification") });
    expect(await mergeTask({ ...req("seam-early", "t", { testOnly: true }), target: "no-such-target" }, r.cfg)).toMatchObject({ status: "failed", reason: expect.stringContaining("target branch no-such-target not found") });
    expect(await worktreesLeft(r, "seam-early")).toEqual([]);
  });

  describe("6. verify answers as it did on base", () => {
    const cases = [
      { name: "pass", runId: "rec-pass", test: "echo checked-ok; test -f tasks/t.md && test -f later.txt", conflict: false },
      { name: "fail", runId: "rec-fail", test: "echo to-stdout; echo boom >&2; exit 3", conflict: false },
      { name: "conflict", runId: "rec-conflict", test: "true", conflict: true },
    ] as const;
    for (const k of cases) {
      test(`${k.name}: the same outcome, byte for byte, and no worktree left`, async () => {
        const { r, taskSha, targetSha } = await fixture(k.runId, { test: k.test, conflict: k.conflict });
        const out = await mergeTask(req(k.runId, "t", { testOnly: true }), r.cfg);
        expect(normalize(out, { [taskSha]: "<task>", [targetSha]: "<target>" })).toBe(RECORDED[k.name]);
        expect(await worktreesLeft(r, k.runId)).toEqual([]);
      });
    }
  });
});
