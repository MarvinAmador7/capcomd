# Vendored: the upstream e2e skill

This directory is a verbatim copy of `skills/e2e/` from the npm package `e2e` at the version pinned in
[`e2e/package.json`](../../../e2e/package.json) (0.26.1), plus the package's `LICENSE` and `NOTICE` (Apache-2.0,
Copyright 2026 TesterArmy, Inc.). `SKILL.md` and `references/` are not edited. `.claude/skills/e2e` is a symlink to
this directory (the layout `e2e init` itself uses).

To refresh after a version bump in `e2e/package.json`: `cd e2e && bun install`, then copy
`e2e/node_modules/e2e/skills/e2e/` over this directory, with the two license files, and update the version above.
Do not run `e2e init` or `e2e upgrade`: they write into the working tree and `AGENTS.md`.

## How capcomd's use differs from what the skill says

The skill is written for a web or mobile project. Here the rules of the
[verify-desktop](../verify-desktop/SKILL.md) skill win where they differ:

- Call the CLI through `bun run e2e:desktop ...`, not `npx e2e ...`: the harness starts the throwaway daemon and the test
  copy first, and sets `E2E_TELEMETRY_DISABLED=1`. When you must call the e2e CLI by hand, set that variable yourself.
- There is no model and no agent step (`cache: 'off'`): write tests with `screen`/`appWindow` locators, not `agent.act`.
- Never run `e2e feedback` (it sends data): tell the maintainer instead. Never run `e2e init`, `upgrade`, `login`.
- The live MCP server is `bun run e2e:desktop live`, and `open_session` may only open this config's `desktop` target.
