#!/bin/sh
# AGENT_BIN overrides even AGENT_CLAUDE_BIN. Route the two wire formats
# explicitly so a Claude Code thread never receives Codex events.
set -eu
fakes="$(dirname "$0")/../../../tests/agents"
case "${1:-}" in
  -p) exec "$fakes/fake-claude.sh" "$@" ;;
  *)  exec "$fakes/fake-codex.sh" "$@" ;;
esac
