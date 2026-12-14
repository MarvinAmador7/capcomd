# Verification on a busy machine

Design for capcomd · 14 December 2026 · Proposed

**A check may report a defect only when it can show what went wrong.** If a worker
lost its turn on the CPU, the gate owes the owner the rest of the check. Let it
finish, or say exactly what remains unproved. Keep the laptop usable while it works.

For the failed verification in this report, the proposed decision from the
surviving evidence is **hold**. Eleven tests hit elapsed limits. The other
failures are unclassified and the tested tree is missing. Recover the exact
subject and full report if available. Otherwise integrate again and run the
complete plan on the newly identified tree. The review logs cannot clear it.

## Requirements

1. For the same combined Git tree, pinned tests, inputs and policy, changing how
   much CPU time the runner gets must leave the functional answer unchanged.
   Replaying the same evidence must always produce the same decision. A tree
   alone cannot determine the behavior of an arbitrary program with real races.
2. Make forward progress under sustained contention whenever the machine can
   service one safe worker. Never require a quiet interval. With no service at
   all, bound the cost, release resources and give the owner a recoverable hold.
3. A real counterexample survives a timeout elsewhere, a green rerun, a restart
   and a new verify key. Every required test is accounted for. No missing proof
   can turn green. A test that changes its answer has a path to repair or
   replacement with equivalent evidence.
4. Show what ran, where, against which target, what failed or still needs proof,
   who owns the next action and what a merge would mean. Keep review mandatory
   wherever it is required today.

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
| CPU starvation, disk waits, memory pressure, slow child startup or a hang? | At each test boundary sample process-tree CPU time, runnable delay where available, event-loop lag, memory pressure and I/O wait. Timestamp CLI spawn, first response and exit. Compare with a small independent scheduling probe in the same place. |
| Did checks, reviewers and agents overlap on the laptop? | Join start/end intervals by physical machine, provider, run and process group. Count live workers and sample their actual arguments with secrets removed. Include host pressure and guest throttling separately. |
| Which failures recur on unchanged code? | Save both Git trees, runner version, order, seed, case IDs and first failure per case, then compare a matched base run and a fresh run of the affected file. A file-only pass diagnoses isolation effects, it cannot clear a suite. |
| Why do the failed event's 98 ms total and 73 ms checks contain 617,646 ms of check execution? | Record daemon build, operation resume count, original stage start/end and per-call durations. Replaying a stored outcome could explain it. Do not compute overhead by subtraction here. |
| What about the planner's six failures and the builder's clean rerun? | Obtain their case reports with hashes. Auth has explicit 30 s cases, Hermes starts CLI processes and bot-avatar's engine test exercises SVG combinations. A 21.7 s duration alone identifies no cause. The sixth case is unknown. |

The supplied files contain no load or process samples. The reported load
averages, Chrome, Cap, WindowServer and `fseventsd` activity are useful leads.
I could not access the linked friction notes. No live reproduction was
attempted.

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

**Capacity exists in pieces.** Standalone `check` in `src/merge/check.ts`
tests a pinned commit as-is, keeps up to 65,536 characters and supplies
`beforeRun` to take a slot (default wait 20 minutes).
`src/providers/capacity.ts` budgets agent memory on Docker
and optionally This Mac, with no equivalent cloud cap. Direct verify and
merge checks do not supply that callback. Separate direct verifies can overlap.
The target lock protects landing, and sharing an operation ID only joins
that operation. Neither limits the total number of Bun workers, subprocesses
or competing builds. The failed event's zero queue time measures lock wait
only. This also qualifies the pilot spec's statement in `environments.md`
§6 that a verification takes a check slot.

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
   the named check, resolved command, test discovery rules, allowed skips,
   expected cases, dependencies, toolchain, runner and policy versions.
   Probe the actual provider, checkout, capabilities and resource limits.
   Record unknowns explicitly. Compare discovery with the base, flag removed
   or weakened tests and require coverage for additions.
2. Make `test:fast` the first managed recipe. The project supplies a versioned
   description of its stages, files and independent groups. The same entry
   point serves local and daemon runs. Preserve preloads, isolation, setup,
   hooks, teardown, test ordering constraints and other commands in a chain.
   Only split groups shown to be independent. Compare with the unsplit suite
   in shadow before enabling that split. A case ID includes file, suite,
   full name and parameter or stable occurrence ID.
3. A supervisor outside the tested process owns discovery reconciliation,
   worker lifecycle and an ordered event stream. A pinned runner adapter
   reports file and case start, assertion with expected/actual and location,
   dependency waits, finish, teardown and final counts. The supervisor adds
   process exit, signal, stop initiator and resource samples. Keep redacted
   output as an artifact. Printed text is diagnostic, never trusted control
   data. Validate counts, sequence, case identity and exit against the plan.
   Missing or contradictory data leaves work open.
4. Require a conformance check for Bun 1.4.3 before promising this adapter.
   Verify that the chosen runner can expose those events and run managed
   cases without an independent elapsed-time verdict. Check the global
   flag, per-case overrides, hooks and helper deadlines separately. A live
   outer supervisor cannot rescue a test that Bun has already aborted.
   Migrate all four layers in a group before enabling recovery. If necessary use an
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

### Give time two distinct jobs

**Testing behavior.** Inject a monotonic clock (elapsed time unaffected by
clock corrections) and a scheduler into time-dependent logic. Keep calendar
time separate. Advance test time explicitly after a known event. For jobs,
keep a writer alive behind a barrier, supply known byte ranges and drive
polls to completion. With no output listener assert zero reads. With one,
drive ticks just before and at 400 ms after a frame, delay a look across
multiple ticks and check no overlapping look or burst of early reads.
Check the 16 KiB bound, exact ordered bytes for the frames requested, final
complete output and event order. End the writer explicitly. This catches a
read on every poll even if the OS never delivers ten ticks per second.

For real CLI and engine tests, wait on ready, socket acceptance, durable
state change or process exit. Subscribe before triggering the action, check
current state and propagate early exits. Isolate homes, ports, sockets and
child groups. Test deadline logic with a controlled clock and verify actual
group termination separately. Divide CPU-heavy enumeration by deterministic
seed ranges with a coverage check. Keep a small real integration test for
wiring. A fixture with a fake clock cannot prove user-visible latency.
A genuine performance requirement needs its own declared workload, place,
measurement procedure and acceptance bounds.

**Protecting the machine.** Replace the nested elapsed cutoffs for managed
functional tests with supervision outside the workers. Record three things
separately per worker and its descendants.

- Wall time pays for queueing, user wait and provider leases.
- CPU consumed, completed units, memory and output bytes pay for work.
- A progress sequence advances on meaningful events such as a completed
  case, a finite chunk of enumeration or an awaited child's state transition.
  Heartbeats show liveness. Repeated log lines never buy more budget.

Here service means an actual chance to run, measured by CPU consumed by
the worker and its children, with scheduler and dependency evidence for waits.
At each sample compare progress with service received since the last
milestone. Track per-worker progress so a busy sibling cannot mask a stall.
When service is scarce, stop admitting more work and let existing workers
finish. When service is available but the worker burns its work allowance
without advancing, capture a stack and wait state. For a sleeping worker,
trace its awaited child or external event and probe the dependency. A proven
forbidden state, such as a cycle in a closed dependency graph with no possible
wake, can refute a stated invariant. Silence alone cannot. If observation is
inconclusive, stop the group safely and record the reason.

Budget by stage using measured CPU or work units from clean comparable runs,
with explicit operator ceilings for memory, bytes, diagnostics, total spend
and user wait. Start conservatively when history is missing. No automatic
growth from failed runs. Queue time cannot consume worker CPU credit.
Lease expiry, a provider deadline or the owner's wall ceiling can stop an
attempt for safety. Persist completed independent groups and park unfinished
work. Report `budget`, `timeout` or `cancelled`, never a functional verdict
from that stop. Use short durable actor steps, renew leases while useful and
reconcile on restart or wake. A client disconnect only detaches the client.

### Schedule the work where it competes

Extend the slot service and the proposed named locks in
`environments.md` §6 and `agent-tooling-and-tokens.md` §6. The unit of
admission is a physical resource pool. Host checks, local containers and
local VMs share a parent pool with separate guest limits. Charge remote
execution to its own pool and local preparation to the host. Unknown topology
gets conservative admission. Keep exclusive locks for genuinely exclusive
resources such as the desktop.

- Route verify, standalone check, landing rechecks, baseline, red-green,
  reviewer and worker heavy jobs through one daemon queue per pool. Provide
  the same entry to agent shells via `capcomd lock heavy -- …`. Join identical
  in-flight work within the same trust and evidence scope. A raw command
  outside this path still competes. Observe its effects without controlling
  the user's processes.
- Reserve room for the desktop, daemon and agent services. Start with one
  heavy allocation per shared local machine. Bound worker count by available
  CPU quota, free memory after reserve divided by measured peak worker and
  child footprint, and the declared recipe ceiling. Charge setup and I/O too.
  Send the grant explicitly to the runner. Limit internal parallel work as
  well as file workers. Record actual concurrency.
- Begin with one worker when safe. Add one at group boundaries after sustained
  headroom and improving throughput. On rising scheduling delay, swapping or
  I/O stalls, shrink the next dispatch, never kill healthy tests just to
  resize. A high load average alone cannot veto the last safe worker.
  Alternate runs fairly, favor older requests and yield between groups.
  Make the queue position, limiting resource and next action visible.
- Acquire the machine slot and work allowance together. A waiting parent
  must yield execution capacity to its check. Do not hold a target lock,
  idle reviewer or scarce machine while waiting. Recheck refs before landing.
  Persist grants with owner, generation and expiry. Reconcile live processes
  before reissuing a lost grant and reject stale completions. Give each
  attempt a unique checkout and temporary directory even on the same tree.
  Reap descendants, release slots and clean worktrees on every exit,
  including cancellation.

### From observations to a decision

Classify each case and each setup or teardown stage separately. A supervisor
stop and a failed assertion may coexist in one command.

| Observation | Evidence and action |
|---|---|
| All required cases reached and completed, clean teardown and consistent exit | `pass` for that scope. Record approved skips separately. |
| A valid expected/actual mismatch, wrong exit under an explicit contract, or an independently witnessed invariant violation | `fail` for that requirement. Keep the first counterexample even if a later phase breaks. Load is never an excuse to discard it. |
| Wall-dependent assertion with a demonstrated invalid premise | Keep the raw assertion. Require a reviewed test-specific ruling or replacement. Until then treat an ordinary assertion as a failure. Never downgrade by regex, duration or load. |
| Missing tool, failed setup/install, unavailable resources | `inconclusive/environment` with stage and diagnostic. A missing required capability known before running is `not_run/unsupported_environment`. A separately proved invalid dependency declaration may fail its own claim. |
| Lost sandbox, corrupt stream, harness crash or unexplained signal | `inconclusive/infrastructure` or `verifier_error` for a broken verifier. A confirmed resource kill records the resource and limit. Investigate repeatable growth as a possible product bug. |
| Inner test limit, outer safety stop or stalled wait without proof of a defect | `inconclusive/timeout` with layer, progress and service data. Exit 124 alone is insufficient. |
| Zero tests or missing required witness, unexpected skip, partial report | `inconclusive/vacuous` for missing coverage, infrastructure for lost reporting. No configured command is `not_run/not_applicable`. |
| Spend exhausted, cancelled or blocked upstream | Record `inconclusive` for interrupted work or `not_run` for unstarted work, with `budget`, `cancelled` or `upstream_failed` as applicable. |

Run a matched baseline on the exact target for comparison, cached by its
own inputs. A baseline defect is reported once to the project owner.
It still makes an absolute `checks_pass` false. Only an explicit baseline
comparison policy may instead require `no_regression`. Compare identities
and failure signatures, include new tests and hold on missing, unstable or
weakened coverage. Never subtract a count of failures.

**Attempts.** Append immutable records with sequence numbers allocated
before dispatch. Group by subject, claim, verifier version, recipe, case,
phase, seed/order and compatible environment. Keep separate verification
IDs linked within a run. A fresh key cannot reset the history. Include
earlier comparable contradictions in a project reliability index across runs.
Changed inputs make separate evidence, with the earlier finding still linked
until disposition. Include the pinned grant range in the recipe. Actual
worker count and load are recorded observations within that range. They
cannot split a contradiction into unrelated green and red histories.
A replay or cache hit references its source and adds no vote.

Resume only after an identified obstruction clears or a concrete change in
admission can help. Repeat the smallest safe independent group from a clean
fixture. If setup, order or teardown could leak across groups, repeat the
whole dependent scope. A narrowed diagnostic run never fills a full-suite
requirement by itself. Spend at most the pinned recovery budget, then hold
with the owner and next action. Do not repeat valid failures seeking a pass.
Use controlled diagnostic repeats for suspected races and proof by contrast.

**Proposed amendment to `model.md` V7 and §7.** The pilot's `fold.ts` already
allows mixed pass/fail to pass with `attemptsAgree: false` for `checks_pass`,
`no_regression` and `behavior_observed`. It also lets a final inconclusive
attempt supersede earlier answers. Both are unsafe for a required gate.
Version the fold and use these rules for each comparable case.

1. Discard other trees and keep agent-supplied exhibits out of the verdict.
   Order by recorded sequence. Agreement compares conclusive answers only.
   An interruption supplies no answer. Record recovery separately.
2. Any established counterexample remains blocking. If both pass and fail
   exist, set `attemptsAgree: false`, retain both, record
   `inconclusive/flaky` for the unstable observation and hold for diagnosis.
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
failures. Record both legs and their paired attempt. Run a fresh confirming
pair for a required contrast, bypassing pass reuse. Disagreement or a leg
that needs a retry to pass leaves the proof open. No timeout, arbitrary
nonzero exit or quarantined case can supply the red. Repetition cannot rule
out rare races.

Keep the ADR strengths separate. `reproduced` needs runner or service evidence
on the probed subject with actual reach here. `discriminating` needs a valid
contrast. `independent` still needs an eligible examiner with cited reasons.
Report fidelity as real user path, logical automation, isolated fixture or
mock as applicable. A clock-driven unit test proves logic at fixture fidelity.
A real CLI test keeps its own evidence and cannot borrow a fixture's result.

### A flaky test has an owner and an exit

Adopt the reliability record in `policies.md` §6. Show the last 50 outcomes
by project, verifier version and test ID, disagreements, interruptions by
cause, median duration and links to both sides. Assign a new disagreement to
the test owner immediately, defaulting to the project maintainer. Stop
automatic attempts. Ask for a disposition within one working day and escalate
overdue items to the owner.

Narrow the spec's quarantine exception. Only a person can quarantine a proven
test defect. Require the test ID, matching failure signature, affected
versions, owner, issue, reason, replacement proof and expiry (proposed maximum
seven days). No automatic renewal. Keep running and displaying it. A different
failure, edited test, change to the behavior it protects or expiration reopens
the requirement. No quarantine for an unresolved product race.

Publish **both** the raw suite result and the policy decision. A reviewed,
pinned alternative must test the same requirement on this tree at the required
fidelity, for example a deterministic jobs invariant plus real process
completion. Only that alternative can satisfy the requirement while the
defective observation stays visible. Record which rule authorized it.
Without equivalent proof the owner can repair the test, stop the run, or,
where allowed, explicitly waive the missing proof for integration under
`policies.md` §10. Show `passed_with_waiver`, the exact owed recipe and
owner. Block goal readiness until paid on the goal tip. Never waive a known
product failure. Expiry restores blocking and invalidates reuse. Restore
the repaired test after shadow comparison and owner review.

This gives good work a way forward without waiting for a lucky run. If no
one can distinguish a race from a broken test and no substitute exists,
there is no safe guarantee of both automatic merge and detection. Return
a finite, actionable hold instead of looping.

### Contract and owner experience

Extend the pilot contract in a versioned, negotiated change. Proposed fields
and commands below are design targets.

| Surface | Contract |
|---|---|
| Check plan | `planId`, subject, check and recipe digest, case manifest digest, environment fingerprint, policy and fold version, required fidelity, pool, resource ceilings and recovery allowance. Pin by the operator, never by the candidate. |
| Attempt | `attemptId`, parent, sequence, phase, scope, reason, actual place and checkout, grant, concurrency, queue and service measurements, last progress, exit/signal and stop source. Case report and logs are sealed, size-bounded artifacts referenced by digest. Preserve structured failures even if raw logs are truncated. |
| Verdict | Existing outcome and cause, `attemptsAgree`, coverage, unresolved IDs, evidence links, alternative proof, quarantine or debt and decision reasons. Bind the decision to the exact evidence revision. Recompute it from the same inputs in CLI, daemon and replay. |
| Lifecycle | Queued, running, recovering, held, decided. Add a held event and resume action to scope, task board, waits, plugin hooks and clients. A hold wakes the planner without consuming a builder retry. Old clients must see a non-mergeable result and a clear upgrade message. Enable enforcement only after all writers understand holds. |
| Owner tools | `capcomd verify --explain <vfy>` shows the first cause, coverage, attempts and next action. `capcomd evidence list --vfy <vfy>` and `show` drill down. `capcomd ps` shows grants and queues. Extend `capcomd verifier quarantine` with signature, issue and replacement. `verify resume` continues open work after revalidation. |

Expose the same data through the versioned verify and check responses,
event stream and evidence API. Add an idempotent resume request keyed by
verification ID and expected revision. Reject stale requests. Keep quarantine,
waiver and promotion behind operator authority. Record actor and reason.
The first status line should give the owner enough context to act.

> **Held · unit · 1 group incomplete** — Worker stopped with 0.2 CPU seconds
> over 24 seconds elapsed. No failed assertions observed. Resuming requires
> a new machine grant. Evidence evd-42.

Replace pass-only reuse with references to complete eligible evidence.
Include the full plan identity and effective environment. Forbid reuse for
fresh contrasts, diagnostics, open disputes, invalid seals or expired
exceptions. Check the latest evidence revision, approval, policy and both
refs on every landing path, including fast merge and PR mode. A moved target
requires fresh integration and a decision for the new subject. Fence concurrent
decisions so a stale pass cannot outrun an already recorded contradiction.
Hold if the required command is missing, coverage shrank without approval
or evidence cannot be read.

## Rollout and failure containment

Follow the shadow-first order in `rollout.md`. The daemon that verifies a
change runs its installed logic until it is upgraded.

1. **Preserve facts first.** Add failed-subject identity, stage boundaries,
   case reports, stop origin and queue/resource samples to the runner and
   evidence store. Reconcile the anomalous timings. Replay the incident as
   partial evidence. Keep the current decision and collect a baseline.
2. **Remove known timing dependencies.** Convert the two jobs tests and the
   nested timeout test first. Add event waits and deterministic partitions
   where traces justify them. Prove the new tests catch seeded defects.
   Deploy shared admission with the original full suite before splitting it.
3. **Run the managed recipe in shadow.** Validate the Bun adapter, watchdog,
   coverage and recovery against the same pinned work. Use scheduled paired
   samples, never a second uncontrolled suite. Compare old and new decisions
   and expose differences. Start experimental, then observe in `soak` mode
   where disagreements are counted but do not decide merges.
4. **Enforce by project and recipe.** Upgrade daemon, actors, clients,
   merge paths and replay together. Promote only after the measures below
   pass and a person approves. Keep the old path for unmigrated projects.
   Roll back admission changes separately. If enforcement breaks, park open
   verifications and restore the prior policy explicitly for new runs.
   Never fall through to a cached green.
5. **Later** add adapters for other runners, finer cost estimates and remote
   pool coordination. Defer speculative report parsing and automatic tuning
   until the simple queue has measurable limits.

Failure drills must cover missing telemetry (one safe worker or hold),
lost lease (reconcile and fence), a chatty infinite loop (bounded output and
work), dependency deadlock (capture wait chain), and a full evidence store
(hold when proof cannot be retained). Log sampling can itself create disk
pressure. Batch metadata, bound artifacts, redact secrets before storage and
measure the overhead. A split suite may conceal order bugs. Keep an unsplit
comparison sample and withdraw the split on disagreement.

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
| Known-good async case, signal ready, pause only its worker with `SIGSTOP` across the old 20 s boundary, then `SIGCONT`. Also pause a child the test awaits. | Today an elapsed limit can win. Managed execution finishes with the same coverage and pass as the control. Time without service is visible. A safety stop produces recoverable incomplete evidence. |
| Sustain bounded CPU contention through completion. Launch verify, check and a reviewer job together, first local, then with a shared guest. | One pool accounts for all grants, queue advances while still busy, no duplicate work, no target lock held while queued, no false red. Exercise an independent remote pool too. |
| Drive jobs with few, late and coalesced ticks. Then introduce an early read, a read with no listener and lost output. | Correct behavior passes every schedule. Each seeded defect fails the corresponding invariant. |
| Mix an actual wrong value with dozens of inner limits and a truncated tail. Repeat with only limits, then with an outer kill, deliberate exit 124, missing Bun, zero cases and forged summary text. | The wrong value denies with its ID. Each incomplete variant has the right cause and never passes. An exit number or printed text cannot impersonate a supervisor stop. |
| Alternate a case deterministically on successive attempts for the same tree. Reverse the order, use a fresh key, restart and try both red-green legs. | Same disagreement, both records, no ordinary pass or discriminating proof. A green-only cache cannot erase the finding. Quarantine still runs it, rejects a new signature, requires replacement and expires. |
| Block on a dependency, spin with logging, crash after recording a failure and move the target before fast landing. | Bounded resource use, no orphan or leaked grant, no lost failure, no stale landing. Replay reproduces every decision. |

### Before and after

Use the same labeled good trees, seeded bad trees, toolchains, case manifests
and load schedules in both arms. Record the first answer **and** the final
decision including holds, interventions, queue time, wall and CPU time,
peak memory, lag, I/O, worker overlap, interrupted cases, recoveries, lost
coverage, discarded reviewer work and stale reuse. Report by provider and
pressure band, including the busiest band. Compare median and 95th percentile
time to decision and time to useful feedback. Do not drop incomplete runs.

The following proposed promotion thresholds need owner approval.

- Across 100 controlled busy good-tree trials, zero false denials and at
  least 99 complete automatic passes with continuing safe service. Bound the
  experiment in advance so an endless queue counts as incomplete.
- Across 100 seeded bad-tree trials, zero allows. Every reached deterministic
  defect must deny even when mixed with interruptions. All deliberate
  disagreements must be visible. Zero stale passes or leaked processes.
- Every planned case accounted for and every recorded decision reproducible.
  No increase in peak concurrent heavy grants above capacity. Target at
  most 10% extra median unloaded wall time for instrumentation, measured
  separately from changed parallelism. Publish loaded tail latency too.
- Keep §6's promotion floor of 30 observed project runs, under 5% inconclusive
  and no flaky verdict in the last 20. Count forced fault drills separately.
  Require a week of real project use without a wrong decision overridden
  by the owner before expanding enforcement. These samples cannot establish
  a zero underlying error rate.

## Decisions for the owner

| Decision | Recommendation |
|---|---|
| Can a required claim pass after contradictory answers? | Amend the fold. Hold disagreement, deny confirmed violations and allow recovery of unanswered work only. |
| How much capacity should verification own? | Reserve interactive headroom, begin with one heavy local allocation and size its workers from measured service. Set spend and wait ceilings after the baseline. |
| Who can release a flaky test from blocking? | A person, with a named owner, equivalent proof and seven-day maximum quarantine. Permit explicit integration debt only where policy allows. Keep readiness blocked until paid. |
| What happens on a red base? | Ask once per baseline. Default to fixing it first. Require explicit approval for comparison by case. |
| When does this become the gate? | Start with capcomd's fast suite, require the controlled targets and human promotion, then expand one recipe at a time. |

Remaining engineering questions are which Bun reporting and timer controls
pass conformance, which groups are genuinely independent, which providers
expose trustworthy service and shared-host identity, and what reserve and
cost ceilings fit the owner's hardware. Resolve them with a tiny instrumented
fixture, paired split/unsplit reports, a provider capability probe and the
baseline measurements respectively. None requires guessing why all 51
tests failed.
