Kind: fix

# CHANGELOG

- A run whose planner finished with nothing merged onto the goal branch (for example, its agent's verification failed) is no longer "ready": there is no `run.goal_completed` ("The work is ready on … open a pull request") for a branch with nothing on it. The goal is `stopped`, and `Run.goalBranch.reason` (also `reason` in `GET /v1/runs/{runId}/goal`) says "Stopped: nothing landed on <branch> (no agent's work was merged onto it), so there is nothing to open a pull request for". The same holds for a run you drive yourself: `capcomd goal done` is refused (`conflict`, reason `nothing_landed`) until some work was verified and merged onto the goal branch.
- A run no longer reads as finished while an agent waits for the answer to a question it asked. Before, `run.completed` came a few seconds after a planner asked you something, and again after you answered. Now the run stays running, with the question as its pending approval, and ends once: `run.completed` (or `run.failed`) when the work after the answer ends, or `run.cancelled` if you stop the run while the question is open.

# Spec

With the goal that needs landed work and the open question that holds the run: a goal is ready (`run.goal_completed`) only when at least one agent's work was merged onto the goal branch, else it is `stopped` with the `reason` "Stopped: nothing landed on <branch> …" (a new value of the existing `Run.goalBranch.reason` sentence; `capcomd goal done` is refused with reason `nothing_landed`); the lifecycle feed emits no `run.completed`, `run.failed` or `run.cancelled` while an agent whose attempt ended has a question open, and `run.cancelled` (cause `cancelled`) when that question is withdrawn with nothing else working. No hook, seam, route or contract shape changes.
