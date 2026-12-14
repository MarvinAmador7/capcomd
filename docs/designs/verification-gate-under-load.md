# Verification on a busy machine

Design for capcomd · 14 December 2026 · Proposed

**Let the operating system share the CPU.** capcomd limits how much work it
starts, runs checks at background priority and waits for their answers. A
busy machine may take longer. Its activity is never an input to the gate.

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
2. Never sense how busy the Mac is. Bound capcomd's own work with fixed
   slots and background priority. Stop suspected stalls only after both
   output and the check's own CPU time stop advancing for a period learned
   from that project and check. Use a separate project-specific outer cap
   even for a spinning process. Either stop means **could not finish**,
   never failure or flakiness.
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
   the named check, resolved command, test discovery rules, applicability,
   expected cases, dependencies, toolchain, runner and policy versions.
   Identify the provider, checkout, supported launch options and static limits.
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
   process exit, signal, stop initiator and last completed step. Keep redacted
   output as an artifact. Printed text is diagnostic, never trusted control
   data. Validate counts, sequence, case identity and exit against the plan.
   Missing or contradictory data leaves work open.
4. Require a conformance check for Bun 1.4.3 before promising this adapter.
   Verify that the chosen runner can expose those events and run managed
   cases without an independent elapsed-time verdict. Check the global
   flag, per-case overrides, hooks and helper deadlines separately. A live
   outer supervisor cannot rescue a test that Bun has already aborted.
   Migrate all these layers in a group before enabling recovery. If necessary use an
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

### Learn how this check runs

The supervisor needs two histories. A long, silent compile and a chatty
test suite of the same duration have different normal pauses. The primary
stop uses the check's pauses. The backstop bounds the entire execution.
Neither can supply an answer about the code.

**What is available today.** In this checkout, `runVerify` reports
`timings.checksRunMs`. Standalone `check` reports `checksMs` and
`slotWaitMs`. Its outer measurement includes the slot wait. In the pilot,
`src/verification/verifiers/command.ts` records `durationMs` after subtracting
any supplied `queuedMs`. The caller need not supply it. The pilot store
keeps sealed records per run. No existing field gives normal output gaps.
Use old durations only where identity, execution boundaries and fresh
success can be proved. Never infer gaps from a final output excerpt.

**Project data.** Build a derived history index over verified evidence.
Key it by project, named check, resolved recipe including setup, runner
and reporting versions, execution place and fixed concurrency profile.
Separate a full run from a subset, baseline overlay or diagnostic recipe.
Keep the subject tree in every sample, but share timing history across
compatible revisions. A new recipe, toolchain or incompatible workload
starts a new history. Give the project a policy revision key to reset a
history explicitly. Never borrow another project's data.

Record every attempt's actual elapsed execution, from dispatch after the
slot grant through teardown, plus stage boundaries and output activity.
For recovery that runs a smaller scope, select that scope's own history.
Do not train full-check timing from a recovered fragment.
Exclude queueing, review and client waits. Use a monotonic clock with a
recorded clock domain. Count only distinct, complete, fresh successes with
the required coverage and trustworthy timings in this history. Exclude
failures, interruptions, cancelled runs, cache hits, duplicate deliveries,
agent reports, unverifiable intervals across restarts and synthetic drills.
Record a reused pass explicitly. Never mistake a short cache lookup for
a successful execution. Keep the history reconstructible from evidence.

For each independently supervised process group and phase, collect gaps
between actual output events, including the initial and trailing gaps at
launch and completion. A silent phase contributes its whole duration.
Store each successful execution's longest gap for that phase. Define
`Q`, its typical quiet interval, as the median of those longest gaps. That
weights each execution equally and avoids treating the gap between two
lines of verbose output as the time a compiler may legitimately be quiet.
This is deliberately conservative. A silent interval can include useful
CPU work. Check CPU progress separately before stopping. An opaque command
has a single group. If timestamps are missing or too coarse to establish a
positive gap, that sample cannot teach `Q`.

### Project policy and first use

Extend the base-pinned policy in `.capcomd/verify.json` (pilot
`src/verification/policy.ts`) with per-check execution settings. These
settings are proposed. The owner can override them without changing the
candidate. Snapshot the resolved values, source, history revision, eligible
sample IDs and counts before starting. Recompute only for future executions.
A replay uses the original snapshot. Reject invalid values visibly.

| Owner policy parameter | Proposed default and reason |
|---|---|
| `minSuccesses` | **3** distinct qualifying executions for each estimate. This is the smallest sample whose median resists a single extreme result. It is a starting policy, not statistical assurance. |
| `unknownProjectCap` | **24 hours** of execution, explicitly labeled **unknown project**. This permits an unattended day of work while bounding an abandoned process. It is a configurable resource allowance, with no claim about typical duration. |
| `quietIntervals` (`N`) | **2**. Allow a second entire typical pause beyond the first before interrupting. Validate against real successful gap traces during shadow operation. A project can explicitly disable the early stop for a phase that lacks reliable signals. |
| `capMultiple` | **4**. Allow the typical duration plus three such durations of slack, keeping an outer bound even when output or CPU never stops. This margin is a policy choice to calibrate in shadow. |
| `capFloor` | Default to the longest qualifying success in the current history, so the estimate never falls below a demonstrated completion. An owner can supply a duration instead. |
| `absoluteCap` | Unset by default so the project learns. A positive explicit duration takes precedence, including on the first run. |
| `historyScope` | All retained records in the current compatible history by default. Only qualifying successes train estimates. This avoids an arbitrary age or sample cutoff. A project can pin a narrower scope after measuring drift. |

These are owner-editable defaults, not constants in the runner. **Calibration
before enforcement** must replay representative project histories, including
silent stages and long successful runs, against the proposed margins. Report
which successes would have been interrupted and how long deliberately
stalled fixtures would have occupied a slot. Adjust the policy or keep the
check in shadow if the trade-off is unacceptable. For a new project with no
samples, validate the fallback and override path with synthetic traces first.

**Cold start.** With no explicit cap and fewer than `minSuccesses` usable
durations, print “unknown project” with the effective fallback, sample count
and policy source. Record the real duration even on the first interruption.
Once the minimum is reached, use the project estimate on the next execution.
For a phase without enough gap history, leave the quiet stop off for that
phase and rely on the outer cap. Thus older valid durations can establish
the cap before output history exists. If the fallback keeps cutting off a
legitimate check, show the missing history and the override path. A stopped
attempt gives only a lower bound. It cannot teach the gate a successful
duration. An explicit project override or a fresh, qualifying completion is
needed to escape that situation.

**History can be wrong.** A new legitimate slow path can keep hitting a
limit trained on earlier successes. Show the phase and samples behind that
stop. Allow a project to reset that history or change its margins on the
next plan. Conversely, an unusually long success can inflate the default
floor. Show which run set it. Never lengthen a limit merely because a
candidate ran out of time. A policy edit changes the conditions of the
next attempt, never the verdict on the old one.

### Stop rules and recovery

**Primary stop for a suspected stall.** Track each active group and its
descendants separately. Start a silence window at phase entry with a
snapshot of cumulative CPU time for the group's own processes. Reset on
actual stdout or stderr bytes, a trusted progress event such as a case
completion or child transition, or an increase in their cumulative CPU
time. Supervisor messages and unrelated workers do not count. No OS load
counters, run-queue probes, CPU shares or lost-time estimates are involved.

When the window reaches `N × Q`, drain pending output and events, check
for completion and read the group's cumulative CPU again. If it advanced,
start a fresh window. If no progress of any kind occurred throughout the
window, stop the affected work as suspected stuck. A timer only schedules
this recheck. It cannot decide the result alone. Preserve exited children's
CPU accounting and distinguish process generations. If accounting is
unavailable, incomplete, reset or ambiguous, disable this early stop for
the affected interval. Never equate an unreadable counter with no CPU work.
No fixed polling interval, per-test clock or additional grace is required.

A worker that never gets scheduled and a deadlock can look identical.
Process state and wait chains can help explain a suspected stall but cannot
prove a defect. A controlled test that demonstrates a forbidden state can.
A silent spin, a noisy loop or an active sibling within an opaque group may
prevent the early stop. That is why the separate cap remains necessary.

**Outer stop.** Let `D` be the median qualifying execution duration. In
learned mode use `max(capFloor, capMultiple × D)`. Apply the override and
cold-start rules above. The cap covers setup through teardown. Output,
case starts, worker replacement and client reconnects never extend it.
Persist the boundary across actor calls and restarts. If clock continuity
cannot be established, report an infrastructure interruption. Check for
already completed work before issuing a stop. If both stops are due, use
the earlier boundary and give the absolute cap precedence on a tie.

For managed recipes this replaces the existing `CAPCOMD_CHECKS_TIMEOUT_MS`
default and nested shell and provider deadlines. Surface a legacy explicit
setting during migration and translate it only when deliberately adopted
as project policy. Remove Bun's `--timeout=20000`, per-case overrides,
hook and helper timers as correctness mechanisms. Merely omitting the flag
may leave an implicit runner timeout. Require demonstrated timer-free
event waits before enforcement. Pass the same outer boundary to providers,
renew leases and use resumable actor calls. A shorter mandatory provider
limit is a capability gap, never an extra functional test.

**Both stops mean could not finish** (`inconclusive/timeout`). Record
`quiet_stall` or `absolute_cap`, the policy snapshot, last progress, CPU
advance status and unfinished cases. Reap descendants and release grants.
Preserve completed independent work and every witnessed failure. Stopping
never creates a failure, disagreement or repair task by itself. A later
completion supplies the missing answer. A new execution needs a new record.
Cancellation and lost infrastructure retain their own causes.

### Fixed slots and background priority

**One admission path.** Extend the slot that standalone `capcomd check`
already takes. `src/merge/check.ts` passes `beforeRun` to `runTests`.
`src/actors/verifier.ts` supplies `checkSlot`, which calls `holdSlot` in
`src/providers/capacity.ts`. Make that admission step common to actual
execution, after reuse and command selection. Apply it to direct verify,
merge rechecks including PR mode, baseline runs, both red-green legs,
repair proofs and reviewer work. A cache hit consumes no slot. Keep one
queue across runs, including worker tests that capcomd launches. capcomd
neither inventories nor limits commands started independently.

This replaces the host load threshold and backoff in the pilot's
`environments.md` §6 for functional checks. Retain named locks for
exclusive resources. The only activity relevant to admission is which
of capcomd's own slots and locks are occupied and who is next in line.

**Fixed size from project and machine data.** At registration read the
declared core count or virtual CPU allocation `C` and memory slots `M`.
Clamp the project's declared file parallelism to `C` to get `W`. Use
`min(floor(C / W), M)` simultaneous heavy slots, fixed across runs until
configuration changes. Pass `W` explicitly and keep nested concurrency
within the declared allocation. Never tune from execution speed.

- **Owner policy.** `workers` defaults to the parallelism explicitly
  declared by the pinned project recipe. If unspecified, use serial
  execution, the minimum nonempty allocation. No inherited suite-wide
  guesses. For capcomd, make the intended parallelism project data when
  migrating the script. Before adopting a higher value, measure the
  worker group's peak memory in isolated project fixtures and verify
  that the static allowance fits the group.
- A heavy job occupies one of those places **and** one existing memory
  slot, acquired atomically. Ordinary agents still count against the same
  memory budget. A reviewer takes the same grant before starting. Its
  managed test inherits that grant within its limits. Serialize nested
  jobs or queue them after yielding the parent grant. Never double-charge
  a reviewer or let it start a second independent suite on one grant.
- For This Mac use `hostMemTotal` and the configured per-agent memory.
  Docker uses its configured memory total. Use `agentSlots` to divide the
  budget by the per-agent allowance, rounding down. Its minimum of one
  slot permits serial progress. If even the declared minimum cannot fit,
  report incompatible configuration before dispatch. Apply a machine-wide
  parent limit to local guests and a separate limit to each guest. A
  remote machine has its own capacity. If an agent cap is disabled, still
  apply the heavy limit from the declared budgets. For unknown capacity,
  the owner policy default is serial admission and execution, the smallest
  runnable option. Record that fallback. Count only capcomd's own work.
- Queue requests fairly across runs. Replace the standalone slot wait
  cutoff with a durable, cancellable queue. Hold no target lock while
  queued. A waiting agent must yield scarce capacity before a dependent
  check starts. Park or stop the parent's machine before returning a
  memory slot that it still occupies. Reconcile leases after a
  restart, reject stale completions and release grants in cleanup. Give
  each execution unique temporary paths. Recheck both refs before landing.

Memory differs from CPU scheduling. Sharing CPU usually lengthens execution.
Several large working sets can force memory pages to disk (swap), exhaust
memory or cause the OS to terminate a process. Background priority does
not bound memory use. Keep the existing static memory allowance, including
the host deduction, without polling free memory or swap. Record a confirmed
out-of-memory kill as an interruption. A product memory defect still needs
direct evidence. A static budget reduces risk without guaranteeing safety.

**Launch policy.** On macOS launch capcomd's check and test process trees
using [`taskpolicy -b`](https://man.freebsd.org/cgi/man.cgi?manpath=macOS+26.7&query=taskpolicy&sektion=8)
where available. This requests Darwin background scheduling. Keep the daemon,
supervisor and interactive clients at normal priority. On Unix systems with
[POSIX `nice`](https://www.man7.org/linux/man-pages/man1/nice.1p.html),
use `nice` with its platform default positive increment. This owner policy
default delegates the adjustment to the platform without guessing a value.
It requests lower CPU priority and lacks Darwin's other background policies.
Apply priority once at launch in
the actual execution environment, including inside a guest. Lowering the
host client's priority alone cannot set a remote worker's priority.

Choose the supported launcher before running the command. Where neither
facility is available use the provider's background option or report
`priority: unsupported` and retain the static limits. Record requested and
applied priority separately. Never rerun a command merely because a wrapper
failed ambiguously. The OS decides who runs next. Foreground apps get
preference, checks may take much longer, and no minimum CPU share is promised.
The cost of this simplicity is that a fixed allocation may leave cores idle
or keep more jobs active than is ideal. A starved but correct check could
trigger the same quiet stop as a deadlock. Both leave missing evidence.
Neither licenses a guess about the code.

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
| Learned quiet stop, absolute cap or legacy inner timeout | `inconclusive/timeout` with stop source and last progress. Silence without reliable CPU accounting cannot trigger the quiet stop. Exit 124 alone is insufficient. |
| Zero tests or missing required witness, unexpected skip, partial report | `inconclusive/vacuous` for missing coverage, infrastructure for lost reporting. No configured command is `not_run/not_applicable`. |
| Spend exhausted, cancelled or blocked upstream | Record `inconclusive` for interrupted work or `not_run` for unstarted work, with `budget`, `cancelled` or `upstream_failed` as applicable. |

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
until disposition. Pin concurrency and deterministic event schedules
in the recipe. Elapsed time, priorities, queue position and process
diagnostics cannot separate contradictory answers or change a verdict.
A replay or cache hit references its source and adds no vote.

**Recovery policy.** Queue unfinished work on the next eligible slot.
`automaticRecoveries` defaults to **1 per interrupted scope**. This is an
owner policy choice that gives a transient interruption a fresh execution
while bounding repeated stops. Persist the debit across resumes and new
verify keys. Once exhausted, hold until the obstruction changes or a new
policy or plan supplies an explicit allowance. A new key alone cannot
reset it. Do not retry a known impossible provider limit.

Repeat the smallest safe independent group from a clean fixture. If setup,
order or teardown could leak across groups, repeat the dependent scope.
A narrowed diagnostic run never fills a full-suite requirement by itself.
Do not repeat valid failures seeking a pass. Use controlled diagnostic
repeats for suspected races and proof by contrast.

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
bypassing pass reuse. Disagreement or a leg
that needs a retry to pass leaves the proof open. No timeout, arbitrary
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
| **Could not finish.** The worker was stopped before it answered, with no counterexample. | Record the interruption and its cause. Queue the unfinished work for another slot. Even repeated timeouts followed by a pass contribute zero disagreements and create no flake task. |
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
`queued → diagnosing → repairing → reviewing → proving → landed → closed`.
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

**When no worker or independent reviewer is available**, the daemon keeps
the task queued with the exact reason, releases idle slots and wakes the
planner when an eligible agent or slot becomes available or a budget
changes. Give older repair tasks a fair turn within the same fixed limits.
A waiting task must release its worker before review so a one-worker run
can admit a different reviewer agent.
Continue independent work. Do not consume builder retries or spawn duplicate
repairs. If no agent is eligible or the work allowance is exhausted, report
`blocked_on_repair` with the missing resource and retain the resumable
task. The test always counts. Neither elapsed time, a waiver nor a
person's approval can clear the conflict.

The way forward is an automatically repaired and reverified tree. Without
an eligible agent, a reproducible fix or a chance to run, progress cannot be
guaranteed. End the wait explicitly in that case. Never turn lack of capacity
into a pass or a defect attributed to the waiting change.

### Contract and owner experience

Extend the pilot contract in a versioned, negotiated change. Proposed fields
and commands below are design targets.

| Surface | Contract |
|---|---|
| Check plan | `planId`, subject, check and recipe digest, case manifest digest, environment fingerprint, policy and fold version, required fidelity, fixed slots and workers, timing policy and history snapshot, replay schedules and recovery allowance. Pin by the operator, never by the candidate. |
| Timing | History key, eligible records and counts for duration and each phase, quiet gap summaries, effective stall interval and absolute cap, override or fallback source, clock domain and accounting capability. Explain the calculation in status and replay. |
| Attempt | `attemptId`, parent, sequence, phase, scope, reason, actual place and checkout, slot, worker count, priority, queue and execution durations, replay inputs, last output and CPU advance, accounting gaps, exit/signal and stop source. Case report and logs are sealed, size-bounded artifacts referenced by digest. Preserve structured failures even if raw logs are truncated. |
| Verdict | Existing outcome and cause, `attemptsAgree`, coverage, unresolved IDs, evidence links, repair ID, blocking condition and decision reasons. Bind the decision to the exact evidence revision. Recompute it from the same inputs in CLI, daemon and replay. |
| Repair | Issue key, generation, task ID, linked verifications, state, worker and reviewer IDs, red evidence, patch tree, planned and completed attempts by condition, landing and closure evidence. Emit creation, assignment, blocked, proof, closed and recurrence events. |
| Lifecycle | Queued, running, recovering, held, decided. Add a held event and resume action to scope, task board, waits, plugin hooks and clients. A hold wakes the planner without consuming a builder retry. Old clients must see a non-mergeable result and a clear upgrade message. Enable enforcement only after all writers understand holds. |
| Owner tools | `capcomd verify --explain <vfy>` shows the first cause, coverage, attempts and next action. `capcomd evidence list --vfy <vfy>` and `show` drill down. `capcomd ps` shows grants and queues. Show the linked task, agent availability and stability counts in `capcomd task list`. `verify resume` continues open work after revalidation. |

Expose the same data through the versioned verify and check responses,
event stream and evidence API. Add an idempotent resume request keyed by
verification ID and expected revision. Reject stale requests. Expose no
repair action that marks a required case optional or clears a hold by hand.
Record the actor and reason for each transition.
Use the same progress fields in the CLI, status API and desktop app.
Show “waiting for a check slot” with queue position before launch.
Once launched, show the last milestone and any explicit child wait.
When a background worker is runnable and awaiting its next turn, show
“waiting for CPU” as a scheduling status. If the provider cannot tell,
say “running in background” with the last known step. Never infer CPU
starvation from a quiet log. These labels are diagnostic only.

> **Running · unit · waiting for CPU** — Background priority. Last event
> was a file start. Unknown project. Using the policy fallback while
> successful runs accumulate.

> **Held · unit · could not finish** — No new output or CPU progress
> across the learned quiet window. Automatic recovery allowance spent.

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

1. **Preserve facts first.** Add failed-subject identity, execution and
   queue boundaries, case reports, per-phase output gaps, process-group CPU
   advances, accounting gaps and stop origin to the runner and evidence
   store. Reconcile the anomalous timings. Import only comparable
   successes. Replay the incident as partial evidence. Keep the current
   decision while collecting a baseline.
2. **Remove known timing dependencies.** Convert the two jobs tests and the
   nested timeout test first. Replace the per-test clock with event waits
   and verify that runner defaults cannot reintroduce it. Move the global
   command deadline into the pinned project policy. Prove that the
   converted tests catch seeded defects.
   Use the same red-first worker and independent review process for these
   clock defects as for other fixes. Wire all execution paths into the
   existing slot service and test background launch with the original suite
   before splitting it. Roll out the launcher alongside the managed runner
   so legacy per-test clocks cannot punish lower priority.
3. **Run the managed recipe in shadow.** Validate the Bun adapter,
   background launch, missing-counter fallback and recovery. Compute
   both stops without killing work. Replay the first-run transition and
   historical traces in order, predicting each execution only from earlier
   evidence. Compare predicted stops against eventual successful answers
   and injected stalls. Exercise repair deduplication, independent review
   and stability proof on disposable projects.
4. **Enforce by project and check.** Upgrade the daemon, actors, clients,
   landing paths and replay together. Enable durable repair and automatic
   re-verification before switching on holds. Retire overlapping deadlines
   for managed recipes. Activate the pinned outer policy when the provider
   and fallback drills pass. Enable the primary stop per phase only when
   its history qualifies and shadow validation passes. Keep the old path
   explicit for unmigrated projects. On regression, suspend the suspect
   stop, preserve open evidence and roll back for new executions. Never
   fall through to a cached pass.
5. **Later** add adapters for other runners and providers. Keep their
   admission rules static and their priority capability explicit.

Drill missing or corrupt history, changed recipes, incomplete CPU
accounting, process replacement and a restart at the stop boundary. Compare
a silent compiler advancing CPU, a starved child, an idle dependency, a
noisy loop and a silent spin using recorded or synthetic process events.
Advance a virtual supervisor clock to the learned boundaries. Incomplete
work must remain inconclusive under every stop source. Also exercise missing
priority tools, unknown capacity, a lost lease and a full store. Verify
conservative fallback, bounded redacted logs and reconciliation. Compare
split and unsplit runs under pinned orders and withdraw a split that
changes answers.

Crash the daemon between recording a hold and adding its task, during lease
takeover and after landing before closure. Replaying each event must leave
one active repair, reject stale completions and wake each waiting check
once. Exhaust worker slots and reviewer eligibility separately. The planner
must release idle resources, show the blocked stage and resume on a capacity
event. Simulate two repairs that would wait on each other and verify their
combined fix passes both proof plans without excluding either test.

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
| Start with empty history. Add qualifying successes up to and across the configured minimum. Mix in duplicates, cached passes, incomplete runs, queue delay and a different project. | Only fresh comparable successes count. The labeled fallback gives way to the calculated cap on the next execution. Gap history matures independently. An explicit override wins. |
| Replay distinct short and long checks. Change recipe revision, corrupt history, remove gap records and restart mid-check. | Each derives its own median and floor. Incompatible history cannot leak across checks. Missing data selects the documented fallback. A resumed attempt retains its snapshot and boundary. |
| Supply a history with an extreme successful duration, then introduce a slower legitimate phase. Change the floor, multiplier and quiet policy independently. | The explanation identifies the sample setting the floor. The interrupted run cannot train either estimate. A new policy applies only to future plans. A later completion can train compatible history. |
| Withhold output while the child consumes CPU. Separately emit output without CPU advances. Then withhold both across the learned window. | Either signal prevents an early stop. Only confirmed joint inactivity triggers `quiet_stall`. Drain a last-moment completion before interrupting. Unknown accounting disables early stopping. |
| Simulate a silent spin, a noisy loop and a provider with no group CPU counter. Advance to the absolute boundary, including in unknown-project mode. | Even constant activity cannot reset the outer cap. Each stop is `inconclusive/timeout`, with no flake task. Exhaust the configured recovery allowance and check for a resumable hold. |
| Pause a known-good worker and an awaited child at barriers. Release before the learned stop. Repeat holding through that stop. Test the former per-case limit independently with the runner's clock. | With no per-case timer, the first run gives the control answer even past the old limit. A confirmed stop in the second leaves unfinished work, never a defect. |
| Queue check, direct verify, merge recheck and reviewer on a fixture with declared cores, recipe parallelism and memory. Vary which constraint binds. | Check the computed slot limit, memory accounting, serial fallback, nested grant reuse, release and queue order. No target lock is held while queued. |
| Trace launch on macOS and inside a Unix guest. Simulate missing launchers. Feed the same case events at different speeds with different process states. | Background priority applies to checks and their workers. The supervisor remains responsive. Fallback is visible. CLI, status and app distinguish queued, waiting for CPU, child wait and unknown state. Diagnostics never change the answer. |
| Make access to machine activity counters fail the scenario. Vary elapsed durations within both stop boundaries and replay the same completed evidence with different diagnostics. | Zero attempted reads. Identical admission with the same slot occupancy, identical verdicts and identical repair routing. |
| Drive jobs with few, late and coalesced ticks. Then introduce an early read, a read with no listener and lost output. | The old count assertion triggers a clock repair even without contradictory answers. The corrected test passes every valid schedule and catches each seeded defect. |
| Replay legacy records mixing an actual wrong value with dozens of inner limits and a truncated tail. Repeat with only limits, then with an outer kill, deliberate exit 124, missing Bun, zero cases and forged summary text. | The wrong value denies with its ID. Each incomplete variant has the right cause and never passes. An exit number or printed text cannot impersonate a supervisor stop. |
| Alternate a case on the same tree with identical inputs. Reverse the arrival order of the reports, use a fresh key, report concurrently, restart and try both red-green legs. | One linked repair, both answers retained, no pass or contrast proof. Every run still includes the case. Waiting longer, removing it or supplying only green reruns cannot clear the hold. |
| Use a barrier to invert two callbacks. Pass in one order and fail in the other. | Replay the failing order exactly. The other pass cannot clear the defect or create a same-input flake. Repair the product and preserve the assertion. |
| Withhold the worker, then the reviewer. Restore capacity, interrupt a proof slot and fail the last seeded attempt. | No duplicate task or self-review. Resume the missing slot. Reject the failed revision even if the next run passes. No task closes on a worker's report. |
| Land a valid shared repair with two changes waiting. Repeat with a candidate-only repair, move the target during proof and trigger a recurrence after closure. | Require every planned pass, full checks and independent review on the exact landed tree. Both waiting changes get fresh verification. The combined repair needs no prior merge. Stale evidence cannot close a task. Recurrence creates a linked generation. |
| Block on a dependency, spin with logging, crash after recording a failure and move the target before fast landing. | Bounded resource use, no orphan or leaked grant, no lost failure, no stale landing. Replay reproduces every decision. |

### Before and after

Use the same labeled good trees, seeded bad trees, toolchains, case manifests
and deterministic event schedules in both arms. Record the first answer
**and** the final decision including holds, interventions, queue time,
execution duration, grant counts, worker overlap, launcher choice,
interrupted cases, recoveries, lost coverage, discarded reviewer work and
stale reuse. Compare the median and full distribution of time to useful
feedback and decision by provider and recipe, including incomplete runs.
Also measure history eligibility, fallback use, predicted false stops,
actual stops by source and how often recovery finishes the work. Use
duration to supervise execution and describe cost, never to infer correctness.
Measure repair queue age, time to a reviewed fix and to release each waiting
change, duplicate dispatches, missing agents, false flake classifications,
proof failures and recurrences after closure.

### Acceptance for enforcement

**Required invariants.** Cover every row of the scenario matrix for each
supported provider capability profile. The number of trials comes from
the project manifest, distinct event schedules and policy repetitions.
Every completed good case must produce the control answer. Every reached
deterministic defect must deny, including mixed reports. Every injected
stop leaves missing coverage open. No false flakes, skipped requirements,
overbooked grants, leaked processes, stale passes or duplicate active
repairs. All eligible waiting changes resume after the verified repair.
Replay must reproduce every recorded decision. Test both the supported
priority launcher and the explicit fallback.

**Calibration required before enforcement.** Replace the pilot's generic
promotion counts and rates with a project-specific validation plan. Cover
the project's distinct setup, execution and teardown phases, reporting
modes and known incidents. Reserve later successful traces for validation,
separate from the traces used to set the margins. Extend shadow collection
until each required pattern has qualifying examples. Replay at each boundary
and compare completion, recovery cost and wait distribution against the
original records. A false stop on a reserved success requires investigation
and recalibration before enabling that stop. Missing history keeps the
unknown-project fallback visible. Missing quiet traces keep the early stop
off. New projects can use the validated fallback while gathering evidence.
A passing sample cannot prove a universal error rate.

## Owner decisions and remaining choices

| Decision | Status or recommendation |
|---|---|
| Can a required claim pass after contradictory answers? | **Decided.** Hold disagreement, deny confirmed violations and allow automatic recovery of unanswered work only. |
| How should checks share the machine? | **Decided.** Fixed slots from cores and the existing memory budget, shared with standalone check, plus background priority. Only capcomd's own work is bounded. No sensing or adaptive sizing. |
| What can stop a slow check? | **Decided.** Joint silence and no own CPU progress for a project-learned window first, with a project-derived or overridden absolute cap as backstop. Both mean could not finish. |
| How should first use and margins work? | Pin the owner policy defaults above. Label unknown-project runs, learn from successful evidence and validate margins before enforcement. |
| How is a confirmed flake resolved? | **Decided.** A worker repairs the test or product, an independent agent reviews it and the daemon verifies stability and closes the task. No human assignment, skipping or expiry. The original disagreement stays recorded. |
| How much stability evidence is enough? | Use the reviewed, issue-specific replay plan and policy repetitions, then the full gate. Calibrate with recurrence evidence. |
| What happens on a consistently red base? | Default to fixing it first. Require an explicit policy for comparison by case. A flaky baseline always follows the repair process. |
| When does this become the gate? | Start with capcomd's fast suite, require the controlled targets and project-level promotion, then expand one recipe at a time. |

Remaining engineering questions are which Bun reporting and timer controls
pass conformance, which groups are genuinely independent, which providers
support background launch and trustworthy group CPU accounting, and
which history boundaries distinguish genuinely different workloads. Use
instrumented fixtures, paired suite reports, provider conformance tests
and replay of the project's own successful records respectively. None
requires guessing why all 51 tests failed.
