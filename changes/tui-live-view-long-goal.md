Kind: fix

# CHANGELOG

- `capcomd tui`: a long goal no longer fills the Live view. The goal is now one line (the run's title, or the goal's
  first sentence) cut to the width; press `g` to read the whole goal in a panel that scrolls (`j`/`k`, `space`/`b`,
  `G`) and `g`, `q` or `esc` to close it.
- `capcomd tui`: the Live view gives the agent tree the screen. Each agent shows its title (when it has one), role,
  cost and elapsed time, with a line under it saying what it is doing now (its latest step, question, message, verify
  or merge). A tree taller than the screen says how many agents are above and below, and `j`/`k` scrolls it. Recent
  events fill the rows that are left.
- `capcomd tui`: event data, span details and the header stay on one line each in every view, however long or
  multi-line the text in them is, so no view grows past the screen.
