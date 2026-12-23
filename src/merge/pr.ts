import { killpoint } from "../utils/killpoint";
import type { MergeConfig } from "./config";
import { taskKey, withRepoFile } from "./config";
import { HEAD_TRAILER, landingFor, openClone } from "./repo";
import { integrate } from "./integrate";
import { checksFailure, runTests } from "./verify";
import type { MergeOutcome, MergeRequest } from "./types";
import { MergeRetryableError } from "./types";
import type { Forge } from "../../packages/plugin/src/seams";
import { land, withForge } from "../plugins/forges";

/** What a pull request's calls around the wait may take, on top of the project's wait (CAPCOMD_GITHUB_TIMEOUT_MS). */
const PR_CALLS_MS = 5 * 60_000;

/**
 * pr mode (default): verify locally on the branch merged with the latest target, then hand the checked head to the
 * project's forge (docs/spec/plugin-api.md §7.4), which opens (or finds) the pull request and has the hosting service
 * merge it. Branch protection, required checks and the merge queue decide; capcomd waits and records the merged sha.
 * Idempotent by (task key, exact head): a merged PR whose head is the branch's head now (or, the branch deleted after
 * its merge, the PR for the branch), or the task head already in the target (git), is recorded without merging again.
 * A merged PR of another head is earlier work: the new head is checked and gets its own PR. A PR lookup that fails is
 * an error (retryable when the forge says so), never "no PR". Called under the target's lock.
 */
export async function prMerge(baseCfg: MergeConfig, req: MergeRequest, forge: Forge, cloneName: string): Promise<MergeOutcome> {
  const key = taskKey(req.runId, req.taskId);
  const scope = { merge: baseCfg };

  // A lookup that failed is not "no pull request": going on could merge the same change a second time.
  const existingPr = await withForge(scope, PR_CALLS_MS, (c) => forge.findPullRequest({ remote: baseCfg.remote, head: req.branch, base: req.target }, c)).catch((e) => {
    const k = (() => { try { return forge.classifyError(e); } catch { return null; } })();
    const why = `couldn't look up the pull request for ${req.branch} (${String((e as Error)?.message ?? e).slice(0, 300)}); nothing was merged`;
    if (k?.retryable || (e instanceof Error && e.name === "PluginError" && (e as { code?: string }).code === "timeout")) throw new MergeRetryableError(why);
    throw Object.assign(new Error(why), { cause: e });
  });

  const git = await openClone(baseCfg, cloneName);
  const targetRef = `refs/remotes/origin/${req.target}`;
  const targetSha = await git.revParse(targetRef);
  if (!targetSha) return { status: "failed", reason: `target branch ${req.target} not found` };
  const taskSha = await git.revParse(`refs/remotes/origin/${req.branch}`);
  // The head asked for first: a landing of another head never answers for this one.
  if (taskSha && req.expectSha && taskSha !== req.expectSha) return { status: "failed", reason: `branch ${req.branch} moved since verification (${req.expectSha.slice(0, 12)} → ${taskSha.slice(0, 12)}); nothing was merged. Verify the branch's new head, then merge it` };
  // The head this merge is about: the branch's now, else (the branch deleted after its merge) the verified one.
  const want = taskSha ?? req.expectSha ?? null;
  const merged = existingPr?.state === "merged" && existingPr.mergeSha ? existingPr : null;
  const prHead = merged?.headSha ?? null;
  if (merged && ((prHead && want && prHead === want) || !want)) {
    // The PR of this very head, or the branch gone with nothing verified to compare: the replay.
    return { status: "merged", sha: merged.mergeSha!, already: true, how: "pr-already-merged", strategy: baseCfg.strategy, mode: "pr", attempts: 0, pr: merged.number };
  }
  // Another head, or a forge that doesn't say which: not proof. Git decides.
  const landed = await landingFor(git, targetRef, taskSha, key, req.expectSha);
  if (landed && "refused" in landed) return { status: "failed", reason: `task branch ${req.branch} is gone and ${landed.refused}` };
  // The branch gone and the merged PR names another head: only an exact landing of the verified head stands.
  if (landed && !taskSha && merged && prHead && req.expectSha && landed.existing.how !== "ancestor" && landed.existing.head !== req.expectSha) {
    return { status: "failed", reason: `task branch ${req.branch} is gone and PR #${merged.number} merged head ${prHead.slice(0, 12)}, not the verified ${req.expectSha.slice(0, 12)}; nothing was merged. Push the branch again and verify it again` };
  }
  const prOfHead = existingPr && taskSha && existingPr.headSha === taskSha ? { pr: existingPr.number } : {};
  if (landed) return { status: "merged", sha: landed.existing.sha, already: true, how: landed.existing.how, strategy: baseCfg.strategy, mode: "pr", attempts: 0, ...prOfHead };
  if (!taskSha) return { status: "failed", reason: `task branch ${req.branch} not pushed; nothing was merged. Push the branch, then verify it` };
  await git.ok(["checkout", "-q", "--detach", "-f", targetSha]);
  const cfg = withRepoFile(baseCfg, git.cwd);
  const subject = (await git.ok(["log", "-1", "--format=%s", taskSha])) || `capcomd ${key}`;
  const trial = await integrate(git, cfg, cfg.strategy, targetSha, taskSha, key, subject);
  if (!trial.ok && trial.refused) return { status: "failed", reason: trial.refused };
  if (!trial.ok) return { status: "conflict", files: trial.files, targetSha, taskSha };
  // The forge merges the whole branch: a landed prefix (commits the target changed since) can't be left out there.
  if (trial.boundary) return { status: "failed", reason: `the branch carries commits of ${key} that landed on ${req.target} already (up to ${trial.boundary.slice(0, 12)}); a pull request would bring back what ${req.target} changed in them since. Rebase the branch onto ${req.target} so only the new work is on top, then verify again (nothing was merged)` };
  const tests = await runTests(git, req.testCommand ?? cfg.testCommand, { CAPCOMD_RUN_ID: req.runId, CAPCOMD_TASK_ID: req.taskId, CAPCOMD_TARGET: req.target });
  if (!tests.passed) return checksFailure(tests);
  if (req.testOnly) return { status: "verified", sha: trial.head, output: tests.output, taskSha, targetSha, how: trial.how };

  // The forge lands it: the pull request is merged at exactly the head the checks ran on.
  const out = await land(forge, {
    runId: req.runId, mrgId: req.gate?.merge.mrgId ?? key, remote: cfg.remote, repo: cfg.github.repo, branch: req.branch, target: req.target,
    sha: trial.head, targetSha, branchSha: taskSha, mode: "pr", strategy: cfg.strategy, subject, body: `Opened by capcomd.\n\nCapcomd-Task: ${key}`,
    trailers: { "Capcomd-Task": key, [HEAD_TRAILER]: taskSha }, workdir: git.cwd,
  }, { merge: cfg }, cfg.github.timeoutMs + PR_CALLS_MS).catch((e) => {
    if (e instanceof Error && e.name === "PluginError" && (e as { code?: string }).code === "timeout") throw new MergeRetryableError(e.message);
    throw e;
  });
  if (out.status === "conflict") return { status: "conflict", files: [], targetSha, taskSha };
  if (out.status === "failed") {
    if (out.retryable) throw new MergeRetryableError(out.reason);
    return { status: "failed", reason: out.reason };
  }
  killpoint("merge.after_pr_merge.before_event");
  return { status: "merged", sha: out.sha, already: out.already, how: out.how, strategy: cfg.strategy, mode: "pr", attempts: out.already ? 0 : 1, ...(out.pr !== null ? { pr: out.pr } : {}), ...(out.already ? {} : { targetBefore: targetSha }) };
}
