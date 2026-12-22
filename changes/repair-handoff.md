Kind: feature

# CHANGELOG

- After a rejection, `task show` and `task take` now include the rejected artifact reference, commit when supplied, author and original lease epoch under `outcomes[].rejection.previous`. Use the owner's reason and that exact revision to prepare a repair.
