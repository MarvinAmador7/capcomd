# Worktrees for agents

`capcomd worktree` (and the `capcomd_worktree` MCP tool) gives each agent on your machine its own `git worktree` of a
project: on its own branch, outside your checkout, with its own ports and environment. Any driver can use it on its
own (Claude Code in your terminal, Codex, Hermes), with no capcomd run. capcomd's This Mac sandbox uses it for its
agents too ([ADR-028](adr-028-host-mode.md)).

A worktree carries what an agent needs beside the checkout:

| | |
|---|---|
| name and branch | named from the repository's conventions (`fix/login-timeout`); the branch defaults to the name |
| base | the ref it started from (default: `origin/<target>`, else the target, else `HEAD`; a parent's branch with `--parent`) and that commit |
| links | the run, agent, goal, pull request and issue it serves |
| status | `active`, `blocked`, `review`, `done`; the bridge sets `verified` and `merged` |
| notes | checkpoints: each note keeps the commit the worktree was at |
| parent | the worktree it branched from |
| ports | a block of its own (`PORT`, `CAPCOMD_PORT_BASE`, `CAPCOMD_PORT_COUNT`), so parallel agents' servers never collide |
| environment | `.capcomd-worktree/env` in the worktree, to source; `capcomd worktree env` prints it |
| Apple defaults | `CAPCOMD_DERIVED_DATA`, `CAPCOMD_SIM_SET` (a private `simctl --set`), `CAPCOMD_SIM_DEVICE`, `CLANG_MODULE_CACHE_PATH` |
| lifetime | the sweep acts on it a week after its last change; it never deletes a branch with unmerged commits |

## Commands

```bash
capcomd worktree create fix/login-timeout --run-id run-… --note "repro first"   # --base REF, --parent SEL, --checkout PATH
cd "$(capcomd worktree show name:fix/login-timeout --json | jq -r .worktree.path)" && . .capcomd-worktree/env
capcomd worktree list [--all] [--json]            # this project's (--all: every project's)
capcomd worktree show [SEL]  ·  current  ·  env [SEL]
capcomd worktree set SEL --status review --pr https://github.com/o/r/pull/12
capcomd worktree note SEL "parser done; printer next"
capcomd worktree verify SEL [--run-id R]          # push its branch through the host, run the run's checks and reviewer
capcomd worktree merge SEL                        # land exactly the commit that verify passed
capcomd worktree rm SEL [--force] [--delete-branch]
capcomd worktree sweep [--dry-run]
```

`SEL` is `id:<id>`, `name:<name>`, `branch:<branch>`, `path:<path>` (the worktree holding that path), `current` (the
one you're in), or a bare id, name or branch. Every command takes `--json`.

## Verify and merge

`verify` needs a run (`capcomd run new` in the project, then `--run-id`, or `set --run-id` once). It takes the
worktree's committed branch tip (uncommitted changes are refused), bundles it, checks the bundle on the host the way
an agent's work is checked, pushes it from capcomd's mirror to the remote, and starts `capcomd verify` on that branch:
the project's checks in a fresh clean-room checkout, merged with the latest target, and the run's reviewer. `merge`
lands exactly the commit that passed (`capcomd merge --require vfy-…`); a commit made after the verify is refused until
you verify again. A branch that moved on the remote is never overwritten.

## Settings

In the project's `.capcomd/config.json`:

```json
{
  "worktrees": {
    "dir": "~/worktrees",
    "shared": ["node_modules", ".build"],
    "copy": [".env", ".env.local"],
    "setup": "bun install --frozen-lockfile",
    "teardown": "docker compose down",
    "ports": { "base": 41000, "size": 10 },
    "ttlHours": 168,
    "apple": true
  }
}
```

- `dir`: where worktrees go (also in `~/.capcomd/config.json`; `CAPCOMD_WORKTREES_DIR` wins). Default
  `~/.capcomd/worktrees/<project>/<name>`, never inside your checkout.
- `shared`: git-ignored folders cloned from your checkout into each new worktree. On macOS this is an APFS clone
  (`cp -c`): instant and no extra disk until a file changes. Default `node_modules`.
- `copy`: git-ignored files copied (git pathspec globs), such as env files. Lines in a `.worktreeinclude` file at
  the repository's root add to it. Default `.env` and `.env.*`.
- `setup` / `teardown`: shell commands run in the worktree, with its environment, after it's made and before it's
  removed. A failed setup leaves the worktree and says why (`setup` in its record).
- `ports`: the first port and the block size. Blocks are handed out lowest first.
- `ttlHours`: hours after its last change before the sweep looks at it; `0` keeps it until you remove it.
- `apple`: the Apple defaults. On by default on macOS for a project with an `.xcodeproj`, `.xcworkspace` or
  `Package.swift`.

## What `rm` and the sweep keep

`rm` refuses a worktree with uncommitted changes (`--force` throws them away). It removes the worktree, its
simulators and its record, and deletes the branch only when every commit on it is merged: in its base or on a remote.
`--delete-branch --force` deletes an unmerged branch too. The sweep follows the same rule. Past its lifetime, a clean
worktree is removed and its branch kept if it has unmerged commits. A worktree with uncommitted changes is never swept.

## Apple projects

Each worktree gets its own DerivedData (`xcodebuild -derivedDataPath "$CAPCOMD_DERIVED_DATA"`) and its own simulator
set (`xcrun simctl --set "$CAPCOMD_SIM_SET" create|boot|install|launch|io …`), both inside the worktree, so agents
building in parallel never share a build folder or a booted device. `xcodebuild test` can only use a device in your
default simulator set: create one named `$CAPCOMD_SIM_DEVICE` (`xcrun simctl create "$CAPCOMD_SIM_DEVICE" "iPhone 16
Pro"`) and pass `-destination "platform=iOS Simulator,name=$CAPCOMD_SIM_DEVICE"`. `rm` deletes both.

Under an agent harness's own sandbox, also pass `OTHER_SWIFT_FLAGS='$(inherited) -disable-sandbox'` to xcodebuild
(`swift build --disable-sandbox` for SwiftPM). Swift macros and package manifests otherwise start a sandbox inside
the harness's sandbox, which macOS refuses (`sandbox_apply: Operation not permitted`). ADR-028 §3 has the details.
