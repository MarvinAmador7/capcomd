Kind: fix

# CHANGELOG

- The daemon now picks up interrupted checks, verifications and merges after their caller exits, even without a waiting agent. An approval is still required where the target requires one.
- Protected merges wait for approval from their first recorded state. Recovering or inspecting a merge cannot supply that decision.
- A running verification or merge returned by the daemon now has a durable operation ID. Agents waiting for a verification can use that ID immediately.
