Kind: feature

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
- You choose how agents run on This Mac. The default is the agent's own sandbox. **Full access** runs an agent as you
  with no sandbox (Codex `danger-full-access`, Claude Code `bypassPermissions`). Codex needs it to run iOS Simulator
  tests, because Codex's sandbox can't use the simulator. Set it:
  - for everyone, in Settings › This Mac › Agent permissions on This Mac (or `sandboxes.host.agentPermissions` in
    `~/.capcomd/config.json`);
  - per profile, with its "On This Mac" setting in the Team screen: Default, Agent's sandbox, or Full access. It is
    the profile's own `hostSandbox` (`harness.hostSandbox`), which only This Mac reads.

  The order: `CAPCOMD_CODEX_SANDBOX`, then the profile's `hostSandbox`, then your default
  (`CAPCOMD_HOST_AGENT_PERMISSIONS`, then the config), then the agent's sandbox. A profile's `sandbox: read-only` still
  narrows Codex's own sandbox on This Mac. Agents in VMs run exactly as before, whatever these say.
- `capcomd setup check` and `capcomd doctor` say once when a Codex profile would run in its own sandbox on an Apple
  project, and where to change it.
- How many agents run at once on This Mac follows your Mac's memory (4 GB per agent by default, 4 GB kept for you). Set
  it with Memory per agent or `CAPCOMD_HOST_AGENT_MEMORY_MB`, or turn the cap off with `CAPCOMD_HOST_AGENT_CAP=off`.
- `capcomd setup check` on a This Mac project checks macOS and that each agent CLI you use is on your PATH.

# Spec

With This Mac: the built-in `sandbox-host` provides the `host` sandbox (§17.1; descriptor isolation `host`, listed, settings `idleLifetime`, `agentMemory` and the new `agentPermissions`, so `SandboxDescriptor.settings` gains `agentPermissions`); the agent seam's `AgentConfig` gains `host` (additive: on This Mac the CLI uses its own sandbox and permission mode, `permissionMode` and `settings` for Claude Code; absent when the agent has full access there, and the CLI then runs as in a VM); profiles gain `hostSandbox` (`harness.hostSandbox`: default, agent or full; read only on This Mac; an override can't widen it to full).
