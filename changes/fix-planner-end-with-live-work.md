Kind: fix

# CHANGELOG

- A planner or lead can no longer end a run while its agents are still working or a verification or merge it started is still running. Before, a planner could end 5 seconds after its last message with a review pending: the run read as finished, the agents it had sent back for rework were stopped, and nothing was merged. Now the planner stays in the run: it waits, the thread says so, and it continues when one of its agents or the verification ends.
- An agent's CLI no longer exits at the end of a turn that armed a wake when a message was already waiting for it (a wake-up that fired mid-turn): the wake still reaches it.
- A run whose planner ended with finished work never verified or merged is no longer "ready": it is `stopped`, and `Run.goalBranch.reason` (also `reason` in `GET /v1/runs/{runId}/goal`) says why, e.g. "Stopped: the planner ended with the work of 2 agents not on the goal branch (agt-…: never verified; …)". A run whose planner failed while its agents were still working says that too. Show the reason next to "Stopped" instead of "Finished".
- A run whose agents were stopped because their parent ended while they were working now ends `run.cancelled` (cause `parent_ended`, with a `reason`), not `run.completed`.
- A message an agent hadn't read when its attempt ended now continues it without stopping its agents or marking the goal ready under it.

# Spec

With the held orchestrate agent: an orchestrate agent whose attempt ends while its agents, or an op of its subtree are still going is not finished (§16.1 item 3): its wakes stay armed (the kernel arms one when it armed none), what fires continues it, and nothing ends for it (no reaping, hand-back, `run.goal_completed`, `run.completed`); a planner's end is a ready goal only when no finished work of the run is unverified, unmerged or waiting for approval, else the goal is `stopped` with `Run.goalBranch.reason` (additive); agents reaped because their parent ended end the run `run.cancelled` with cause `parent_ended` and a reason.
