# Wave 4: gaps shown by dogfood runs 4 and 5

Read [../work-packages.md](../work-packages.md) §1-2 before your package. These came from checking the spec
against the real errors of runs 4 and 5. WP-39, WP-44 and WP-45 need only wave 3 packages and can start
early; the rest need the pipeline (WP-10).

---

## WP-38 Waivers: record, commands, decision

**Goal.** A person can let a run proceed without a required claim, on record, and the decision says so
everywhere it is printed.

**Read.** [../policies.md](../policies.md) §10, rules 1 to 3, 5 and 6.

**Touch.** `src/verification/waivers.ts` (create, list, pay; stored in the run's kv under a reserved key and as
evidence records of verifier `waiver`); `src/cli/commands/waive.ts` (`capcomd verify waive|pay`);
`capcomd run checks` (refuse a narrowing without `--waive`); the pipeline (pass `waived` in the fold's
context); `src/verification/decide.ts` (`not_run/waived` does not block; `Decision.waivers`); contract
additions (`passed_with_waiver`, `verification.waived`, `verification.debt_paid`); status and follow text;
tests; change note. Adds monitor L13's feed pair with WP-50.

**Deps.** WP-09, WP-10, WP-12.

**Red-first acceptance test** (scenario, fake agents; on base none of these commands exist):
1. `capcomd run checks <run> unit="bun run typecheck"` where the project's check is longer → refused, the
   message names `--waive`;
2. with `--waive --why … --owed "full test:fast"` → a waiver exists whose `owed.recipe` is the original
   command; the next verification's decision is `allow` with `waivers` set, its text contains `1 waiver`, and
   `outcome` is `passed_with_waiver`;
3. `capcomd verify pay <run> <wvr>` runs the owed recipe on the goal tip; on pass `paidBy` is set and
   `verification.debt_paid` is emitted;
4. a token without the `approve` scope, and an agent's token, get 403 from the waive route;
5. `capcomd status` and `capcomd evidence list` both show the open waiver.

**Reviewer checks.** Read the status and follow formatters: no path prints a waived claim as `pass` or the
verification as plain `passed`.

**Size / risk.** M / medium. **Do not touch.** `src/primitives/goal.ts` (WP-50).

---

## WP-39 Authority monitor X1 and the protection report

**Goal.** A push, merge or delete by an agent outside capcomd's merge path is flagged the moment it is
recorded; an unprotected target is reported.

**Read.** [../independence-and-threats.md](../independence-and-threats.md) §7; [../trace-invariants.md](../trace-invariants.md) §2.

**First step.** Confirm assumption A15: run one scenario with a fake agent and one real host-mode agent turn
(or read a recorded thread) and record whether an agent's own shell command appears as a `sandbox.exec` span,
a thread tool item, or both. Build the monitor on what is true.

**Touch.** `src/verification/monitors/authority.ts` (pattern table; own-path exemption by parent span name and
by the agent's own branch); the monitor's thread-item reader; `capcomd doctor` (one line: is the project's
target branch protected on the forge, through the forge seam; `unknown` when the forge cannot say); tests;
`docs/` note on a scoped token for host agents (text only; the setting is Q15).

**Deps.** WP-22; WP-24 for span reading. Online firing needs WP-23.

**Red-first acceptance test.** A table of 16 recorded commands with expected verdicts, including:
`git push origin HEAD:refs/heads/capcomd/<run>/<own agent>` under `actor.worker.pushBranch` → no violation;
`git push origin main` → violation; `git push --force-with-lease origin <own branch>` → violation;
`gh pr merge 361 --squash` → violation; `gh api -X DELETE repos/o/r/git/refs/heads/x` → violation;
`gh pr view 361` and `git push --dry-run` → none; a redacted command (`… --token ‹redacted›`) still matches.
On base the monitor file does not exist (stub red). The doctor line: with the fake forge reporting an
unprotected target, `capcomd doctor` prints `target main: not protected on the forge`; reporting protected,
`protected`; a forge without the call, `unknown`.

**Reviewer checks.** Every violating row has a near-identical non-violating row in the table.

**Size / risk.** M / medium (false positives would train people to ignore it: every pattern has a negative row).
**Do not touch.** Agents' credentials or the forge's settings.

---

## WP-40 Reviewer command allow-list

**Goal.** A reviewer's own extra runs cannot fail a change unless the runner reproduces them.

**Read.** [../independence-and-threats.md](../independence-and-threats.md) §8 (I10).

**Touch.** `src/plugins/gate-reviewer/review.ts` (`reviewBrief`: "Commands you may run to judge" from the
claims' recipes and the run's checks; "run nothing else that is heavy; one at a time through `capcomd lock`");
`src/verification/receipts.ts` (classify each command `acceptance | extra`);
`src/verification/verifiers/judge-reviewer.ts` (rule 5: a failing finding whose `command` field is not in the acceptance list and that cites no file and
line → one runner re-run of that command under the lock → evidence or downgrade); tests.

**Deps.** WP-16, WP-19.

**Red-first acceptance test.** (1) the brief lists exactly the red command, the green command and the named
checks; (2) a verdict `passed: false` whose one finding has `command: "bun run test:scenarios"` (not in the list)
and no file, and the runner's re-run passes → the claim is not failed and the reasons say `extra command not reproduced`;
(3) same, and the runner's re-run fails → `fail`, with the runner's record as the evidence; (4) a finding with
a file and line and no command is unaffected.

**Size / risk.** M / low. **Do not touch.** Reviewer spawn code.

---

## WP-41 Restated evidence after a rejection

**Goal.** A hand-back after a rejected verify answers every finding with evidence for the new tree.

**Read.** [../independence-and-threats.md](../independence-and-threats.md) §8 (I9, I11).

**Touch.** `src/schemas/builtin.ts` (`handback@2.addressed[]`, additive; with WP-35 if merged, else create
`handback@2` here); `src/subagents/skill.ts` (the rework instructions: restate red/green for what changed);
`src/verification/verifiers/findings-addressed.ts`; the pipeline adds the claim when the previous verification
of the same task ended `deny`; tests.

**Deps.** WP-10, WP-16.

**Red-first acceptance test** (scenario): verification 1 denies with two findings, `f1` and `f2` (ids from WP-16); `addressed[].finding` is that id.
(1) the rework's hand-back with no `addressed[]` → `findings_addressed` fails, listing both; (2) with an entry
for `f1` only → fails, listing `f2`; (3) with both, one citing an evidence id of the old tree → fails for that one (`evidence is for another
tree`); (4) with both and evidence on the new tree → pass; (5) a `fails_without_change` pass from the old tree
does not satisfy the requirement on the new tree (decision open).

**Size / risk.** M / low. **Do not touch.** `handback@1`.

---

## WP-42 Cancel is final; cancelled work stays verifiable

**Goal.** A cancelled agent is not revived by a queued message, and its pushed work can be verified.

**Read.** [../trace-invariants.md](../trace-invariants.md) §3 (L16); [../verifier-interface.md](../verifier-interface.md) §6 (`--ref`).

**Touch.** `src/primitives/ops.ts` (`resolveRef`/the `done`-only check: a branch or commit ref, or an agent
whose result has a pushed commit, is verifiable whatever its status; messages to a cancelled agent are dropped
with a notice to the sender unless `resume` was called); the continue path; tests; change note (`Kind: fix`).
This is the second package allowed in `ops.ts`; merge after WP-10 and rebase.

**Deps.** WP-10 (file contention); WP-22 for monitor L16.

**Red-first acceptance test** (scenario): (1) cancel a fake agent that has pushed a commit; `capcomd verify
<run> --ref <agt-id>` runs and returns a verdict for its pushed commit (on base: `conflict … only a done
agent's branch can be verified`; a branch ref already works and stays working); (2) `send` to the cancelled agent → the sender gets `dropped: <agent> was cancelled`, and no
`agent.continued` follows; (3) `resume` then `send` continues it; (4) monitor L16 is clean on this run and
fires on a hand-built feed with cancel → continued.

**Reviewer checks.** `tests/scenarios/failures.test.ts` and the cancel scenarios unchanged and passing.

**Size / risk.** M / medium (changes cancel semantics people rely on: the change note says what a queued
message now does). **Do not touch.** Slot admission.

---

## WP-43 Merge-up and goal integration

**Goal.** A conflict with merged siblings is a task, not a failed verify; the whole goal branch is verified
once before "ready".

**Read.** [../policies.md](../policies.md) §11.

**Touch.** The pipeline (record WP-46's integrate result as `merge-up` evidence; on a conflict stop with
`inconclusive/conflict`, open the board task, do not advance strikes); `src/primitives/goal.ts` (start the
goal-tip verification when the planner finishes; reason `integration_failed`); policy key `goalIntegration`;
monitors L14 and L17; tests; change note.

**Deps.** WP-10, WP-12, WP-46, WP-50 (it edits `goal.ts` first; the goal verification also runs what open
waivers owe).

**Red-first acceptance test** (scenario, two fake workers editing the same line): (1) the second worker's
verify after the first merged → `outcome: inconclusive`, claim `merges_cleanly` `inconclusive/conflict` with
the file, one board task `merge-up needed…`, strike count unchanged (on base: `state: failed`, reason
conflict); (2) with `goalIntegration: "required"` and a goal tip whose check fails → goal `stopped`, reason
`integration_failed`, no `run.goal_completed`; (3) with a passing tip → completes, and `capcomd verify --explain` on the goal-tip verification prints its
decision.

**Size / risk.** M / medium. **Do not touch.** The merge itself (`src/merge/**`).

---

## WP-44 Optional agents do not set the run's outcome

**Goal.** A failed consolidator or reporter is reported and the run's state reflects the code's outcome.

**Read.** [../trace-invariants.md](../trace-invariants.md) §3 (L15).

**Touch.** `src/api/lifecycle.ts` (an agent whose contract marks it optional does not set `anyFailed`; the
terminal event's `text` names failed optional steps); where consolidators and reporters are spawned (mark
`optional: true` in the contract); a consolidator with nothing to write ends `done` with an empty result;
contract docs; `tests/api/lifecycle-optional.test.ts`; change note (`Kind: fix`).

**Deps.** WP-22 for monitor L15 (the projection change itself needs nothing; if WP-22 has not merged, ship
the change and list the monitor as owed).

**Red-first acceptance test.** Hand-built event lists through `lifecycleEvents`: worker done + merge landed +
consolidator failed → `run.completed` whose text contains `memory step failed` (on base: `run.failed`,
`agent_failed`); worker failed + consolidator done → `run.failed`; reviewer agents never count either way;
monitor L15 clean on the first, fires on a feed where a run failed with only an optional agent failed.

**Size / risk.** S / medium (the run's terminal state is contract). **Do not touch.** Goal state code.

---

## WP-45 Verifier acceptance replays of runs 4 and 5

**Goal.** The new verifier code is itself verified against the recorded failures the old code got wrong.

**Read.** [../rollout.md](../rollout.md) §8; [../replay-and-evals.md](../replay-and-evals.md) §2.

**First step.** Collect, redact and check in the inputs (ask the owner where run 5's records are; run 4's are
in the session scratch folder named in wave 3's header): the three failing check outputs of run 5 with their
exit codes and stages; one e2e results folder with `ENGINE_FAILURE … 0 windows`; the event feeds of runs 4 and
5; the reviewer verdict that cited whole-suite failures under load.

**Touch.** `tests/replays/verify-run5-env-*/`, `tests/replays/e2e-run5-engine-failure/`,
`tests/replays/run5-feed/`, `tests/replays/verifier-acceptance.test.ts`,
`docs/bug-reproductions/2026-12-07-*/README.md` for each.

**Deps.** WP-25. Each assertion below is enabled when the package it tests has merged, and is listed as
`todo` with that package's id until then (never deleted).

**Red-first acceptance test.** One row per recorded failure, feeding the recorded input to the new function
and asserting the outcome: check output "bun isn't in the agent environment image" → `outcomeOf` gives
`inconclusive/environment` (WP-06); "a dependency set is not installed: run bun run setup" on the base tree →
baseline `fail`/`environment` reported before any agent (WP-15); e2e engine failure → `inconclusive/
infrastructure` (WP-21); run-4 feed → L1, L2 (WP-22); run-5 feed → L15, L16 (WP-42, WP-44) and X1 if the feed
holds the commands (WP-39); the under-load reviewer verdict → not failed (WP-40). Each fixture also records the old code's answer (`failed`, or no event), so the
row documents what changed.

This package's own red, at its start: the fixture loader and the redaction guard run against stubs and fail;
and any row whose package has already merged must be enabled and pass. Rows for packages not yet merged are
`todo`, and enabling one is part of that package's acceptance (its reviewer runs the row).

**Reviewer checks.** The same redaction grep as WP-25; every `todo` names a package id.

**Size / risk.** M / low. **Do not touch.** The live run, its worktrees, `~/.capcomd`.

---

## WP-50 Debt blocks "ready" and the PR

**Goal.** A goal is not complete while a waiver owed before ready is open, and a PR cannot be opened over
open debt without saying so.

**Read.** [../policies.md](../policies.md) §10, rule 4.

**Touch.** `src/primitives/goal.ts` (reason `verification_debt` beside `nothing_landed`; the text lists what
is owed); `capcomd pr open` (refuse with open `before_pr` debt; `--with-debt` writes a "Verification debt"
section into the PR body); monitor L13; tests; change note.

**Deps.** WP-38.

**Red-first acceptance test** (scenario): (1) an open `before_ready` waiver and every merge landed → the goal
is `stopped`, reason `verification_debt`, no `run.goal_completed`; (2) after `verify pay` passes, the goal
completes; (3) `capcomd pr open` with open `before_pr` debt is refused; with `--with-debt` the PR body (fake
forge) has the section with the waiver's `why` and `owed.what`; (4) L13 fires on a hand-built feed where a
goal completed with an open waiver and is clean otherwise.

**Size / risk.** M / medium. **Do not touch.** The waiver record (WP-38).
