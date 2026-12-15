Kind: feature

# CHANGELOG

- `capcomd evidence list|show|cat|add` ask the running daemon, like the other commands, and print one line on stderr
  naming the store they used (`evidence: from the daemon at <socket>`), so stdout, `--json` and an artifact's bytes
  stay clean. With no daemon running they stop with a hint: start it (`capcomd serve`), or pass `--local`.
- `--local` reads and writes the evidence store on this computer directly, as before
  (`evidence: local store <path> (--local)` on stderr).
- `capcomd evidence show` and `capcomd evidence cat` take `--run-id <runId>`: the daemon finds a record in its run.
  With `--local` they still find the run themselves. The commands they print include `--run-id`.
- `capcomd evidence cat --grep <text>` and the `grep` of `GET /v1/runs/{runId}/evidence/{evidenceId}/artifacts/{name}`
  match fixed text without regard to case (`a.b` finds only `a.b` and `A.B`), so a pattern that a regular expression
  would backtrack on can't slow the daemon down. A pattern such as `(` is no longer refused with 422. With `--local`,
  `--grep` is still a regular expression.
