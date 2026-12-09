Kind: fix

# CHANGELOG

- After the laptop sleeps, `capcomd status <run>` no longer answers "Run … not found" for a run that exists while the
  engine comes back. It answers a new retryable error, `engine_recovering` (exit code 5; `retryable: true` in `--json`),
  that says the engine is recovering, what the daemon is doing about it ("resuming after sleep (slept 12 min): engine
  restarting") and to retry in a few seconds. "not found" (exit 3) now only means the engine said the run doesn't
  exist. `capcomd run archive` and `capcomd run restore` do the same instead of "run … not found".
- `capcomd status` and `capcomd doctor` show a `Daemon: resuming after sleep (…)` row, with what is still recovering
  (the engine, the agents' actors), while the daemon recovers; `capcomd status --json` has it as `recovery` (`null`
  when nothing is recovering). The daemon's `GET /v1/health` answers the same `recovery`, and its event feed
  (`GET /v1/events?scope=daemon`) lists `daemon.resumed`, `engine.restarted` and `engine.ready`.
- Scripts that read the error `code`: `engine_recovering` joins `engine_unreachable` as "ask again later". Errors from
  an engine that was up but not answering (a deadline or a timeout of its own) used to come back as `run_failed` or
  `not_found`.

# Spec

With honest errors while the engine recovers after a sleep: §8.3 maps the kernel's new `RelayError` code `engine_recovering` (the engine is up but not answering yet) onto `PluginError` `unavailable`, like `engine_unreachable`.
