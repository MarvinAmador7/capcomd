## What and why

<!-- What changes for users or contributors, and why. Link issues. -->

## Checklist

- [ ] `bun run typecheck` and `bun run test:fast` pass; `bun run test:scenarios` too if `src/` changed
- [ ] User-visible change? A note in `changes/<slug>.md` (`Kind: feature|fix|breaking`, then `# CHANGELOG`; **Breaking:** marked, with what to do instead). Spec change? Its §18 row in the note's `# Spec`
- [ ] Docs updated where behavior changed (README, STATUS.md, DEVELOPMENT.md)
- [ ] `package.json` version unchanged (it changes only in a `release: vX.Y.Z` PR, see AGENTS.md)

## Desktop verification (e2e)

<!-- A PR that touches `apps/menubar/`: fill this in. Not a CI gate; see .claude/skills/verify-desktop/SKILL.md.
     Delete the section for a PR that does not touch the app. -->

- Command(s) run: <!-- e.g. `bun run e2e:desktop run --changed`, or "not run: <why>" -->
- Result: <!-- the summary lines (e.g. 9 green, 1 known-red) and the screenshot paths you looked at; what you could not see (accent, colours, timing) -->
