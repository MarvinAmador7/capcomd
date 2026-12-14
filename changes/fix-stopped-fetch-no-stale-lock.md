Kind: fix

# CHANGELOG

- A run started with `--base` or `--goal-branch` no longer fails on a slow network with `git fetch … timed out after 60000 ms`: reading the base branch now keeps going while git reports progress, and stops only when the remote has sent nothing for `CAPCOMD_GIT_STALL_SECONDS` (default 300).
- A git fetch or push that capcomd stops (it stalled, timed out or was cancelled) no longer leaves a `shallow.lock` or other lock file behind, so the next `capcomd run` on that repository works instead of failing with `Unable to create '…/shallow.lock': File exists`. If a run fails that way after an earlier version, remove the `shallow.lock` file the error names, once.
