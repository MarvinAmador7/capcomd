Kind: feature

# CHANGELOG

- `capcomd evidence` asks the running daemon for its evidence store (`--local` reads this computer's store
  directly instead). `capcomd evidence list <runId>` prints one line per
  record, newest first (20, then a footer with the count; narrow with `--failed`, `--vfy <id>`, `--claim <id>`, page
  with `--limit` and `--cursor`). `capcomd evidence show <evidenceId>` prints one record with its excerpt and the
  command that reads each artifact. `capcomd evidence cat <evidenceId> [<artifact>]` prints an artifact's lines: the
  first 200, or `--lines 120:180`, `--grep <text>` (fixed text, matched without regard to case; a regular expression only with
  `--local`) or `--tail 60` (at most 400 lines a read, a pattern of at most 200
  characters). `--json` works on `list`, `show` and `add`. Nothing writes verification records yet, so until a later
  release a run's list holds only what `add` put there.
- `capcomd evidence add <file|-> --run-id <runId> --summary <text> [--claim <id>] [--name <n>]` attaches a file to a
  run as an exhibit. An exhibit is recorded as an agent's (`origin: agent`, verifier `exhibit`, outcome `not_run`):
  it is stored and shown, and is never counted as proof of a claim.
- harness.v1 API, capability `evidence`: `GET /v1/runs/{runId}/evidence` (filters `vfyId`, `claimId`, `outcome`;
  `fields`, `limit`, `cursor`), `GET /v1/runs/{runId}/evidence/{evidenceId}`,
  `GET /v1/runs/{runId}/evidence/{evidenceId}/artifacts/{name}` (`from`, `lines`, `tail`, `grep`, which is fixed text;
  a binary artifact is served as its bytes) and `POST /v1/runs/{runId}/evidence` (the steer scope), which adds an exhibit and ignores
  any `origin` in the body.
- A plugin can no longer register a CLI command named `evidence`: it is one of capcomd's own now.
