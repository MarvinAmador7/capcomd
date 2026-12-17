Kind: feature

# CHANGELOG

- Use `capcomd task work RUN --brief --next claim --json` to find available assignments, then `task show RUN ID` to inspect one. Use `--next respond` for questions or `--next accept` for reviews. Follow the page cursor while `more` is true, even on empty pages. In MCP pass `brief` and `next` in `data`.
- Large plans now check new tasks and their direct inputs without reloading every previous assignment.
