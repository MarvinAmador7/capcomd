Kind: breaking

# CHANGELOG

- An agent's page now opens on its soul: who it is and how it works, in one text you edit in place. It is the profile's `SOUL.md`, or the text under `prompt` in a profile that hasn't moved yet. New agents proposed by a planner start with a short one, and a profile without one offers a starter.
- **What … reads** on that page lists everything the agent is given before its task, in order, and who wrote each part. Press one to read it.
- **Agents** can move a project's prompts into a `SOUL.md` per agent. It shows every file before and after, the words don't change, and nothing moves until you choose **Move all**.
- What you write in the app is approved as you write it, so `capcomd profiles trust` is no longer needed after an edit there.
- **Breaking:** when a project's approved `SOUL.md` changes outside the app (a pull, an agent, an editor), its agents no longer stop. New ones keep the last text you approved, and the page shows the change with **Approve** and **Undo**. To use the new text, approve it there or run `capcomd profiles trust <name>`.
- **Breaking:** once you have approved an agent's soul, text added under `prompt` in its project profile waits for your approval too.
- In a thread, press an agent's face to see when it got its soul and what was edited since.

# Spec

A project persona that changed after it was approved no longer refuses the spawn: `prompt.persona` is then the last approved text (its hash pinned), and `prompt.append` the last approved one where a person approved it. Capability `profiles.soul`: GET, PUT /v1/profiles/{name}/soul, POST …/soul/approve, GET …/reads, GET, POST /v1/profile-souls, GET /v1/runs/{runId}/agents/{agentId}/soul
