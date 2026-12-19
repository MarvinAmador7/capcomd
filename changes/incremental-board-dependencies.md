Kind: fix

# CHANGELOG

- On large task boards, adding a `task need` with a source or correcting an outcome with `task revise` no longer reads every assignment owned by the planner. Revisions still reopen every affected outcome, including those beyond the 100 shown by `task recover`.
- A worker who proposes a circular input gets a request to consult the owner when the path crosses a private task. The diagnostic keeps the private task and outcome names hidden.
