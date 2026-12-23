Kind: feature

# CHANGELOG

- Agent planners can run `capcomd merge --wake` or call `capcomd_merge` with `wake: true` and get a message when the merge succeeds, fails or needs approval. Claude orchestrators wake by default. Other orchestrators get a key to check the same merge later. Use `--wait` or `wake: false` to wait in the call.
