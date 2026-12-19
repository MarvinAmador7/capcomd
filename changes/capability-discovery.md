Kind: feature

# CHANGELOG

- Use `capcomd task roster <runId> --json` to see workers, profile skills and current availability. Workers can share capabilities, capacity, preferences and needs with `capcomd task advertise --data '{"report":{"capabilities":["browser"],"capacity":1}}' --key ready-1`. Reports expire after five minutes by default and leave assignment and verification with the planner.
