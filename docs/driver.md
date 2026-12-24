# Drive a run

A **driver** is the agent or program coordinating a run from outside it. A **planner** is an agent
inside a run that can delegate. You can drive a run yourself or give a planner the goal.

## Resume a run

When you inherit a session, find the run and check pending decisions first. Host commands below assume
`R` is the run ID. Use a shell argument array in automation and parse the JSON even on a nonzero exit.

```sh
capcomd run list --json
capcomd run inbox --json
```

Follow `nextCursor` with `--cursor` until null, even on empty pages. A run marked `unknown` may belong
to a different engine. Confirm the project and daemon before recreating anything.

```sh
capcomd run review "$R" --brief --json
capcomd task work "$R" --brief --next decision --json
```

Read `review.agentsByStatus`, `runningOps` and the pending counts. A run can be open with every worker
paused. Drop `--brief` from `run review` for operation IDs. A board page lists only the decisions
visible to the caller. Inspect `tasks[].decisions.items` and use `task show` for the full record.

| Need | Next read |
| --- | --- |
| What can I decide? | `capcomd task work "$R" --brief --next decision --json` |
| What is still assigned or in progress? | `capcomd task work "$R" --brief --json` |
| Who owns a task, and what has been submitted? | `capcomd task show "$R" "$TASK" --json` |
| What happened before this revision? | `capcomd task history "$R" "$TASK" --json` |
| Is a pending submission eligible for verified acceptance? | `capcomd task recover "$R" "$TASK" --vfy "$V" --json` |
| What landed on the goal branch? | `capcomd goal "$R" --json` |

For `task work`, follow `more` with `--since-seq` and the page’s `cursor`. Keep a cursor per caller and
filter. For run updates, save `review.revision` as `N` and wait for changes.

```sh
capcomd run review "$R" --brief --since-seq "$N" --timeout-ms 30000 --json
```

Keep the previous review on `changed: false`. Run revisions, board cursors and event stream positions
are independent. [JSON reference](output-contract.md)

## Start new work

Use the [project quickstart](../README.md#run-a-project) for a planner-led goal. To drive the work
yourself, check the project configuration and choose the branch explicitly. The following example assumes
a project with base `main`, profile `worker`, check `unit` and a running daemon. Adapt those names to your project.

```sh
capcomd setup check --json
capcomd profiles list --json
capcomd run new --key pager-run --goal-branch feat/pager --base main --json
```

Save the returned `runId` as `R`. Reuse a key with the same inputs when recovering a lost response.
Give a new operation a new key. If a worker is already assigned, inspect its progress before spawning another.

```sh
capcomd spawn "$R" --profile worker --check unit --key pager-worker \
  --task "Fix empty last pages in src/pager.ts and add a regression test." --json
```

Save `agentId` as `A`. Use [outcome contracts](task-contracts.md#delegate-with-an-outcome)
when someone else needs part of the result. For example, a UI worker can start with an accepted
error response while an integration test still needs staging.

### Choose a team

Use profiles for new workers. For agents already in this run, inspect the roster and request a shortlist.

```sh
capcomd task roster "$R" --json
capcomd task match "$R" --data '{"capabilities":["typescript"],"preferred":["browser:chromium"]}' --json
```

Reports can expire. Confirm critical unknowns such as staging access. Matching is advisory.
The owner chooses the assignment, and a worker must acquire a lease. See [team patterns](patterns.md).

## Keep the planner responsive

| Caller | How to wait |
| --- | --- |
| Host CLI | Read a brief review or use a bounded `task wait` for the next decision. |
| Host MCP | Start a long operation with `timeoutMs: 0`. Save its ID and poll by ID or use `capcomd_await` with `ops`. |
| Agent with message delivery | Register a one-shot wake in the sandbox and end the turn when there is no other work. |
| Agent without message delivery | Keep the operation key. Revisit deferred work while handling other decisions. |

A wake tells you to read the current state. A lease, verification, approval or merge still needs its own result.
[Wake behavior by provider](event-driven-workforce.md#what-works-today)

## Ask for a decision

For a missing input, record the need on the outcome so another worker can still make progress.
Use the agent’s `ask` command when a person must decide. Put background in the thread first.
Keep the prompt short. In `ask`, the question may be 1,500 characters, an option or the recommended
answer 300, `--why` 1,200, `--holds` 400, with at most 5 options besides the recommendation.

## Finish a change

1. Inspect what the worker produced. A finished turn can leave a claimed task or an unanswered question.
2. [Verify the current revision](verification.md). Read the checks and review, then merge with the passing verification ID.
3. Follow the merge through to a terminal result. If approval is pending, surface that decision to the authorized person.
4. For contracted work, confirm each required submission is accepted. Review any integration check covering the combination.
5. Inspect `capcomd goal "$R" --json` on a goal branch. Report what landed, what is still open and the supporting IDs.
   Opening the pull request and merging it into the base are separate decisions.

For a driver-owned goal branch without a planner, `capcomd goal done "$R"` marks it ready once work is complete.
Run `capcomd pr open "$R"` only when authorized to publish the pull request.
