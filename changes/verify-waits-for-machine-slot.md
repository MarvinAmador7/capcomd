Kind: feature

# CHANGELOG

- A direct-mode `capcomd verify` now takes a machine slot before its check command runs, as `capcomd check` already
  did, where the place has a cap (Docker, and This Mac while its agent cap is on, the default; the cloud has none). A
  verify, a check and the run's agents then share the place's slots instead of all running at once on one machine.
  Nothing waits when nothing runs: no check command, or a tree that already passed the same command.
- An agent that asks for a verify or a check and waits for it lends that check its own slot: the check runs at once on
  the agent's slot (one of its checks at a time), so an agent never waits for a slot that only it could give back. This
  fixes `capcomd check` from an agent on a full place (for example a Mac with room for one agent), which waited out
  the slot wait and failed. A verify or check asked by you, a driver or a plugin waits for a free slot.
- The time a verify waited for its slot is the evidence's queue time (`queuedMs` in `capcomd evidence`), not the
  check's duration.
- When no slot comes free within `CAPCOMD_CHECK_SLOT_WAIT_MS` (20 minutes by default, the same setting and default as
  `capcomd check`), the verify ends as checks that couldn't run, never as the branch's failing tests: its
  `checks.reason` says `checks couldn't run: no machine slot came free on <place> in N minute(s) (U of S in use) (not
  the branch's tests)`, `checks.kind` is `environment`, its outcome is `inconclusive`, and the command never ran.
  Verify again once agents on that place have finished, or lower the per-agent memory so more fit.
