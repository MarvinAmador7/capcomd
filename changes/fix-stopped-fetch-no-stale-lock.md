Kind: fix

# CHANGELOG

- A run started with `--base` or `--goal-branch` no longer fails on a slow network with `git fetch … timed out after 60000 ms`: reading the base branch now keeps going while git reports progress, and stops only when the remote has sent nothing for `CAPCOMD_GIT_STALL_SECONDS` (default 300).
- Interrupted shallow fetches no longer leave a Git lock in the next run's workspace. Existing locks in older scratch directories can stay where they are.
