Kind: feature

# CHANGELOG

- Desktop app, Settings › Accounts: one row per agent (Claude Code, Codex, fx) instead of one row per agent and place.
  Each row says where the agent stands in one line ("Ready everywhere · Claude plan", "Needs a login on 1 place · ready
  on 1", "Not logged in") and has one button: **Log In…** when a place needs a login (it logs in to the first place that
  needs one, the place new runs go to first), **Log In Again…** when all are ready.
- **Places** under each row opens the list of places with each one's login and its own Log In… button; places that need
  a login come first, and a long list is grouped by kind and shows three of a kind until you press "and N more…".
- This Mac no longer says "Unknown": it says "Uses your Mac's own login" and has no button, because capcomd uses the
  login you made in Terminal there and does not manage it. It is not counted as a place that needs a login.
- Places are named "Cloud", "Isolated (Docker)" and "This Mac" on this page.
- While a login is open in Terminal the row says "Waiting for the login…", and the other Log In… buttons wait until it ends.
