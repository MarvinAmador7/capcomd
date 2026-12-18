Kind: feature

# CHANGELOG

- A verification whose failing tests all ran out of their own time limit (bun's "this test timed out after 20000ms",
  or a hook's) is now recorded as `inconclusive`, cause `timeout` (the tests could not finish), not as a fail. One
  real failure among them (an assertion, a throw, an error outside a test) keeps it a fail, and its summary names the
  real failure first, with its first error line and how many others timed out. This changes the recorded evidence
  and its shadow decision only: whether a verify passes or merges is unchanged.
- Each `command` evidence record of a failed bun test run now keeps every failing test, with its file, its first line and
  whether it timed out, and the files whose tests timed out, as a second artifact, `failures.json` (read it with
  `capcomd evidence cat <evidence id> failures.json`), beside the whole output.
