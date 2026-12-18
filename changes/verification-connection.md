Kind: fix

# CHANGELOG

- Direct `capcomd verify` now stays connected to long-running checks that produced an HTTP timeout while the command was still running. The configured check time limit still applies.
