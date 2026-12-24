# Recovery and durable runs

The daemon keeps run state independently of a driver’s terminal session. A reconnecting driver
should recover the existing run before issuing new work. A worker may resume on the same machine
or a replacement, depending on the provider and machine lifetime.

## Recover a run

1. Check `capcomd service status` and the [daemon health response](harness-architecture.md#connect).
   Exit code 5 means the engine is recovering. Back off and retry the read.
2. [Find the run](driver.md#resume-a-run) and compare the last known review revision with current state.
   Inspect pending operations and task decisions before taking over.
3. Reuse the original request key and unchanged inputs for a lost response. For a known verification
   or merge ID, inspect that operation directly. A timeout is not a verdict.
4. Check current task owner, lease epoch and submitted revision. Use `task history` for earlier events.
   Use `task recover` only for a pending submission with a verification contract.
5. Compare the worker head, verification subject and actual landing. A follow-up turn can produce
   new commits under the same agent ID. [Verify again](verification.md) when the head changes.

## What survives

| Record | What it tells the next agent |
| --- | --- |
| Run scope | Agents, budgets, operation IDs, pending decisions and events |
| Board | Owners, holders, leases, requests, submissions, revisions and prior decisions |
| Agent session | Conversation continuity where the provider can restore it |
| Checkpoint or pushed branch | Work captured before interruption. Uncommitted changes after the last checkpoint may be lost. |
| Verification and evidence | What ran, against which subject, and whether the evidence is still sufficient |

A message can resume an idle agent. A wake can bring a planner back to a parked machine.
If that machine is gone, the daemon can provision another. An expired login can still block
execution. Check the provider’s login before starting another worker. See [waits and wakes](event-driven-workforce.md).

## Engine data and backups

The default home is `~/.capcomd`. `CAPCOMD_HOME` selects a different home. Each port has its own
`engine/<port>/` directory. `CAPCOMD_ENGINE_DATA` can override the directory.
The database lives in `db/` and its engine version is recorded in `engine-version.json`.
A run index or trace alone cannot restore the database.

Before opening data with a different engine version in the same major series, capcomd backs up the
database and version record under `backups/` and retains the newest three copies. The guard refuses
to open newer data with an older engine. Rivet 2 data is set aside separately when starting Rivet 3.

For a restore, stop the service, preserve the current directory and restore `db/` and
`engine-version.json` together from a compatible backup. Restart the service and check health,
run IDs and pending operations. Keep separate backups of project configuration, evidence and
other state you need. See [engine data handling](../src/engine/data.ts).
