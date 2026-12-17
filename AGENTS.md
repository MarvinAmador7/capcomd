# Working on capcomd (for coding agents)

Read [DEVELOPMENT.md](DEVELOPMENT.md) for the layout, tests and state directories. This file is the short list of
rules an agent must follow in this repository; `CLAUDE.md` imports it.

## Coordinating development

Use the [outcome board](docs/task-contracts.md) by default for new shared work in capcomd. In the project's
isolated development run, start with `bun src/cli/index.ts task work RUN --json` and inspect the relevant `wrk-` task
before creating work. Use `bun src/cli/index.ts task schema plan --json` to plan missing outcomes. Claim the task by ID,
checkpoint before handoff and submit each ready outcome with its revision, lease epoch and exact inputs.
Record blockers as scoped needs so other outcomes can proceed. Accept code only against fresh evidence from
the assigned named check. Keep the test and PR requirements below. Existing `tsk-` queues keep their own workflow.

## Changes

- Run `bun run setup` first, in every new worktree, before anything else (`bun run typecheck` fails without it).
- Every change reaches `main` through a pull request with green CI, unless a maintainer explicitly asks you to
  push to `main`. Never force-push `main`.
- Before you say a change is done: `bun run typecheck`, `bun run test:fast`, and the suites for what you touched
  (`bun run test:scenarios` for anything under `src/`; see DEVELOPMENT.md → Testing). Report failures as failures.
  In a clean VM (no Docker, no `~/.capcomd`) run `bun run test:vm` instead of `test:fast`: it lists what skipped.
- Anything a user can see or feel (the desktop app, the composer, Settings, a command's output, daemon behavior) is
  also verified by using it, on the real build, against a real daemon: follow
  [.claude/skills/verifying-changes/SKILL.md](.claude/skills/verifying-changes/SKILL.md). Say what you ran and what you
  did not; a change with an unverified item on the first-run path is not done, and nobody merges around it.
- A change to the desktop app (`apps/menubar/`) is also run in the e2e loop: follow
  [.claude/skills/verify-desktop/SKILL.md](.claude/skills/verify-desktop/SKILL.md) (`bun run e2e:desktop`, never the
  maintainer's installed app or daemon), and add or extend a test for what you changed.
- Anything a user would notice (a command, a flag, output, behavior, a fix, a removal) gets a change note: a new
  file `changes/<slug>.md` that starts with its kind (`Kind: feature`, `Kind: fix` or `Kind: breaking`) and has a
  `# CHANGELOG` list, in the same commit or PR ([changes/README.md](changes/README.md)). The kind decides which
  release may ship it (an rc or a patch takes only fixes), so give the honest one.
  Don't edit `CHANGELOG.md` itself; the notes are folded into it at release, so parallel PRs never conflict over it.
  Write it for users: what changed and how to use it, not how it was implemented. Mark breaking changes with
  **Breaking:** and say what to do instead. Internal refactors and test-only changes don't need an entry.
- A change to the plugin spec (docs/spec/plugin-api.md) puts its §18 row in the same note's `# Spec` section, never
  in the §18 table: rows are numbered when folded, so refer to a change by what it does, not by a row number.
- Don't touch `version` in `package.json` outside a release (CI checks it against the changelog).
- Never commit secrets, keys, logins or anything under `.relay/`, `.traces/` or `~/.capcomd`.
- Commits are authored and committed as `marvinamador7 <marvin.ac.cr@gmail.com>` (check `git config user.email`
  before committing). Never put "Generated with Claude Code" or a claude.ai session link (a `Claude-Session:` line
  included) in a commit message or a PR description.

## Test fixtures

- Give each file its own temporary directories, engine port block, database and sockets. Stop its engines and child
  processes and remove its temporary data in teardown, including when assertions fail.
- Restore process-wide state such as environment variables, mocks and timers after each file. Initialize mutable
  fixtures before each test so a file can run in a random order.

## Releases

The full cycle (which stage to flag: alpha, beta, rc or stable; the release PR; tagging; watching the workflow;
verifying what shipped; promoting an rc to stable) is the checklist in
[.claude/skills/commits-and-releases/SKILL.md](.claude/skills/commits-and-releases/SKILL.md): every agent follows it,
not only Claude. This section holds the rules; where the two disagree, this file wins.

Releases follow [Semantic Versioning](https://semver.org) and a [Keep a Changelog](https://keepachangelog.com)
style changelog, and are built only by CI from a tag (`.github/workflows/release.yml`). Cut one only when a
maintainer asks for it.

Version numbers, while capcomd is 0.x: breaking changes or notable features bump the minor (0.3.0 → 0.4.0); fixes
only bump the patch (0.3.0 → 0.3.1). Release candidates are `X.Y.Z-rc.N` and publish as prereleases.

The stage is checked, not chosen by the request: "ship it", "cut a release" or "new rc" never decides it.
`bun scripts/release-stage.ts vX.Y.Z[-stage.N]` must PASS (an rc takes only fixes since the last rc, stable is the
last rc with no code change since, a patch is fixes only). When it refuses, push back: tell the maintainer what doesn't
fit and propose the version it gives. Only a maintainer overrides it, with the `release-stage-override` label and a
`Stage override: <reason>` line on the release PR; agents never add either. CI runs it on the release PR and the
release workflow on the tag, before anything publishes.

Procedure:

1. Start from an up-to-date `main` with green CI. Read the `## Unreleased` entries and the pending notes in
   `changes/` (`bun scripts/changes.ts`), pick the version from them, and check it with
   `bun scripts/release-stage.ts vX.Y.Z` (above) before anything else.
2. In one PR (or commit, if asked to push to `main`) titled `release: vX.Y.Z`, first run
   `bun scripts/changes.ts fold` (it moves every note into `CHANGELOG.md` and the spec's §18 and deletes them), then
   change only:
   - `version` to `X.Y.Z` in `package.json`, both plugin manifests (`plugins/capcomd/.claude-plugin/plugin.json`,
     `plugins/capcomd/.codex-plugin/plugin.json`) and the plugin API package (`packages/plugin/package.json`:
     `@capcomd/plugin` is released at capcomd's version); CI checks they agree;
   - `CHANGELOG.md`: rename `## Unreleased` to `## X.Y.Z (YYYY-MM-DD)` (today's date), add a one-line summary
     under it, and put a new empty `## Unreleased` above it;
   - version mentions in the docs, if any pin one.
3. `bun scripts/release-notes.ts vX.Y.Z` must print the notes. Optionally run the install check locally:
   `bun pm pack && scripts/release-smoke.sh capcomd-X.Y.Z.tgz X.Y.Z`.
4. The live end-to-end run (`scripts/mac-subagents-e2e.sh`) needs a maintainer's boxd, GitHub and agent logins:
   ask the maintainer to run it, or to waive it, and say which happened in the PR.
5. After the release commit is on `main` and its CI passed, tag that exact commit and push only the tag:
   `git tag -a vX.Y.Z -m "capcomd X.Y.Z" <sha> && git push origin vX.Y.Z`.
6. Watch the Release workflow (`gh run watch`) and report the release URL, the npm version
   (`npm view capcomd@X.Y.Z version`; and `npm view @capcomd/plugin@X.Y.Z version` when the `npm-plugin` job ran, which
   it does only while the repository variable `PUBLISH_PLUGIN_PACKAGE` is `true`) and whether the Homebrew tap was
   updated (the `homebrew` job), or the failing job and its log.

Never:

- create, edit or upload GitHub releases or their files by hand: the workflow is the only publisher, and re-running
  it (Actions → Release → Run workflow, with the tag) updates the release in place;
- move, delete or re-push a published tag: fix forward with a patch release;
- `npm publish` by hand, `npm unpublish`/`npm deprecate`, or change npm dist-tags: the workflow publishes, and
  anything else on npm is a maintainer's decision;
- change `LICENSE`, the package name, or anything in `publishConfig` without a maintainer's explicit decision;
- tag a commit that isn't on `main` or whose CI didn't pass (the workflow refuses the first, the second is on you).
