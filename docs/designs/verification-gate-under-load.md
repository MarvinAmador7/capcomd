# Verification on a busy machine

Design for capcomd · 14 December 2026 · Proposed

**A slow test still gets to answer.** capcomd records what the tests prove
on the exact code proposed for merge. If a test could not finish, capcomd
automatically runs just the unfinished work again. The user supplies enough
compute on their computer or through boxd. The gate makes no decisions about
how to divide it.

For the failed verification in this report, the proposed decision from the
surviving evidence is **hold**. Eleven tests hit elapsed limits. The other
failures are unclassified and the tested tree is missing. Recover the exact
subject and full report if available. Otherwise integrate again and run the
complete plan on the newly identified tree. The review logs cannot clear it.

## Requirements

1. Judge the code and tests on the exact combined Git tree. With the same
   pinned inputs and policy, varying execution speed must leave the answer
   unchanged. Replaying the evidence must give the same decision. If a race
   changes an actual answer, preserve the contradiction.
2. Start checks when their inputs are ready. Never inspect machine activity,
   ration compute or make agents wait for it. Preserve the project's own
   execution settings. A suspected hang concerns only the affected check.
   A timeout means **could not finish**, never failure or flakiness.
3. A real counterexample survives a timeout elsewhere, a green rerun, a restart
   and a new verify key. Every required test is accounted for. No missing proof
   can turn green. A confirmed flaky test triggers an autonomous repair.
   It stays in the gate and counts on every run, including the repair itself.
4. Show what ran, where, against which target, what failed or still needs proof,
   which task runs next and what a merge would mean. Keep review mandatory
   wherever it is required today.

## How to read the numbers

Dates, IDs, paths, versions, exit codes, section references and list numbers
identify things. The incident measurements and limits in the next sections
describe the supplied evidence and existing code only. They are **observed
facts**, never defaults for another project. In the proposal, quantities
come from **project data**, **owner policy** with an explained default, or
**calibration** required before enforcement. Counts such as no missing cases
and a unique task per issue express correctness rules, not estimates.

## What happened

I read the six review logs and the two events in `flaky-gate-evidence/` for
`run-1797261731555-ie7ftbz`. Repository references below use the design checkout
`bda421ab` unless marked **pilot**, which means `e6dc3b9f`, the verified WP-11
commit on `feat/verification-pilot-build`. ADR-030, its specs and the pilot
implementation are in that Git history, absent from this checkout. The code
being tested and the daemon testing it can be different builds.

### What the records establish

| Source | Observation | Limit of the inference |
|---|---|---|
| `verify-events.ndjson`, `vfy-k7e442254535861e5` | WP-11 on `a8942ecc`, squash result `e6dc3b9f`, 2,744 pass, 12 skip, 0 fail in 125.51 s. Checks and review passed. | The reviewer separately described a PATH isolation error in provider conformance, cleared after changing PATH. Its account is separate from the gate result. |
| Same file, `vfy-k9bfe2e84c39a735d` | WP-05b after one merge, 2,701 pass, 12 skip, 51 fail, 30 errors in 602.99 s. Bun printed its summary and the script exited 1. Both events report `checksWhere: vm` and 215 files. | The tail contains **ten** 20 s and **one** 60 s timeout markers. It cannot classify all 51, establish a majority or count the errors as 30 additional failed tests. No sign of an outer kill. |
| `wp05b-review-1.log` and `-base.log` | Individually, evidence CLI and command verifier failed 5/16 and 2/26. On the named WP-11 base they failed 1/11 and 1/26. API evidence routes passed 12/12 in the first log. | The first two files can fail without WP-05b, even alone. No failing names or causes here. These invocations omit the suite's explicit timeout and parallel flags. |
| `wp05b-review-tip.log` and `-fast2.log` | Both suites had 2,750 pass, 12 skip, 2 fail, in 181.86 and 257.83 s. Only the latter identifies both failures, in jobs. | Counts agree. The first log does not identify the cases. Neither log supplies a tree hash. |
| `wp11-review-fast.log` and `-green.log` | Fast passed 2,744 with 12 skips in 106.03 s. Separately, red-green passed 15/15 and verify-red 6/6. | These are different tests from the WP-05b isolates. |

**The evidence falls short of an identical-tree comparison.** The two gates ran
2,756 and 2,764 tests. The failure has `commit: null`, `combined.on: null` and
no `tested`. The local remote-tracking child tip `4873e083` descends from
`e6dc3b9f`. Their diff **does** change `tests/verification/evidence-cli.test.ts`,
including its shared CLI invocation and a new no-daemon case visible in the
tail. It leaves `command-verifier.test.ts`, `tests/config/setup.test.ts` and
`tests/plugins/jobs.test.ts` alone. A path outside the diff can still exercise
changed code. The tip gives us a comparison point only.

**The timing assertions are a separate, demonstrated test defect.** In
`wp05b-review-fast2.log`, jobs line 434 got 9 looks against a minimum of 10.
Line 459 got 13 against a requirement of more than 15 (five reads times three).
The reported 17 versus more than 21 is another account. Neither logged failure
is a frame-spacing violation. The tests request a poll every 25 ms while a
shell writes with 50 ms sleeps. `src/jobs/service.ts` deliberately drops ticks
while a look is busy. The ratio assumes the OS will deliver enough turns before
the writer exits. Even a correct frame limiter cannot promise that ratio.
The second test also checks a prefix, so its title alone cannot prove that the
last byte was delivered.

### What remains uncertain

Starvation is **probable** given the spread across unrelated operations,
elapsed times clustered just above their limits and large variation in suite
duration. These records establish neither the scarce resource nor a clean bill
of health for WP-05b. There is no confirmed functional regression in the
retained lines. There could be one in the missing output.

| Open point | Cheapest discriminating observation on the next normal run |
|---|---|
| CPU starvation, disk waits, memory pressure, slow child startup or a hang? | Capture the last completed step, spawn, first response, awaited event and child exit. A process wait state or explicit out-of-memory kill can narrow the cause. Silence cannot settle it. |
| Did checks, reviewers and agents overlap on the laptop? | Join capcomd's own start and end records by machine, provider, run and process group. Save worker counts and sanitized launch arguments. This cannot identify the user's other activity. |
| Which failures recur on unchanged code? | Save both Git trees, runner version, order, seed, case IDs and first failure per case, then compare a matched base run and a fresh run of the affected file. A file-only pass diagnoses isolation effects, it cannot clear a suite. |
| Why do the failed event's 98 ms total and 73 ms checks contain 617,646 ms of check execution? | Record daemon build, operation resume count, original stage start/end and per-call durations. Replaying a stored outcome could explain it. Do not compute overhead by subtraction here. |
| What about the planner's six failures and the builder's clean rerun? | Obtain their case reports with hashes. Auth has explicit 30 s cases, Hermes starts CLI processes and bot-avatar's engine test exercises SVG combinations. A 21.7 s duration alone identifies no cause. The sixth case is unknown. |

The supplied files contain no load or process samples. The reported load
averages, Chrome, Cap, WindowServer and `fseventsd` activity are useful leads.
I could not access the linked friction notes. No live reproduction was
attempted. The successful event reports 125.51 s inside Bun and 133,620 ms
for check execution. I could not identify the separately reported 169 s
in that event. Neither these observations nor a failed run's duration can
set a limit for an unrelated check.

## Where the gate loses the distinction

**Inside the suite.** `package.json` runs `bun test --isolate` with
`--parallel=${CAPCOMD_TEST_JOBS:-8} --timeout=20000` over three packages and
selected test directories. The pilot adds `tests/verification`. Both detailed
fast logs say Bun 1.4.3, 8x parallel. Neither the script nor `bunfig.toml`
sets `--max-concurrency=20`. No worker command lines establish that value or
160 simultaneous tests. The check environment filters host `CAPCOMD_*` settings
and passes explicit IDs, so setting a user's shell variable is no guarantee
that the check sees it.

The 20 s default and per-test overrides like the 60 s watchdog configuration
case in `tests/config/setup.test.ts` are elapsed limits. They have no input
for progress or time denied CPU. One timeout is even **in the test of timeout
handling**. Pilot `command-verifier.test.ts` case 6 sets a one-second command
limit and asserts completion within 15 s. Bun reports the enclosing 20 s limit.
These are three different elapsed limits for one test.

**Around the suite.** In `src/merge/verify.ts`, `runTests` chooses a route
from the run's sandbox or `CAPCOMD_CHECKS`. Read it with `src/providers/registry.ts`.

| Route | Work and limits |
|---|---|
| `vm` | Provider execution. Normally a disposable machine with a Git archive, snapshot dependencies or install. The listed **This Mac** provider takes this route too, with the user's home, PATH and a real worktree. The event label alone says nothing about physical isolation. |
| `runInVm` limits | Ready wait 120 s, helper exec default 300 s, install 900 s. Command default 20 minutes via `CAPCOMD_CHECKS_TIMEOUT_MS`, `timeout -k 10` where available, provider deadline one minute later. Exit 124 near the limit is interpreted as timeout. Machine lifetime requested is one hour. |
| `host` | Fakes or override, filtered environment and `sh -c` in the checkout. No command timer in this checkout. Pilot adds a process-group kill only for an explicitly set positive limit. |

These are elapsed safeguards. Output never renews them. The verifier actor
also sets a one-hour action limit. Pilot `pipeline.ts` supplies a one-hour
deadline and a no-op heartbeat. None detects useful progress.

**At the decision.** Direct verify integrates the branch onto the current
target in a private worktree (`src/merge/service.ts`, `direct.ts`). It uses the
requested command or target configuration. A nonzero command becomes
`checksFailure` with “tests failed on branch merged with latest target”.
Setup and dependency stages have distinct reasons. `src/actors/verifier.ts`
records the result. In `src/primitives/ops.ts`, `runVerify` requires verified
checks and applicable judges including review, with a special case for work
already merged. The failed command never gets rescued by review.
`finishOp` in `src/actors/scope.ts` emits `VERIFY_FAILED`. Only the last 2,000
characters reach the verify result after the runner's default 4,000.
A pass alone is cached by tree and command. A direct merge can land the
verified commit if both refs still match. Otherwise it can integrate and check
again.

**Overlap is possible.** In this checkout, standalone `check` tests a
pinned commit as-is. Its `beforeRun` callback in `src/merge/check.ts` can
delay execution. Direct verify and merge checks omit that callback. Separate
verifies can overlap. The event's zero queue time measures lock wait only.
This describes the existing paths. The proposal below removes that delay
from check execution.

**The pilot already implements part of ADR-030.** Its direct route separates
integration and execution, stores evidence and computes a shadow decision
(a recommendation that cannot affect the merge).
The actual pass still uses checks and judges. PR mode has a more limited
fallback. `src/verification/outcome.ts` distinguishes an outer timeout,
cancellation, setup/deps or exit 127, and missing exit. `verifiers/command.ts`
checks for zero work, but an inner Bun timeout with exit 1 still means fail.
`reach.ts` reads text counts and names, with no reliable cause per case.
`pipeline.ts` can repeat some inconclusive checks after environment,
infrastructure or timeout trouble if they depend on external conditions. Both
command and red-green declare themselves hermetic (assumed repeatable), with
a heavy lock class. The caller supplies no machine-wide lock. The pipeline
reads records for one verify ID. WP-11 runs green and red once each. Neither
a descriptor nor the existing fold supplies the missing attempt history.

## Proposed design

### One planned check, a record for every case

Keep ADR-030's division of responsibility. A **claim** states what must hold
on a tree. A **verifier** runs a recipe. **Evidence** records an observation.
The **fold** is the deterministic rule combining observations. The owner's
policy, pinned from the run's base, decides what suffices for a merge.

1. After integration, persist the subject even if setup later fails. Include
   the agent commit, target commit and tree, combined commit and tree. Freeze
   the named check, resolved command, test discovery rules, applicability,
   expected cases, dependencies, toolchain, runner and policy versions.
   Identify the provider, checkout and available reporting capabilities.
   Record unknowns explicitly. Compare discovery with the base, flag removed
   or weakened tests and require coverage for additions.
2. Make `test:fast` the first managed recipe. The project supplies a versioned
   description of its stages, files and independent groups. The same entry
   point serves local and daemon runs. Preserve preloads, isolation, setup,
   hooks, teardown, test ordering constraints and other commands in a chain.
   Require the runner to resume individual unfinished cases with equivalent
   fixtures. Compare with the uninterrupted suite in shadow before enabling
   automatic recovery. A case ID includes file, suite,
   full name and parameter or stable occurrence ID.
3. A supervisor outside the tested process owns discovery reconciliation,
   worker lifecycle and an ordered event stream. A pinned runner adapter
   reports file and case start, assertion with expected/actual and location,
   dependency waits, finish, teardown and final counts. The supervisor adds
   process exit, signal, stop initiator and last completed step. Keep redacted
   output as an artifact. Printed text is diagnostic, never trusted control
   data. Validate counts, sequence, case identity and exit against the plan.
   Missing or contradictory data leaves work open.
4. Require a conformance check for Bun 1.4.3 before promising this adapter.
   Verify that the chosen runner can expose those events and run managed
   cases without an independent elapsed-time verdict. Check the global
   flag, per-case overrides, hooks and helper deadlines separately. A live
   outer supervisor cannot rescue a test that Bun has already aborted.
   Migrate all these layers before enabling recovery. If necessary use an
   instrumented runner with the same Bun semantics. Until proven, keep the
   original command intact, classify ambiguous results as open in shadow
   and retain the old gate. Never infer a clean report from a parsed tail.
   An unrelated opaque shell command keeps its explicit exit contract.
   It cannot satisfy a policy requiring named case coverage.

A test process can lie even on a structured channel if it controls the
reporter. Keep policy, adapter selection, expected manifest and sealing outside
the candidate checkout. Bind observations to the process that produced them.
Where isolation cannot protect an observation, record that limitation and
require independent evidence for sensitive claims.

### Test behavior with events and controlled clocks

**Testing behavior.** Inject a monotonic clock (elapsed time unaffected by
clock corrections) and a scheduler into time-dependent logic. Keep calendar
time separate. Advance test time explicitly after a known event. For jobs,
keep a writer alive behind a barrier, supply known byte ranges and drive
polls to completion. With no output listener assert zero reads. With one,
drive ticks just before and at the configured frame interval, delay a
look across multiple ticks and check no overlapping look or burst of early
reads. Verify the specified frame size bound, exact ordered bytes for the
frames requested, final complete output and event order. These bounds are
project data from the behavior being tested. End the writer explicitly.
This catches a read on every poll independently of OS scheduling.

For real CLI and engine tests, wait on ready, socket acceptance, durable
state change or process exit. Subscribe before triggering the action, check
current state and propagate early exits. Isolate homes, ports, sockets and
child groups. Test deadline logic with a controlled clock and verify actual
group termination separately. Divide CPU-heavy enumeration by deterministic
seed ranges with a coverage check. Keep a small real integration test for
wiring. A fixture with a fake clock cannot prove user-visible latency.
A genuine performance requirement needs its own declared workload, place,
measurement procedure and acceptance bounds.

### Hang handling belongs to the individual check

**Recommendation.** Let a progressing check run as long as it needs.
Use a project-learned inactivity detector for a suspected hang, with **no
absolute deadline**. Stop only the affected execution when its own output,
CPU time and meaningful events have all stopped advancing. A long elapsed
duration alone proves nothing. This applies to the first run too.

The project determines how to run its commands. Standalone check, verify,
merge rechecks, reviewers and repair workers start when their inputs and
permissions are ready. Give each check a private worktree, fixtures and
process group or equivalent isolated provider handle. Release repository
locks once the subject is prepared. Revalidate the refs at landing. A
stalled check must never hold a target lock, pause a sibling or stop the
harness, an agent, the supervisor or a shared service.

**Risk the user takes on.** Simultaneous checks and agents can compete for
CPU, memory, disk or provider availability. They can slow each other down
or an execution can be killed before it answers. An automatic rerun on the
same machine can hit the same problem. Isolation prevents capcomd from
stopping unrelated work deliberately. It cannot prevent the operating
system from doing so. Report the observed interruption and missing proof
without blaming the candidate or claiming to know the machine's state.

**What history can teach.** The pilot's `src/verification/verifiers/command.ts`
stores total duration. Neither that value nor a log tail tells us how long
a healthy check can be silent. Record output gaps for each independently
supervised phase, including launch to first output and last output to
completion. A silent phase contributes its whole duration. Keep total
duration for reporting only.

Group samples by project, named check, compatible recipe, phase, runner
version and execution environment. Record the tree on each observation.
Separate full execution from a subset or contrast recipe. Use only fresh,
complete successes with required coverage and trustworthy monotonic
timestamps. Reject cache hits, partial runs, synthetic drills, agent
reports and duplicate deliveries. For each success take the longest
output gap in that phase. The median of those maxima is its typical quiet
interval `Q`. This gives each run equal weight and avoids mistaking the
spacing of verbose log lines for a safe time to interrupt a compiler.

**Owner policy.** Extend the pilot's base-pinned `.capcomd/verify.json`
with these per-check settings. Snapshot the source, history revision,
qualifying evidence IDs, phase, settings and computed window before launch.
Replay uses the snapshot. The candidate cannot rewrite it.

| Parameter | Proposed default and rationale |
|---|---|
| `hangDetection` | `learned` when the phase has validated history and trustworthy process accounting. Otherwise observe only. `off` explicitly disables automatic interruption. |
| `minSuccesses` | **3** distinct qualifying successes per phase, the smallest sample whose median resists a single extreme result. |
| `quietIntervals` (`N`) | **2** typical pauses to allow an unusually long gap. Calibrate this margin against withheld successful traces before enabling it. |
| `historyScope` | All compatible retained records by default. Start a new history when the recipe or reporting changes incompatibly. |

With insufficient history, show “learning normal pauses” and the qualifying
count. Collect the actual gaps. Until the next plan can use a validated
positive `Q`, the check has no automatic hang stop. No other project's
timings stand in. Reset the phase history or adjust policy if the check
changes its behavior. A stopped attempt cannot teach a successful duration.

**Detection.** A supervisor outside the check records a monotonic start,
an output cursor and cumulative CPU time of the check's own processes,
including children it awaits. Track independently isolated groups separately.
New output bytes, CPU advancement, a completed case or a trusted child
transition reset inactivity. Ignore supervisor heartbeats and activity from
other checks. Never sample machine load or infer CPU share.

At `N × Q` since the last sign of progress, drain pending events, check
for exit and reread the process group's cumulative CPU time. Any advance
starts a new window. Reconcile exited children and process identity. If
the CPU counter is unavailable, ambiguous or reset, clock continuity was
lost, or exclusive control of the process group is uncertain, keep observing.
Missing data cannot justify a stop. There is no extra elapsed-time rule.

On confirmed joint inactivity, record the last milestone, window, process
identity and absence of progress. Interrupt only that owned execution.
Prefer an isolated case when the runner supports it. If cases share a
process, stop only that check's process group and reconcile every case in
it. Preserve all completed answers, including failures. Confirm termination
before starting replacement work. Report **could not finish**
(`inconclusive/timeout`, source `quiet_stall`) for unanswered work, wake
the planner and follow the recovery rule below. Never count this as a
disagreement. Keep the parent agent alive and free to pursue other work.

**What this cannot detect.** Joint inactivity is evidence of a possible
hang. A deadlock, a starved process and a legitimate wait for a remote
response can look identical. A busy loop or a process printing forever
can keep resetting the detector. Show the last output, awaited event and
progress state. Allow a targeted cancellation without disturbing other
work. A test that directly demonstrates a forbidden transition can still
report a genuine failure.

**If automatic stopping is off**, even a silent deadlock runs indefinitely.
The user never loses an answer to a mistaken automatic interruption, but
there is no terminal result to trigger recovery. The dependent verification,
merge and any agent awaiting that result can remain blocked forever until
the process exits or someone cancels that execution. This also applies
while history or reliable accounting is missing. Return a durable operation
ID so a client can detach and follow progress. Detaching cannot supply the
missing result.

**Existing limits.** Retire `CAPCOMD_CHECKS_TIMEOUT_MS` and nested shell
deadlines for managed checks. Remove Bun's `--timeout=20000` and elapsed
limits in individual cases, hooks and helpers. Verify that no implicit
runner deadline remains. A legacy test timeout still means incomplete.
Use renewable provider sessions and resumable actor calls so transport
deadlines cannot become test failures. If a provider imposes a deadline,
record an actual timeout as `inconclusive/timeout` and a lost session as
`inconclusive/infrastructure`. Neither controls the lifetime of any other
check. Never replay a command simply because the client disconnected.

### From observations to a decision

Classify each case and each setup or teardown stage separately. A supervisor
stop and a failed assertion may coexist in one command.

| Observation | Evidence and action |
|---|---|
| All required cases reached and completed, clean teardown and consistent exit | `pass` for that scope. Report all skips. A skipped required case leaves coverage open. |
| A valid expected/actual mismatch, wrong exit under an explicit contract, or an independently witnessed invariant violation | `fail` for that requirement. Keep the first counterexample even if a later phase breaks. Load is never an excuse to discard it. |
| Wall-dependent assertion with a demonstrated invalid premise | Keep the failed assertion and open a test repair. A controlled schedule must show how correct behavior violates the test's clock assumption. No downgrade by regex, duration or load. |
| Missing tool, failed setup/install, unavailable resources | `inconclusive/environment` with stage and diagnostic. A missing required capability known before running is `not_run/unsupported_environment`. A separately proved invalid dependency declaration may fail its own claim. |
| Lost sandbox, corrupt stream, harness crash or unexplained signal | `inconclusive/infrastructure` or `verifier_error` for a broken verifier. A confirmed resource kill records the resource and limit. Investigate repeatable growth as a possible product bug. |
| Learned quiet stop, provider deadline or legacy inner timeout | `inconclusive/timeout` with stop source and last progress. Silence without reliable CPU accounting cannot trigger the quiet stop. Exit 124 alone is insufficient. |
| Zero tests or missing required witness, unexpected skip, partial report | `inconclusive/vacuous` for missing coverage, infrastructure for lost reporting. No configured command is `not_run/not_applicable`. |
| Cancelled or blocked upstream | Record `inconclusive` for interrupted work or `not_run` for unstarted work, with `cancelled` or `upstream_failed` as applicable. |

Run a matched baseline on the exact target for comparison, cached by its
own inputs. Record a baseline defect once and link affected verifications.
It still makes an absolute `checks_pass` false. Only an explicit baseline
comparison policy may instead require `no_regression`. Compare identities
and failure signatures, include new tests and hold on missing, unstable or
weakened coverage. A disagreement on the base also triggers diagnosis.
Neither baseline policy can exempt a flaky test. Never subtract a count of
failures.

**Attempts.** Append immutable records with sequence numbers allocated
before dispatch. Group by subject, claim, verifier version, recipe, case,
phase, seed/order and compatible environment. Keep separate verification
IDs linked within a run. A fresh key cannot reset the history. Include
earlier comparable contradictions in a project reliability index across runs.
Changed inputs make separate evidence, with the earlier finding still linked
until disposition. Pin the project's recipe and deterministic event
schedule. Elapsed time and process diagnostics cannot separate contradictory
answers or change a verdict. Replaying an existing record adds no vote.

**Recover only unfinished tests.** Seal each case result as soon as it
completes. Track shared setup and teardown as separate obligations. On a
runner timeout, provider timeout or quiet stop, reconcile the pinned case
manifest with the durable records. The daemon automatically starts a fresh
attempt containing exactly the timed-out, interrupted and never-started
required IDs. A timeout reported as `fail` by the test runner is still
unfinished when the adapter confirms the cause. Do not infer the cause
from exit status or elapsed duration alone.

For example, if A passed, B asserted a wrong value, C timed out and D
never started, retain A and B and rerun only C and D. B still denies the
merge even if both finish cleanly. If only teardown is missing, complete
or prove that obligation separately. Never manufacture a clean teardown.

Use the same combined tree, plan, inputs and fixture semantics. Restore a
checkpoint or replay prerequisite setup without rerunning completed tests.
If a runner cannot select the missing cases or restore their prerequisites
faithfully, report the specific gap and keep it open. Require this capability
before migrating that recipe. A changed tree needs its own full verification.

Persist the recovery request with its parent attempt, missing IDs and last
milestone. Restarting the daemon or polling with a new key joins that work.
If automatic recovery again leaves the same unanswered set without new
completed obligations, return a resumable hold and wake the planner with
the blocker. Repeating the identical request forever would leave the agent
waiting forever. When additional cases complete, continue with the smaller
remainder. Explicit cancellation ends the request. It cannot trigger an
unwanted restart. Keep diagnostic repeats for races and red-green proofs
separate from completion of interrupted work.

**Proposed amendment to `model.md` V7 and §7.** The pilot's `fold.ts` already
allows mixed pass/fail to pass with `attemptsAgree: false` for `checks_pass`,
`no_regression` and `behavior_observed`. It also lets a final inconclusive
attempt supersede earlier answers. Both are unsafe for a required gate.
Version the fold and use these rules for each comparable case.

1. Discard other trees and keep agent-supplied exhibits out of the verdict.
   Order by recorded sequence. Agreement compares conclusive answers only.
   An interruption supplies no answer. Record recovery separately.
2. Any established counterexample remains blocking. If both pass and fail
   exist, set `attemptsAgree: false`, retain both and hold for diagnosis.
   Use `inconclusive/flaky` for confirmed instability as defined below.
   While diagnosis is pending, use the proposed cause
   `inconclusive/disagreement` to distinguish it from a confirmed flake.
   A separately confirmed product violation still fails and denies.
   A later timeout never erases a failure or disagreement.
3. Only interruptions followed by valid complete coverage can recover to
   pass automatically. An unresolved gap stays open. A pass requires all
   planned work, including teardown, and no unresolved contradictions.
4. Across required cases and verifiers, any uncontested failure denies,
   otherwise any open requirement holds, otherwise allow after required
   judges and review. A hold is a distinct verification state. It blocks
   landing without asking a builder to repair an unproved defect.

For WP-11 follow `verifier-interface.md` §4.3 and threat T11 in
`independence-and-threats.md`. Require the same named test green on the
candidate and failing for the intended reason
on the base with only the candidate tests overlaid. Exclude pre-existing
failures. Record both legs and their paired attempt. For required contrast
apply the same policy for fresh repetitions as the stability proof below,
bypassing pass reuse. A timeout leaves a leg unanswered. Recover just
the unfinished cases on that leg's exact tree. A genuine disagreement
leaves the proof open even after a later pass. No timeout, arbitrary
nonzero exit or contradictory case can supply the red. Repetition cannot rule
out rare races.

Keep the ADR strengths separate. `reproduced` needs runner or service evidence
on the probed subject with actual reach here. `discriminating` needs a valid
contrast. `independent` still needs an eligible examiner with cited reasons.
Report fidelity as real user path, logical automation, isolated fixture or
mock as applicable. A clock-driven unit test proves logic at fixture fidelity.
A real CLI test keeps its own evidence and cannot borrow a fixture's result.

### Distinguish unfinished work, a broken clock assumption and a flake

Keep the reliability history from `policies.md` §6 by project, verifier
version and case ID. Derive its view from `historyScope` with all outcomes
visible, including interruptions and disagreements. Retention follows the
project evidence policy by default so there is no separate count or age
cutoff. Keep full evidence for open issues and the inputs used for decisions
even if summaries rotate. Losing a sample can require relearning. Losing
proof can never clear a dispute.
Replace §6's quarantine mechanism with the following routing rules.

| Evidence | Decision and next action |
|---|---|
| **Could not finish.** A timeout interrupted work before it answered, with no counterexample. | Record the interruption and its cause. Automatically rerun only the unfinished tests. Even repeated timeouts followed by a pass contribute zero disagreements and create no flake task. |
| **Clock defect.** A controlled schedule shows the behavior is correct but the test requires a particular wall time or number of OS turns. | Keep the failure. Open a clock repair straight away, even if every run fails. Drive the same requirement by events or injected time as in rollout step 2. Testing an explicit performance contract remains separate. |
| **Confirmed flake.** The same case both passes and fails on the same tree with identical controlled inputs, no interruption and no demonstrated clock defect. | Record `inconclusive/flaky`, hold and open a repair task. The inconsistency may be in the product. Never assume the test is at fault. |

Control the test inputs. Run fresh processes with the same tree, recipe,
seed, order, event schedule and fixture setup. A credible contradiction
starts bounded diagnosis. If changing a seed or order exposes a mismatch,
keep that failure blocking and replay the exact failing inputs. A pass
with different inputs cannot establish flakiness or erase the failure.
A reproducible product bug follows the normal failing-change path.

### Repair is a dependency of the held verification

**Open once.** When the daemon records a case needing diagnosis or repair,
persist a pending task request in the same transaction, even if another
case denies the merge or the clock defect failed consistently. Replay
undelivered requests after a crash. Use a stable key over project, target line, check,
case ID, test revision, normalized failure signature and compatible recipe.
Exclude timestamps, durations, worker IDs and verify keys. Match across
candidate trees only for a shared test on the same base lineage. Scope a
candidate-only problem to that change. Store every affected subject and
verification as a separate link. Sharing a task never transfers a verdict.

**While waiting**, keep running the case as part of every applicable check.
Show each attempt and evaluate all other cases normally. A matching open
issue keeps the requirement open even on an otherwise green new candidate.
Only a candidate containing a reviewed fix can satisfy it through the
stability proof below. Unrelated checks and independent work can proceed.
The daemon wakes the planner on state changes instead of repeatedly running
an unchanged suite. A baseline comparison cannot clear this dependency.

Use one durable active-task index per project and one executing run per
issue. Concurrent reports attach to its task ID. Reclassifying a diagnosis
updates the same issue. Create the run's board entry through `taskAdd` in
`src/actors/scope.ts` with immutable initial parameters. Append observations
separately so replay cannot conflict with the original request. A recurrence
after closure opens a linked new generation. Transfer an abandoned run's
work to an eligible run under a new generation, rejecting stale hand-backs.

**Dispatch and track.** The planner schedules a worker under the run's
existing permissions. The daemon records the task ID, state, affected trees,
evidence IDs, reproduction recipe, worker, lease generation, proposed patch,
review and stability results. Use the board's claim and renewal operations.
A lease gives one worker the right to work on the task. Reclaiming it changes
the generation so the old worker cannot complete it. Add repair states
`open → diagnosing → repairing → reviewing → proving → landed → closed`.
Review rejection or a failed proof returns to the same task with findings.
Route reports from proving that fix back to the active issue even when
the patch changed the test revision. This prevents recursive repair tasks.
Only the daemon can mark this task done after checking the evidence.

**Make the defect reproducible first.** Give the worker the recorded outcomes,
the exact inputs and a replayable sequence of events. Require a
failing demonstration before the fix, such as a barrier that forces the bad
interleaving or a delayed poll that breaks the jobs assertion. A random red
on a flaky run cannot prove a fix. Repair the test if its premise is wrong,
or the product if the assertion exposed a race. Keep the original case
traceable and check the behavior it protects with a seeded defect. An
independent reviewer agent examines the red evidence, patch, coverage and
green evidence. Reject removal, suppression, weakened assertions, hidden
retries or a changed identity that evades the record. If diagnosis stalls,
keep it visible and blocked.

**Prove stability on the repaired tree.** Derive a replay plan from the
project's case manifest, recorded triggers and the failure mechanism.
Include the original recipe, each distinct failing schedule and the
relevant deterministic variations. For example, force both legal callback
orders for a race, or exercise the boundaries of an injected clock for a
timing defect. Pin the exact seeds, barriers and event order before proof.
Have the independent agent check that the plan covers the original defect.
The worker cannot shrink it after a failure.

**Owner policy.** `proofRepeats` defaults to **2 fresh completions per
distinct input**, the minimum needed to observe agreement on identical
inputs. The required total is the size of the deduplicated plan times
`proofRepeats`. Apply the same setting to complete red-green pairs. The
default permits a comparison. It cannot establish a statistical guarantee. Calibrate
additional repetitions against historical recurrences and seeded races
before making a stronger claim.

Require every planned variation to happen and pass, including setup and
teardown, the deterministic regression demonstration, the full gate and
independent review. Cache hits do not count. An interruption leaves that
input unfinished. A failure rejects the revision even on the final attempt.
Additional passes cannot erase it. A revised patch or changed combined
tree starts a fresh proof. A finite sample can still miss rare races.

**Land without a circular wait.** For a shared defect, verify the repair on
the latest target independently of the waiting change. For a candidate-only
defect, stack the repair on the candidate and verify the complete corrected
change as one unit. The repair can land on its own evidence without waiting
for the original hold to clear. Run every required case, including the
repaired one. There is no bypass for the repair branch. If another unstable
case surfaces, link its issue and combine dependent fixes into one reviewed
candidate when separate merges would wait on each other.

After landing, confirm the landed tree matches the proof, seal the task's
closure record and wake all waiting verifications. Reintegrate each waiting
change on the repaired target and run its full gate anew. For an already
landed combined repair, link its verified result to the superseded request.
The old contradictory tree never turns green. A changed target, recurrence
or missing proof prevents stale closure.

**When no worker or independent reviewer is available**, immediately
report `blocked_on_repair` with the missing role and the open task ID.
The planner can continue other work. Revisit the same task when that
role becomes available. Never spawn duplicate repairs, assign a human
or let the worker review its own change. The original case still counts.
No automatic completion is possible without the required repair and
independent evidence.

### Contract and owner experience

Extend the pilot contract in a versioned, negotiated change. Proposed fields
and commands below are design targets.

| Surface | Contract |
|---|---|
| Check plan | `planId`, subject, check and recipe digest, case manifest digest, environment fingerprint, policy and fold version, required fidelity, hang policy and history snapshot, replay schedules and fixture recovery method. Pin by the operator, never by the candidate. |
| Timing | History key, eligible records per phase, quiet gap summaries, effective inactivity window or reason for observing only, clock domain and accounting capability. Explain the calculation in status and replay. |
| Attempt | `attemptId`, parent, sequence, phase, scope, reason, actual place and checkout, case IDs and missing obligations, execution duration, replay inputs, last output and CPU advance, accounting gaps, exit/signal and stop source. Case report and logs are sealed, size-bounded artifacts referenced by digest. Preserve structured failures even if raw logs are truncated. |
| Verdict | Existing outcome and cause, `attemptsAgree`, coverage, unresolved IDs, evidence links, repair ID, blocking condition and decision reasons. Bind the decision to the exact evidence revision. Recompute it from the same inputs in CLI, daemon and replay. |
| Repair | Issue key, generation, task ID, linked verifications, state, worker and reviewer IDs, red evidence, patch tree, planned and completed attempts by condition, landing and closure evidence. Emit creation, assignment, blocked, proof, closed and recurrence events. |
| Lifecycle | Running, recovering, held, decided. Add a held event and resume action to scope, task board, waits, plugin hooks and clients. A hold wakes the planner without consuming a builder retry. Old clients must see a non-mergeable result and a clear upgrade message. Enable enforcement only after all writers understand holds. |
| Owner tools | `capcomd verify --explain <vfy>` shows the first cause, coverage, attempts and next action. `capcomd evidence list --vfy <vfy>` and `show` drill down. `capcomd ps` shows active checks and their last progress. Show the linked task, agent availability and stability counts in `capcomd task list`. `verify resume` continues open work after revalidation. |

Expose the same data through the versioned verify and check responses,
event stream and evidence API. Add an idempotent resume request keyed by
verification ID and expected revision. Reject stale requests. Expose no
repair action that marks a required case optional or clears a hold by hand.
Support cancellation by attempt ID and expected generation. Verify ownership
of the isolated process group before signaling it. Record the actor and
reason for each transition.
Use the same progress fields in the CLI, status API and desktop app.
Show the exact subject, last completed case, current phase, awaited event
and whether automatic hang detection is active. Distinguish a slow running
check from an interrupted attempt and a confirmed disagreement.

> **Running · unit · learning normal pauses** — Waiting for the fixture
> to signal ready. Automatic hang detection is inactive for this phase.

> **Recovering · unit · could not finish** — No output or CPU progress
> across the learned quiet window. Running only the unfinished tests.
> Completed results are preserved.

> **Held · unit · repair in progress** — Same test passed and failed
> with matching inputs. The reversed callback order still needs proof.

Replace pass-only reuse with references to complete eligible evidence.
Include the full plan identity and effective environment. Forbid reuse for
fresh contrasts, diagnostics, stability attempts, open disputes or invalid
seals. Check the latest evidence revision, approval, policy and both
refs on every landing path, including fast merge and PR mode. A moved target
requires fresh integration and a decision for the new subject. Fence concurrent
decisions so a stale pass cannot outrun an already recorded contradiction.
Hold if the required command is missing, a required case disappeared
or evidence cannot be read.

## Rollout and failure containment

Follow the shadow-first order in `rollout.md`. The daemon that verifies a
change runs its installed logic until it is upgraded.

1. **Preserve facts first.** Record the combined tree on every outcome.
   Capture case and phase boundaries, assertion details, output gaps,
   process-group CPU advances and stop sources. Replay the incident as
   partial evidence. Keep the existing decision while collecting a baseline.
2. **Make tests independent of speed.** Convert the jobs assertions and
   nested timeout test first. Use the same red-first agent repair and
   independent review process as for other defects. Prove the converted
   tests catch seeded bugs. Confirm that managed recipes can wait on events
   without implicit timers and resume exactly the missing cases.
3. **Observe in shadow.** Reconstruct the quiet window using earlier
   successes only. Record suspected hangs without stopping them. Compare
   against eventual outcomes and deterministic drills. Validate private
   process groups, selective recovery, crash recovery and repair routing
   on disposable projects. Do not delay other checks for these observations.
4. **Switch each validated recipe.** Remove the standalone check's
   capacity wait and overlapping elapsed deadlines from the managed path.
   Enable case-based decisions, automatic recovery, repair tasks and
   re-verification across daemon, clients and landing paths. Enable hang
   interruption only for validated phases. Until then, observe and report.
   Keep other recipes explicitly on the legacy path. If the detector
   misfires, turn off that phase's stop while preserving the evidence.
5. **Extend coverage** to other runners and providers as they demonstrate
   faithful reporting, isolation and selective recovery.

**Failure drills.** Lose output or CPU accounting, replace a child, restart
the daemon at the interruption boundary and deliver a late completion.
Prove that a stale supervisor cannot kill a replacement or another check.
Simulate a full evidence store and a corrupt case report. Missing proof
stays open. Reconcile cases before recovery. A disconnected client can
reattach without starting another attempt.

Crash between recording a hold and adding its task, during lease takeover
and after landing before closure. Replay must leave one active repair per
issue and wake every dependent check once. Withhold the worker or the
independent reviewer and check that the planner receives an actionable
result. Exercise interdependent repairs together without excluding a test.

**Rejected alternatives.** Longer fixed cutoffs shift the cliff and leave
the look-count bug intact. Blind retries and majority votes reward intermittent
bugs. A quiet-host threshold can starve normal use. A global serial switch
still leaves scheduler-dependent assertions. CPU time alone misses deadlocks,
and stdout alone rewards noise. Ignoring unchanged files, subtracting base
failure counts or silently skipping a flaky test loses real regressions.

**Outside scope.** This design does not schedule the owner's applications,
prove arbitrary programs terminate, eliminate every race, guarantee a latency
service level on arbitrary hardware or change release and forge protections.
It covers functional verification and the evidence needed to act on it.

## How to prove it works

Write these scenarios first. Record the current wrong decision or missing
evidence before implementing each change. Use disposable repositories,
isolated engines and private process groups on a test machine. A controller
outside the paused worker always resumes and reaps it in teardown. These are
experiments for implementation. This investigation used existing records only.

| Red-first scenario | Required result |
|---|---|
| Start with no history. Add qualifying gap traces through the policy minimum, plus failed, cached, duplicate and unrelated records. Change the recipe and replay a recorded decision. | Only comparable fresh successes count. New histories start in observation mode. The next eligible plan learns the correct window. Replay keeps its original policy and evidence. |
| Withhold output while a child consumes CPU. Separately emit output without CPU advances. Finally withhold both and all trusted progress for the learned interval. | Either signal keeps work running indefinitely. Only joint inactivity triggers `quiet_stall`. Drain a last-moment completion before interrupting. |
| Run with the detector off, an unreadable CPU counter, a silent spin and a noisy loop. Advance a virtual clock beyond past execution durations. | No arbitrary deadline ends any of them. The operation stays visible and cancellable. Cancel the fixture explicitly and verify that recovery does not restart it. |
| Pause a worker at a barrier and allow a sibling verification of the same target to finish. Release before the learned boundary, then repeat across it. | A slow completed case has the same answer. A stop touches only the affected execution. The sibling, harness and agent continue with no changed settings or delayed result. |
| Give the runner a passing case, a wrong assertion, a timeout and an unstarted case. Deliver the report twice and restart during recovery. Repeat without the assertion. | Only unfinished IDs run again, exactly once for that recovery request. The wrong assertion still denies. With no assertion, full completion can pass. Repeated identical interruption produces a resumable hold, never a flake. |
| Lose only teardown, then simulate a runner unable to select individual cases. | Missing teardown remains a separate obligation. Neither path discards completed results or silently reruns the full suite. |
| Forbid access to machine activity and capacity APIs. Start standalone check, direct verify, landing recheck and reviewer with ready inputs. | No attempted reads or cross-check delays. Identical completed evidence produces identical decisions despite different execution speeds. |
| Drive jobs with few, late and coalesced ticks. Then introduce an early read, a read with no listener and lost output. | The old count assertion triggers a clock repair even without contradictory answers. The corrected test passes every valid schedule and catches each seeded defect. |
| Replay legacy records mixing an actual wrong value with inner timeouts and a truncated tail. Repeat with only timeouts, then a provider kill, deliberate exit 124, missing Bun, zero cases and forged summary text. | The wrong value denies with its ID. Each incomplete variant has the right cause and never passes. An exit number or printed text cannot impersonate a supervisor stop. |
| Alternate a case on the same tree with identical inputs. Reverse the arrival order of the reports, use a fresh key, report concurrently, restart and try both red-green legs. | One linked repair, both answers retained, no pass or contrast proof. Every run still includes the case. Waiting longer, removing it or supplying only green reruns cannot clear the hold. |
| Use a barrier to invert two callbacks. Pass in one order and fail in the other. | Replay the failing order exactly. The other pass cannot clear the defect or create a same-input flake. Repair the product and preserve the assertion. |
| Withhold the worker, then the reviewer. Restore the missing role, interrupt a proof attempt and fail the last seeded attempt. | No duplicate task or self-review. Resume the missing input. Reject the failed revision even if the next run passes. No task closes on a worker's report. |
| Land a valid shared repair with two changes waiting. Repeat with a candidate-only repair, move the target during proof and trigger a recurrence after closure. | Require every planned pass, full checks and independent review on the exact landed tree. Both waiting changes get fresh verification. The combined repair needs no prior merge. Stale evidence cannot close a task. Recurrence creates a linked generation. |
| Crash after recording a failure and move the target before fast landing. | No lost failure or stale landing. Replay reproduces every decision. |

### Before and after

Use the same labeled good trees, seeded bad trees, toolchains, case manifests
and deterministic event schedules in both arms. Record the first answer
**and** the final decision including holds, interruptions, recoveries,
discarded reviewer work and stale reuse. Measure time to useful feedback
and a conclusive answer, including runs still open. Report false stops,
unanswered cases recovered, completed cases unnecessarily repeated and
any effect on unrelated attempts. Track time to a reviewed repair,
duplicate dispatches, missing agents, mistaken flake classifications and
recurrences after closure.

### Acceptance for enforcement

**Required invariants.** Cover the scenario matrix for each supported
provider and recipe. Trial counts follow the project manifest, distinct
event schedules and policy repetitions. Every completed good case must
produce the control answer. Every witnessed deterministic defect must
deny, including mixed reports. Every interruption leaves missing coverage
open until proved. No false flakes, skipped requirements, collateral stops,
repeated completed cases during recovery, stale passes or duplicate active
repairs. Replay must reproduce every decision.

**Calibration before enabling hang interruption.** Cover the project's
distinct phases, reporting modes and known incidents. Reserve later
successful traces for validation, separate from training. Replay each
decision from its earlier history and test the boundary with a virtual
clock. A false stop on a reserved success requires investigation and
recalibration before enabling that phase. Where history, reliable CPU
accounting or isolation is missing, keep observing without interrupting.
This does not prevent checks from running. A passing sample cannot prove
a universal error rate.

## Owner decisions and remaining choices

| Decision | Status or recommendation |
|---|---|
| Can a required claim pass after contradictory answers? | **Decided.** Hold disagreement, deny confirmed violations and allow automatic recovery of unanswered work only. |
| Who provides compute? | **Decided.** The user provides their computer or boxd. capcomd runs ready work without rationing compute or sensing how busy the machine is. |
| What should end a suspected hang? | **Recommendation.** Interrupt only the isolated check after project-learned joint inactivity. No absolute deadline. Report could not finish and automatically rerun only unfinished tests. |
| What happens without reliable history or with detection off? | **Recommendation.** Observe only. A silent hang can block dependent work indefinitely. Show that explicitly and support targeted cancellation. |
| How is a confirmed flake resolved? | **Decided.** A worker repairs the test or product, an independent agent reviews it and the daemon verifies stability and closes the task. No human assignment, skipping or expiry. The original disagreement stays recorded. |
| How much stability evidence is enough? | Use the reviewed, issue-specific replay plan and policy repetitions, then the full gate. Calibrate with recurrence evidence. |
| What happens on a consistently red base? | Default to fixing it first. Require an explicit policy for comparison by case. A flaky baseline always follows the repair process. |
| When does this become the gate? | Start with capcomd's fast suite, require the controlled targets and project-level promotion, then expand one recipe at a time. |

Remaining engineering questions are which Bun reporting and timer controls
pass conformance, which groups are genuinely independent, which providers
support private execution and trustworthy group CPU accounting, and
which history boundaries distinguish genuinely different workloads. Use
instrumented fixtures, paired suite reports, provider conformance tests
and replay of the project's own successful records respectively. None
requires guessing why all 51 tests failed.
