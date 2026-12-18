Kind: fix

# CHANGELOG

- The watchdog keeps noticing edits to known changed files between slow Git scans. This prevents a worker that is still editing a file from being reported as stalled just because Git took a long time.

# Spec

For watchdog progress (§16.4), the supervisor can report new changes to paths from its last Git scan between scans. An unchanged fingerprint does not count as progress.
