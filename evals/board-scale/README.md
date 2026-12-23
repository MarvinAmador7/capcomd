# Board scale benchmark

A repeatable load test of outcome-driven collaboration on the real contract board. One publisher
outcome (a shared decision with `publishTo`) is pinned by N consumer tasks with
`task need ... decision`. The decision is accepted, used and then **revised after acceptance**.
The same workload runs under two ownership shapes, and a separate recovery case follows it.

**What this is not.** Every call is a scripted board call made by a named principal (`driver`,
`agt-owner`, `agt-lead-N`, `agt-w-NN`, `agt-pub`, `agt-peer`) on a private daemon. No model runs, and
no agent behavior or model output is simulated. The review policy is fixed in the script. The numbers
show what the board costs and what it enforces under this load. They are not evidence of how a live
team performs. For live-team evidence use the `live` level of [the workforce benchmarks](../workforce/README.md)
or a real run's `task stats`.

## Run it

```sh
bun evals/board-scale/run.ts --check                     # small: 4 consumers, 2 leads (~1 min, includes a daemon restart)
bun evals/board-scale/run.ts --out /tmp/board-scale.json # full: 20 consumers, 4 leads x 5, 100 consumer submissions
bun test tests/unit/board-scale.test.ts                  # focused test (~20 s, no restart)
```

Options: `--consumers N`, `--leads N`, `--shapes flat,delegated`, `--cases bench,recovery`, and
`--graceful` (stop the daemon instead of killing it in the recovery case). The script prints one JSON report and
exits non-zero if an invariant fails. It starts its own daemon (`capcomd serve` on a free private port
block, a temporary data dir, home and harness socket), never the user's, and removes it at the end.
Board calls go through the same scope actor call as `capcomd task ... --holder WHO --data ... --key ...`
(`src/primitives/state.ts` `boardWork`), in-process, so a bun process start per call is not measured.
Runs are created with `capcomd run new --sandbox fake`: the built-in in-memory test sandbox, which works on
macOS and Linux (This Mac, `host`, is macOS only) and in which nothing runs. The recovery case's replacement lead
is a real agent record created with `capcomd spawn --no-start` and no contract, because `task transfer` accepts
only a pending or running agent. It stays pending for the whole case (checked after the restart): no agent
process is ever started; its board calls are made in its name like every other principal's.

The committed result of a full run is [baselines/full-20-consumers.json](baselines/full-20-consumers.json).

## The workload (`bench`)

Each consumer task has three outcomes and one worker:

| Outcome | Depends on the decision | Path |
| --- | --- | --- |
| `use` | yes, pinned with `need ... decision` | accepted at decision r1, invalidated by the revision, redone at r2 |
| `own` | no | the first submission is rejected once, the repair is accepted before the revision |
| `docs` | no | held until the revision, then submitted and accepted while r2 is still pending |

That is 5 submissions per consumer, 100 for 20 consumers, plus 2 by the publisher. The phases are:
plans and pins, publish r1 (submit, accept with a ruling, owners resolve), consume (use and own),
revise, independent progress (docs, and owners withdraw the stale question and pin r2), publish r2,
redo (use at r2). Owners find work only through `task work --next decision --brief`, from cursor zero,
following pages. Workers find drafts through `task work --next submit` and submit `submit.data` exactly.
Principals in a round act concurrently; each principal's calls are sequential.

- **flat**: one owner (`agt-owner`) owns all consumer tasks.
- **delegated**: consumer tasks are split into contiguous blocks owned by leads (4 x 5 for 20). The
  publisher's `publishTo` lists those leads.

The driver owns the publisher task in both shapes, and the workers are the same. Only ownership differs.

## Report fields (`results[]`)

| Field | Meaning |
| --- | --- |
| `consumerSubmissions`, `publisherSubmissions` | `submit` events in each task's `task history`. |
| `correctness.staleAcceptances` | Acceptances of `use` whose submission was made under a decision revision that was no longer current when it was accepted. It is derived from history: the submission's `resolve` gives the ruling, the ruling gives the publisher revision, and the publisher's `revise` events give the current revision. Must be 0. |
| `correctness.duplicateAcceptances` | Extra `accept` events for the same task, outcome and revision. Must be 0. |
| `correctness.missedWork` | Consumers whose last accepted `use` is not at the final decision revision. Must be 0. |
| `correctness.invalidated` / `keptIndependent` | From `task show` before and after the revision: `use` lost its acceptance and moved to the next revision, and `own` kept its acceptance at the same revision. Each must equal N. |
| `correctness.redone`, `progressedDuringRevision`, `consumersDone` | Consumers that accepted `use` at r1 and again at r2, `docs` acceptances recorded between the revision and the r2 ruling, and consumer tasks finished. |
| `correctness.refusedProbes` | Attempts the board must refuse, one each per consumer: accepting the old `use` submission at r1 (`staleRevision`) or at r2 (`staleSubmission`), and accepting the r2 submission again with a new key (`duplicate`). Refused calls appear in no effort counter. |
| `cost.boardCalls`, `cost.boardBytes` | `effort.calls` and `effort.boardBytes` from `task stats --data '{"scope":"run"}'`, minus the audit's own `task show` snapshots (`auditReads`, measured as a stats delta). The script checks that `boardCalls` equals its own count of successful calls. |
| `cost.callsByAction` | Those calls, by board action. |
| `cost.perAccepted`, `cost.perConsumerSubmission` | Calls and bytes divided by acceptance decisions (`effort.accepted`) and by consumer submissions. |
| `cost.busiestOwner` | The owner with the most calls in its own `task stats`. This is the decision bottleneck. |
| `cost.wallMs`, `cost.phasesMs`, `cost.probeMs` | Elapsed time without probes and audit reads, by phase, and the probes. **Observational**: the Mac was shared and loaded. |
| `decisions.useful` | `TASK_CHANGED` events with `action` accept, reject or resolve in the daemon's event log. These are decisions that changed a task. `usefulPerCall` is that number divided by `boardCalls`. |
| `decisions.*` | `effort.accepted`, `rejections`, `submissions` and `closedNeeds` from `task stats`. |
| `events.byType`, `events.taskChangedByAction` | Every `scope_events` row of the run, by type, and `TASK_CHANGED` rows by action. `input` events are the board telling a consumer task that a source changed (a ruling delivered, a revision). |

## Flat vs delegated

From [baselines/full-20-consumers.json](baselines/full-20-consumers.json) (20 consumers, 100 consumer
submissions, 4 leads x 5 in the delegated case):

| | flat (1 owner) | delegated (4 leads) |
| --- | --- | --- |
| stale / duplicate / missed acceptances | 0 / 0 / 0 | 0 / 0 / 0 |
| invalidated by the revision / independent kept / redone | 20 / 20 / 20 | 20 / 20 / 20 |
| board calls / board bytes | 417 / 205,288 | 438 / 206,747 |
| calls per accepted outcome / per consumer submission | 5.09 / 4.17 | 5.34 / 4.38 |
| busiest owner: calls / bytes | 207 / 89,545 (`agt-owner`) | 57 / 22,686 (`agt-lead-1`) |
| useful decisions (accept + reject + resolve) / per call | 142 / 0.34 | 142 / 0.32 |
| scope events (`TASK_CHANGED`, of which `input`) | 408 (60) | 408 (60) |
| wall time, observational | 6.5 s | 5.7 s |

The board did the same work in both shapes: the same 408 task events and the same 142 state-changing
decisions. Delegation cost 21 more calls (5%) and about 0.7% more bytes. Those are 3 more plan calls and 18
more decision-queue reads, because four owners each read their own queue every round. In exchange, the
busiest decider made 57 calls instead of 207 and read about a quarter of the bytes. The 60 `input` events are
the shared decision reaching 20 pins three times: the r1 ruling, the revision and the r2 ruling. The publisher
reviewed one submission per revision, whatever the number of subscribers.

## The recovery case (`recovery`)

This case runs on its own run, with two leads and three consumer tasks each in the full run (two in `--check`).
Its fields are separate from the scale workload, so `results[]` stays comparable.

1. **Identical asks.** Two unrelated tasks (one per lead) each open a need with the same ask text,
   routed to the same peer and sent with the same idempotency key by two different workers. The peer
   answers each one. Resolving one need with the other's offer is refused (`refusedProbes.crossOffer`).
   `identicalAsks.resolvedOnceByOwnOffer` counts needs resolved exactly once by their own offer (2).
2. **A replaced lead.** The driver transfers `agt-lead-2`'s tasks, one linked group at a time
   (preview, then confirm), to a new real agent while three decisions are pending: two `own` reviews
   and a routed peer question. `transfer.inheritedPending` is the successor's decision queue right
   after the transfer. It also includes the pins, which the transfer turns into local questions; the successor
   withdraws them and pins again. A decision by the former owner afterwards is refused (`formerOwner`).
   `formerOwnerDecisions` counts decisions it still recorded (0).
3. **A restart with a delivery pending.** The ruling is accepted, so the board stores it as the offer on
   every pinned need. Only lead-1 reads its queue, to resolve one pin with a key. Every other delivery
   is still unread and unresolved when the daemon is killed (SIGKILL) and started again on the same data.
   `restart.pendingBefore` / `pendingAfter` are those pending deliveries as stored (driver `task show`).
   `lost`, `appeared` and `changed` compare the two sets and their offers. On the owners' first read after
   the restart, `deliveredOnce` counts pending pins listed once with exactly the ruling as their offer, and
   `listedTwice` counts pins listed more than once. `resolvedByRuling` counts pending pins that history shows
   resolved exactly once, by the ruling. The pre-restart resolve is retried with its key after the restart.
   `keyedRetryReplayed` means it returned the same receipt, and history records no second decision.
   `downMs` / `upMs` are observational.

`lostDecisions` counts needs and submissions in history that were never resolved, withdrawn, accepted
or rejected. `duplicateDecisions` counts extra decisions on the same need or submission. Both must be 0.

## What runs where

| Assertion | Unit gate (`tests/unit/board-scale.test.ts`, ~20 s) | Eval (`run.ts --check` and full) |
| --- | --- | --- |
| 0 stale, 0 duplicate, 0 missed acceptances; the revision invalidates only `use`; `own` kept; `docs` progresses | yes (4 consumers, flat and delegated) | yes |
| Stale and duplicate acceptance probes refused; `task stats` calls equal the script's own count | yes | yes |
| Identical asks stay distinct; a replaced lead loses no pending decision; 0 lost, 0 duplicate decisions | yes (2 per lead) | yes |
| Daemon restart with deliveries pending: nothing lost, changed or listed twice; each delivered once; keyed retry replays | no (a restart takes ~35-40 s here) | yes |

## Limits

- Scripted protocol: the order of calls, the review policy and the rounds are fixed. A live team
  reads more, waits on wakes and makes mistakes. Compare shapes with each other, not with a live team.
- Elapsed times are observational (a shared, loaded Mac). Compare calls, bytes and events instead.
- Wakes are not exercised: the host transport has no message delivery. Owners poll the decision queue
  once per round.
- One daemon, one scope actor: every call is serialized in that run's actor. Many runs in parallel are not
  measured.
- A restart on existing data took 35–39 s here (a cold start ~10 s), with either SIGKILL or a graceful stop.
  For that reason the focused unit test skips the restart leg. `--check` runs it.
- No action wait is armed across the restart: host callers have no message delivery. The pending
  delivery tested is a stored ruling that no consumer has read or resolved.
- A board task is limited to 32 outcomes and a plan to 100 tasks. `publishTo` takes at most 64 owners. A task's
  stored state must fit 72–112 KiB. This workload stays well inside those limits. Raise `--consumers`
  (up to 60 here) to probe them.
- Found while building it: after a revision, the stale pin is a local question addressed to the owner, and
  the decision queue lists only `respond` for it, although the documented next step is `withdraw`
  (which the owner may do). The script withdraws it because it knows the pin's revision.
