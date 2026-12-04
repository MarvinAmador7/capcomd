# ADR-029: The desktop app and the daemon: one repository, split-ready

**Status:** proposed (2026-12-04). The question is the owner's (2026-12-04): "should we move the desktop app out of the
orchestrator?" The recommendation below is not to split the repository now, to make the boundary explicit and
enforceable, and to split when the criteria in §3 hold. Builds on ADR-027 (open core and cloud), the release standard in
`.claude/skills/commits-and-releases/SKILL.md` (lockstep versioning) and the e2e harness (`e2e/`, PR #334).

## Context

The repository holds the daemon, CLI and MCP server (`src/`, `packages/`, `plugins/`), the contract that joins them to
clients (`harness.v1`: `src/api/contract.ts`, `openapi/capcomd.json`, `docs/events.md`), and two apps: the macOS desktop
app (`apps/menubar`, SwiftUI/AppKit; the folder name is a leftover, the app is one window plus a menu bar item) and the
canvas and terminal UI (`apps/canvas`, `apps/tui`). The app is a client: it talks to the daemon over the unix socket
with a token, it does not host the orchestrator, and it carries a Swift copy of the contract.

Releases are lockstep: one `vX.Y.Z` tag, one changelog, one GitHub release holding the npm package, the binaries and the
app zip. Compatibility is the contract version, never a matrix of app and CLI versions
(commits-and-releases, "Release standard").

**What the history shows (checked 2026-12-04).** Of 18 pull requests from the 0.15 betas, 9 touched only the app
(`apps/menubar`), 8 only the core or the contract (`src/`, `packages/`, `openapi/`), and 1 both (#343, fx in the project
setup card). A feature that spans the boundary already ships as two pull requests, the daemon first and the app second
(Connect boxd: #325, then #324). So the work is already organised as two components that share a repository.

What the shared repository costs today:

- The macOS CI job and `swift build` are slow (about 25 minutes on a hosted runner) and heavy on whoever runs them. This
  week several agents building Swift beside test suites drove one Mac to a load average of 207 and starved the user's
  daemon. That is a problem of where heavy work runs (capcomd building capcomd on a dedicated machine, with agents' builds off the user's own Mac), not of where the
  files live.
- An agent working on the app loads context about the daemon and the other way round.
- Release workflow and CI path filters have to know both.

What it gives:

- **One verification loop.** The desktop e2e harness (`e2e/desktop`) starts a second daemon from `src/` and drives the
  built app against it. A change to the contract and to the app is checked together before anything merges.
- **No version-skew matrix** while the contract still changes with each minor (0.x, **Breaking:** entries). Skew testing
  is exactly the work we are trying to keep off the critical path while verification is being fixed.
- **The user-facing promise**: the CLI, the daemon and the app on a machine are the same release.

## Decision

1. **Keep one repository for now.** Do not move `apps/menubar` out of it as a reaction to the 0.15 betas.
2. **Make the boundary explicit and enforced, so a split later is a move and not a redesign** (§2).
3. **Split when the criteria in §3 hold**, as its own ADR with its own migration, not before.
4. **The app never hosts the orchestrator.** It stays a separate process from the daemon and talks to it only through
   `harness.v1`, even when it ships and installs a CLI (PR #314) or starts the daemon for the user. No code in the app
   links the daemon, and no daemon code imports the app.

## 2. Split-ready: what changes now

Each item is small and valuable on its own (a PR each):

1. **Rename `apps/menubar` to `apps/desktop`.** The app is not a menu bar app. A mechanical move: Swift package paths,
   `menubar.yml`, `release.yml`, `scripts/`, docs and the skills that name the folder.
2. **The contract is a versioned artifact with a conformance suite.** `harness.v1` (routes, events, capabilities,
   schemas) has a version the daemon reports (`GET /v1/health`), a generated Swift client checked in with a drift check
   (CI fails when the checked-in client is behind `openapi/capcomd.json`; the app's mock daemon is generated from the same
   source and checked for drift too: beta.1 shipped with a client copy far behind the daemon), and a conformance suite in
   the daemon's CI that any client implementation can be run against.
3. **The app's end-to-end harness reaches the daemon only through a binary and a socket.** `e2e/desktop` takes the daemon
   as `E2E_DAEMON` (a path to a `capcomd` binary, or a version to install), defaulting to the checkout's `src/` while the
   repository is one. A second mode runs the built app against a published daemon, which is what the release
   verification already does, and runs on every app pull request that changes the client.
4. **No cross-imports.** A CI check fails if anything under `apps/desktop` reads a daemon source file at build time other
   than the generated client inputs (`openapi/capcomd.json`, `docs/events.md`), or if `src/` or `packages/` reads
   anything under `apps/desktop`.
5. **CI is two pipelines that share a gate.** `ci.yml` (daemon, CLI, MCP) and `menubar.yml` (app) already have path
   filters. The merge gate stays one required check, so a pull request that changes the contract runs both.
6. **A release manifest.** The release workflow records, in the GitHub release, the commit and contract version of each
   artifact (npm package, binaries, app zip), so lockstep is something the release proves, not something the repository
   layout implies.

## 3. When to split

Split `apps/desktop` into its own repository when all of these hold:

1. `harness.v1` is a stable contract at a release candidate or later: breaking changes in a minor are rare, and the
   conformance suite (§2.2) has been green for a full release cycle.
2. The app's e2e runs against a released daemon on every pull request (§2.3) and has caught a real regression that way.
3. A generated, published client (a Swift package version, not a checked-in copy) replaces the checked-in one.
4. Either the app needs a release cadence of its own (Sparkle updates between daemon releases, if the updater ships), or the two have different owners, or the repository's size and CI time stop being workable with path filters.

Until then a split costs a skew matrix, a second release process and a slower loop for every cross-boundary change, and
buys context size and CI time that path filters and a dedicated build machine already give.

## Alternatives considered

- **Split now.** Rejected: the contract is not stable (each minor so far has had a **Breaking:** entry), the verification
  loop depends on the app and daemon changing together, and the user-facing promise is lockstep.
- **Embed the daemon in the app (one process).** Rejected (decision 4): the daemon outlives the window, serves the CLI,
  MCP and other clients, and is restarted and upgraded separately. Bundling the CLI for distribution (PR #314) is fine;
  hosting the orchestrator in the app process is not.
- **Split along other lines (canvas, TUI, plugin).** Not needed: they are small, TypeScript, and share the daemon's test
  tooling.

## Consequences

- The split question has criteria and an owner for each, so it is decided by evidence and not by the friction of a
  given week.
- §2 is useful with or without a split: the conformance suite and the drift checks are what would have caught the
  beta.1 client drift and several of the cross-boundary bugs of 0.15 (a capability handshake that failed once and was
  never retried, the app's reading of run states that the daemon changed).
- The rename touches many files at once; it is done in one mechanical pull request, with no behaviour change, when no
  other app pull request is open.
- A future split is a `git subtree split` plus the artifacts in §2.6, with the repository history kept.
