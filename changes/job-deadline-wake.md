Kind: feature

# CHANGELOG

- `capcomd job start --deadline 40m -- <cmd>` (MCP `capcomd_job_start` with `deadline`) gives a background job its own
  fallback deadline, and `capcomd wake --job <id> [--in 40m]` does the same for a job already running (asked again with a new `--in` or `--at`, it moves that deadline). It is one
  wait: the job's result is your one message; if the deadline comes first, a message says the job is still running,
  and its result still comes once when it ends. `wake --cancel` and `job kill` work on it as on any wake or job.
- Fixed: an agent that armed a separate safety timer next to a job no longer has to use one, and a finished agent is
  no longer held open by a job deadline it no longer needs: the deadline goes with the job's result (or with a job
  you killed). Prefer `--deadline` over a separate `capcomd wake --in` for a job.
- Codex agents (which can't be woken by a message) get `--deadline` as a foreground wait of up to 90 seconds,
  answered with `deadline: "not armed"`; read the job with `capcomd job output` after that.

# Spec

Job wakes (§16.2 rule 1, ADR-026 §3): `job start --deadline` (MCP `capcomd_job_start` `deadline`) and `wake --job <id>` arm a wake of kind `job` on one of the caller's own exec jobs, its time the fallback deadline (`wake --job` with a time on a job whose wake is armed moves that wake to it, answered `retimed: true`); the job's end fires it in the transaction that records `job.ended`, with the job's own message (`from: <jobId>`, the normal delivery's idempotency key), so one message comes whichever order the end and the arming take; a deadline first sends one "still running" message from the wake and the result still comes once; an end with no message retires it (`agent.wake_cancelled` reason `job`, additive); `agent.wake_armed`/`agent.woken` `kind` gain `job` and `agent.wake_armed` an optional `job` (additive); the supervisor drops a job wake's marker once that job's message is delivered. Codex arms none: `--deadline` is a foreground wait (at most 90 s), answered `deadline: "not armed"`.
