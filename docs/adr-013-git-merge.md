# ADR-013: Real git merges replace the faked merge CAS

Status: accepted (2026-10-19). Default mode: **pr** (chosen by Marvin).

## Context
`merge.before_cas` / `merge.after_cas.before_event` guarded a merge that never touched git. A task could be marked
`merged` without any commit landing, and nothing reconciled against the repository.

## Decision
`src/merge/` implements merges against a real remote. `mergeTask(req, cfg)` is the only entry point, called by the
verifier actor. Without `CAPCOMD_REPO` it is an explicit dry run (`mode:"none"`).

- **Branches**: one per task, `capcomd/<run>/<task>`, cut from the target tip. Commits carry `Capcomd-Task: <run>/<task>`
  (merge commits: `Capcomd-Merge:`). The commits a landing makes (a squash, a merge commit, a forge's squash of a pull
  request) also carry `Capcomd-Head: <full task head sha>`: the head they landed.
- **Verify on the merged result**: the task is trial-integrated onto the latest target, then `CAPCOMD_TEST_COMMAND` runs there.
- **pr mode (default)**: typed `GitHubApi` adapter (REST + GraphQL auto-merge). It finds or creates the PR and merges it.
  On 405/409 (branch protection, required checks, merge queue) it enables auto-merge and polls. GitHub decides; the merged
  sha comes from GitHub. `dirty` means conflict; `closed` means failed; timeout is retryable.
- **direct mode**: ff, then rebase, then merge per strategy (`squash|rebase|merge`). The push is a real CAS:
  `--force-with-lease=refs/heads/<target>:<expected sha>`. On a lease rejection it refetches, re-integrates, re-tests and
  retries, up to `CAPCOMD_MERGE_MAX_RETRIES` (5).
- **Conflicts**: the conflicting files are returned. The task goes back to `pending` (retry+1, epoch+1, rework branch from the
  new tip) within its retry budget, else `failed` (escalated) with `context.conflict`.
- **Serialization**: per (remote, target). An in-process promise chain plus an O_EXCL lock file {pid, starttime}; a lock
  left by a dead owner is stolen.
- **Idempotent recovery, git wins**: before any work it checks (1) task tip is an ancestor of the target, (2) a trailer on the
  target, (3) `git cherry` patch-id, (4) pr mode: a merged PR for the head. Any hit is recorded as `already:true` and never merged again.
- **Landing identity**: a landing is (task key, exact task head commit), for fresh and repeated work on the same task
  branch. Matching is exact, never by prefix: the task's commits on the target are those whose parsed trailers
  (`%(trailers:key=…)`) say `Capcomd-Task: <key>` (a merge commit: `Capcomd-Merge: <key>` with a recorded head), found
  by a grep anchored on the whole trailer line, so `<key>1` is another task. The commits a landing makes (a squash, a
  merge commit, a forge's squash of a pull request) record the head they landed: `Capcomd-Head: <full sha>`.
  One function, `landingEvidence` (src/merge/repo.ts), computes the evidence once; `findExistingMerge`, `landingFor`
  and `landedPrefix` (and so `integrate`, shared by verify and merge) all read it, so they can't disagree. The task's
  history is its commits on the target that are not reachable from merge-base(target, head): those reachable are the
  branch's own past, never evidence, and so is a landing whose recorded heads are all at or below that merge-base
  (a merge commit of H1, the branch resumed from H1: only the commits after H1 are merged). Changes compare on the
  full raw line (`git diff --raw --no-abbrev`: status, old and new modes, old and new blob ids, path), so a change
  that ends the same but starts elsewhere is another change.
  No history: the branch integrates normally. History: it must be proven, or the merge is refused:
  - exact evidence first: the task head is an ancestor of the target, or a commit of the task records
    `Capcomd-Head: <head>`;
  - the branch's proven landed prefix, walked oldest first from its merge-base with the target: a recorded
    `Capcomd-Head: <c>` proves everything up to c; otherwise each task commit must match a commit of the task on the
    target that records no head (a worker commit landed by a rebase, a squash from before heads were recorded) one to
    one, in order (each target commit used once, topological order), with the identical full raw change. A commit
    that records a head proves only that head.
    When nothing is proven commit by commit, one such headless commit with exactly the branch's whole change since the
    merge-base is a whole-task landing (a squash from before heads were recorded, of any number of task commits);
  - the whole branch proven: `already` (and never a replay). A proven prefix: only the commits after it are
    integrated (rebase `--reapply-cherry-picks --onto <target> <prefix>`; squash a `cherry-pick -n` of that range,
    recording the head), so what the target did to the landed commits since (a revert, an edit) stays;
  - nothing to change: a task with history on the target (or whose commits `git cherry` calls upstream) whose change
    is contained in the target byte for byte, a three-way `git merge-tree --write-tree` that is clean and gives the
    target's own tree, is `already`. Patch-id and `git cherry` ignore whitespace (`"two words"` and `"twowords"`), so
    they only narrow;
  - anything else is refused, failed with nothing merged, never `already` and never a full replay: history that
    proves nothing about the branch, a headless match after a commit that didn't match, a match only at an earlier position than the previous one (copies landed
    out of order), more than `PREFIX_CAP` (200) task commits since the merge-base or commits
    of the task on the target, merge commits after the prefix, the merge-commit strategy with a prefix, and pr mode
    with a prefix (the forge merges the whole branch). The reason says what to do: rebase the branch onto the target
    so only the new work is on top, then verify again;
  - the rebase strategy always rebases with `--reapply-cherry-picks` (git 2.27+; an older git's refusal says so): a
    plain rebase drops a commit whose whitespace-blind patch-id is upstream already. merge-tree needs git 2.38+; on an
    older git the change is not proven contained, and is integrated and checked as new work;
  - the task branch gone (deleted after its merge) and the verified head (`expectSha`) known: only evidence for that
    head stands (ancestor, recorded head, or, with the commit still in the clone, the proofs above). A landing that
    records another head, a change not provably on the target, or a commit no longer available with only headless
    history: failed, saying it couldn't be proven and why (push the branch again and verify it again). With no
    verified head, the latest landing for the key is the replay;
  - pr mode: a merged pull request is the landing only when its head commit (`PullRequestRef.headSha`) is the task
    head now (or the verified head, the branch gone), or the branch is gone and nothing was verified; otherwise git
    decides, by the rules above. forge-github's lookup by head prefers the PR of that commit, then an open one. A
    lookup that fails is an error, retryable when the forge says so (`MergeRetryableError`), never "no pull request".
  The verified head is compared before any `already` answer: a moved branch fails; the merge's fast path checks that
  the verified squash or merge commit records that head. The identity comes from git and the forge only, so it holds
  across a daemon restart. Known limits:
  - a task redone from a base older than an earlier landing, with exactly that landing's change, when the landing
    was then reverted, is reported `already` if the matched landed commits record no head (the rebase and merge
    strategies keep the worker's commits, which carry no `Capcomd-Head:`); with the squash strategy the head is
    recorded, so the redone head is checked and lands. A redo cut from the current target has the landing below its merge-base and lands in
    every strategy;
  - after a landed prefix the remaining commits are applied one by one, so an intermediate commit that conflicts with
    the target conflicts even when a later commit of the branch resolves it; rebasing the branch onto the target
    resolves it;
  - a revert on the target is not a commit of the task, so it isn't evidence: a landed-then-reverted change counts as
    landed (and isn't brought back), which is what a revert means;
  - an `already` answer from the ancestor rule names the task head, not the commit that landed it;
  - task commits landed in another order, split or merged into other commits than the branch's, or rebased onto a
    target that had changed the same files (their raw change then starts from another blob), and not recording a
    head, are refused rather than recognised, unless the target already holds their change byte for byte; the user
    rebases the branch onto the target. The same holds for any commit of the task on the target the branch doesn't
    prove (a landing of other work of the task, made by hand);
  - git older than 2.38 can't prove containment (the change is integrated and checked as new work), and older than
    2.27 can't rebase with `--reapply-cherry-picks` (refused, saying so);
  - in pr mode a branch with a landed prefix is refused rather than landed, since the forge merges the whole branch.
- **Protected targets**: the verifier runs `testOnly`; the task waits in `awaiting_approval`; `APPROVED` leads to `approved`, and the
  run loop then merges and records `MERGED`. Signed commits (`CAPCOMD_SIGN_COMMITS`, `-S`) are honored. (Hooks were
  honored too, until the commits a merge integrates were treated as hostile data: since then no hook runs in a host
  repo, the user's global ones included; docs/spec/plugin-api.md §11.7 item 5.)
- **Config**: env `CAPCOMD_MERGE_*` / `CAPCOMD_GITHUB_*`, or `.capcomd.json` `{merge:{...}}`.

## Crash points
`merge.lock.acquired`, `merge.after_fetch.before_integrate`, `merge.before_cas`, `merge.after_cas.before_event`,
`merge.pr.before_merge`, `merge.after_pr_merge.before_event`. They are covered by SIGKILL subprocess tests
(`tests/merge/*.test.ts`), and the first four are also covered in chaos:fast against per-case bare repos. The audit checks for:
no double landing, merged task ⇒ exactly 1 landing + recorded sha, non-merged ⇒ 0 landings.

## Consequences
- The local clone is a disposable cache (`CAPCOMD_WORKDIR`). It is reset or re-cloned on any inconsistency.
- The fake sandbox produces commits on the orchestrator host. Real sandboxes must push the task branch themselves.
- GitHub limits: `GitHubHttpError.rateLimited` detects primary and secondary rate limits (surfaced as retryable). The live test
  (`tests/merge/github-live.test.ts`) is opt-in via `CAPCOMD_GH_LIVE=1`. It creates and deletes a private repo, and deleting needs the gh `delete_repo` scope.
