Kind: breaking

# CHANGELOG

- **Breaking:** on This Mac, agents now have full access by default. They run as you with no sandbox, so web search, web
  pages, downloads, the simulator and any command work without an approval nobody could give. To confine them again,
  choose Settings › This Mac › Agent permissions › Agent's sandbox, or set `hostSandbox: agent` in a profile. A choice you
  already made is kept, and Docker and cloud machines don't change.
- Limits are yours to add: a profile's allowed and denied tools are kept as you wrote them. Planners no longer lose web
  tools or unlisted commands on This Mac; they still don't edit files or run your code.
- The `reviewer` profile that setup writes starts with every tool except the edit ones, instead of a short list that
  refused the web. Existing projects keep their file: to open yours up, replace its `tools.allowed` list with
  `disallowed: [Edit, Write, MultiEdit, NotebookEdit]`.
- Tool lists in a profile take patterns: `Web*`, `*Edit`, `mcp__docs__*`, and `*` in `tools.allowed` for every tool.

# Spec

- `AgentConfig.host` is set on This Mac only when the user or the profile chose the agent's sandbox: full access is the
  default there (`agentPermissions` defaults to `full`).
