Kind: feature

# CHANGELOG

- In the desktop app, **Agents → Details** is now a page about that member instead of a form. Give them a task right there; other new threads keep the leader you chose.
- Press their title or description to edit it.
- A member's settings are one line, such as "Claude Code · Opus 5.5 · high effort · reads, never edits". Press it to change them. Models and the teammates a planner may bring in are picked from a list, lists are typed with commas and times in minutes.
- Changes save as you make them; there is no Save button. A change the profile can't take is refused with the reason, and the page shows what the profile really says.
- Fixed: a thread with one member working alone was marked failed when they answered without changing a file ("made no changes … spawn it with --report"). It now ends normally with their answer.
- A task given on a member's page runs on the agent and model that page shows, not on the ones your last thread used.
