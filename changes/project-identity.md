Kind: fix

# CHANGELOG

- New runs use your matching checkout's local Git name and email for worker commits, checkpoints and squash commits. Set both `CAPCOMD_COMMIT_NAME` and `CAPCOMD_COMMIT_EMAIL` to supply the identity explicitly.
