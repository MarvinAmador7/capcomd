Kind: feature

# CHANGELOG

- In the desktop app, type `/` (or `$`) in a message or a goal to pick a skill: the project's, yours and your plugins', in one list you can search. It sits in the sentence as a chip, and you can pick up to eight. `+` now only attaches files.
- A skill you pick reaches Claude Code, Codex and fx whole, with its scripts and guides, on This Mac, in Docker and in the cloud. Of your own skills, only those you pick, or that an agent always uses, are copied to another machine.
- Every agent now knows of every skill, wherever it is kept: one in `.claude/skills` is no longer only Claude Code's, nor one in `.agents/skills` only Codex's. They are opened when a task needs them.
- When a project and you have a skill with the same name, the project's is used. Yours is still there as `user/<name>`.
- With tool calls shown, a thread says which skills were behind an answer, also when nobody asked for them. Press a skill anywhere to read it beside the thread, with its files.
- An agent's page has **Always uses**: the skills they start every task with. An agent can hand a skill to a teammate with `--skill`.
- Turn a skill off for one project from the list. Nothing in the project changes.
- For API clients: `GET /v1/skills?repo=` lists a project's skills, `GET /v1/skills/text` reads one, `POST /v1/skills` turns one off or on (capability `skills.project`).
