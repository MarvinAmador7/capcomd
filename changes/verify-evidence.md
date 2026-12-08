Kind: feature

# CHANGELOG

- `capcomd verify` now records evidence for what it tested and says what it could tell. A verification's record
  (`capcomd verify … --json`, `result`) has four new fields: `outcome` (`passed`, `failed`, or `inconclusive` when it
  could not tell: the check's program is missing, the branch conflicts with the target, a reviewer gave no verdict),
  `claims` (one verdict per claim: the branch merges cleanly, each check passes, each plugin's judge allows it, the
  reviewer accepts it), `decision` (what the run's verification policy concludes from them: `allow`, `deny` or `hold`,
  with its reasons) and `evidence` (how many records, and their size). Read the records with `capcomd evidence list
  <run>` and `capcomd evidence show <id>`: the check's record has its whole output.
- The decision is computed in shadow mode: it is shown and gates nothing. A verification's `state` (`passed` or
  `failed`), its `checks`, `review` and `judges` are decided and reported exactly as before, and merges require what
  they required. A verification that could not tell is still `failed` there, and `inconclusive` in `outcome`.
- Three new events on a run's stream: `evidence.recorded` (each record), `verification.claim_judged` (each claim's
  verdict) and `verification.decided` (the decision), before `verify.passed` or `verify.failed`. Plugins that listen
  to `verify.changed` get two new kinds of change, `evidence` and `decided`.
- A verification's `timings` no longer has `fetchMs`: on a run's goal branch and in direct mode the fetch is counted in
  `integrateMs`.
