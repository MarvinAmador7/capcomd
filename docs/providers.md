# Execution environments

Choose where code runs before giving a project to an agent. Check the project’s sandbox setting
and the result of `capcomd setup check`. Use `CAPCOMD_SANDBOX` to name a provider explicitly.
Local defaults to This Mac where supported. Select Isolated in Settings or set
`CAPCOMD_LOCAL_MODE=isolated` to prefer Docker. Where host execution is unavailable,
local selection falls back to Docker, then boxd.

| Provider | Workspace | Credentials and network |
| --- | --- | --- |
| `host` (This Mac) | Git worktree on macOS | Your account and installed CLIs. Agent permissions apply. |
| `docker` (Isolated) | Linux container | Login image or environment key. Docker network. |
| [`boxd`](boxd.md) (Cloud) | Cloud VM | Supports host-bound secrets and network allowlists. Requires a boxd account. |

## This Mac

Use this for projects that need Xcode, Apple simulators or installed Mac tools.
Each agent gets a [worktree](worktrees.md), branch and port. Apple builds can use separate
DerivedData and simulator sets. Checks run in a fresh clone. **The process runs as you.**
A worktree separates Git changes and still shares your account, files and credentials.

Sign in to the CLIs on your Mac. Use `CAPCOMD_HOST_PATH` if the daemon cannot find them.
**Full access is the default: agents run as you, with no sandbox, and nothing waits for an approval.**
Codex runs with `danger-full-access` and Claude Code with `bypassPermissions`. This gives the agent
your account’s access to the computer, its files and the network. Limit an agent in its
profile: `tools.disallowed` takes tools away, and `tools.allowed` leaves only those it names. Both take patterns:
`Web*`, `Bash(git *)`, `mcp__docs__*`; `*` in `tools.allowed` is every tool. A planner
that orchestrates still doesn’t edit files or run code.

To confine agents, choose Settings → This Mac → Agent permissions → Agent’s sandbox, or set the
profile’s `hostSandbox: agent`, which wins over Settings. Codex then uses `workspace-write` (a profile
can narrow it to `read-only`) and Claude Code uses `acceptEdits` in its sandbox. That refuses web tools,
sites, dependency downloads and simulator access nobody allowed. Use Docker or a cloud machine for work
you don’t trust with your account.

When debugging overrides, check `CAPCOMD_CODEX_SANDBOX` first, then the profile’s
`hostSandbox`, then `CAPCOMD_HOST_AGENT_PERMISSIONS` or Settings. Inspect
`CAPCOMD_HOST_CLAUDE_PERMISSION_MODE` and `CAPCOMD_HOST_CLAUDE_SETTINGS` for changes
to the Claude Code sandbox. Host permissions apply only to runs here.

## Docker

Use Docker for Linux tools and a separate filesystem on the local machine. Start Docker,
then prepare the image and sign in to the relevant provider. For example, for Claude Code run

```sh
capcomd env build --sandbox docker
capcomd auth login claude --sandbox docker
capcomd env status --sandbox docker
```

- **Runtime.** Use `CAPCOMD_DOCKER_BIN` if the daemon cannot find Docker.
  `CAPCOMD_DOCKER_IMAGE` selects the base image (default `node:22-bookworm`).
  List active containers with `docker ps --filter label=dev.capcomd.sandbox=1`.
- **Checkout.** The host transfers Git objects by bundle. The image can include a warm checkout
  with Linux dependencies. The runner checks the repository, history and lockfile before reusing it.
  Inspect the agent’s workspace log if it needed a fresh clone.
- **Updates.** Rebuild the image after a lockfile or toolchain change. The build tries to carry
  logins to the new image. If one stays on the previous image, inspect `capcomd env doctor`
  and sign in again as needed. Login images contain credentials. Keep them private.
- **Network and secrets.** Agents and checks use Docker’s network. An API key in the environment
  is readable by the agent. Docker rejects profiles that require an egress allowlist.
  Use [boxd](boxd.md) for host-bound secrets, `secrets sync` or provider-enforced allowlists.

## Limit parallel work

Size the team for the CPU, memory and disk the build needs. Production dispatch does not calculate
an agent limit from free memory. Set `children.maxChildren`, `children.maxDepth` and
`children.maxTotalDescendants` in [profiles](agents.md) to bound delegation. Set a run budget
to control spend. A budget alone cannot protect the machine from too many simultaneous builds.

## Writing a provider

Implement `SandboxProvider` in `src/providers/sandbox.ts` and register it in
`src/providers/registry.ts` and `src/dependencies.ts`. Check these requirements before exposing it.

1. Make `ensure` idempotent by `idemKey` across restarts. Honor the snapshot and lifetime in
   the spec. Support renewal, listing and idempotent destruction.
2. Run argv with the supplied working directory and environment. Enforce the timeout and return
   the exit code, stdout and stderr. Detached agent processes must survive the call.
3. Support file upload and download. The host transfers Git bundles through
   `src/merge/transfer.ts`. Provide `sh`, `cat`, `split` and `git` and support chunks up to
   `CAPCOMD_TRANSFER_CHUNK_BYTES` (8 MiB by default).
4. Declare isolation, secret handling, network restrictions, snapshots and supported settings
   accurately. Check `GET /v1/sandboxes` and test unavailable features as well as successful runs.

See the [plugin API](spec/plugin-api.md) and [development guide](../DEVELOPMENT.md).
