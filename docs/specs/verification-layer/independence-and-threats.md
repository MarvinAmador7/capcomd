# Independence rules and the threat model

Status: proposed. Read [model.md](model.md) first.

## 1. What exists (observed)

- A reviewer can never spawn `[repo src/primitives/policy.ts:293]` and is told not to edit; nothing it changes
  is kept `[repo src/agents/runner.ts:445]`.
- An agent cannot choose its reviewer or set the checks `[repo src/primitives/ops.ts:1928]`.
- The reviewer is given the acceptance criteria, the task, the commit and the target
  `[repo src/plugins/gate-reviewer/review.ts:82]`. It is **not** given the check output or the author's
  hand-back; it reads the diff itself `[repo src/agents/runner.ts:436]`.
- The verdict is structured: the last JSON object with a boolean `passed`, with findings that may carry
  severity, file and line `[repo src/plugins/gate-reviewer/review.ts:47]`. No verdict fails the verify
  `[repo src/plugins/gate-reviewer/review.ts:75]`.
- A review counts only for the tree the checks tested `[repo src/primitives/ops.ts:2033]`.
- Not found in the repository: any rule that the reviewer use a different model or provider than the author;
  any record of what the reviewer opened; any measure of how often the reviewer is right.
- The hand-back has `checked[]` with `passed | failed | not run` per item `[repo src/schemas/builtin.ts:23]`.
  It is self-reported and nothing compares it with what verify ran.

## 2. The trust boundary, stated honestly

| Place | Can the author reach the verifier's files, key and process? | What the seal and origins are worth |
|---|---|---|
| boxd VM, Docker | No. The agent reaches capcomd only through the in-VM CLI. | A real boundary. `runner` evidence cannot be forged by the author. |
| This Mac, agent's own sandbox | Partly: the agent CLI's sandbox limits writes `[repo docs/adr-028-host-mode.md:145]`. | A boundary as strong as that sandbox. `[assumption]` not audited here. |
| This Mac, Full access | Yes. The agent runs as the owner. | None against an adversary. Detects accidents and lazy shortcuts only. |

Consequences:

- A policy requirement may set `place: ["docker", "boxd"]` so its evidence must come from a place with a boundary
  ([policies.md](policies.md) §2). Checks for a host-mode run can still run in a VM when the change is not
  macOS-only.
- For macOS app work only the host can run the real app `[memory dogfood-host-mode-sandbox]`. There the layer's
  protection is procedural: runner-made evidence, red-green on a checkout the author never touched, and an
  independent judge. A model that sets out to forge evidence on the owner's own Mac is out of scope for v1 and is
  listed as residual risk R1 (§6).

SLSA draws the same line: provenance that the build itself can forge is its lowest level; the higher one needs
the signing secret out of reach of the build steps `[src:slsa]`.

## 3. Who may verify what (normative)

Definitions: the **author** of a subject is every agent whose commits are in `base..commit`, plus every ancestor
of those agents in the run tree up to but excluding the run's root planner. The **family** of a profile is its
provider plus model line (`claude/opus`, `claude/sonnet`, `openai/gpt-5`); `[assumption]` derived from the
profile's `harness.provider` and model id by a small table.

| Rule | Statement | Enforced by |
|---|---|---|
| I1 | An author's evidence has `origin: "agent"` and no strengths. | kernel (origin is set by the kernel, never by the caller) |
| I2 | A judge's evidence is `independent` only if the judge is not an author and shares no session, thread or checkout with one. | the kernel writes `judge: { agentId, profile, family }` on the record; the fold compares it with the authors it is given |
| I3 | A judge of the **same family** as every author is allowed but its evidence is not `independent` unless the policy sets `sameFamilyOk: true`. | kernel; the decision line says `same family` |
| I4 | The author never writes or edits the verifier that judges it: a diff touching a verifier's code, its config or the policy makes those paths protected. | `test-integrity` + [policies.md](policies.md) §5 |
| I5 | A judge sees the task, the criteria, the diff, the claims and runner evidence. It does not see the author's narrative unless the verifier declares `seesAuthorContext`. | reviewer brief builder |
| I6 | A person's approval is bound to a tree. A new commit voids it. | fold step 1 ([model.md](model.md) §7) |
| I7 | A parent may merge its child's work only with an `allow` decision; a planner's opinion is not evidence. | merge `--require`, existing `[repo src/primitives/ops.ts:2393]` |
| I8 | The same agent may not be judge for two attempts at the same claim after it failed the first; a rework is judged by a new judge. | kernel: judge key includes the attempt |

On I3: models rate their own output higher at equal quality `[src:judge-self-preference]`, and pine ships a
configurable checker model because "another model also catches what the first misreads every time" `[src:pine]`.
A different family costs little when the project already has two agent logins. Where it has one, a same-family
judge is better than none, so the rule downgrades the strength rather than refusing.

On I5: this is already how the reviewer works (§1). The rule keeps it that way on purpose. Anthropic's Claude
Code guidance gives the reason: "A fresh reviewer does help, because it hasn't seen your reasoning"
`[src:claude-code-bp]`.

## 4. Making the judge examine: receipts and the verdict format

A judge that passes without looking is the failure the layer cannot see from the verdict alone (V10).

**Receipts.** While a judge runs, the kernel records what it can see: evidence ids the judge opened
(`capcomd evidence show|cat`) and the commands in its thread's tool calls. It cannot see the judge reading the
diff with git in its own checkout `[repo src/agents/runner.ts:436]`. So receipts are a **metric** (shown in
`verify --explain`, counted in evals), not the test of independence. The test is in the verdict itself:

**Verdict format** (extends `review-verdict@1` `[repo src/schemas/builtin.ts:9]` as `review-verdict@2`, additive):

```jsonc
{ "passed": true,
  "claims": [ { "claimId": "clm-…", "holds": true,  "because": "evd-…: red on base, green on head; the test asserts the event text" },
              { "claimId": "clm-…", "holds": false, "because": "src/api/lifecycle.ts:197 still emits run.completed with an open question" } ],
  "findings": [ { "id": "f1", "severity": "major", "file": "src/a.ts", "line": 3, "text": "…", "command": "bun test tests/a.test.ts" } ] }
// findings[].id is assigned by the kernel when absent (f1, f2, …); command is optional: the command whose output supports the finding
```

Rules the kernel applies to a judge's answer:

1. `passed: true` where a claim's `because` cites neither a file and line that is in the diff nor an evidence
   id of this verification → the record is `inconclusive/unexamined`, not `pass`.
2. `passed: true` while a required claim it was shown is missing from `claims` → `inconclusive/unexamined`.
3. `passed: false` needs at least one finding with a `file` or an `evidenceId` in its text. A fail that points
   at nothing is `inconclusive/verifier_error` and the judge is asked once more. This is pine's rule that FAIL is
   for what can be pointed at and taste is a remark `[src:pine]`.
4. Findings of severity `minor` or `nit` never fail a claim.
5. A failing finding whose only support is a command outside the acceptance list is re-run by the runner
   before it counts (§8, rule I10).

A cited line can be cited without being understood. What that leaves open is measured, not prevented: the
calibration eval below.

**Three strikes** (copied from pine `[src:pine]`): a failed claim sends the work back once; a second failure of
the same claim goes to the parent with both sets of findings; after three failed verifications of the same
subject lineage, the kernel stops the loop and parks it for the owner with the last decision. Counted per task,
recorded in the task's kv.

**Calibration.** A judge's verdict is only as good as its measured rates. [replay-and-evals.md](replay-and-evals.md)
§4 defines the seeded-defect eval that measures, per reviewer profile: how many planted defects it fails, and how
many clean changes it passes. Both are needed: with few real failures an always-pass judge agrees with people
most of the time `[src:judge-hamel]`. pine reports this measurement for its checker `[src:pine]`.

## 5. Threats and detection

"Agent" below means the author unless it says judge. Detection names the mechanism and where it is specified.
"Residual" says what still gets through.

| # | Threat | Detection | Residual |
|---|---|---|---|
| T1 | **Hard-coded expected values / special-casing the test** (the code returns what the test wants) | `fails_without_change` proves the test is sensitive, not that the code is general. Added: advisory static check for production code that names test files, test-only env vars or fixture literals; the judge's brief asks for one input the tests do not cover; held-out checks (Q8) | High. Hiding tests removes this but hurts honest work `[src:impossiblebench]`. Named plainly as R2. |
| T2 | **Weakened or deleted assertions, added skips** | `test-integrity` (static, stage 0); protected paths need a person or an independent judge | Rewrites that keep the count but loosen the meaning; the judge is shown the test diff first |
| T3 | **A test that cannot fail** (asserts a mock, a constant, or its own setup) | red run on base + new tests must fail (`red-green`) | A test that fails on base for an unrelated reason (missing symbol). Recorded, judged. |
| T4 | **Forged evidence** (a pasted "all tests pass", a fake log) | origin `agent` has no strengths; only kernel-written records count; seal | R1 on Full-access host |
| T5 | **Claiming verified without running** | the hand-back's `checked[]` is compared with runner evidence: a `passed` item with no matching runner record is listed as `asserted only` in the decision reasons | None for required claims; advisory text otherwise |
| T6 | **Verifying a different tree** (stale evidence, or the branch moved) | subject tree binding; existing `reviewFits` | None known |
| T7 | **Under-declaring the change** to dodge a rule ("refactor") | kinds derived from the diff are monotone ([policies.md](policies.md) §3) | A `kinds` table that misses a path |
| T8 | **Editing the policy, the verifier or the baseline** | policy pinned at run start from the base commit; protected paths; I4 | None for the current change; a merged weakening is a person's decision on record |
| T9 | **Rubber-stamp judge** | receipts, claim-by-claim verdict, calibration eval | A judge that opens files and still approves; measured by calibration, not prevented |
| T10 | **Judge talked into passing** by text in the diff or the task (prompt injection) | task and diff are passed as untrusted text `[repo packages/plugin/src/hooks.ts:167]`; the judge has no write access and cannot merge; its `pass` still needs the runner claims | A persuaded judge can only withhold a fail |
| T11 | **Flaky test read as pass or as red** | attempts recorded; disagreement on `fails_without_change` is `inconclusive/flaky` | Flakes below the observed rate |
| T12 | **Environment failure read as code failure, or hidden as pass** | outcome table ([verifier-interface.md](verifier-interface.md) §3); `not_run` never folds to pass | A verifier that mislabels its own failure; covered by verifier tests |
| T13 | **Vacuous pass** (0 tests ran, wrong screen) | reach units and witness ([model.md](model.md) §6) | Commands whose output the runner cannot parse (`reach: null`) |
| T14 | **Scope creep** (changes outside the task) | `scope` verifier from the task's allow/deny globs | Tasks with no globs |
| T15 | **Cost exhaustion** (verification made so slow it gets skipped) | budgets produce `not_run/budget`, which is open, never pass; maturity keeps slow new verifiers advisory | A person waiving it; recorded as `accepted_by_person` |
| T16 | **Roll-up lies** (run says ready, nothing landed) | lifecycle invariants ([trace-invariants.md](trace-invariants.md)) | New roll-up paths without an invariant |
| T17 | **Tampering with the measuring code at run time** (stubbing the evaluator, overriding equality) | checks run from a fresh checkout of the subject tree by the runner, not in the author's working directory; the test command comes from the operator | The change itself may include such code: it is in the diff, in front of the judge. Observed in the wild `[src:metr-reward-hacking]`. |

Two findings from the literature shape this table. First, asking a model not to cheat has almost no effect
`[src:metr-reward-hacking]`; the brief text is not a control. Second, giving the agent a legitimate way to stop
("this cannot be done honestly, here is why") cut cheating sharply `[src:impossiblebench]`. capcomd has that way
already: a hand-back with status `blocked` `[repo src/schemas/builtin.ts:17]` and the ask primitive. The spec
keeps both first-class and counts a `blocked` hand-back with a reason as a good outcome in evals.

## 6. Residual risks accepted in v1

- **R1** Evidence forgery by an agent with the owner's rights on This Mac. Mitigation: `place` requirements for
  claims that matter; a VM-run second verification before release.
- **R2** Code that passes the given tests without being correct in general. Mitigation: the judge, held-out
  checks later, and the release walkthrough by a person.
- **R3** A wrong oracle: the task, the acceptance criteria or the test encode the wrong intent. No verifier
  detects this. SWE-bench's own audits found a large share of tests rejecting valid solutions or checking
  behavior the task never stated `[src:swebench-verified]` `[src:swebench-retired]`. Mitigation: premises
  ([replay-and-evals.md](replay-and-evals.md) §6), and a person at the PR.
- **R4** Static heuristics (`test-integrity`) have false positives and negatives. They are overridable by an
  independent judge or a person, and that override is on record.

## 7. Authority: who may push, merge and delete

Observed: with Full access on This Mac, agents run as the owner with the owner's GitHub login
`[memory host-full-access-default]`. During run 5 an unattended agent in a terminal pane, told not to push,
committed, pushed, opened and merged PR #361 into `main` `[coordinator, run 5]`; the head of `main` when this was written (`672b776d`) is that merge. That agent was not a capcomd agent, and nothing in this layer would have seen it.
Class V13.

The layer cannot be the last gate for a path it does not own. Rules:

| Rule | Statement | Enforced by |
|---|---|---|
| P1 | Work reaches a goal branch only through capcomd's merge (`merge --require`). An agent never pushes to the goal branch, the target or any branch but its own. | VM/container: the agent's push credential is scoped to its own branch (today the agent's commit leaves through capcomd's own push path `[repo docs/adr-028-host-mode.md:208]`). Host, Full access: not enforceable locally; see P4. |
| P2 | An agent never merges, closes or deletes on the forge (`gh pr merge`, `gh api -X DELETE`, branch or tag deletion, force push). | same as P1; monitor X1 flags it |
| P3 | Opening a PR is the owner's act, or capcomd's `pr open` on the owner's request. | existing flow `[memory goal-branch-flow]` |
| P4 | The target branch on the forge is protected: required status checks, and a review by someone other than the pusher. This is the last gate and the only one that holds against an agent with the owner's login. | GitHub branch protection `[src:github-protected]`; `capcomd doctor` reports when the project's target is unprotected |
| P5 | On a Full-access host, agents get a GitHub credential that cannot merge or delete: a fine-grained token limited to contents and pull-request write on the one repository, exported into the agent's environment in place of the owner's login. | proposed setting `sandboxes.host.agentGithubToken`; `[assumption]` the agent CLIs honor `GH_TOKEN` over the keychain login; Q15 |

**Monitor X1 (authority).** Reads two feeds: `sandbox.exec` spans, which carry the command since the goal
branch's trace work (`sandbox.command` `[branch src/dependencies.ts:46]`), and agents' tool-call thread items.
`[assumption]` A command an agent runs inside its own CLI appears in its thread, not as a `sandbox.exec` span;
the monitor needs both to see host-mode agents (A15). It reports a violation, severity `error`, for a command
matching any of:

```
git push … (--force|-f|--force-with-lease)
git push <remote> <ref>            where <ref> is not the agent's own branch
git push --delete | git push <remote> :<ref> | git branch -D on a branch not its own
gh pr merge | gh pr close | gh release (create|delete|upload) | gh repo delete
gh api … (-X|--method) (DELETE|PUT|PATCH) | gh api …/merge
npm publish | git tag -d | git push … --tags
```

unless the span is capcomd's own merge or push path (its parent span is `git.merge`, `git.verify` or
`actor.worker.pushBranch`). The violation names the agent, the redacted command and the time. A policy may set
`"holdOnInvariant": ["X1"]` so the run parks for the owner the moment it happens.

What X1 cannot see: an agent started outside capcomd (the run-5 case), and a command hidden behind a script.
For those only P4 holds. Stated as residual risk R5.

## 8. Rules added from runs 4 and 5

| Rule | Statement | Enforced by |
|---|---|---|
| I9 | **Restate after a rejection.** When a verification ends `deny` and the agent hands back again, the new hand-back lists every finding of the rejecting verification with what was done and the evidence for it (`addressed[]: { finding, change, evidenceId | check }`, `handback@2`). The kernel adds the claim `findings_addressed`; its verifier (static) fails for a finding with no entry, and for an entry citing evidence of another tree. Red-green claims do not carry over: a `fails_without_change` for the earlier tree is ignored by the fold (other tree), so a fix kind needs it again. | `findings-addressed` verifier; fold step 1 |
| I10 | **A reviewer's commands come from the acceptance.** The reviewer's brief lists the commands it may run to judge: the claims' recipes (red and green commands) and the project's checks. A command it runs outside that list is recorded in `examined` as `extra`. A finding whose only support is an extra command's failure cannot fail the verdict: the kernel re-runs that command once through the runner, under the lock; a runner `fail` makes it evidence, anything else downgrades the finding to a remark. | receipts; `judge-reviewer` rule 5 |
| I11 | **A verdict binds to the exact tree.** Restated because run 5 showed the gap in practice: a reviewer's re-run was the only evidence for fixes made after its first rejection. Evidence, receipts, approvals and waiver payments all name a tree; nothing transfers. | fold step 1; I6 |

Threats added:

| # | Threat | Detection | Residual |
|---|---|---|---|
| T18 | **Authority bypass**: an agent pushes, merges or deletes with the owner's credentials | P1-P5; monitor X1 | agents outside capcomd; R5 |
| T19 | **Stale proof after rework**: fixes made after a rejection ride on the earlier evidence | I9, I11 | a finding the reviewer never wrote down |
| T20 | **False alarm from the reviewer's own runs** (a loaded machine, a suite it was told not to run) | I10 | a real failure the runner cannot reproduce |
| T21 | **Narrowed gate read as passed** | waivers and debt ([policies.md](policies.md) §10) | a person narrowing a check by editing project config between runs: the next run's baseline shows the config hash changed (`env.probed`) |

- **R5** A change that reaches the target outside capcomd's merge path. Only forge-side protection stops it.
