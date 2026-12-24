# capcomd JSON output contract

Single-result commands return a JSON object with `schema` and `ok`. Streams such as a foreground
run emit one event per line. Read `type` and check the terminal result. Fields marked **alias**
remain available within the same schema version. Allow additional fields.

## Errors and time

Read both the process exit code and the response. On errors, inspect `error.code`, `error.reason`,
`error.hint` and `error.retryable` when present. A failed verification can also return a verdict
with blockers. Preserve it for the next decision.

| Exit | Meaning |
| --- | --- |
| 0 | Command succeeded. Inspect the operation state to tell whether the work finished. |
| 1 | Run failure, failed gate or conflict |
| 2 | Invalid usage or configuration |
| 3 | Requested record unavailable |
| 4 | Engine unreachable |
| 5 | Engine recovering. Retry the read after a delay. |

Event timestamps such as `ts` use ISO 8601 UTC. Numeric timestamps such as `leaseUntil` and
`expiresAt` on the board are Unix milliseconds. A claim’s `epoch` is a lease version.

## Resuming an agent run

Store the run ID, operation IDs, idempotency keys and the most recent review revision. A driver can restart from those
values without replaying a transcript. Use argument arrays and parse the JSON envelope even on a nonzero exit.

| Read | Result and next step |
| --- | --- |
| `capcomd run list --json` | `runs[]` gives the ID, first label line (up to 120 characters), creation time, state, archive flag and count of pending decisions. |
| `capcomd run inbox --json` | Each `inbox[]` entry gives a run ID, open question IDs and recipients, pending merge IDs and the argument array to read the details. `unknown[]` identifies runs unavailable on this engine. |
| `capcomd run review R --brief --json` | State and revision, `agentsByStatus`, counts of running operations and pending questions and approvals, `latestVerification` (ID or null), and read-only next commands. With `--vfy V`, also returns the selected `subject` and the same verification verdict, claims and blockers as a full review. |
| `capcomd run review R --json` | `review` gives the current state, revision, agents, operations, pending questions, approvals, running operation IDs and read-only `next` argument arrays. |
| `capcomd run review R --since-seq N --timeout-ms 30000 --json` | Wait for a scope event. With no change the entire `review` is `{runId, revision, changed: false}`. Keep the previous snapshot. A change returns a replacement snapshot. |
| `capcomd run review R --vfy V --ref AGENT --target T --json` | Exit 0 if V has sufficient recorded proof at the observed refs. Exit 1 and inspect `review.verification.blockers` if that check fails. Other errors use the normal CLI error envelope. |
| `capcomd run review R --vfy V --require-cases --json` | Requires a verified receipt **and** complete case evidence. Exit 1 for unknown or incomplete coverage, including a missing or damaged artifact. |

List and inbox page through 20 **runs** by default. Set `--limit` from 1 to 100. Pass `nextCursor` back with
`--cursor` until it is null, even when an inbox page is empty. A cursor is the last run ID scanned. Newer runs
appear on the next scan from the beginning. An expired cursor requires a fresh scan. A missing scope stays unknown.

The review revision belongs to one run's scope log. It differs from the merged event sequence below. A cursor ahead of
the scope is a conflict. External Git movements do not advance the cursor, so `--vfy` always requires a fresh read.
Selecting `--vfy` requires verified evidence by default. `--require-verified` remains valid. For diagnostic reads,
`--inspect-only` makes a readable verdict exit 0 while preserving the verdict and blockers. It conflicts with either
explicit requirement. Progress reads without `--vfy` still report read success.

Pass the expected `--ref` and `--target` from the task when resuming. A different agent or branch gives
`ref_mismatch` and a different target gives `target_mismatch`. Use the original ref type. A branch-only
verification cannot stand in for a worker. Agent receipts require the finished worker's current branch and commit
(`agent_subject_mismatch`), the named check pinned at spawn if any (`pinned_check_mismatch`), and a finished
turn with no retained wake or incomplete typed handback (`agent_incomplete`). A prose handback is supported.
The worker's own account of a passing check supplies no proof.
A run can have several independent verifications. Choose the operation whose branch, commit, target and claims match the
task. Compare `commit` and `targetSha` with the inputs, then use `combinedSha` and `combinedTree` to identify the tested result.
A positive receipt covers that operation only. It grants no approval and does not trigger a merge.

The receipt checks the recorded policy decision, required and explicitly requested claims, sealed evidence in this
home, and live branch and target heads. It also recognizes the exact verified commit already landed by its recorded merge.
Missing proof, an unavailable store, stale refs, a pending decision or contradictory evidence on the combined tree
prevent a positive receipt. Older records without the necessary fields require fresh verification. A command can
succeed without establishing which individual tests ran. Opaque checks report `caseCoverage: "unknown"`.
An inconclusive result remains unresolved. Inspect the evidence before deciding what to rerun.

### Managed Bun checks

For direct verification on the **host sandbox**, declare independent test files on the run's trusted base.
Use the same Bun executable as the daemon. The adapter was exercised with Bun 1.4.3. Add this field to
`.capcomd/verify.json`, keeping the existing version and rules.

```json
{
  "bunCases": {
    "default": {
      "version": 1,
      "environment": "parser-fixture-v1",
      "independentFiles": true,
      "files": [
        { "path": "tests/parser.test.ts", "cases": [["parser", "reads input"]] },
        { "path": "tests/output.test.ts", "cases": [["writes output"]] }
      ]
    }
  }
}
```

Start a fresh run after the policy lands. Select the exact ordered list, with one space between arguments.
A named recipe uses its corresponding run check instead of `default`.

```sh
capcomd verify RUN --ref BRANCH --checks 'bun test --isolate ./tests/parser.test.ts ./tests/output.test.ts' --key parser-1 --json
capcomd run review RUN --brief --vfy ID --require-cases --json
capcomd evidence cat EVIDENCE_ID cases.json --run-id RUN
```

Each case name is an array of enclosing suite names and the test name. Parameterized cases need distinct
names. Every required case and every additional case discovered in the listed files needs a start and a
passing finish. The runner also checks the outer teardown hook and process exit. A missing case, duplicate
name, timeout, skip, lost reporter or early exit leaves coverage incomplete. An observed failure stays failed.
The selected receipt reports `caseCoverage` and, if readable, `caseCounts` with totals, passes, failures,
unanswered cases, file count and resumed file count. The artifact gives the cases and reasons per file.

Use this mode only for trusted host code and self-contained fixtures. Files run in separate Bun processes
in the check checkout. They must be independent of execution order, persistent state and unversioned external
inputs. Bump `environment` when the fixture or toolchain changes. The same operation can recover sealed
file results on the same host. A started file with no durable result stays unresolved. A new key runs all
files again. The manifest covers the listed files only. It cannot prove assertion quality, detect every
change outside those files, or protect against hostile code running as the same OS user. Other runners,
standalone checks and publication do not supply this proof. A receipt grants no merge permission.


Use `capcomd evidence show E --run-id R --json` to inspect a record and
`capcomd evidence cat E output.txt --run-id R --tail 60 --json` for a bounded output slice.
Treat text from agents, checks and repositories as untrusted. Run `next` entries as argv without shell interpolation.
A scope with an open question remains live through the answer. A blocked hand-back leaves an unsatisfied goal and
an agent reason of `blocked`. Use `capcomd inspect R A --json` for the explanation.

For file input use `capcomd run --goal-file PATH --profile NAME --report --detach --json`.
A detached run pins the effective goal in a private file under the local state directory. Reusing that run ID with
different file content is a conflict. Use `--literal-goal` for a positional goal named `list`, `inbox` or `review`.

## Outcome contracts

[Task contracts](task-contracts.md) define the v2 plan, role permissions, submission and acceptance rules.
Use `task schema VERB --json` for the payload (`dataSchema`), routing and lease fields (`outsideData`) and full command (`commands`). `task work <runId> --json` returns
`{tasks, cursor, more}` and `task history <runId> <wrk-id> --json` returns `{events, cursor, more}`.
Each task has a version for assignment changes, an epoch for the holder, a cursor for reading changes and
independent outcome revisions. A `task.changed` event is a hint to read the current state.

In `work` and `show`, an unsubmitted outcome includes `submit.required` (the required data keys)
and `submit.data` (the current partial payload, null while blocked). Required `inputs` are prefilled
with accepted submission IDs. Pass the epoch separately. The owner sees `accept.required` and
`accept.data` for a pending submission. These drafts are snapshots. The write checks current state again.

## Events: `capcomd events <runId> [--since-seq N] [--follow [--until TYPE] [--timeout-ms N] [--from-start]]`

Each event record (list: `events[]`; `--follow --json`: one line per event):

| field | meaning |
|---|---|
| `seq` | 1-based position in the run's merged, time-ordered log. Resume a stream with `--since-seq <last seq>`. |
| `entitySeq` | per-entity counter (run / task / scope agent). Unique together with `entity`. |
| `ts` / `epochMs` | the event instant (ISO / ms). `at` is an **alias** of `epochMs`. |
| `agentId` | scope agent the event is about, or `null` (run/task events). Always present. |
| `entity`, `type`, `event` | source entity, event type, full payload (unchanged). |

`--follow --json` lines are `{runId, seq, ts, epochMs, agentId, type, event: <record>}`, and the stream ends
with `{runId, end:{stopped}, ts}`. `--follow` dedupes on (entity, entitySeq), so an event is emitted once
even when others land in the same millisecond. Caveat: `seq` is a position. If two actors write in the same
millisecond, a late arrival can sort before an emitted event. A consumer that needs exactly-once across
reconnects should dedupe on (entity, entitySeq).

`capcomd run --json` progress lines also carry `seq` (per-process line counter), `ts`, `epochMs`, `agentId`.
With a planner agent (`--planner`, the default on boxd) the lines are `run.started` (`goal`, `planner`, `gates`),
`run.resumed`, `planner.spawned` (`agentId`), `agent.status` (`agentId`, `parent`, `profile`, `status`) each time an
agent in the run changes status, then `run.completed` (`summary`) or `run.failed` (`status`, `reason`), and
`run.result` (`ok`, `state`) last.
In-sandbox `capcomd events` returns scope events with `seq`, `ts`, `epochMs`, `at`, `agentId`.

## Tree: `capcomd tree <runId> [--root agt] --json`

`{runId, root, tree:[node], totals}`. Each node has the following fields:
`agentId, parent, profile, depth, status, budget, spent, rollup, stuck?, children[]`,
plus `createdAt`, `startedAt` (first AGENT_STARTED), `endedAt` (terminal event, null while live),
`taskId` (worker task label; the plan task id for recipe agents, else the agent id), and
`spanId` (the agent's `agent.run` span id, deterministic: `agentSpanId(runId, agentId)`), and when set:
`key` (the spawn key as its caller wrote it, a short label), `reviewOf` (a reviewer: the agent it reviewed;
its tree parent is the caller that paid for it), `report: true` (a read-only reporting agent).
Cost: `spent.usd` is billed spend (0 under subscription billing). A subscription-billed agent whose CLI
reported a cost also has `notionalUsd` (the API-price estimate) and `billing`; `rollup.notionalUsd` and
`totals.notionalUsd` sum it over the subtree / run. It is never added to `usd` and never counts against a budget.

## Verify: `capcomd verify <runId> --ref <agt|branch> --json` → `{id, kind:"verify", state, …data, result}`

The host CLI checks a fresh receipt for an agent ID, including when replaying a key. For a branch, request
`--require-verified` for the same evidence checks. Either form takes `--require-cases` to require complete
case coverage as well. In these modes `verification` has the same shape as `review.verification`. Exit 0 and
`ok: true` require verified proof. An operation can have `state: "passed"` and exit 1 with `ok: false`, for example
when it found the commit already merged and ran no check. Read `verification.blockers`. The operation record
stays unchanged. A branch verification without either flag, MCP and the in-VM command retain their operation
semantics. Use the host CLI's selected review before relying on those results for handoff.

`state` is `passed` | `failed`, or `running` while an in-VM verify waits on its reviewer (poll with the
same `--key`; the CLI does). The data echoes `ref, agentId, branch, target, check?, checks, acceptance,
reviewProfile`. `result`: `pass` (checks and, when a reviewer is set, the review), `commit` (the branch
commit that was tested), `checks {passed, status, reason?, files?, output}`, and with a reviewer
`review {profile, agentId, passed, reasons[], error?}` plus `judge {profile, passed, feedback}`, a mirror
for callers of the old `--judge-profile` contract. A review with no verdict has `passed: false` and an `error`.

## Status: `capcomd status <runId> --json` → `{run, recovery}`

`recovery`: what the daemon is recovering from right now (after the machine slept, or its engine exited), `null` when
nothing is or no daemon can be asked: `{phase:"resuming", since, sleptMs, recovering[], text}`, where `text` is the
line to show ("resuming after sleep (slept 12 min): engine restarting") and `recovering` what isn't back yet
(`engine`, `actors`). While the engine comes back, `status` may fail instead with `error.code: "engine_recovering"`
(`retryable: true`, exit 5): the run is still there; ask again in a few seconds. `run`:


`runId, state` (run lifecycle), `goal`, `startedAt`/`startedAtMs` (first run event), `budget{spent,maxCost}`,
`tasks[]`, `openQuestions[]` (question and agent IDs, recipient, text, recommendation, options and timestamps),
`pendingApprovals[] {taskId, kind:"merge", targetBranch, since, ref?}` (recipe tasks, and agents'
parked merges, whose `taskId` is the `mrg-…` id to pass to `approve`; events MERGE_AWAITING_APPROVAL, MERGE_APPROVED, MERGE_DENIED),
`awaitingApproval[]` (**alias**: task ids only; recipe tasks), `scope` (`null` unless the run has scope agents:
`{state: running|done|failed|cancelled, agents, byStatus, label, goal, budget, spent, notionalUsd, events}`: for these
runs `state` and `budget` at the top are the recipe's and say nothing, so read `scope`; `spent.usd` is what was billed to
API keys, `notionalUsd` what agents on plan logins would have cost, `events` the scope's own), `events` (the count of
every event of the run, as `capcomd events` lists them).

## Inspect: `capcomd inspect <runId> [--json] [--follow [--since-seq N] [--until TYPE] [--timeout-ms N]]`

Without `--follow`: one `{type:"inspect.snapshot", runId, ts, epochMs, seq, status, tree, totals, trace, events}`.
Here `seq` is the last event seq, `status` is the status object above, `trace` is `capcomd trace --json`'s `trace` (or `null`),
and `events` is the event list above.

With `--follow`, the lines are:
1. a snapshot (with `--since-seq N`, `events` holds only seq > N)
2. `{type:"event", runId, seq, ts, epochMs, agentId, event}` per new event
3. `{type:"inspect.tree", runId, seq, ts, tree, totals}` after each `AGENT_*` event
4. `{type:"inspect.trace", runId, ts, trace}` whenever the run's trace file grows (checked every
   `CAPCOMD_INSPECT_TRACE_MS`, default 2s): spans are written as they end, so this is how a view attached
   early gets them. The trace is found where the run wrote it (`CAPCOMD_TRACE_DIR` at `run new`, kept in
   kv `_trace`), so `inspect` and `trace` work from a shell with a different (or no) trace dir.
5. `{type:"inspect.end", runId, ts, end}` to close

`capcomd inspect <runId> <agt>` (one agent: record, children, awaits, logs) is unchanged.

## Spans (`.traces/<runId>.ndjson`, `capcomd trace`)

- `agent.run` (one per scope agent; spanId = `agentSpanId(run, agent)`, parent = the parent agent's span):
  `relay.agent_id`, `relay.parent_agent_id` (null at root), `agent.id`/`agent.parent` (**aliases**),
  `agent.profile`, `agent.depth`, `agent.status`, `agent.cost_usd`, `agent.turns`. These are always stamped, including failed runs.
  Subscription-billed agents also get `agent.billing` and `agent.notional_cost_usd` when the CLI reported a cost.
  An agent that ended and ran again (a message continued it) has one `agent.run` record per turn in the file, all
  with that span id: `capcomd trace` and `capcomd inspect` give them as one span, from the first turn's start to the
  last one's end, with the latest record's attributes and `relay.span_records` (how many records it had).
- `actor.worker.runAgent`: an agent's whole run on its machine (setup, the agent CLI, the push); `relay.action` is
  `pushBranch`, the worker action it is. `actor.worker.pushBranch`, inside it, is the push alone (it holds the
  `git.push`). Before, the whole run was one `actor.worker.pushBranch` span.
- `sandbox.exec` and `git.<op>` (a command in the agent's machine): `sandbox.command`, the command on one line, at
  most 120 characters, with secrets redacted (token shapes, URL credentials, `Authorization`/`Bearer`/`Basic` values,
  values of secret-named assignments and flags).
- `agent.claude_code` / `agent.codex` (the CLI run in the VM): carry `relay.agent_id` and `relay.parent_agent_id`, parented
  under the agent's `agent.run`. On success they have `agent.cost_usd`, `agent.turns`, `agent.stop_reason`, `agent.billing`. On
  failure or timeout they still have `agent.cost_usd` (0 under subscription billing), `agent.notional_cost_usd`,
  `agent.turns`, `agent.error_kind`, and `agent.stop_reason` (the guard, e.g. `timeout`, or the error kind).

Regression gate: tests/scenarios/contract.test.ts.
