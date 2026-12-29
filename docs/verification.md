# Verify a change

A worker finishing, a check passing, a board owner accepting a submission and a change landing are
different events. Check the record that supports the claim you intend to make.

## Verify the worker’s head

These are **host CLI** commands. Set `R` to the run ID and `A` to the worker ID. Choose an operation key
for this attempt. Use the check pinned at spawn or a named check from the run.

```sh
capcomd verify "$R" --ref "$A" --key pager-check-1 --json
```

Save the returned `id` as `V`. For an agent ref, require exit 0 and `verification.verified`.
For a branch ref add `--require-verified`. Checks run against the candidate integrated with the target.
When configured, the reviewer must also pass. Inspect what the check actually covered.

### What the change alone shows

Each verification also reads the change itself, before anything runs:

- **Tests**: a test removed, skipped or left out by an `only`, fewer or looser checks, or a changed test command.
  A test that moved or was renamed is not reported.
- **Files**: what changed outside the files the task owns. Name them at spawn: `--owns 'src/pager/**,tests/pager*'`
  (`owns` in the MCP tool). A project can also set `scope` in `.capcomd/verify.json`. With neither, nothing is reported.

These are reasons to look. They never fail a verification or hold back a merge, unless a project's policy requires them.
Read them with `capcomd evidence list "$R" --vfy "$V"` (verifiers `tests-kept` and `scope`).

A reviewer answers what the change had to do one requirement at a time: `met`, `unproven` or `not met`, each with its
proof. One that is not met fails the review. One that is unproven doesn't, and the review's reasons say so.

## Recheck a receipt

```sh
capcomd run review "$R" --brief --vfy "$V" --ref "$A" --json
```

If you verified against a specific target, pass that same `--target`. Read `review.verification.blockers`
on failure. Missing or stale proof exits 1. Use `--inspect-only` for diagnosis. Use `--require-cases`
when individual test cases must be accounted for. An opaque command can succeed without listing test cases.

| Situation | Action |
| --- | --- |
| Worker added commits | Verify the new head with a new key. |
| Verification still running | Read the original operation. A timeout by itself says nothing about correctness. |
| Test failed | Inspect the evidence. [Request repair](task-contracts.md#repair-one-outcome) for the affected outcome. |
| Pending submission requires verification | Use [task recover](task-contracts.md#recover-a-pending-verification) to inspect the submission, attempts and blockers. |
| Several features depend on each other | Check the exact [handback submissions](task-contracts.md#verify-a-handback) and verify their integration. |

## Request a merge

After verifying the change and confirming you have authority to land it, request approval if the target is protected.

```sh
capcomd merge "$R" --ref "$A" --require "$V" --key pager-merge-1 --request-approval --json
```

Keep the merge ID. A protected target can return `awaiting_approval`. Show the person the target,
commit and evidence. The host approval command is `capcomd approve "$R" "$M"` where `M` is the merge ID.
If the target has advanced, capcomd checks the new integration before landing. Confirm `merged`.
On the board, separately check that the owner accepted the current submission.

## Policy reports

A project can describe additional evidence in `.capcomd/verify.json`. The run pins the policy from
its base. **In 0.16.0 policy decisions run in shadow mode**, including files requesting `enforce`.
Use the run’s named checks, reviewer, verification requirement and protected-branch settings to gate changes.

```jsonc
// .capcomd/verify.json
{
  "version": 1,
  "mode": "shadow",
  "rules": [
    {
      "id": "unit",
      "when": {},
      "require": [
        { "claim": "checks_pass", "key": "unit", "strengths": ["reproduced"] }
      ]
    }
  ],
  "narrow": { "unit": "^bun test --isolate tests/[a-zA-Z0-9_/-]+\\.test\\.ts$" }
}
```

Here the project already defines a `unit` check. The `narrow` expression allows a specific test invocation
for a supporting claim. It does not define the command for `unit`. See the [policy schema](../src/verification/policy-types.ts)
and the [CLI evidence fields](output-contract.md).
