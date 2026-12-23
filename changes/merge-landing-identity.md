Kind: fix

# CHANGELOG

- A task branch that landed before and then got new work (a resumed worker pushing a new commit on the same branch) is no longer reported as already merged: `verify` runs the checks on the new head and `merge` lands it, in direct and pr mode. A landing is now matched by the task and its exact head commit, so the same head is still never applied twice, including after a restart or with the branch deleted.
- A change that differs from what is on the target only in whitespace (inside a string, or indentation) is no longer taken for one already merged: capcomd now counts a change as merged only when it is on the target byte for byte.
- The rebase strategy no longer drops a task commit as already applied when the target has a change that differs from it only in whitespace: the task's own content is applied, or reported as a conflict. A task landed by a rebase is still recognised commit by commit after later edits or a revert on the target, so it is not applied twice.
- A branch resumed with new commits on top of commits that already landed, without being rebased, now lands only the new commits: what the target changed in the landed ones since (a revert, an edit) is kept. With the merge-commit strategy, or in pr mode, such a merge is refused and says to rebase the branch onto the target first.
- With the task branch deleted, a merge of a verified head that capcomd can't prove landed now fails and says why (and, when the commit is no longer available, to push the branch again and verify it again), instead of reporting the task's earlier landing.
- In pr mode, a merged pull request for the branch counts as the landing only when it merged the head being merged; new work gets a new pull request. A GitHub lookup of the pull request that fails is reported as a retryable error, never treated as "no pull request".
- Squash and merge commits capcomd makes now record the head they landed in a `Capcomd-Head:` trailer. Squashes made before this release are still recognised when they made exactly the task's change, even after later edits on the target.

# Spec

With the landing identity: `PullRequestRef.headSha` (optional, additive), the pull request's head commit; a merged pull request is the landing of a task only when it is the task branch's head now (or the branch is gone), and a forge that doesn't set it leaves the decision to git (§7.4).
