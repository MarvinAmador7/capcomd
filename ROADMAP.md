# Current limitations

Use this page to decide what a run can safely assume. See [release status](STATUS.md) for tested configurations.

| Boundary | What to do |
| --- | --- |
| **Recovery time** | No fixed restart deadline is guaranteed. Two Linux mid-step recovery checks timed out during release testing. The same tests passed on the unchanged tag. Inspect the [run and pending operations](docs/durability.md) before retrying work. |
| **Provider logins** | A saved login can expire after preflight. The successful restart test used Claude workers. A mixed-provider run passed on the release candidate, but a subsequent FX login failed and the Codex login needed renewal. Check the selected environment before delegating. |
| **Wakes** | Providers differ in their ability to resume an idle turn. If a wake is unavailable, save the operation key and use a [bounded follow-up](docs/event-driven-workforce.md#what-works-today). |
| **Completion** | A planner can finish while an assignment is still claimed. Reconcile board submissions with verification and merge records before reporting success. |
| **Verification policy** | The policy report is advisory. Configure named checks, a reviewer and merge protections for requirements that must block landing. [Details](docs/verification.md#policy-reports) |
| **Mac app** | The checklist displays the board. Use CLI or MCP for board decisions. Release tests used isolated accounts and did not cover interactive sign-in, permission prompts or starting a paid run from the app. |
