Kind: feature

# CHANGELOG

- Use `capcomd task plan <runId> --data JSON` to split work into independently accepted outcomes. Workers can request help, offer alternatives and pass a checkpoint to a successor. Use `task work` to resume, `task schema <verb>` for the JSON fields and `task history` to audit decisions. A plan can require a fresh verification of a named check before dependent work is released. Existing `task add` queues keep their completion rules.
- The orchestration guide now defaults to outcome contracts for new shared work. Start with `capcomd task work <runId> --json` to resume an assignment before creating another.
