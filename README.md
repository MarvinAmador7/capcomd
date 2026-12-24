# capcomd

[![CI](https://github.com/MarvinAmador7/capcomd/actions/workflows/ci.yml/badge.svg)](https://github.com/MarvinAmador7/capcomd/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/capcomd)](https://www.npmjs.com/package/capcomd)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Give your coding agent a team and a way to verify its work.**

capcomd coordinates Claude Code, Codex and fx through a local daemon. Your agent can work alone, delegate
independent changes in parallel or put a lead in charge of a feature. A shared task board records who owes
what, which decisions are open and what evidence supports each result.

[Start here](#quickstart) · [Agent guide](docs/driver.md) · [Mac app](docs/mac.md) · [All docs](docs/README.md) · [Releases](https://github.com/MarvinAmador7/capcomd/releases/latest)

## Quickstart

Install the CLI on macOS or Linux. Choose one method.

```sh
brew install MarvinAmador7/tap/capcomd
```

Alternatively, use `bun add -g capcomd` with Bun or download a [standalone executable](https://github.com/MarvinAmador7/capcomd/releases/latest).
Use `capcomd update` to update an existing installation.

Try a local run without a project or paid login.

```sh
capcomd --version
capcomd setup demo --json
```

The demo starts a private engine and runs three simulated agents. It checks the installation.
For real work, configure a checkout and sign in to the agent providers you intend to use.

## Choose where work runs

| Place | What runs there | When to use it |
| --- | --- | --- |
| This Mac (`host`) | Git worktrees and checks on your Mac, under your account | Trusted projects, Xcode and Simulator |
| Docker (`docker`) | Local Linux containers | Linux builds on your machine |
| boxd (`boxd`) | Cloud VMs | Remote execution and provider-managed network restrictions |

**Host mode can run project code on your computer.** A worktree separates changes but shares your account.
Check [permissions and network access](docs/providers.md) before running an unfamiliar project.

## Run a project

Use a checkout with a GitHub remote you can push to. Check your GitHub access and sign in to the agent
CLIs for your chosen environment. If the daemon isn’t running, use `capcomd setup service` to install
and start the service, or run `capcomd serve` in another terminal.

In the checkout, run `capcomd setup project`. Choose a target branch and a check that tests the change.
Review the generated `.capcomd/config.json` and `.capcomd/profiles/` before starting work.
For the Mac app, [open the project and choose the team](docs/mac.md) instead.

```sh
capcomd setup check --json
capcomd profiles list --json
```

Resolve any failed checks for the selected environment. With the daemon running and a ready `planner` profile,
give the planner a concrete goal. A real run can incur charges.

```sh
capcomd run "Fix pagination when the last page is empty. Add a regression test." --planner planner --detach --json
```

Save the returned `runId` as `R`. The planner normally lands verified work on a goal branch.
Review that branch before opening a pull request.

```sh
capcomd run review "$R" --brief --json
capcomd task work "$R" --brief --next decision --json
capcomd goal "$R" --json
```

## How you use it

A driver can also coordinate the run directly with the [CLI or MCP tools](docs/integration-agents.md).
For example, ask your agent to do this.

> Split the API and UI work. Agree on one error response first so the UI can start.
> Keep staging failures on the board. Verify both changes together before opening a PR.

The worker submits the response. Its owner accepts it, which unblocks the UI while the API worker
continues. A code change still needs the configured checks and review. An accepted outcome, a passing
verification and a landed merge are three separate records.

- [Drive a run](docs/driver.md) from a terminal agent or an MCP client.
- [Coordinate outcomes](docs/task-contracts.md) and [wake on decisions](docs/event-driven-workforce.md).
- [Check the evidence](docs/verification.md) before you merge or report completion.
- [Recover after interruption](docs/durability.md) without duplicating work.

## Contributing

Read the [development guide](DEVELOPMENT.md), [contribution rules](CONTRIBUTING.md) and
[security policy](SECURITY.md). Coding agents should start with [AGENTS.md](AGENTS.md).

[MIT](LICENSE) © Marvin Amador Campos
