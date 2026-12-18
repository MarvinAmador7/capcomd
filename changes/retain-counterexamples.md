Kind: fix

# CHANGELOG

- A failed verification claim stays failed on the same subject if another attempt passes or times out. The evidence shows both attempts and flags conflicting answers.
- A successful shell exit that contradicts a failing Bun test report now produces inconclusive evidence. A partial failure recap preserves earlier failures.
