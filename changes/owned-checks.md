Kind: fix

# CHANGELOG

- Concurrent checks on This Mac now have separate workspaces. A new check runs even when an earlier command passed on the same tree with different inputs.
- Sandbox check commands no longer have an implicit 20-minute cutoff. Set `CAPCOMD_CHECKS_TIMEOUT_MS` to request a limit.
