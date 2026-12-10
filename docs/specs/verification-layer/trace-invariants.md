# Trace invariants: run conformance monitors

Status: proposed. This file is about verifying **the run**, not the change. A violated invariant is a finding
about capcomd or an agent's conduct. It never fails a change's verification by itself.

## 1. What exists (observed)

- A run's events are an ordered log. The kernel event types include `VERIFY_STARTED`, `VERIFY_PASSED`,
  `VERIFY_FAILED`, `MERGED`, `MERGE_FAILED`, `AGENT_ASKED`, `AGENT_ANSWERED` `[repo src/api/legacy-events.ts:90]`.
  The lifecycle feed is a projection of them into run and agent state changes `[repo src/api/lifecycle.ts:24]`,
  computed by one pure function `[repo src/api/lifecycle.ts:71]`.
- A run ends when no agent is live `[repo src/api/lifecycle.ts:187]`. On the goal branch (`d9930a3c`) an agent
  that ended with an open question keeps the run alive, and a goal with nothing merged is `stopped`
  (`landedOnGoal`, `nothingLanded` in `src/primitives/goal.ts`). On `main` neither holds.
- Any failed agent makes the run `failed` (cause `agent_failed`) `[branch src/api/lifecycle.ts:205]`. In run 5
  two optional context consolidators ended `failed` with a sensible summary and no commit, and the run became
  `failed` although all five code merges had landed `[friction]`.
- Spans are appended as NDJSON per run `[repo src/utils/tracing-simple.ts:38]`. On the goal branch a
  `sandbox.exec` or `git.*` span carries its command, cut to 120 characters with secrets redacted
  (`sandbox.command` `[branch src/dependencies.ts:46]`); the span over an agent's whole run is named
  `actor.worker.runAgent` and `actor.worker.pushBranch` covers the push alone
  `[branch src/utils/tracing-simple.ts:241]`; `capcomd trace` prints each row once. On `main` none of that holds.
- `capcomd trace` prints one waterfall line per span `[repo src/cli/commands/trace.ts:54]`. No summary, no check.
- Nothing in `src/` checks an invariant over events or spans (searched for "invariant").
- Each lifecycle bug so far was found by a person reading a feed after the fact: "ready" on an empty branch,
  finished while a question was open, the planner ending with live children, a 598 s span named for a push
  `[run-4 doc]` `[memory trace-review-telemetry-run]`.

## 2. The idea

A **monitor** is a small pure function over an ordered stream. It keeps state, and for each event it may report
a violation. The same monitor runs:

- **online**, in the daemon, as events are committed;
- **offline**, over a recorded feed or trace file (`capcomd invariants check`);
- **in tests**, over scenario runs and replay fixtures ([replay-and-evals.md](replay-and-evals.md) §2).

This is runtime verification: a monitor reads an observed execution and gives a verdict; it says nothing about
executions it did not see `[src:rv]`. A monitor over a partial trace has three answers: violated, satisfied, or
not yet known `[src:rv]`. The interface below keeps the third.

```ts
// proposed: src/verification/monitors/types.ts
export interface MonitorEvent { seq: number; ts: string; type: string; runId: string; agentId: string | null; data: Record<string, unknown> }

export interface Violation {
  invariant: string;        // id, e.g. "L1"
  seq: number;              // the event that made it false
  agentId: string | null;
  message: string;          // one line, at most 200 characters
  witness: number[];        // seqs of the events that together show it (at most 5)
}

export interface Monitor<S = unknown> {
  id: string;               // "L1"
  title: string;            // one line
  severity: "error" | "warn";
  feed: "events" | "spans" | "thread";   // a monitor may list more than one: feeds: Feed[]
  init(): S;
  on(state: S, e: MonitorEvent): { state: S; violations?: Violation[] };
  /** Called when the stream ends (run ended, or end of file). Reports what is still pending as a violation or not. */
  end(state: S): Violation[];
}
```

Rules for monitor authors:

- Pure and deterministic: no clock, no I/O. Time comes from `e.ts`.
- State is bounded by the number of agents and open operations in the run, never by the number of events.
- A monitor names the event types it reads; a type it does not know is ignored, so new events do not break it.
- Each monitor ships with one recorded feed that violates it and one that does not (§6).

## 3. Lifecycle invariants (v1)

Each comes from an observed incident. The `events` feed a monitor gets is the kernel event log with the
lifecycle projection of the same events interleaved by `seq` (the engine computes it with `lifecycleEvents`);
kernel types are upper case (`MERGED`), lifecycle types are dotted (`run.completed`). Offline, a recorded
lifecycle feed can be given in place of the projection, to check what a run really emitted.

Owners: L1-L3 and L5-L7 ship with the engine (WP-22). L4 is enabled by WP-22 once the goal branch is on `main`.
L8, L9: WP-30. L10, L11: WP-10. L12: WP-17. L13: WP-38. L14, L17: WP-43. L15: WP-44. L16: WP-42. X1: WP-39.
The owning package adds the monitor with its two feeds (one violating, one clean).

| Id | Invariant | Incident |
|---|---|---|
| L1 | `run.goal_completed` with cause `planner_done` is preceded by at least one `MERGED` onto the goal branch. | "ready" on a branch with zero commits `[run-4 doc, finding 1]` |
| L2 | No `run.completed`, `run.failed` or `run.cancelled` (lifecycle) while an `AGENT_ASKED` has no later `AGENT_ANSWERED`, `AGENT_QUESTION_PASSED` or `AGENT_QUESTION_WITHDRAWN` for the same question. | finished 12 s after a question opened `[run-4 doc, finding 2]` |
| L3 | At most one terminal lifecycle run event per `run.started`. | `run.completed` twice `[run-4 doc, finding 2]` |
| L4 | No agent with `contract.review` is spawned for a verification before that verification's checks have passed, unless the run opted into parallel review. | reviewer spawned then cancelled in every dogfood run `[run-4 doc, finding 3]` |
| L5 | A parent does not reach a terminal state while a child is `running` or `pending`, unless the child is cancelled in the same transaction. | planner ended with live children, children reaped `[memory trace-review-telemetry-run]` |
| L6 | Every `MERGED` names a verification that passed for the same commit (`--require`), or is marked operator. | guards `[repo src/primitives/ops.ts:2393]` against a new path around it |
| L7 | An agent that asked a question and ended its turn is not marked failed for having no children. | planner failed while asking `[memory trace-review-telemetry-run]` |
| L8 | An agent is not `pending` for more than N seconds (default 120) without a recorded reason. | W3 pending 26 minutes behind slots with no message `[friction]` |
| L9 | An agent is not `running` with no step, thread item or heartbeat for more than N minutes (default 10). | a worker silent for 23 minutes `[friction]` |
| L10 | A verification that ends without running its check command has outcome `inconclusive`, never `failed`. | three environment failures read as code failures `[friction]` |
| L11 | Every `evidence.recorded` with origin `runner` names a `vfyId` whose `VERIFY_STARTED` precedes it. | guards the evidence store's own contract |
| L12 | A hand-back that lists a check as `passed` has runner evidence for that check on the same commit, or the decision reasons say `asserted only`. | "verified" with no output `[brief]` |

| L13 | A goal is not completed while a waiver owed `before_ready` is open. | a narrowed gate read as passed `[friction]`; [policies.md](policies.md) §10 |
| L14 | With `goalIntegration: "required"`, `run.goal_completed` is preceded by an `allow` decision for the goal branch tip. | only setup + typecheck gated each merge in run 5 `[friction]`; [policies.md](policies.md) §11 |
| L15 | A run's terminal state is `failed` only if an agent that is not optional failed. An agent is optional when its contract says so (consolidators, reporters; reviewers are part of a verification and never set the run's state). The terminal event's text names what failed: `code landed; memory step failed`. | two consolidators failed the run after every merge landed `[friction]` |
| L16 | After `AGENT_CANCELLED`, no `AGENT_CONTINUED` for that agent unless a `resume` by a person or its parent precedes it; a message queued to a cancelled agent is dropped and reported to its sender. | a cancelled worker revived by a queued message, silent 23 minutes holding a slot `[coordinator, run 5]` |
| L17 | A verification that ended on a merge conflict has outcome `inconclusive` and a merge-up task exists for it. | W4's first verify failed on a conflict `[friction]`; [policies.md](policies.md) §11 |
| X1 | No agent pushes, merges or deletes outside capcomd's own merge path. Reads exec spans and agents' tool calls. | an agent merged a PR with the owner's login `[coordinator, run 5]`; [independence-and-threats.md](independence-and-threats.md) §7 |

L15 and L16 state the intended behavior; today's code does otherwise, so each ships with the small lifecycle
change that makes it hold (WP-42, WP-44), and until then the monitor reports the violation it was written for.

L8 and L9 need time. Offline they use the timestamps of later events; at the end of a feed, `end()` reports any
still-open case. Online, the daemon feeds monitors a synthetic `tick` event every 30 s so they can fire without
a new real event `[assumption: a daemon timer is acceptable; it is not written to the log]`.

L4, L10 to L14 and L17 depend on work packages of this spec or on the goal branch; each monitor's package
says which, and ships disabled until its dependency is on `main`.

## 4. Span invariants (v1)

Checked offline over a trace file, and at the end of a run online.

| Id | Invariant | Incident |
|---|---|---|
| S1 | A span ends at or before its parent ends, and starts at or after it starts (tolerance 50 ms). | spans longer than their parent `[friction]` |
| S2 | No two spans share a span id; the renderer prints each span once. | duplicate waterfall rows `[run-4 doc, finding 5]` |
| S3 | Every span is closed when the run's root span closes. | unclosed spans `[friction]` |
| S4 | A span whose name is in the protected list (§5) carries its required attributes. | 1,486 `sandbox.exec` spans with no command `[run-4 doc, finding 5]` |
| S5 | No span named for an instantaneous action lasts more than 60 s: names matching `*.pushBranch`, `*.kvGet`, `*.kvWrite`, `*.listAgents`. | `actor.worker.pushBranch` at 598 s was the whole agent run `[run-4 doc, finding 5]` |
| S6 | The sum of the durations of sibling spans of one name under one parent is at most the parent's duration times the number of distinct agents under it. | `agent.claude_code` spans summing to 3x wall time `[run-4 doc, finding 5]` |

Trace-based testing tools assert on span attributes and durations in the same way `[src:tracetest]`.

## 5. Protected telemetry

A manifest lists the event types and span names other things depend on, with their required fields. A test fails
when one disappears, is renamed, or loses a field. Copied from Orca's protected telemetry milestones `[src:orca]`.

```jsonc
// proposed: src/verification/monitors/protected-telemetry.json
{ "version": 1,
  "events": {
    "run.goal_completed": ["cause"],
    "run.completed": ["cause"],
    "agent.asked": ["questionId"],
    "evidence.recorded": ["evidenceId", "outcome", "origin"]
  },
  "spans": {
    "sandbox.exec": ["sandbox.provider", "sandbox.command"],
    "actor.worker.runAgent": [],
    "actor.worker.pushBranch": [],
    "merge.checks": [],
    "git.verify": []
  } }
```

The manifest names the attribute as the goal branch records it (`sandbox.command`). It also protects the span names `actor.worker.runAgent` and `actor.worker.pushBranch`,
whose mix-up cost a trace review `[run-4 doc, finding 5]`. Removing an entry from the manifest is a visible diff
that a reviewer sees; the manifest itself is a protected path for the capcomd project
([policies.md](policies.md) §5).

The test (`tests/verification/protected-telemetry.test.ts`) does two things: it checks every manifest event type is in
the contract's event list, and it runs one scenario with fake agents and checks every manifest span name appears
with its attributes.

## 6. Surface

```
capcomd invariants list                                  # id, severity, title
capcomd invariants check <run>                           # the run's events and spans, from the daemon
capcomd invariants check --events <file> [--spans <file>]   # offline; events as SSE or NDJSON
```

Output, one line per violation, then a count; exit 1 if any `error`:

```
L1  error  +679.1s  planner   goal completed (planner_done) with no merge onto feat/approved-redesign-desktop-apps  [seq 81]
L2  error  +622.0s  planner   run.completed while question q-3 was open  [seq 74, 77]
2 violations (2 error) in 86 events, 1,926 spans. What each means: capcomd invariants list
```

Online: a violation is written as a durable event `run.invariant_violated { invariant, severity, seq, agentId,
message, witness }` and as an evidence record (verifier `invariants`, kind `monitor`, `claimIds: []`). The app
and the TUI may show a count. It wakes nobody by default; `capcomd follow` shows `error` ones
([agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §3).

`trace --summary` ([agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §4) prints the span violations
under "anomalies".

## 7. What monitors are not

- Not a gate on merges. A project may opt to hold a merge on an `error` violation in the same run
  (`"holdOnInvariant": ["L6"]` in the policy), default off. The owner's change should not be blocked by a
  capcomd bug that the owner cannot fix from inside the run.
- Not a proof. They see one execution.
- Not a replacement for scenario tests. They are assertions that scenario tests, replays and live runs all share.
