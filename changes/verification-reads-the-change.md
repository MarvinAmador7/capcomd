Kind: feature

# CHANGELOG

- Verification now reads the change itself and says when it removed, skipped or loosened a test, or changed the test command. It is a reason to look and doesn't stop a merge. Moved and renamed tests are not reported.
- Say which files a helper may change with `capcomd spawn --owns 'src/checkout/**,tests/checkout/**'` (`owns` in the MCP tool). Its verification then lists what changed outside them. This doesn't stop a merge either.
- A reviewer now answers each requirement on its own: met, not proven or not met, with what shows it. A review that finds a requirement not met fails, even if it says it passed. In the API, it is `review-verdict@2` on the reviewer's `result.typed`.
- In the desktop app, a task's page lists what it had to do with a tick and the proof for each. Its card shows what isn't proven, removed tests and files outside the task.
