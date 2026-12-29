Kind: fix

# CHANGELOG

- Runs on This Mac answer in a few seconds, on the first message and on every one after it. The planner now starts from
  your local checkout straight away, and capcomd creates and pushes the run's branch in the background instead of making
  you wait for it. Helpers still start from that branch, once it is ready. If the branch can't be pushed, the run ends
  as failed and says why.
- Claude Code on This Mac no longer waits for all of your own MCP servers before its first reply: they connect while it
  answers. Set `CLAUDE_CODE_MCP_STARTUP_WAIT_MS` for the daemon to choose another wait.
- Replies from agents on This Mac show up within a quarter of a second, instead of up to two seconds later.
