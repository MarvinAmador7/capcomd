Kind: fix

# CHANGELOG

- A repository copy into a sandbox that broke after its upload (a timeout, a lost connection, a checkout removed
  mid-copy) no longer leaves its `capcomd-in-*.bundle` file behind in the sandbox's `/tmp`. On This Mac
  (`--sandbox host`) that was your Mac's own `/tmp`.
