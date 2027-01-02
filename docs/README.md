# capcomd documentation

Start with the [installation and demo](../README.md#quickstart). If you already have a run ID,
[resume the run](driver.md#resume-a-run) before starting any new work.

## Operate a project

| I need to… | Read |
| --- | --- |
| Set up a project or review a run on macOS | [Mac app](mac.md) |
| Choose a place, check permissions or sign in | [Execution environments](providers.md) · [boxd](boxd.md) |
| Configure a team, skills, delegation limits or memory | [Agent profiles](agents.md) |
| Work on several branches on one machine | [Worktrees](worktrees.md) |
| Let agents use a key without seeing it | [The vault](vault.md) |
| Choose a worker, flat team or feature leads | [Team patterns](patterns.md) |
| Coordinate a run from another agent | [Driver guide](driver.md) · [MCP and CLI integration](integration-agents.md) |
| Ask for an input, delegate review or repair one result | [Task contracts](task-contracts.md) |
| Receive a decision without polling every worker | [Event-driven workforce](event-driven-workforce.md) |
| Check proof, inspect a failure or request a merge | [Verification](verification.md) |
| Reconnect after a crash or restore engine data | [Recovery](durability.md) |

## Build an integration

| Interface | Contract |
| --- | --- |
| CLI | [JSON fields, cursors and events](output-contract.md) |
| MCP | [Tools and approval modes](integration-agents.md#mcp) |
| Mac app and daemon clients | [Client boundary](harness-architecture.md) · [HTTP API](harness-contract.md) · [OpenAPI](../openapi/capcomd.json) · [Event payloads](events.md) |
| Plugin authors | [Guide](plugins.md) · [Normative API](spec/plugin-api.md) |
| Contributors | [Runtime architecture](architecture.md) · [Development](../DEVELOPMENT.md) |

[Release status](../STATUS.md) · [Current limitations](../ROADMAP.md) · [Changelog](../CHANGELOG.md)
