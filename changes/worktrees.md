Kind: feature

# CHANGELOG

- `capcomd worktree` gives each agent on your machine its own `git worktree` of a project, outside your checkout:
  `create`, `list`, `show`, `current`, `env`, `set`, `note`, `rm` and `sweep`, with `--json` and selectors (`id:`,
  `name:`, `branch:`, `path:`, `current`). Each worktree has a branch named from your repository's conventions, its
  base, links to a run, agent, goal and pull request, a status, notes kept as checkpoints, a parent, its own block of
  ports (`PORT`) and an env file to source. Apple projects also get their own DerivedData and simulator set.
  Dependencies (`node_modules` by default) are APFS clones of your checkout's, env files are copied, and a project
  setup and teardown command can run. See docs/worktrees.md.
- `capcomd worktree verify` pushes a worktree's committed branch through capcomd's host checks and verifies it with the
  run's checks and reviewer. `capcomd worktree merge` lands exactly the commit that passed.
- `rm` and the sweep (a week after a worktree's last change, `ttlHours` to change it) never delete a branch with
  unmerged commits or a worktree with uncommitted changes.
- MCP: `capcomd_worktree` (`action: create|list|show|set|note|rm|sweep|verify|merge`). Clients that ask before
  destructive tools (Hermes) ask before it.

# Spec

With worktrees: `worktree` is a kernel command (§4.7.1, `KERNEL_COMMANDS`), so a plugin can't register `capcomd worktree`; front-mcp adds `capcomd_worktree` (§17.1).
