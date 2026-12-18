Kind: feature

# CHANGELOG

- `capcomd verify <run> --ref <agent|branch> --red '<command>'` checks that a fix's test really tests the fix: capcomd
  runs the command on the change (it must pass), then on the base with only the change's test files put on it (it must
  fail there). The answer is the verification's `fails_without_change` claim: `pass` naming the tests that were red,
  or `fail` with "passes without the change" when the test passes on the old code too, or "not green on the change".
  Both outputs are kept as evidence (`capcomd evidence list <run>`). The command must be one of the run's checks as it
  is, or a narrowing the project allows in `.capcomd/verify.json`, e.g.
  `"narrow": { "unit": "bun test --isolate [\\w./-]+" }`; anything else is refused before it runs. The long form is
  `--claim fails_without_change[:<key>] --params '{"command":"…","testPaths":["…"]}'`; `capcomd_verify` takes `red`
  and `claims`. The policy runs in shadow mode: the claim is reported with the decision and does not yet change
  whether the verification passes.
