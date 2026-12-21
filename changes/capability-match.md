Kind: feature

# CHANGELOG

- Use `capcomd task match <runId> --data '{"capabilities":["browser"]}' --json` to shortlist workers and see which capabilities each reports and which are unknown. Add a task ID after the run ID to search its assigned workers. Matching leaves assignments, claims and verification unchanged.
