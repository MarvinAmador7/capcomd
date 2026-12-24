# Choose a team for the work

Use the smallest team that can make independent progress. The board records the agreement even when
the team changes between turns.

| Situation | Team | Decision owner |
| --- | --- | --- |
| One coherent edit | One worker with a named check | Driver or planner |
| Independent fixes in separate files | Flat group with one branch per worker | Planner |
| Several features, each with local dependencies | A lead per feature, with helpers as needed | Lead for local tasks, planner for shared decisions |
| UI depends on an API still under development | Agree on a sample first, then run both tracks in parallel | Owner of the sample and integration contract |
| Investigation with no changes to land | Report worker | Caller evaluates the report |

## Example — ship an API and client together

1. The planner creates an outcome for a sample response and a separate one for the working endpoint.
2. The API lead creates its own implementation tasks. The UI lead can ask for a specific missing field.
3. Once the owner accepts the sample, the UI worker builds against that revision. Staging access blocks
   only the live check.
4. Each lead reviews its workers. The planner checks the accepted child revisions and the integration
   result before accepting the [feature handback](task-contracts.md#verify-a-handback).
5. If the response changes, inspect which outcomes require fresh evidence. Keep independent approvals.

**Creating a task determines who owns its decisions.** A reporting hierarchy alone does not route reviews.
Let leads create their own tasks, or [transfer ownership](task-contracts.md#transfer-responsibility).
Changing the assigned worker leaves the owner in place.

## When the planner gets busy

Look for repeated decisions on one feature, waiting workers and unanswered requests. Move local decisions
to the agent with the relevant context. Use the [decision queue](task-contracts.md#review-pending-decisions)
for the remaining questions. Escalate shared interfaces, spending changes and protected merges.

For a quick independent change, skip the extra layer. Compare approaches by accepted outcomes, failed starts,
review delays and calls per accepted outcome. [Workforce benchmarks](../evals/workforce/README.md)
