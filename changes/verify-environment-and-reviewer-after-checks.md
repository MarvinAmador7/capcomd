Kind: feature

# CHANGELOG

- `capcomd verify` starts the reviewer only once the checks passed. It used to start with the checks, so every verify whose checks failed (or couldn't run) cloned the repository for a reviewer and spent its first tokens, then cancelled it ("not needed: the checks failed"). Now such a verify spawns no reviewer at all. A verify whose checks pass is reviewed as before, and takes the checks' time plus the review's; `CAPCOMD_REVIEW_PARALLEL=1` starts the reviewer alongside the checks again (`CAPCOMD_REVIEW_PARALLEL=0` is now the default and needs no setting).
- A verify whose checks couldn't start says so as its own outcome: `result.checks.kind` is `environment` (also on the agent's `result.verification.checks`), with `result.checks.fix`, the command that sets the checks sandbox right, when capcomd knows one (e.g. `capcomd env build --sandbox docker`). The reason text is unchanged ("checks couldn't run: …"), the verify still ends `failed`, and a verify whose checks ran and failed has no `kind`, so anything that reads only pass or fail works as before. A check whose own program isn't in the checks sandbox (`bun` of `bun run typecheck`, when there is no bun) is now reported this way, naming the program, instead of as failed tests.
- `capcomd run` on This Mac checks, before it starts, that the first program of each of the project's checks (`run.checks`) is on the PATH the checks run with, and refuses in one line when one isn't, naming the program and the check: `the project's check "unit" can't start on This Mac: bun isn't on the PATH its checks run with (…)`. Before, the run started and its agents worked, and only the first verify said the checks couldn't run. Runs on Docker or boxd aren't checked this way: their checks run in their own machines.

# Spec

The built-in reviewer gate spawns the reviewer at `verify.judging`, once the checks passed; its `verify.starting` listener starts it alongside the checks only with `CAPCOMD_REVIEW_PARALLEL=1` (it was the default, turned off with `=0`).
