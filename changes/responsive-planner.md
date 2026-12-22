Kind: fix

# CHANGELOG

- In a planner or lead using `tools.mode: orchestrate`, a blocking `await` or `wait-any` now returns `done: false` and `interrupted: "inbox"` when a message needs attention, even from outside the wait list. Follow the returned hint, handle the decision and check unfinished work again.
- The in-sandbox CLI and MCP inbox return complete messages in pages so a busy inbox no longer loses unread messages to response truncation. When `more` is true, use the returned `after` cursor for the next page.
