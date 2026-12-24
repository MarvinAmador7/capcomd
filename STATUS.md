# Current release

[**0.16.0 stable**](https://github.com/MarvinAmador7/capcomd/releases/tag/v0.16.0) is available for macOS and Linux.
The optional [Mac app](docs/mac.md) requires macOS 26 or later. See the [quickstart](README.md#quickstart)
and [upgrade notes](CHANGELOG.md#0160-2026-12-23).

| Capability | What you can do |
| --- | --- |
| [Orchestration](docs/driver.md) | Start a real planner, delegate directly or resume a run from a different session. |
| [Task board](docs/task-contracts.md) | Match available workers, assign outcomes, request inputs, transfer ownership and review submissions. |
| [Event delivery](docs/event-driven-workforce.md) | Wait on decisions or operation results. Wake support depends on the caller and provider. |
| [Verification](docs/verification.md) | Run named checks and a configured reviewer, inspect evidence and require a passing verification to merge. |
| [Runtime](docs/providers.md) | Run work on This Mac, Docker or boxd. The environments differ in credentials, network policy and isolation. |
| [Interfaces](docs/README.md#build-an-integration) | Use CLI JSON, MCP, the desktop app or the versioned daemon API. |

## What was exercised

The [release workflow](https://github.com/MarvinAmador7/capcomd/actions/runs/51510900626) passed on the tagged code.
The [release checklist](https://github.com/MarvinAmador7/capcomd/pull/395) records the retries, installation checks,
Mac upgrade and live boxd restart test. In the live test, three workers finished after a forced restart,
three independent reviews passed and three changes landed. All test VMs were removed.

Check [current limitations](ROADMAP.md) before choosing a deployment or promising a recovery time.
