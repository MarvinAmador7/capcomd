Kind: fix

# CHANGELOG

- On This Mac, `capcomd verify` (and a merge's checks) now runs the project's checks the way its agents run: in a real git checkout of the branch merged with the target (so `git` commands in a check work, and `.git` exists), with your own `HOME` and `PATH`. Before, the checks ran in a plain copy without `.git`, with capcomd's agent home as `HOME` and a `PATH` that left out your own tools (bun, node, anything from Homebrew), so checks that pass in your terminal failed there or couldn't start. The checkout is removed when the checks end, pass or fail. Checks on Docker and boxd are unchanged: a plain copy of the tree in a throwaway machine.
- On This Mac, a bun project's dependencies are installed with your own bun; capcomd no longer tries to install one with npm. When the package manager a lockfile needs isn't on your PATH, the verify says so ("bun isn't on your PATH … Install bun on this Mac") instead of telling you to run `capcomd env build --sandbox host`, which This Mac refuses.
- `capcomd run` on This Mac looks for each project check's program on that same PATH (yours) before it starts.
