Kind: feature

# CHANGELOG

- After rejecting an outcome, use `capcomd task options RUN TASK --data '{"outcome":"query","capabilities":["sql"]}' --json` to compare the previous worker with available alternatives, inspect outstanding questions and see who can escalate. This read leaves assignments and leases unchanged.
