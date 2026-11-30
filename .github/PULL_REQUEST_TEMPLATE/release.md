<!-- Title: `release: vX.Y.Z`. Change only the versions, CHANGELOG.md and version mentions in docs (AGENTS.md → Releases). -->

## Release vX.Y.Z

Stage: <!-- alpha | beta | rc | stable | patch --> (the commits-and-releases skill → Release channels)
Why this stage fits: <!-- e.g. "only fixes since rc.2", "new minor: 3 features, 1 breaking" -->
Last release: <!-- vX.Y.Z-rc.N -->. Changes since it, by kind: <!-- N feature, N fix, N breaking -->
Known issues (beta/rc): <!-- none | list -->

### Stage check

`bun scripts/release-stage.ts vX.Y.Z` on this branch (the Release stage check runs it too; the release workflow runs
it again on the tag before anything publishes):

```
<!-- its output: the changes by kind and PASS, or REFUSE with the version it proposes -->
```

<!-- If it refuses, propose its version to the maintainer instead of opening this PR. Only a maintainer overrides it:
they add the release-stage-override label and a line of their own, starting at the beginning of a line, of the form
"Stage override:" followed by their reason. Agents never write that line or add the label. -->

## Gates

- [ ] `main` CI is green at the base of this PR
- [ ] `bun scripts/release-stage.ts vX.Y.Z` passes (output above), or a maintainer overrode it on this PR
- [ ] `version` agrees in `package.json` and both plugin manifests; `bun scripts/release-notes.ts --check` passes
- [ ] `bun scripts/release-notes.ts vX.Y.Z` prints the notes (pasted below)
- [ ] Optional install check: `bun pm pack && scripts/release-smoke.sh capcomd-X.Y.Z.tgz X.Y.Z`
- [ ] Live e2e (`scripts/mac-subagents-e2e.sh`): <!-- E2E PASS, run by a maintainer | waived by a maintainer (say who and why) -->; e2e repos deleted
- [ ] Contract (`harness.v1`) changes since the last release are in the changelog as **Breaking:** or none

## After merge (maintainer or agent asked to release)

- [ ] Main CI on the merge commit is green, then tag that exact commit and push only the tag
- [ ] Release workflow green; assets listed and installed from the published artifact in a fresh `HOME`
- [ ] Release URL, npm version and Homebrew tap result reported on this PR

## Release notes

```
<!-- output of bun scripts/release-notes.ts vX.Y.Z -->
```
