Kind: feature

# CHANGELOG

- When a verify's check fails only because tests ran out of their own time limit (bun's "this test timed out after
  N ms"), the verify now re-runs each test file whose tests timed out, automatically, once and alone, in the same
  worktree. The re-run uses the check's own `bun test` step with all its flags (its `--timeout` among them) and only
  that file. If every file passes alone and nothing else failed, the check passes and the verify can pass and merge.
  This changes what merges, on purpose, and only in this case. Any other failure (an assertion, a throw, an error
  outside a test) in either attempt fails the verify, as before. In the first attempt it also means nothing is re-run.
- Both attempts stay on record, so a pass after a re-run never looks like a clean first pass: the check's `command`
  evidence has attempt 1 (`inconclusive`, `timeout`) and attempt 2. Attempt 2 has the re-run files' outputs and
  `rerun.json`, which gives each file's command and answer and each test's answer in both attempts. Read them with
  `capcomd evidence cat <evidence id> rerun.json`. The verify's checks output ends with a line saying it was re-run.
- A test that times out again when its file runs alone leaves the verify unable to finish. That is not a pass, and the
  reason says the checks could not finish, not that tests failed. A test that passed in one attempt and failed in the
  other is recorded as a disagreement (`attemptsAgree: false`, and in `rerun.json`).
- One automatic re-run of each timed-out file is stage 1 of this behaviour. capcomd adds no new duration or count, and
  no wait, queue or limit on running work.
- The re-run happens only when capcomd can read the check's test step from the check command and `package.json`
  scripts: `&&` steps and `bun run <script>`, with one `bun test` step whose flag values are written as `--flag=value`.
  A check it can't read that way, or a file that isn't a test file git tracks in the tree, isn't re-run. Its evidence
  then says why.
