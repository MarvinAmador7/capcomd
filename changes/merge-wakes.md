Kind: feature

# CHANGELOG

- Agent planners can run `capcomd merge --wake` or call `capcomd_merge` with `wake: true` and get a message when the merge succeeds, fails or needs approval. Registered Claude planners in orchestrate mode wake by default. Other registered planners in that mode get a key to check the same merge later. Use `--wait` or `wake: false` to wait in the call.
- Canceling an agent wake from the CLI now lets a finished agent exit without waiting for the canceled timer to expire.
