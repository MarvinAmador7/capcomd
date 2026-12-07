# Wave 2: enforce, environments, judge

Read [../work-packages.md](../work-packages.md) §1-2 before your package. Starts when wave 1 has merged and the
pilot ([../rollout.md](../rollout.md) §3) has passed.

---

## WP-12 Enforce mode, hold, three strikes

**Goal.** With `mode: "enforce"`, a verification passes only on `allow`; `hold` parks for a person; a third
failed verification of one task stops the loop.

**Read.** [../policies.md](../policies.md) §4; [../independence-and-threats.md](../independence-and-threats.md) §4.

**Touch.** `src/primitives/ops.ts` (`runVerify`: state from the decision when enforcing; `hold` → park the
verification with a new approval kind `verification`, built like the merge hold's park but on the verify op;
strike counter in the task's kv); `src/api/contract.ts` and generated files (the approval kind); `src/verification/pipeline.ts`
(inconclusive retry count from the policy); `tests/scenarios/verify-enforce.test.ts`; `changes/verify-enforce.md`.

**Deps.** WP-09, WP-10.

**Red-first acceptance test** (scenario, fake agents, a policy file on the target):
1. policy requires `fails_without_change` for kind `fix`; a fix with no such claim → the kernel adds the claim,
   it is `not_run`, decision `hold`, verification not `passed`, an approval of kind `verification` is requested;
2. the person approves → `accepted_by_person` evidence is recorded for that tree, the verification becomes
   `passed`, and `merge --require <vfy>` then lands;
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

**Touch.** `src/verification/environment.ts` (`probe(place, checks)`, `envIdOf`, capability probes, `plan()`);
`src/verification/pipeline.ts` (call `plan()` before each verifier; replace the `"unprobed"` envId);
the run-start path in the daemon (find where `POST /v1/runs` resolves the sandbox; call the probe there);
`src/api/contract.ts` (`env.probed`); generated files; `tests/verification/environment.test.ts`;
`tests/scenarios/run-probe.test.ts`; `changes/run-probe.md`.

**Deps.** WP-02, WP-10. Reuses `firstProgram` / `missingCheckPrograms` from the merged branch. No machine is
started for a Docker or boxd probe (environments §4.1); only the host and fake-host probes run commands.

**Red-first acceptance test.**
1. `envIdOf` is stable for equal inputs and differs when a tool's version line differs;
2. with the fake-host sandbox and a check `nosuchtool test`: `POST /v1/runs` answers 422 with the program
   name, the check name and a fix line; no agent is spawned (on base: the run starts; red);
3. with a valid check: `env.probed` is emitted before the first `agent.spawned`, with `capabilities`
   containing `git` and `exec`;
4. a fake verifier with `needs: ["display"]` on a place without it is not run and its claim is
   `not_run/unsupported_environment` (pipeline test).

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

## WP-15 Baseline before the first agent

**Goal.** The base tree's check results are known per place and cached, before any agent starts; an
unrunnable or red base is put to the owner once.

**Read.** [../environments.md](../environments.md) §4.2.

**Touch.** `src/verification/baseline.ts` (`ensureBaseline(run)`: run each required check on the base tree
through the `command` verifier and the same `Workspace` path, cache by fingerprint, result lookup); the
run-start path (wait for it when the policy says `blocking`); a question raised by capcomd itself, with no
asking agent (an approval of kind `question` whose `requestedBy` is the run: check the approval shape allows
it; if not, add that case and list it in the hand-back); `tests/verification/baseline.test.ts`;
`tests/scenarios/baseline.test.ts`; `changes/run-baseline.md`.

**Deps.** WP-06, WP-13.

**Red-first acceptance test.**
1. two runs on the same base tree and place run the baseline command once (count executions of a check script
   that appends to a file);
2. a base whose check cannot start → no `agent.spawned`; one question to the owner with the answers fixed /
   waive / stop; answering "fixed" runs the baseline again;
3. a red base with `baselineRed: "ask"` → no `agent.spawned`; one question listing the failing output's
   excerpt;
4. with the default `baseline: "blocking"` and no cached result, no `agent.spawned` precedes the baseline's
   evidence record; with a cached result the first spawn is not delayed; with `"background"` agents are
   spawned first (order of events in each case);
5. the baseline's record has the same `environment.checkout`, and its check script prints the same `HOME` and
   `PATH`, as a later verification in the same run.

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
`src/verification/receipts.ts` (collect evidence reads by the reviewer from WP-05's read log, and its tool
calls from its thread, as a metric); `src/verification/family.ts` (profile → family table);
`src/verification/verifiers/judge-reviewer.ts` (maps the review to an evidence record with `judge: { agentId, profile, family }`, assigns finding ids,
applies rules 1 to 4);
tests under `tests/verification/judge.test.ts`, `tests/plugins/gate-reviewer*.test.ts` extended.

**Deps.** WP-05, WP-10.

**Red-first acceptance test.**
1. a `passed: true` verdict whose `because` for a claim cites no file and line of the diff and no evidence id
   of this verification → record `inconclusive/unexamined`; citing `src/a.ts:3` when that line is in the diff
   → `pass`;
2. `passed: true` omitting a required claim it was shown → `inconclusive/unexamined`;
3. `passed: false` with no file and no evidence id in any finding → `inconclusive/verifier_error` and one
   re-ask (count spawns);
4. only `minor` findings with `passed: false` → the claim is not failed;
5. the record's `judge.family` equals the author's → the folded strengths lack `independent`; with
   `sameFamilyOk` → present; findings without an `id` get `f1`, `f2`, … in order;
6. an old `review-verdict@1` answer still parses (existing tests unchanged);
7. the brief text contains each claim's id and its evidence ids and does not contain the author's hand-back.

**Reviewer checks.** Diff of `buildReviewPrompt` keeps every existing rule line; run
`tests/scenarios/gates.test.ts`.

**Size / risk.** L / medium. If receipts from the thread prove unreliable, ship receipts from evidence reads
only and say so (they are a metric; no rule depends on them). **Do not touch.** Reviewer spawn ordering in `index.ts`.

---

## WP-17 Hand-back cross-check and in-machine exhibits

**Goal.** A hand-back's "passed" items are compared with what capcomd ran; an agent can attach a file from
inside its machine.

**Read.** [../independence-and-threats.md](../independence-and-threats.md) §5 (T5);
[../evidence-store.md](../evidence-store.md) §7.

**Touch.** `src/verification/crosscheck.ts` (`crossCheck(handback.checked, evidence)` → lines `asserted only`);
`src/subagents/rpc.ts` + `src/subagents/token.ts` (the `add` action on WP-05's in-machine `evidence` op);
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

**Touch.** `src/verification/reliability.ts` (also stores each verifier's effective maturity per project);
`src/verification/decide.ts` (maturity forces advisory); the `command` and `regression` verifiers (a
quarantined test id, where WP-48's parser reports ids, does not fail the claim and is named in the summary); `capcomd verifier list|promote|quarantine|unquarantine`; tests.

**Deps.** WP-04, WP-09; WP-48 for quarantine by test id (ship verifier-level quarantine alone if it has not
merged).

**Red-first acceptance test.** (1) 50 synthetic verifications, 3 with disagreeing attempts → `flakeRate` 0.06;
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

---

## WP-48 `regression` verifier and test-id parsing

**Goal.** With a red base, only tests that passed on the base and fail on the change fail `no_regression`.

**Read.** [../verifier-interface.md](../verifier-interface.md) §4.4; [../environments.md](../environments.md) §4.2.

**Touch.** `src/verification/reach.ts` (`parseTestIds(output)` → passing and failing ids for bun test);
`src/verification/verifiers/regression.ts`; the baseline record gains the failing ids;
`src/verification/verifiers/red-green.ts` (use the ids for the red set, verifier-interface §4.3 step 3);
tests with recorded bun outputs as fixtures.

**Deps.** WP-06, WP-15 (and WP-11 for the red set; skip that part if it has not merged).

**Red-first acceptance test.** From three recorded bun test outputs: ids parsed exactly; a test failing on
base and on head does not fail `no_regression`; a test passing on base and failing on head does, by name;
output that does not parse → the verifier says `compared by exit code only` and behaves as `checks_pass`.

**Size / risk.** M / medium (parsing a runner's text output; assumption A1). **Do not touch.** The fold.
