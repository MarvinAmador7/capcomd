Kind: feature

# CHANGELOG

- Use `capcomd task take RUN --key K --json` to claim a ready contract and receive its lease, inputs, checkpoint and requirements in one call. Use a fresh key for each new attempt.
- Wait for available work with `task wait RUN --next claim`, `--next respond` or `--next accept`. A message-capable sandbox can use `task wait --next claim --wake` and end its turn. After waking, take the assignment to secure its lease.
- Inspect your acquisition, retry and action wake counts with `task stats RUN --json`.
