# Mac app

The app requires macOS 26 or later and a capcomd CLI. The CLI runs the daemon. The app connects to it.

## Install and connect

```sh
brew install MarvinAmador7/tap/capcomd
brew install --cask MarvinAmador7/tap/capcomd-app
```

Skip the first command if you already installed the CLI. You can also download the universal app zip from
[Releases](https://github.com/MarvinAmador7/capcomd/releases/latest) and move `capcomd.app` to Applications.
The release app is signed ad hoc. Verify the download and its published checksum before opening it.

Open **capcomd**. The app uses the existing service or offers setup when prerequisites are missing.
The row at the top of **Settings** shows capcomd’s version, and **Settings → About** the app’s. If they disagree, check which CLI runs the service
with `capcomd service status`.

## Start a project

1. Pick a GitHub checkout. When the default branch is known and agents are signed in, the app can set up the project automatically.
2. Use **+ → Set Up with Options** to review the branch, agent choices and delivery method yourself.
3. Choose where code can run. [This Mac](providers.md#this-mac) uses your account. Docker and boxd use separate Linux environments. Choose This Mac for Xcode.
4. After signing in from Terminal, return to setup or select **Refresh logins**. Confirm the selected team and check before starting a paid run.

New projects have no spending limit. When an agent bills an API key, you can set one while you set the project up.
Inspect the generated [profiles](agents.md) before allowing a lead to spawn helpers.

## Follow a run

Open the checklist to see tasks, dependencies, pending decisions and verification evidence.
Use **Run history** for earlier work and **⌘R** to refresh. After sleep or a restart, let the
daemon reconnect before starting a replacement run.

| What you see | What to do |
| --- | --- |
| A task needs an answer | Open the task. The owner can [resolve the request](task-contracts.md) through the CLI or MCP. |
| A submission awaits review | Inspect the current artifact and its evidence. Accept or request a repair on the board. |
| A protected merge is waiting | Review the target and verified change before approving the merge. |
| The planner has finished | Check the goal branch and unresolved outcomes before reporting completion. |

For the same run in Terminal, find its ID with `capcomd run list --json` and follow the
[driver guide](driver.md#resume-a-run). The checklist is a view of shared state. Board decisions
can be made through the CLI and MCP.
