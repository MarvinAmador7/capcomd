Kind: fix

# CHANGELOG

- Closing the laptop no longer costs an agent its machine or its background jobs. A machine's idle lifetime and a
  background job's limits (its own timeout, and `jobs.afterTurnMs` since its agent's last step) now count only the time
  the computer was awake, and for 15 minutes after it wakes nothing is deleted or stopped for them, so the agent can
  pick its work up first. Before, an hour asleep looked like an hour idle: on wake the daemon deleted the agent's
  machine and stopped its jobs. A parked machine's retention is still a fixed time, and a machine at a remote place
  (boxd) can still be deleted by that place if the computer sleeps past the machine's lifetime.
- An agent's recorded wall time no longer includes the time the computer was asleep.
