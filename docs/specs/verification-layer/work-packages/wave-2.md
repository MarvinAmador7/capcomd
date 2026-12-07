# Wave 2: enforce, environments, judge

Read [../work-packages.md](../work-packages.md) §1-2 before your package. Starts when wave 1 has merged and the
pilot ([../rollout.md](../rollout.md) §3) has passed.

---

## WP-12 Enforce mode, hold, three strikes

**Goal.** With `mode: "enforce"`, a verification passes only on `allow`; `hold` parks for a person; a third
failed verification of one task stops the loop.

**Read.** [../policies.md](../policies.md) §4; [../independence-and-threats.md](../independence-and-threats.md) §4.

**Touch.** `src/primitives/ops.ts` (`runVerify`: state from the decision when enforcing; `hold` → the existing
park path used for merge approvals; strike counter in the task's kv); `src/verification/pipeline.ts`
(inconclusive retry count from the policy); `tests/scenarios/verify-enforce.test.ts`; `changes/verify-enforce.md`.

**Deps.** WP-09, WP-10.

**Red-first acceptance test** (scenario, fake agents, a policy file on the target):
1. policy requires `fails_without_change` for kind `fix`; a fix with no such claim → the kernel adds the claim,
   it is `not_run`, decision `hold`, verification not `passed`, an approval of kind `merge` is requested;
2. the person approves → `accepted_by_person` evidence is recorded for that tree and the merge lands;
3. a new commit on the branch voids the approval (the next verification holds again);
4. the same policy in `shadow` → `state: passed` as today (control);
5. three failed verifications of one task → the fourth `verify` call is refused with code `three_strikes` and
   an approval is requested with the last decision's reasons.

**Reviewer checks.** `tests/scenarios/approvals.test.ts` and `merge-hold.test.ts` unchanged and passing.

**Size / risk.** M / high (changes what "passed" means when enforcing). **Do not touch.** The default policy.

---

## WP-13 Probe in the daemon, environment record

**Goal.** Every run start, from any front door and for any place, builds an `EnvironmentRecord`, emits
`env.probed`, and refuses when a check's program is missing.

**Read.** [../environments.md](../environments.md) §3, §4.1; [../rollout.md](../rollout.md) §1.

**Touch.** `src/verification/environment.ts` (`probe(place, checks)`, `envIdOf`, capability probes);
the run-start path in the daemon (find where `POST /v1/runs` resolves the sandbox; call the probe there);
`src/api/contract.ts` (`env.probed`); generated files; `tests/verification/environment.test.ts`;
`tests/scenarios/run-probe.test.ts`; `changes/run-probe.md`.

**Deps.** WP-01. Reuses `firstProgram` / `missingCheckPrograms` from the merged branch.

**Red-first acceptance test.**
1. `envIdOf` is stable for equal inputs and differs when a tool's version line differs;
2. with the fake-host sandbox and a check `nosuchtool test`: `POST /v1/runs` answers 422 with the program
   name, the check name and a fix line; no agent is spawned (on base: the run starts; red);
3. with a valid check: `env.probed` is emitted before the first `agent.spawned`, with `capabilities`
   containing `git` and `exec`;
4. a verifier with `needs: ["display"]` on a place without it is planned as `not_run/unsupported_environment` (unit test
   on a small `plan()` helper exported for WP-10's pipeline to call).

**Reviewer checks.** The CLI's existing refusal on This Mac still works (its test passes); the probe adds less
than 2 s to a run start in the scenario's timing.

**Size / risk.** M / medium. **Do not touch.** `src/core/preflight.ts` (credentials stay there).

---

## WP-14 VM checks in a clone

**Goal.** Docker and boxd checks run in a git checkout with `.git`, as agents' machines have.

**Read.** [../environments.md](../environments.md) §2.

**First step (30 minutes, before any code).** Confirm how an agent's machine receives the repository (the
mirror and bundle path named in ADR-028) and whether the checks machine can use the same path with only the
package registries as egress. If it cannot without widening egress or credentials, **stop** and hand back the
finding; the spec then keeps `archive` for VMs and this package is closed as "not feasible as written".

**Touch.** `src/merge/verify.ts` (`runInVm`: bundle upload + `git clone` in place of `tar -x` for providers
without `hostUser()`); `tests/merge/checks-clone.test.ts` (Docker, guarded by the existing needs-docker helper).

**Deps.** WP-06.

**Red-first acceptance test.** A repository whose check is `git rev-parse HEAD`: in the Docker checks machine
it exits non-zero on base (no `.git`), exits 0 after; the evidence record says `checkout: "clone"`; no
credential variable is present in the machine's environment (assert on `env`).

**Reviewer checks.** Egress list of the checks machine is unchanged (`BASE_EGRESS` only).

**Size / risk.** M / high (security boundary of the checks machine). **Do not touch.** The host path.

---

## WP-15 Baseline and `regression` verifier

**Goal.** The base tree's check results are known per place and cached; a red or unrunnable base is reported
once; `no_regression` compares with it.

**Read.** [../environments.md](../environments.md) §4.2; [../verifier-interface.md](../verifier-interface.md) §4.4.

**Touch.** `src/verification/baseline.ts` (`ensureBaseline(run)`: background start, cache by fingerprint,
result lookup); `src/verification/verifiers/regression.ts`; `src/verification/reach.ts` (failing test ids for
bun test); the pipeline's wait for the baseline; `tests/verification/baseline.test.ts`;
`tests/scenarios/baseline.test.ts`; `changes/run-baseline.md`.

**Deps.** WP-06, WP-13.

**Red-first acceptance test.**
1. two runs on the same base tree and place run the baseline command once (count executions of a check script
   that appends to a file);
2. a base whose check cannot start → the first verification's `checks_pass` is `inconclusive/environment` with
   the baseline's text, and the check is not run again;
3. a red base with policy `baselineRed: "ask"` → one question to the owner listing the failing test ids;
4. `regression`: a test failing on base and on head does not fail `no_regression`; a test passing on base and
   failing on head does;
5. with the default `baseline: "blocking"` and no cached result, no `agent.spawned` precedes the baseline's
   evidence record; with a cached result the first spawn is not delayed; with `"background"` agents are spawned
   first (order of events in each case);
6. the baseline runs through the same `Workspace` as a verification: its record's `environment.checkout`,
   and the `HOME` and `PATH` its check script prints, equal those of a later verification in the same run.

**Reviewer checks.** With a warm cache, run-start time in the scenario is not longer than on base by more
than 2 s.

**Size / risk.** M / medium. **Do not touch.** `src/merge/verify.ts` reuse cache (the baseline has its own).

---

## WP-16 Judge: claims in the brief, verdict v2, receipts, family

**Goal.** The reviewer is told the claims and evidence ids, answers per claim, and a pass with nothing examined
is not a pass.

**Read.** [../independence-and-threats.md](../independence-and-threats.md) §1, §3-4.

**Touch.** `src/plugins/gate-reviewer/review.ts` (`reviewBrief` gains a claims section; `parseReview` accepts
`claims[]`); `src/agents/runner.ts` (`buildReviewPrompt`: the v2 line and "open the evidence with
`capcomd evidence show`"); `src/schemas/builtin.ts` (`review-verdict@2`, additive);
`src/verification/receipts.ts` (collect evidence reads by the reviewer's token from the routes of WP-05, and
its tool calls from its thread); `src/verification/family.ts` (profile → family table);
`src/verification/verifiers/judge-reviewer.ts` (maps the review to an evidence record, applies the four rules);
tests under `tests/verification/judge.test.ts`, `tests/plugins/gate-reviewer*.test.ts` extended.

**Deps.** WP-05, WP-10.

**Red-first acceptance test.**
1. a `passed: true` verdict with empty `examined` → record `inconclusive/unexamined`;
2. `passed: true` omitting a required claim it was shown → `inconclusive/unexamined`;
3. `passed: false` with no file and no evidence id in any finding → `inconclusive/verifier_error` and one
   re-ask (count spawns);
4. only `minor` findings with `passed: false` → the claim is not failed;
5. reviewer profile of the author's family → strengths lack `independent`; with `sameFamilyOk` → present;
6. an old `review-verdict@1` answer still parses (existing tests unchanged);
7. the brief text contains each claim's id and its evidence ids and does not contain the author's hand-back.

**Reviewer checks.** Diff of `buildReviewPrompt` keeps every existing rule line; run
`tests/scenarios/gates.test.ts`.

**Size / risk.** L / medium. If receipts from the thread prove unreliable, ship receipts from evidence reads
only and say so. **Do not touch.** Reviewer spawn ordering in `index.ts`.

---

## WP-17 Hand-back cross-check and in-machine exhibits

**Goal.** A hand-back's "passed" items are compared with what capcomd ran; an agent can attach a file from
inside its machine.

**Read.** [../independence-and-threats.md](../independence-and-threats.md) §5 (T5);
[../evidence-store.md](../evidence-store.md) §7.

**Touch.** `src/verification/crosscheck.ts` (`crossCheck(handback.checked, evidence)` → lines `asserted only`);
`src/subagents/rpc.ts` + `src/subagents/token.ts` (an `evidence` op for the in-machine CLI, add only);
`src/subagents/skill.ts` (two lines telling agents to attach outputs); `src/verification/pipeline.ts`
(append cross-check lines to the decision reasons); tests.

**Deps.** WP-05, WP-10.

**Red-first acceptance test.** (1) a hand-back with `{check: "bun run test:fast", result: "passed"}` and no
runner record for a command containing it → the decision reasons include `asserted only: bun run test:fast`;
(2) with a matching runner pass → no such line; (3) an agent's `capcomd evidence add out.log --summary x` in a
fake machine stores an `agent`-origin record listed by `evidence list`; (4) that record alone does not satisfy
a required `checks_pass` (fold result `not_run`).

**Reviewer checks.** The in-machine op cannot set `origin` or `verifier`.

**Size / risk.** M / low. **Do not touch.** `handback@1` required fields.

---

## WP-18 `verify --explain` and `--replay`

**Goal.** A person can see why a verification decided what it did, and re-run one record's recipe by hand.

**Read.** [../verifier-interface.md](../verifier-interface.md) §6; [../evidence-store.md](../evidence-store.md) §8.

**Touch.** `src/cli/groups/primitives.ts`; `src/verification/explain.ts`; `src/verification/replay-recipe.ts`;
tests.

**Deps.** WP-06, WP-10.

**Red-first acceptance test.** `--explain` on a finished verification prints the matched rules, one line per
requirement with outcome, cause, strengths and evidence id, and the decision, in under 60 lines, and starts no
process (assert no `sandbox.exec` span); `--replay <evd>` runs the stored recipe in the same place and prints
the full output with the same exit code; `--replay` of a `judge` record is refused with a one-line reason.

**Size / risk.** S / low. **Do not touch.** Pipeline code.

---

## WP-19 Named locks

**Goal.** `capcomd lock <name> -- <cmd>` serializes heavy commands across agents on one machine; verifiers use
the same service.

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §6.

**Touch.** `src/verification/locks.ts` (daemon service: acquire, release, list, queue, timeout, release on
agent end); a route + `capcomd lock` + `capcomd lock list`; the in-machine CLI op; `src/verification/pipeline.ts`
(use it for `lockClass`); tests; `changes/lock.md`.

**Deps.** None for the command; the pipeline hook needs WP-10 (if WP-10 is not merged, ship the command and
leave the hook as a follow-up line in the hand-back).

**Red-first acceptance test.** Two `capcomd lock heavy -- sh -c 'echo start; sleep 1; echo end'` started
together print `start end start end`, never interleaved; `lock list` during the first shows one holder and one
waiter; a holder killed with SIGKILL frees the lock within 5 s; `--wait 1s` on a held lock exits 3 with
`lock heavy held by <agent> for <n>s`; the lock state file is under the test's `CAPCOMD_HOME`, not `/tmp`.

**Size / risk.** M / medium (a stuck lock stalls every agent: the timeout and the release-on-exit are the
package). **Do not touch.** `e2e/desktop/harness/lock.ts` (WP-21 adopts the service there).

---

## WP-20 Reliability record, maturity, quarantine

**Read.** [../policies.md](../policies.md) §6.

**Goal.** Flake history per verifier is derived from evidence; an immature verifier cannot block; a quarantine
has an owner and an expiry.

**Touch.** `src/verification/reliability.ts`; `src/verification/decide.ts` (maturity forces advisory;
quarantined test ids removed from failures); `capcomd verifier list|promote|quarantine|unquarantine`; tests.

**Deps.** WP-04, WP-09.

**Red-first acceptance test.** (1) 50 synthetic records with 3 disagreeing attempts → `flakeRate` 0.06;
(2) a verifier at `soak` whose required claim fails → decision is not `deny` and the reasons say
`advisory (soak)`; (3) `quarantine` without `--owner` or `--expires` is refused; (4) an expired quarantine is
ignored and named in the reasons; (5) `promote` is refused under 30 runs with the counts printed.

**Size / risk.** M / low. **Do not touch.** The fold (`fold.ts`).

---

## WP-21 `desktop-e2e` verifier

**Goal.** The e2e harness's result becomes evidence for `behavior_observed`, with fidelity, reach and
screenshots, under the shared lock and the load rule.

**Read.** [../environments.md](../environments.md) §5-6; `e2e/README.md`.

**Touch.** `src/verification/verifiers/desktop-e2e.ts` (runs `bun run e2e:desktop run <tags|--changed>`, reads
the harness's result files); `e2e/desktop/harness/lock.ts` (take `desktop-e2e` through `capcomd lock` when a
daemon is reachable, else its own lock as today); a `--json` result summary from the harness CLI if none
exists; tests with a recorded harness result folder as fixture.

**Deps.** WP-02, WP-04, WP-13, WP-19.

**Red-first acceptance test** (no real app; a fixture results folder and a stub command): a results folder
with 5 green, 1 known-red → `pass`, units 6, fidelity `logical`, summary names the known-red; one RED →
`fail` with the failure screenshot as an artifact and the accessibility dump's first 40 lines as excerpt; zero
tests selected → `inconclusive/vacuous`; a results folder where 8 tests report `ENGINE_FAILURE` (0 windows) and
4 pass → `inconclusive/infrastructure`, both lists in the excerpt, one retry recorded as `attempt: 2`; a
harness exit 3 (load gate) → `inconclusive/environment`; place without `display` → not planned (`not_run/unsupported_environment`); load
above the limit → waits, then `inconclusive/environment` with the load in the text.

**Reviewer checks.** On a Mac with the harness set up: `bun run e2e:desktop run @composer` through the
verifier once, by a person or an agent with Accessibility; say if not run.

**Size / risk.** M / medium. **Do not touch.** e2e test files; `apps/menubar/**`.
