Kind: fix

# CHANGELOG
- **A profile's tool limits hold when you switch agents.** A thread whose profile limits what the agent may do can't be handed to another agent program that can't keep to those limits; the message says so instead of dropping them.
- On This Mac, a profile's allowed tools are the only ones of Claude Code's editing and web tools it gets, even when your own Claude settings allow more. Commands your own settings allow still run.
- Approving an agent's instructions now goes with the agent, not its file, so moving the file can't change them unseen. A system prompt added later waits for your approval too.
- Teammates who write to each other a lot over a long thread are no longer cut off: the limit on going back and forth starts over when you or their leader writes.
- What you write on an agent's page is saved even if you leave while something else is being saved, and picking a leader after giving someone a task alone isn't undone.
- `POST /v1/files/local` needs the `configure` scope: a client that can only steer can't have capcomd read a path on your machine.
- A teammate who only answers a question about work that is already merged no longer sends the leader off to merge it again.
- `tag` in `POST /v1/runs/{runId}/agents/{agentId}/messages` also takes the id of an agent the planner has in the run, so a message can go to that very agent.
