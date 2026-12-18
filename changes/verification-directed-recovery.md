Kind: feature

# CHANGELOG

- Owners can run `capcomd task recover RUN wrk-ID --data '{"outcome":"ID"}' --json` to resume a pending review. See the submitted inputs, recent activity, affected dependents and the next action. Add `--vfy ID` to inspect a specific attempt.
- Blocked verification receipts now include `verification.recovery`. Distinguish timeouts from failed assertions and locate earlier conflicting checks before deciding whether to retry.
