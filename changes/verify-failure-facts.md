Kind: feature

# CHANGELOG

- A verification keeps what it tested, pass or fail: `result.subject` (also on `VERIFY_FAILED` and `VERIFY_PASSED`)
  names the agent's commit, the target commit and its tree, the combined commit and tree the checks ran on, and how
  they were combined. Before, a failed verification had `commit: null` and no `tested`, so nobody could say later which
  tree failed. `commit` and `tested` stay as they were, set only for a passing verification.
- A failed check says why and which tests failed: `result.checks.cause` is `timeout` when every failing test only ran
  out of time, `failure` when something really failed, and `null` when the output does not say (the check could not
  start, it was stopped at its limit, the output is not bun's). Every failing test is in `result.checks.failures`
  (name, file, first line, whether it timed out, how long it ran), with `timedOutFiles` and the rest of the check's
  failure report. `result.checks.evidence` names the evidence record that holds the whole output
  (`capcomd evidence show <evd-…>`) and its artifacts. The last 2000 characters in `checks.output` stay.
- `result.timings.stages` gives the start and end of the integrate step, the check run, the judges and the review.
  `call` says whether each stage ran in the call that answered or in an earlier one.
- A verification resumed after the process running it went away no longer reports a check longer than the whole
  verification. `timings.totalMs` now counts from the verification's start, `timings.callMs` is the call that
  answered, and `timings.resumed` is `true`. `timings.checksFrom: "earlier_call"` says the check's times
  (`checksMs`, `checksRunMs`, `integrateMs`) come from the run that recorded it. Before, a resumed verification could
  show, for example, `totalMs` 683 with `checksRunMs` 1129436.
