# CHANGELOG

- New place: **This Mac** (`--sandbox host`). Agents run on your Mac itself, with no VM, so they can build and test
  Apple apps with Xcode and the iOS Simulator. It's opt-in per project (`capcomd setup project --sandbox host`), macOS
  only, and never the default. It runs on your Mac with your agent's own permissions and sandbox, which is weaker
  isolation than a VM. See docs/providers.md → This Mac.
- On This Mac each agent works in its own `git worktree` of your checkout (see `capcomd worktree`), with its own ports
  and, for Apple projects, its own DerivedData and simulator set. Its work still lands only through verify (checks in
  a fresh clone) and merge.
- Agents on This Mac use your own Claude Code and Codex logins and settings, and run in the CLI's own sandbox: Codex
  `--sandbox workspace-write`, Claude Code `--permission-mode acceptEdits` with its sandbox on. capcomd never passes a
  bypass flag there. Change the defaults with a profile's `sandbox`, `CAPCOMD_CODEX_SANDBOX`,
  `CAPCOMD_HOST_CLAUDE_PERMISSION_MODE` or `CAPCOMD_HOST_CLAUDE_SETTINGS`.
- How many agents run at once on This Mac follows your Mac's memory (4 GB per agent by default, 4 GB kept for you). Set
  it with Memory per agent or `CAPCOMD_HOST_AGENT_MEMORY_MB`, or turn the cap off with `CAPCOMD_HOST_AGENT_CAP=off`.
- `capcomd setup check` on a This Mac project checks macOS and that each agent CLI you use is on your PATH.

# Spec

With This Mac: the built-in `sandbox-host` provides the `host` sandbox (§17.1; descriptor isolation `host`, listed); the agent seam's `AgentConfig` gains `host` (additive: on This Mac the CLI uses its own sandbox and permission mode, `permissionMode` and `settings` for Claude Code, never a bypass).
