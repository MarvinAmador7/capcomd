Kind: feature

# CHANGELOG

- **Agents** in the Mac app now shows every agent across your projects, live: who needs you, what is being worked on, what came back since you were away, and who is free. It replaces **Needs you**; the number beside **Agents** counts what waits for you. Choose which projects to see beside the title.
- You can decide on a question without opening its thread. It comes with why it's asked, the files behind it, where each answer leads and which agents are waiting, and the one holding up the most comes first. If an agent gave no reason, press **Ask why**.
- `capcomd ask` now needs `--why`. An option can say where it leads (`--option "Adyen :: needs a new account"`), and `--file path:from-to` attaches the lines behind the question.
- When Codex or fx asks with its own question tool, the question now reaches you like any other: in the thread, on the task and under **Needs you**. Several asked at once are answered together. Nothing is marked as the agent's pick, because these tools don't say. Before, fx was told questions weren't supported, and Codex's were only text in the thread.
- `GET /v1/feed` (capability `feed`) lists what every thread is doing and how the finished ones came out, in one request.
- When an agent suggests someone new for the team, you now meet them: their face, name, what they'd do and why they're needed. Read their whole soul, change anything in place, then choose **Add to the team** or **Not now**, with a note if you like.

# Spec

The agent seam's `AgentEvent.ask` (additive, §7.3): `{id, questions: [{question, options: [{label, leads?}]}]}`, set by a provider whose CLI's own tool asked the user. The kernel records it as the agent's question (capability `agents.ask`) with no recommendation: `recommend` is empty in `agent.asked` and absent from the approval's subject, and approving it is refused (it needs an answer). Several at once are `questions`, and `options` is empty. `agent-codex` and `agent-fx` set it
