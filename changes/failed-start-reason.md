Kind: fix

# CHANGELOG

- A run that fails while it is being created (for example, its goal branch can't be pushed because git isn't signed in) is now listed as `failed` with the reason (`reason` in `GET /v1/runs`), instead of disappearing.
- With This Mac as the default place, the model and planner choices no longer say "Not logged in" when you are signed in to Claude Code or Codex on your Mac.
