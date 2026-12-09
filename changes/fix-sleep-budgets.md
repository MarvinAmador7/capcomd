Kind: fix

# CHANGELOG

- An agent is no longer charged for the time your Mac was asleep. Closing the lid for an hour used to add an hour to
  the agent's wall time, so a `wallSeconds` budget or a profile's timeout could stop it the moment the Mac woke. Wall
  time and the timeout now count only the time capcomd was running.
- An agent no longer fails with "the sandbox provider didn't answer for 60 min" right after the Mac wakes. The 10
  minutes capcomd waits out a sandbox provider outage (`CAPCOMD_SANDBOX_OUTAGE_MS`) now count only time awake, and the
  first call that fails after a wake starts that wait again. A provider that stays down after the wake is still reported
  after 10 minutes.
- The time asleep is left out for every kind of sandbox, cloud machines included: an agent in a cloud machine that
  kept working while the Mac slept is not charged for that time either.
