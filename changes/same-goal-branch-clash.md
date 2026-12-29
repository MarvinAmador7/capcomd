Kind: fix

# CHANGELOG

- Starting two threads whose goals begin with the same words no longer makes the second one fail with "goal branch … already exists on the remote". Each gets a branch of its own (`feat/fig-card`, `feat/fig-card-2`), even when they start at the same moment or from different terminals. A name you give with `--goal-branch` is still used as it is.
