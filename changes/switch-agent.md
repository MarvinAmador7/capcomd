Kind: feature

# CHANGELOG

- Switch agents inside a thread. The model dropdown in a thread now lists Claude Code, Codex and fx; pick another one
  and it takes over from your next message, with the conversation so far. The model button shows your choice; pick the
  first agent again to go back. The new agent starts a session of its own, so its first reply takes
  longer, and in a very long thread it gets the latest part. In the CLI: `capcomd send <run> <agent> <text> --provider codex`.
- fx can lead a thread: it is in the desktop app's agent dropdown, and `capcomd run --planner-provider fx` starts one.
- fx runs on This Mac with the `fx` and login you already have. It uses the model you chose in fx, and
  capcomd leaves your fx settings and shell profile as they are.
- On This Mac, a Codex planner no longer writes capcomd's command rules into your own `~/.codex/rules`. If you have a
  `capcomd-orchestrate.rules` file there, delete it.

# Spec

The agent seam's `AgentCommandCtx.onHost` (additive): the CLI runs as the user on their own machine, so `command` leaves
their settings and shell profile as they are (§7.3). `agent-codex` and `agent-fx` use it.
