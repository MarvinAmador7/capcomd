Kind: feature

# CHANGELOG

- A project can keep a verification policy in `.capcomd/verify.json`. `capcomd run new` (and `capcomd run`) reads it
  once, from the tip of the run's base branch on the remote (`--base`, else `--target-from`, else `--target`, else the
  repository's default target), and keeps it with the run (`capcomd kv get <run> _policy`). A later change to the file,
  a worker's included, changes nothing for that run, and agents can't write the key. Nothing enforces the policy yet:
  verifications and merges behave as before.
- A policy file that is there and invalid refuses the run, naming the first problem by its JSON pointer
  (`.capcomd/verify.json: /rules/0/when/kind: unknown key`). Without a file the run keeps the built-in default policy.
  A run whose repository can't be read at that moment (offline, a branch that isn't on the remote) still starts, with
  the default policy and a `note` in `_policy` that says why.
- Starting a run in a project with a repository now reads the base branch from the remote once (an `ls-remote` and a
  fetch of one commit without file contents).
