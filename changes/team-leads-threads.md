Kind: feature

# CHANGELOG

- In the desktop app, a project with profiles of its own now starts new threads with its own planner, the one tagged `plan`. Before, every thread started with the `planner` profile that setup writes, which can't bring in profiles you made.
- The goal box shows who a new thread starts with. Press the name to choose who leads the team, or one member to work alone. The app remembers who leads in each project.
- A title such as "Selene · Planner" shows as "Selene" in threads, tabs and messages.
- A thread led by someone with a name reads like a group chat: each speaker's name is above their words, in the color of their face, and their words are in a bubble. When a message names a teammate, their name has their color and face; press it to open their thread.
- Helpers show by name first in the conversation ("Alba, payment form"), and the project pane's tasks show who has each one.
- Fixed: names were missing in threads of a project that isn't in capcomd's project list, unless its folder was the selected one. The app now remembers the folder of each project you pick.
- Whoever leads a thread now knows the team: who they are themselves, each teammate's name, what they are for, what they can do and what they cost, and who isn't theirs to bring in. Before, a planner got only a list of profile names. Helpers know who they are and who leads them.
- Tag a teammate: type `@` in a message or a goal and choose from the project's team. A message that opens with a tag ("@Nova you there?") goes straight to them, in a new thread too, whether or not the leader may bring them in: you get their answer and nothing else, and the leader reads of it with your next message to it. A tag further on ("have @Nova check it") is for the leader to arrange.
- In a thread with a team, everyone speaks for themselves. A teammate's result is their own message, with its checks, files and pictures, and opens with whom it answers ("@You", "@Selene"); the leader no longer quotes it. Workers without a name report to the leader, and the thread shows them only when something needs you.
- A team's thread now shows only messages. Each teammate says what came of their work in a sentence or two, with the file and who reviewed it underneath ("MEDLAR.md · reviewed by Themis"); press the file to open the task with its full report. One line at the end says who is at work ("Nova is working on fact check"). What the leader writes on the way is folded away, unless it is for you or something went wrong.
- A review shows as part of the work it is about. The reviewer speaks in the thread only when it turns the work down, and tells the author.
- Threads no longer show an agent's thinking, or capcomd's own commands (verify, merge and check included).
- New for agents: `capcomd result --say "<message>"` is what the agent says in the thread about its work, beside its report. Hand-back items carry it as `child.say`.
- Names in a thread no longer carry the role: "Selene", not "Selene · Planner".
- A thread that is only conversation has no project pane, no helper count and no "nothing landed" warning.
- Teammates can write to each other: `capcomd send <name> "…"`. The answer goes to whoever asked. After four messages from one to another in a thread, their leader settles it.
- New for clients: `POST /v1/runs` and `POST /v1/runs/{run}/agents/{agent}/messages` take `tag`, a list of profiles the message is written to (capability `agents.messages.tag`; `capcomd run --tag <profile>`). Messages carry `tagged`, hand-back items `child.replyTo`, and agents `direct`.
- Profiles are picked up while you work. Add, rename or remove one and the app shows it in a few seconds; a thread's leader hears of it with your next message and can bring the new person in at once, if its profile lists them. No restart and no new thread.
- New for agents: `capcomd team` (and the `capcomd_team` tool) says who is free, who is on what, who is stuck and what each finished in the thread. `capcomd spawn --why "<why this person>"` records why someone was chosen; the task in the project pane shows it, and `GET /v1/runs/{run}/agents` returns it as `why`.
- Teammates who only check or report can now write to the rest of the team, attach evidence and say in the thread what came of it.
- An answer between teammates no longer starts another round of replies.
- On This Mac, agents can't use Claude Code's own session messaging, which could reach your other Claude sessions. They write to each other with `capcomd send`.
