import { existsSync } from "fs";
import { join } from "path";
import { killpoint } from "../utils/killpoint";
import { withSpan } from "../utils/tracing-simple";
import type { MergeConfig } from "./config";
import { taskKey, withRepoFile } from "./config";
import type { Git } from "./git";
import { hostGit } from "./host-git";
import { HEAD_TRAILER, cloneDir, landingFor, openClone, withCloneLock, withWorktree } from "./repo";
import { integrate as integrateBranch } from "./integrate";
import { checksFailReason, checksFailure, runTests, type ChecksResult } from "./verify";
import type { Integration, MergeOutcome, MergeRequest, MergeTimings } from "./types";
import type { Forge, LandOutcome, LandRequest } from "../../packages/plugin/src/seams";
import { forgeFor, land } from "../plugins/forges";

/** Test seam: runs right before the push (e.g. to move the target and force a lease rejection). `beforeFastPush`: before
 *  the fast path's push of a verified commit. */
export const testHooks: { beforePush?: (attempt: number) => Promise<void>; beforeFastPush?: () => Promise<void> } = {};

/** How long one landing push may take before it is cancelled (the target's lock waits as long). */
const LAND_MS = 15 * 60_000;

const since = (t: number) => Date.now() - t;
const span = <T>(name: string, req: MergeRequest, fn: () => Promise<T>) =>
  withSpan(name, { "relay.run_id": req.runId, "git.ref": req.branch, "git.target": req.target }, fn);

/** The forge's direct land of `sha` onto the target (docs/spec/plugin-api.md §7.4): a CAS on `targetSha`, and with
 *  `branchSha` the branch leased at it in the same atomic push. Serialized with the clone's other git work. A land that
 *  rejects (cancelled at its deadline, or a forge's error) is a failed push, as a push git refused was before. */
async function landDirect(forge: Forge, cfg: MergeConfig, req: MergeRequest, cloneName: string, git: Git, o: { sha: string; targetSha: string; head: string; branchSha?: string; subject?: string }): Promise<LandOutcome> {
  const key = taskKey(req.runId, req.taskId);
  const r: LandRequest = {
    runId: req.runId, mrgId: req.gate?.merge.mrgId ?? key, remote: cfg.remote, repo: cfg.github.repo, branch: req.branch, target: req.target,
    sha: o.sha, targetSha: o.targetSha, ...(o.branchSha ? { branchSha: o.branchSha, leaseBranch: true } : {}), mode: "direct", strategy: cfg.strategy,
    subject: o.subject ?? `capcomd ${key}`, body: "", trailers: { "Capcomd-Task": key, [HEAD_TRAILER]: o.head }, workdir: git.cwd,
  };
  return withCloneLock(cfg, cloneName, () => span("merge.push", req, () => land(forge, r, { merge: cfg }, LAND_MS)
    .catch((e): LandOutcome => ({ status: "failed", reason: (e as Error)?.message ?? String(e), retryable: false }))));
}

/**
 * The branch on the target: integrated per the repo's strategy onto `targetSha` (detached, in `git`'s worktree).
 * `merged` is the commit made. `cfg`: the repository's own settings as the target has them (read before the branch is
 * put on it, so a branch never names its own checks).
 */
async function integrateOn(git: Git, baseCfg: MergeConfig, req: MergeRequest, targetSha: string, taskSha: string, t: MergeTimings) {
  const key = taskKey(req.runId, req.taskId);
  await git.ok(["checkout", "-q", "--detach", "-f", targetSha]);
  const cfg = withRepoFile(baseCfg, git.cwd);
  killpoint("merge.after_fetch.before_integrate");
  const i0 = Date.now();
  const subject = (await git.ok(["log", "-1", "--format=%s", taskSha])) || `capcomd ${key}`;
  const merged = await span("merge.integrate", req, () => integrateBranch(git, cfg, cfg.strategy, targetSha, taskSha, key, subject));
  t.integrateMs = (t.integrateMs ?? 0) + since(i0);
  return { cfg, merged };
}

/** The checks on what `integrateOn` left in `git`'s worktree (its tree is what passes or fails). */
async function checkOn(git: Git, cfg: MergeConfig, req: MergeRequest, t: MergeTimings, o: { keepOutput?: boolean } = {}): Promise<ChecksResult> {
  const c0 = Date.now();
  const tests = await span("merge.checks", req, () => runTests(git, req.testCommand ?? cfg.testCommand, { CAPCOMD_RUN_ID: req.runId, CAPCOMD_TASK_ID: req.taskId, CAPCOMD_TARGET: req.target }, { ...o, managed: req.managed }));
  t.checksMs = (t.checksMs ?? 0) + since(c0);
  t.checksWhere = tests.where ?? "none";
  return tests;
}

/** The worktrees `integrate` made in this process that aren't released yet, by path: the git that works there, the
 *  repository's settings as the target had them, and what removes it. */
const integrated = new Map<string, { git: Git; cfg: MergeConfig; release: () => Promise<void> }>();

/**
 * A verify's first step (direct mode): the branch on the latest target, in a private worktree of the run's clone, so
 * verifies of one target run side by side (only the fetch and the worktree's setup share a lock). Nothing is pushed;
 * the commit it makes stays in the clone, for the merge's fast path. When `ok`, the worktree is left at that commit
 * until `releaseWorktree(worktree)`: the caller owes that call, whatever happens next. Otherwise none is kept.
 */
export async function integrate(baseCfg: MergeConfig, req: MergeRequest, cloneName: string, t: MergeTimings = {}): Promise<Integration> {
  const key = taskKey(req.runId, req.taskId);
  const f0 = Date.now();
  return new Promise<Integration>((resolve, reject) => {
    let found = false;
    const ended = withWorktree(baseCfg, cloneName, `refs/remotes/origin/${req.target}`, async (git): Promise<Integration | null> => {
      found = true;
      t.fetchMs = since(f0);
      // The worktree is at the target as this fetch saw it (a later fetch by another verify moves only the shared refs).
      const targetSha = (await git.ok(["rev-parse", "HEAD"])).trim();
      const taskSha = await git.revParse(`refs/remotes/origin/${req.branch}`);
      // The head asked for first: a landing of another head never answers for this one.
      if (taskSha && req.expectSha && taskSha !== req.expectSha) return { ok: false, outcome: { status: "failed", reason: `branch ${req.branch} moved since verification (${req.expectSha.slice(0, 12)} → ${taskSha.slice(0, 12)}); nothing was merged. Verify the branch's new head, then merge it` } };
      const landed = await landingFor(git, targetSha, taskSha, key, req.expectSha);
      if (landed && "refused" in landed) return { ok: false, outcome: { status: "failed", reason: `task branch ${req.branch} is gone and ${landed.refused}` } };
      if (landed) return { ok: false, outcome: { status: "merged", sha: landed.existing.sha, already: true, how: landed.existing.how, strategy: baseCfg.strategy, mode: "direct", attempts: 0 } };
      if (!taskSha) return { ok: false, outcome: { status: "failed", reason: `task branch ${req.branch} not found on ${baseCfg.remote}; nothing was merged. Push the branch, then verify it` } };
      const { cfg, merged } = await integrateOn(git, baseCfg, req, targetSha, taskSha, t);
      if (!merged.ok && merged.refused) return { ok: false, outcome: { status: "failed", reason: merged.refused } };
      if (!merged.ok) return { ok: false, conflictFiles: merged.files, targetSha, taskSha, outcome: { status: "conflict", files: merged.files, targetSha, taskSha } };
      const tree = (await git.ok(["rev-parse", "HEAD^{tree}"])).trim();
      // Handed to the caller: this callback, and so the worktree, lasts until it is released.
      await new Promise<void>((release) => {
        integrated.set(git.cwd, { git, cfg, release: () => { integrated.delete(git.cwd); release(); return ended.then(() => {}, () => {}); } });
        resolve({ ok: true, sha: merged.head, tree, targetSha, taskSha, worktree: git.cwd, how: merged.how });
      });
      return null;
    }, req.branchSha ? { has: { ref: `refs/remotes/origin/${req.branch}`, sha: req.branchSha } } : {});
    // Not handed over: the worktree is gone by the time the caller hears.
    ended.then((out) => resolve(out ?? { ok: false, outcome: { status: "failed", reason: found ? "the verify's worktree was released" : `target branch ${req.target} not found on ${baseCfg.remote}` } }), reject);
  });
}

/**
 * A verify's second step: a check run in a worktree `integrate` made and that isn't released yet, on the commit it
 * left there. The command is `req.testCommand`, else the repository's as the target has it. With `outputFile` (the
 * default) the result names a temporary file with the whole output, which the caller deletes.
 */
export async function runCheck(worktree: string, req: MergeRequest, t: MergeTimings = {}, o: { outputFile?: boolean } = {}): Promise<ChecksResult> {
  const held = integrated.get(worktree);
  if (!held) throw new Error(`${worktree} isn't a worktree integrate made, or it was released`);
  return checkOn(held.git, held.cfg, req, t, { keepOutput: o.outputFile !== false });
}

/** The worktree `integrate` made, removed (with the clone's lock). One that is gone already, or never was: nothing. */
export async function releaseWorktree(worktree: string): Promise<void> {
  await integrated.get(worktree)?.release();
}

/**
 * direct-mode verify (testOnly): the branch on the latest target, checked, never pushed: `integrate`, then `runCheck`
 * in its worktree, which is removed whatever the checks did.
 */
export async function directVerify(baseCfg: MergeConfig, req: MergeRequest, cloneName: string): Promise<MergeOutcome> {
  const t: MergeTimings = {};
  const i = await integrate(baseCfg, req, cloneName, t);
  if (!i.ok) return { ...i.outcome, timings: t };
  try {
    const tests = await runCheck(i.worktree, req, t, { outputFile: false });
    if (!tests.passed) return { ...checksFailure(tests), timings: t };
    return { status: "verified", sha: i.sha, output: tests.output, taskSha: i.taskSha, targetSha: i.targetSha, how: i.how, timings: t };
  } finally { await releaseWorktree(i.worktree); }
}

/**
 * The fast path of a merge after a passing verify (direct mode): push the very commit the verify made and checked, in
 * one atomic push whose leases say the target is still where the verify put the branch on it and the branch is still
 * the verified commit. One round trip to the remote, no fetch, integration or check run. Anything else (the target or
 * the branch moved, the commit isn't in this clone, the remote has no atomic pushes) is a fallback to the full path.
 */
async function landVerified(baseCfg: MergeConfig, req: MergeRequest, cloneName: string, t: MergeTimings, forge: Forge): Promise<MergeOutcome | { fallback: string }> {
  const v = req.verified!;
  if (!req.expectSha) return { fallback: "no verified branch commit" };
  if (v.sha === v.targetSha) return { fallback: "the verified change is already on the target" };
  const dir = cloneDir(baseCfg, cloneName);
  if (!existsSync(join(dir, ".git"))) return { fallback: "the verify's clone is gone" };
  const git = hostGit(dir);
  if ((await git.run(["cat-file", "-e", `${v.sha}^{commit}`])).code !== 0) return { fallback: "the verified commit isn't in the clone" };
  if (!(await git.isAncestor(v.targetSha, v.sha))) return { fallback: "the verified commit isn't on the target it was verified on" };
  // A squash or merge commit the verify made records the head it integrated: it must be the head asked for.
  if (v.sha !== req.expectSha && (v.how === "squash" || v.how === "merge-commit")) {
    const recorded = (await git.run(["log", "-1", `--format=%(trailers:key=${HEAD_TRAILER},valueonly,separator=%x1d)`, v.sha])).stdout.trim().split("\x1d").map((x) => x.trim()).filter(Boolean);
    if (!recorded.includes(req.expectSha)) return { fallback: "the verified commit isn't of the branch commit asked for" };
  }
  killpoint("merge.before_cas");
  if (testHooks.beforeFastPush) await testHooks.beforeFastPush();
  const p0 = Date.now();
  const out = await landDirect(forge, baseCfg, req, cloneName, git, { sha: v.sha, targetSha: v.targetSha, head: req.expectSha, branchSha: req.expectSha });
  t.pushMs = since(p0);
  if (out.status === "conflict") return { fallback: "the target or the branch moved since the verify" };
  if (out.status === "failed") return { fallback: `push failed: ${out.reason.slice(-300)}` };
  killpoint("merge.after_cas.before_event");
  return { status: "merged", sha: v.sha, already: out.already, how: v.how ?? baseCfg.strategy, strategy: baseCfg.strategy, mode: "direct", attempts: 1, targetBefore: v.targetSha };
}

/**
 * direct mode: integrate → verify → push --force-with-lease=<target>:<expected sha>.
 * A rejected push means someone else moved the target: re-fetch, re-check idempotency,
 * re-integrate, re-verify, retry (≤ maxPushRetries). Caller holds the per-target lock.
 * With `req.verified` (a passing verify's commit), the fast path is tried first: see landVerified. The push is the
 * project's forge's (`forge`, else the one that serves the remote): the kernel integrates and checks, the forge lands.
 */
export async function directMerge(baseCfg: MergeConfig, req: MergeRequest, cloneName: string, t: MergeTimings = {}, forge?: Forge): Promise<MergeOutcome> {
  if (req.testOnly) return directVerify(baseCfg, req, cloneName);
  const f = forge ?? (await forgeFor(baseCfg));
  if (!f) return { status: "failed", reason: `no active forge lands on ${baseCfg.remote}` };
  const targetRef = `refs/remotes/origin/${req.target}`;
  // The clone's view of the target: its last fetch, or this host's last push to it (a push moves it too).
  const local = req.verified && existsSync(join(cloneDir(baseCfg, cloneName), ".git")) ? await hostGit(cloneDir(baseCfg, cloneName)).revParse(targetRef) : null;
  if (req.verified) {
    // Known to have moved (a merge from here landed on it since the verify): the fast push would only be refused.
    const fast = local && local !== req.verified.targetSha ? { fallback: "the target moved since the verify" } : await landVerified(baseCfg, req, cloneName, t, f);
    if (!("fallback" in fast)) return { ...fast, timings: { ...t, path: "fast" } };
    t.fastFallback = fast.fallback;
  }
  t.path = "full";
  const done = (o: MergeOutcome): MergeOutcome => ({ ...o, timings: t });
  const key = taskKey(req.runId, req.taskId);
  // A refused fast push invalidates our view of the remote. Refresh before spending another check
  // on it. Only a target we already advanced locally can use the updated clone under both leases.
  let fetch = !(req.verified && local && local !== req.verified.targetSha && req.expectSha);
  let attempts = 0;
  for (;;) {
    attempts++;
    const f0 = Date.now();
    const git = await openClone(baseCfg, cloneName, { fetch });
    t.fetchMs = (t.fetchMs ?? 0) + since(f0);
    const targetSha = await git.revParse(targetRef);
    const taskSha = await git.revParse(`refs/remotes/origin/${req.branch}`);
    if (!fetch && (!targetSha || taskSha !== req.expectSha)) { fetch = true; attempts--; continue; }
    // Unfetched refs: the push also leases the branch (atomically), so a branch that moved since is still refused.
    const leaseBranch = !fetch;
    fetch = true;
    if (!targetSha) return done({ status: "failed", reason: `target branch ${req.target} not found on ${baseCfg.remote}` });

    // The head asked for first: a landing of another head never answers for this one.
    if (taskSha && req.expectSha && taskSha !== req.expectSha) return done({ status: "failed", reason: `branch ${req.branch} moved since verification (${req.expectSha.slice(0, 12)} → ${taskSha.slice(0, 12)}); nothing was merged. Verify the branch's new head, then merge it` });
    const landed = await landingFor(git, targetRef, taskSha, key, req.expectSha);
    if (landed && "refused" in landed) return done({ status: "failed", reason: `task branch ${req.branch} is gone and ${landed.refused}` });
    if (landed) {
      return done({ status: "merged", sha: landed.existing.sha, already: true, how: landed.existing.how, strategy: baseCfg.strategy, mode: "direct", attempts });
    }
    if (!taskSha) return done({ status: "failed", reason: `task branch ${req.branch} not found on ${baseCfg.remote}; nothing was merged. Push the branch, then verify it` });
    const { cfg, merged } = await integrateOn(git, baseCfg, req, targetSha, taskSha, t);
    if (!merged.ok && merged.refused) return done({ status: "failed", reason: merged.refused });
    if (!merged.ok) return done({ status: "conflict", files: merged.files, targetSha, taskSha });
    const tests = await checkOn(git, cfg, req, t);
    if (!tests.passed) return done({ status: "failed", reason: checksFailReason(tests), output: tests.output });
    if (merged.head === targetSha) {
      return done({ status: "merged", sha: targetSha, already: true, how: "noop", strategy: cfg.strategy, mode: "direct", attempts });
    }

    killpoint("merge.before_cas");
    if (testHooks.beforePush) await testHooks.beforePush(attempts);
    // The forge lands it (no hook runs: host-git.ts HOST_POLICY); the lease is a compare-and-swap on the remote ref.
    const p0 = Date.now();
    const out = await landDirect(f, cfg, req, cloneName, git, { sha: merged.head, targetSha, head: taskSha, ...(leaseBranch ? { branchSha: req.expectSha } : {}) });
    t.pushMs = (t.pushMs ?? 0) + since(p0);
    if (out.status === "merged") {
      killpoint("merge.after_cas.before_event");
      return done({ status: "merged", sha: merged.head, already: out.already, how: merged.how, strategy: cfg.strategy, mode: "direct", attempts, targetBefore: targetSha });
    }
    // No atomic pushes on this remote: the next attempt fetches and pushes the target alone, as before.
    if (out.status === "failed" && leaseBranch && out.retryable) { attempts--; continue; }
    if (out.status === "failed") return done({ status: "failed", reason: `push failed: ${out.reason.slice(-500)}` });
    if (attempts > cfg.maxPushRetries) return done({ status: "failed", reason: `push rejected ${attempts} times (target keeps moving); last: ${(out.detail ?? "").slice(-300)}` });
    // Lease rejected (the target moved): loop → fetch, idempotency check, rebase onto the new tip, re-verify.
  }
}
