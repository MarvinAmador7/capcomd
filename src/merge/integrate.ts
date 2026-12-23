import type { Git } from "./git";
import type { MergeConfig, MergeStrategy } from "./config";
import { HEAD_TRAILER, landedPrefix } from "./repo";

/** `boundary`: only boundary..taskSha was integrated (the commits up to it landed before: `landedPrefix`). `refused`:
 *  nothing integrated, and why (with what to do); `files` is then empty. */
export type Integrated = { ok: true; head: string; how: "ff" | "rebase" | "squash" | "merge-commit" | "noop"; boundary?: string } | { ok: false; files: string[]; refused?: string };

/**
 * Put the task on top of `targetSha` in a detached HEAD, per the repo's strategy:
 *  - squash: one commit with `Capcomd-Task:` and `Capcomd-Head: <taskSha>` trailers (the landing's identity);
 *  - rebase: fast-forward if possible, else rebase the task commits onto the target;
 *  - merge:  fast-forward if possible, else a merge commit (`Capcomd-Merge:` and `Capcomd-Head:` trailers).
 * Conflicts abort cleanly and return the conflicting files. A branch with commits that landed before (not rebased
 * since: `landedPrefix`) is integrated from its landed prefix on, so what the target did to them since stays: rebase
 * `--onto` the target from the boundary, squash only the commits after it; a merge commit can't, and is refused.
 */
export async function integrate(git: Git, cfg: MergeConfig, strategy: MergeStrategy, targetSha: string, taskSha: string, key: string, title: string): Promise<Integrated> {
  const sign = cfg.signCommits ? ["-S"] : [];
  await git.ok(["checkout", "-q", "--detach", "-f", targetSha]);
  await git.ok(["reset", "-q", "--hard", targetSha]);

  const prefix = (await git.isAncestor(targetSha, taskSha)) ? null : await landedPrefix(git, targetSha, taskSha, key);
  if (prefix && "refused" in prefix) return { ok: false, files: [], refused: prefix.refused };
  if (prefix && "landed" in prefix) return { ok: true, head: targetSha, how: "noop" }; // the whole branch landed already
  const boundary = prefix && "boundary" in prefix ? prefix.boundary : undefined;

  if (strategy === "squash") {
    // From the landed prefix on: only the commits after it, one by one onto the target (no commit made yet).
    const r = boundary ? await git.run(["cherry-pick", "-n", "--allow-empty", `${boundary}..${taskSha}`]) : await git.run(["merge", "--squash", taskSha]);
    if (boundary && r.code !== 0) await git.run(["cherry-pick", "--quit"]);
    if (r.code !== 0) {
      const files = await git.unmergedFiles();
      await git.run(["reset", "-q", "--hard", targetSha]);
      if (files.length) return { ok: false, files };
      throw new Error(`squash failed: ${r.stderr}`);
    }
    const staged = await git.run(["diff", "--cached", "--quiet"]);
    if (staged.code === 0) return { ok: true, head: targetSha, how: "noop", ...(boundary ? { boundary } : {}) };
    // No hook runs (a host repo's git runs none: src/merge/host-git.ts HOST_POLICY); the project's checks judge it.
    await git.ok(["commit", "-q", ...sign, "-m", `${title}\n\nCapcomd-Task: ${key}\n${HEAD_TRAILER}: ${taskSha}`]);
    return { ok: true, head: await git.ok(["rev-parse", "HEAD"]), how: "squash", ...(boundary ? { boundary } : {}) };
  }

  if (await git.isAncestor(targetSha, taskSha)) {
    await git.ok(["reset", "-q", "--hard", taskSha]);
    return { ok: true, head: taskSha, how: "ff" };
  }

  if (strategy === "rebase") {
    await git.ok(["checkout", "-q", "--detach", "-f", taskSha]);
    // --reapply-cherry-picks: a plain rebase drops a commit whose patch-id (whitespace ignored) is upstream already, so
    // "twowords" would vanish against "two words". Reapplied, a byte-identical one ends empty and is dropped as before.
    const r = await git.run(["rebase", "--reapply-cherry-picks", ...(cfg.signCommits ? ["--gpg-sign"] : []), ...(boundary ? ["--onto", targetSha, boundary] : [targetSha])]);
    if (r.code !== 0) {
      const files = await git.unmergedFiles();
      await git.run(["rebase", "--abort"]);
      await git.run(["reset", "-q", "--hard", targetSha]);
      if (files.length) return { ok: false, files };
      if (/unknown option|unrecognized|usage: git rebase/i.test(r.stderr)) throw new Error(`rebase failed: this git has no \`git rebase --reapply-cherry-picks\` (git 2.27+ is needed): ${r.stderr.trim().slice(-200)}`);
      throw new Error(`rebase failed: ${r.stderr}`);
    }
    return { ok: true, head: await git.ok(["rev-parse", "HEAD"]), how: "rebase", ...(boundary ? { boundary } : {}) };
  }

  if (boundary) return { ok: false, files: [], refused: `the branch carries commits of ${key} that landed on the target already (up to ${boundary.slice(0, 12)}); a merge commit would bring back what the target changed in them since. Rebase the branch onto the target so only the new work is on top, then verify again (nothing was merged)` };

  const r = await git.run(["merge", "--no-ff", ...sign, "-m", `Merge ${title}\n\nCapcomd-Merge: ${key}\n${HEAD_TRAILER}: ${taskSha}`, taskSha]);
  if (r.code !== 0) {
    const files = await git.unmergedFiles();
    await git.run(["merge", "--abort"]);
    await git.run(["reset", "-q", "--hard", targetSha]);
    if (files.length) return { ok: false, files };
    throw new Error(`merge failed: ${r.stderr}`);
  }
  return { ok: true, head: await git.ok(["rev-parse", "HEAD"]), how: "merge-commit" };
}
