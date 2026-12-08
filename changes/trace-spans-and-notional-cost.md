Kind: fix

# CHANGELOG

- `capcomd trace` no longer prints rows twice. An agent that finished and was continued by a message had its
  `agent.run` span recorded once per turn, and every span under it (its `git.clone`, `git.push` and `sandbox.exec`
  rows) was then listed under each record. They are now one `agent.run` row, from its first turn to its last.
- The span over an agent's whole run is now named `actor.worker.runAgent`. It used to be `actor.worker.pushBranch`, so a
  ten-minute agent run read as a ten-minute push. `actor.worker.pushBranch` is still there, inside it, and covers the
  push alone. If you look for the agent's run in a trace by the name `actor.worker.pushBranch`, look for
  `actor.worker.runAgent`.
- `sandbox.exec` and `git.*` spans say which command ran (`sandbox.command`): the first 120 characters, with secrets
  redacted before the cut. Redacted: known token shapes, credentials in a URL, what follows `Authorization:`,
  `Bearer` or `Basic`, and the value of an assignment or flag whose name says it is a secret (`FOO_TOKEN=…`,
  `--token …`, `--password=…`, names with SECRET, PASSWD, API_KEY or ending in `_KEY`). A secret passed any other
  way (a bare argument, `-p …`, `curl -u user:pass`, JSON in the command) is not recognized and would show.
- `capcomd tui`: the header and the Rollups view show the notional cost of work on plan logins, named as such
  (`~$7.74 notional`, or `$1.20 · ~$7.74 notional` when part of the run was billed), instead of `$0.00`. An agent that
  is still running after a finished turn shows the notional cost of its turns so far, and a late update no longer
  takes a finished agent's cost away.
- `capcomd tui`: "Time in span family" (Rollups) and an agent's time (Timeline) count each moment once. Nested spans
  were added up, so the agent time of a run could be several times its wall time.
