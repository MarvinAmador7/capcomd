Kind: fix

# CHANGELOG

- Closing the laptop no longer makes capcomd think your agents died. The time the machine was asleep is not counted
  as an agent's silence:
  - the watchdog no longer flags as stalled, or stops, agents that were only quiet because the machine slept. Its 15
    and 45 minute limits count awake time, and for 5 minutes after the machine wakes it flags and stops nobody, so the
    engine and the agents can report first;
  - `capcomd tree`, `capcomd inspect` and the app no longer show `no heartbeat for 3600s` or `no live driver` on
    running agents right after a wake. The heartbeat's age is awake time, and nothing is shown as dead for one stuck
    window (5 minutes; `STUCK_AFTER_MS`) after the wake;
  - the `idle` notice (and the stop that follows it, in profiles that ask for one) counts awake time too.

  An agent in a remote sandbox keeps working while the laptop sleeps. Its machine could not be heard meanwhile, so it
  gets the same wait after the wake: what it did shows with its first report, and it is called stalled, idle or dead
  only if it then stays silent. An agent that is quiet while the machine is awake is flagged and stopped as before.
