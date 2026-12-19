Kind: feature

# CHANGELOG

- Use `capcomd task stats <runId> --json` to see board calls, response bytes, wait times and outcomes. Drivers can add `--data '{"scope":"run"}'` to compare team effort per accepted outcome and spot repeated verification of the same code.
