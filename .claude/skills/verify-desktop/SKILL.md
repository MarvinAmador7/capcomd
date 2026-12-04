---
name: verify-desktop
description: How to verify a change to capcomd's desktop app (any change to its UI or behavior: a view, the composer, Settings, the setup card, the place switch, the model menu, the connection state) in a fast loop with the e2e harness, which drives the BUILT app through the accessibility tree against a throwaway daemon. Use it before you say a desktop change is done, when you want to look at a screen, and when you add or fix a desktop test.
---
# Verifying a desktop-app change (the e2e loop)

The harness in [`e2e/`](../../../e2e/README.md) (commands, safety, what it cannot see: read that README once) drives a
persistent TEST COPY of the app against a second daemon, in the background, with logical input. A run of one file takes
about 2 s, the suite about 45 s, so use it while you edit, not once at the end. It is level L2 of
[verifying-changes](../verifying-changes/SKILL.md), which also says what else a change needs (a real daemon, the
walkthrough). The upstream tool's own skill is [e2e](../e2e/SKILL.md) (vendored; read its `writing-tests` reference
before a new test).

## The loop

Run from the repo root. `bun install --frozen-lockfile` once in `e2e/` first.

```sh
uptime                                  # load above ~10: stop, the harness refuses anyway
bun run e2e:desktop up                  # once per session, ~6 s, idempotent
swift build --product CapcomdApp        # in apps/menubar/app: ONE Swift build at a time on this Mac
bun run e2e:desktop swap                # put your build into the test copy, ~0.6 s
bun run e2e:desktop run --changed       # the tests your diff calls for (also: run @composer | run connect | run --grep re)
bun run e2e:desktop shot setup-card     # LOOK: prints a screenshot path and the accessibility tree, ~3 s
bun run e2e:desktop watch               # or: edit -> incremental build -> swap -> rerun, prints GREEN/RED
bun run e2e:desktop reset               # fixtures back to start without a restart (`run` already does it)
bun run e2e:desktop down                # when you are done: stops and verifies nothing is left
```

- `shot` screens: `home`, `sidebar`, `settings`, `project:<name>` (fixtures `plain`, `apple`, `unset`), `setup-card`,
  `model-menu`. Open the PNG it prints (Read the image) and read the tree: a change you cannot see is not verified.
- `live` prints the `.mcp.json` entry to drive the test copy interactively over `e2e mcp`; do not register it unless the
  maintainer asks.
- `run --accent` is NOT part of the loop: see the rules.

## Reading a result

`run` prints one line per test: `green`, `known-red` (a documented bug, expected to fail), `RED`, `skipped`, `NOW GREEN`
(a known-red test that now passes: remove its `known-red` tag). Exit code 1 only for a `RED`. For each failure it lists
screenshots; everything is in `e2e/.e2e/run-<time>/results/<test>/attempt-1/`: `screen-at-failure.txt` (the tree at the
failure, read this first), `trace.md`, the screenshots. Decide which it is: the app is wrong, the test's locator is
stale, or the fixture state leaked (`reset`, rerun). Never weaken an assertion to get green; a real bug the change does
not fix is a `known-red` test that names it. Those files can contain real file names: never attach or commit them.
Report in the verifying-changes format: what you ran (the command, the summary lines), the screenshot paths you looked at,
what you did not run.

## Writing or extending a test

A desktop change that adds or alters behavior adds or extends a test in the same PR. Steps, with the details in
[e2e/README.md](../../../e2e/README.md) (*Adding a test*):

1. `e2e/desktop/tests/<screen>.e2e.ts`; `test` from `@e2e-dev/desktop`, `expect` from `e2e`; `{ tags: ['composer'] }`.
2. Start with `openConnected(app, screen)` and query through `appWindow(screen)` (`tests/support.ts`, `tests/screens.ts`).
3. Get the locator from `shot <screen>`'s tree: role plus accessible name beats a testid. No sleeps; wait on the tree.
4. A new screen gets a row in `e2e/desktop/changed-map.json` so `run --changed` picks the test up for its Swift files.
5. Run the file alone (`run <file>`) twice, then the suite. `bun run e2e:typecheck` for the harness itself.

## Rules (hard)

- **Never launch or touch the maintainer's installed app, the daemon on :6420 (launchd `dev.capcomd.engine`),
  `~/.capcomd`, their Keychain or their boxd account.** The harness uses a second daemon, its own `HOME` and a test copy
  with another bundle id; keep it that way. Never point `live` or `open_session` at any other app.
- **Never use a build without `-capcomd.tokenPath`** (0.15.0-beta.1 and earlier): it reads the Keychain and can put a
  password prompt on the maintainer's screen. `up` and `swap` refuse it; do not bypass that. If the watchdog prints
  `KEYCHAIN/AUTH PROMPT SEEN`, stop, tell the maintainer, and do not retry.
- **One Swift build at a time, and not on a busy Mac.** The harness refuses to start at a load average above 10 and builds
  go through a shared lock. Do not override it (`E2E_ALLOW_LOAD=1` is for a measurement the maintainer asked for).
- **Accessibility presses only.** Logical input, never `physicalInput`, never a coordinate click, `cliclick` or a key
  event on the real screen. Do not drive the app with `cua-driver` or AppleScript instead: the point is that nothing
  touches the maintainer's keyboard, pointer or focus.
- **The accent check is the maintainer's to schedule.** `run --accent` brings the test copy to the FRONT and needs the
  keyboard untouched for about 15 s. Run it only when the maintainer says so, and say in your report that the accent was
  not checked otherwise.
- **Telemetry stays off** (`E2E_TELEMETRY_DISABLED=1`; the harness sets it, set it on any by-hand `e2e` call). Never run
  `e2e feedback`, `init`, `upgrade` or `login`; tell the maintainer about an e2e bug instead.
- **Clean up.** `down` when you are finished, then `ps` for a leftover test copy, daemon or `watch`. Kill only your own pids.
- **An accessibility press does not prove a click works.** `tap`/`press` perform the control's action without AppKit's hit-test,
  so a button covered by another view (the Settings Back button, 2026-12-04: the page's scroll view sat over the toolbar) passes
  while a person's click does nothing. For a control that matters, also ask which view a click lands on: the debug control's
  `hit @X,Y` (innermost view first, with frames) and `hitclick @X,Y` (a click handed to the view found; `target settings` aims the
  window commands at Settings), as `tests/settings-back.e2e.ts` does. A real mouse event cannot be delivered to the test copy
  (it runs behind everything and is never key; CGEventPostToPid mouse events do not reach it), so say that a person's click in a
  window they are using was not run.
- It cannot see colours, animation, performance, materials, web views, the menu bar item, or a real agent run. Say so, and
  use the walkthrough in verifying-changes for those.
