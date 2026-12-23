Kind: feature

# CHANGELOG

- Delegate with an outcome: `capcomd spawn --work '{"task":"wrk-…","title":"…","outcomes":[…]}'` in an agent's sandbox
  (and `work` on the `capcomd_spawn` tool, in the sandbox and on the host) spawns the child and plans its board task
  in the same call. The child is the task's only worker and you are its owner. The child's prompt names the task, so it
  can claim it right away. The plan is checked before the child is spawned. A retry with the same key gives the same
  child and task, and the same key with other work conflicts. An outcome's `verify` without a `ref` verifies the child.
  `--work` needs your own `--key` (MCP `key`): without one the spawn is refused and nothing starts. A plain `spawn` is unchanged. See docs/task-contracts.md → Delegate with an outcome.
