Kind: feature

# CHANGELOG

- With a `bunCases` manifest on the base branch, direct verification on the host now records individual test outcomes in `cases.json`. Use `capcomd run review RUN --vfy ID --require-cases --json` to require complete coverage. After a daemon restart, the same verification can continue from the next independent file.
