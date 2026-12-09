Kind: fix

# CHANGELOG

- While the daemon starts its engine again after the laptop slept, `capcomd status`, `capcomd tree` and the other
  commands no longer answer "Rivet engine not reachable … Start the engine with `capcomd serve`": starting a second
  daemon in that window made it fight the first over the ports. The error keeps its code (`engine_unreachable`, exit 4)
  but now says what the daemon is doing, in the words `capcomd doctor` shows ("the daemon is resuming after sleep
  (slept 12 min): engine restarting (recovering: engine, actors)"), and to retry in a few seconds. With `--json` it has
  `retryable: true` and a new `error.recovery` (the same object as `status --json`'s `recovery`). When no daemon is
  recovering the error is what it was.
- `capcomd status <run>` shows its `Daemon: resuming after sleep (…)` row also when the answer itself waited for the
  engine to come back.
