# e2e: verifying the desktop app

capcomd's end-to-end checks drive the BUILT desktop app through the macOS accessibility tree, against a throwaway daemon,
with [e2e](https://github.com/e2e-inc/e2e) (`e2e` + `@e2e-dev/desktop`, Apache-2.0). It is a fast loop for coding agents to
iterate with, not a CI gate: nothing here runs in `test:fast`, `test:scenarios` or CI.

```sh
bun install --frozen-lockfile   # in e2e/ (its own lockfile)
bun run e2e:desktop up          # once: second daemon + a persistent test copy of the app (about 6 s)
bun run e2e:desktop run         # the whole suite, ~45 s; `run connect` (one file) ~2 s
bun run e2e:desktop down        # stop everything, verify nothing is left
```

`bun run e2e:desktop <command>` (from the repo root; `bun run <command>` inside `e2e/` does the same):

| Command | What it does |
|---|---|
| `up` | Start once, idempotent: the second daemon (own state, socket, `:28300` engine block, fixtures) and the persistent test bundle. Refuses on load average above 10. A second `up` finds the first. |
| `run [file\|@tag\|--grep re\|--changed\|--shots\|--no-reset\|--accent]` | Run chosen tests against the warm session (it does `up` first if needed and leaves the session warm). One line per test, then failure screenshots. |
| `swap [executable\|.app]` | Hot-swap a new build into the test bundle: copy the executable (and SwiftPM `*.bundle` resources), sign ad hoc. About 0.6 s; nothing if unchanged. Default: `apps/menubar/app/.build/debug/CapcomdApp`. |
| `watch [run args]` | On a change under `apps/menubar/app/Sources`: incremental `swift build --product CapcomdApp` (ONE Swift build at a time on the Mac, through `/tmp/capcomd-swift-build.lock`, which every agent shares), swap, rerun, print GREEN/RED and the time from edit to result. `--once` does a single cycle. Debounced. |
| `shot [home\|sidebar\|settings\|project:<name>]` | Relaunch the test copy at a screen; print one screenshot path and the accessibility tree. For an agent that just wants to look (~3 s). |
| `reset` | Put the daemon back to fixture state without restarting it: fixture projects (files and git), the user config, runs a test left (cancelled, archived), the copy's preferences. `run` does this before every run (`--no-reset` skips it). |
| `live [--stdio]` | Print the `.mcp.json` entry for a coding agent to drive the test copy interactively through `e2e mcp` (see below). |
| `status`, `down` | Show the session; stop everything and verify nothing is left. |

## What `up` makes

- A **second daemon** from this checkout (or `CAPCOMD_SRC=<checkout or the global install's capcomd folder>`), with
  `HOME`, `CAPCOMD_HOME`, the engine data, the harness socket (`/tmp/capcomd-e2e-session/h.sock`) and the engine ports
  (`:28300` and its block) all its own, and `CAPCOMD_DOCKER_BIN=/usr/bin/false` (Docker is "not running" on purpose). Never
  `:6420`, never `~/.capcomd`.
- Three **fixture projects**: `plain` (set up, with a git origin), `apple` (set up, root `Package.swift`) and `unset` (a git
  repo with no `.capcomd` config).
- A **persistent test bundle** `/tmp/capcomd-e2e-session/app/capcomd-e2e.app`: the installed app only as a *skeleton*
  (`E2E_APP`, default `/Applications/capcomd.app`: its Info.plist, icon and resources are copied; it is never launched),
  with the bundle id `dev.capcomd.app.e2e` (its own preferences) and the executable of a **build with PR #329**
  (`E2E_EXE`, default `apps/menubar/app/.build/debug/CapcomdApp`). `up` and `swap` refuse an executable that does not know
  `-capcomd.tokenPath`: a build without it reads the Keychain and can raise a password prompt on your screen. Such builds
  (0.15.0-beta.1 and earlier) are unsupported here.
- The daemon's **token in a file** (`/tmp/capcomd-e2e-session/token`, 0600, directory 0700). The app test copy is launched with
  `-capcomd.tokenPath <file>`, `-capcomd.socketPath <socket>` and `-capcomd.onboarding.finished YES`. Nothing touches the Keychain or
  `~/.capcomd/app-token`. How the token is handed over lives in ONE module, `desktop/harness/token.ts`, and the launch
  arguments in one place, `desktop/harness/launch.ts`. The file format (bare token plus a newline) is the harness's guess at
  what #329's reader wants: if it differs, change `tokenFileText` there and nothing else.

## Safety

- **Prompt watchdog.** While a run is active the harness trips on a real Keychain prompt for the test copy, and on nothing
  else: a `SecurityAgent` process that was not there when the run began (polled every 500 ms), or a unified-log line
  `displaying keychain prompt for <a path inside the test copy's bundle>` since the run began (read every 5 s and once more
  when the run ends, with `log show --start <run start> --predicate 'eventMessage CONTAINS "displaying keychain prompt"'`).
  `AuthenticationServicesAgent` and `coreauthd` are not triggers: AutoFill and Touch ID start them for any app on the Mac, such
  as another agent's Chrome-driven run. When it trips it kills the test copy (its own pids, matched by exact executable path),
  stops the run, prints `KEYCHAIN/AUTH PROMPT SEEN at <time>` and does not retry. It leaves `PROMPT_SEEN` in the session
  directory, and every later run refuses until you have looked at why and run `down`.
  **Why it exists, and its end:** the watchdog is a safety net that exists only because builds before PR #329 prompt for
  the Keychain, and a test copy of one of those would put a password dialog on the maintainer's screen. Once #329 is released
  (no supported build prompts), keep only the post-run log check.
- **Logical input only.** The default of the desktop engine: keys and typing go to the app's own event queue, never the real
  keyboard or pointer, and the app starts in the background. Do not enable `physicalInput`. The one exception is
  `run --accent` (below), which brings the copy to the front: only when the Mac is yours.
- **Scoped to the app's window.** Tests query through `appWindow(screen)` (`getByTestId('main')`). `screen` reads the
  active window of the test copy only.
- **One at a time.** `/tmp/capcomd-e2e-gui.lock` (one GUI run: one screen), the session lock for `up`/`down`, the Swift
  build lock. A load average above 10 refuses to start (`E2E_ALLOW_LOAD=1` overrides it for a measurement, prints a warning, and
  tags every timing `load-inflated`).
- Telemetry is off (`E2E_TELEMETRY_DISABLED=1`, set by the harness; set it yourself when you call the e2e CLI by hand).
- **Never launch the maintainer's installed app, never point a session at it.** The engine refuses to launch a
  single-instance app that is already running, and the test copy has another bundle id. With `live`, an agent must open
  sessions only on this config's `desktop` target (`open_session` can name any app: do not).
- `down` always cleans up: the test copy's processes and preferences, the client token (revoked), the daemon (SIGINT on
  its own pid, then a check that the socket and ports are gone), the token file, the session directory.

## Reading results

`run` prints one line per test: `green`, `known-red`, `RED`, `skipped` (and `NOW GREEN` for a known-red test that passed:
remove its tag). The exit code is 1 only for a `RED`. Failure screenshots are listed under the failing test; `--shots`
keeps one for every test. Everything lands in `e2e/.e2e/run-<time>/` (the newest 8 runs are kept): per target
`results/<test>/attempt-1/screenshots`, `screen-at-failure.txt` (the accessibility tree at the failure), `trace.md`, and
`report.json`.

**Privacy: results can contain your real file names** (a macOS folder panel that opens, system panels in a failure screenshot).
`e2e/.gitignore` keeps `.e2e/` out of git; never attach or commit results without looking at them.

- **known-red**: a test tagged `known-red` asserts the DESIRED behaviour of a known bug, and is expected to fail until it is
  fixed (the tag names the bug in a comment). It never weakens the assertion.
- **Tags** pick tests by the screen they cover: `@connect`, `@composer`, `@place`, `@settings`, `@setup`, `@accent`, `@smoke`
  (`run @composer`, `run @place,@settings`). `run --changed` reads `git diff --name-only` (and untracked files) and maps them to tags
  through `desktop/changed-map.json` (a glob per row; `*` means everything; unmapped Swift files fall back to `smoke`).

## Adding a test

1. A file `desktop/tests/<screen>.e2e.ts`; `test` from `@e2e-dev/desktop`, `expect` from `e2e`; give it `{ tags: [...] }`
   (and add a row to `changed-map.json` when it is a new screen).
2. Start with `openConnected(app, screen)` (`tests/support.ts`) and query through `appWindow(screen)`.
3. Assert the desired behaviour. **No sleeps**: wait on the tree (`locator.waitFor`, `expect`). A press that changes the view
   can throw "node became stale": query again.
4. Use `bun run e2e:desktop shot <screen>` to read the real tree and write the locator from it. Testids are often SF Symbol
   names (`person.2`); prefer role plus accessible name, and the identifiers the Settings window already has
   (`settings-page-accounts`, `settings-title`).
5. A bug found: tag the test `known-red` and say which bug. Something unreachable: `skip: true` with the reason (never a
   passing placeholder).

## Accent check (`run --accent`, not in a default run)

Samples the toolbar Follow pill's colour (pixels of the screenshot, `desktop/harness/pixels.ts`) with the app under an explicit
Blue and an explicit Red system accent (`-AppleAccentColor`), and compares them: a control that ignores the system accent
looks the same in both (`desktop/harness/accent.ts`). An INACTIVE window paints grey, so this one brings the copy to the front
(`--headed`) and takes your focus: run it only when the Mac is yours. **Not yet run** (the first runs were all in the
background); expect it to report known-red while the control is a fixed blue.

## What it cannot see

Colours (without pixel sampling), animation and performance (timing of frames, jank; PerfLoop is being removed, so there
is no replacement yet), materials and blur, anything in a web view, the menu bar item, native menus that are not in the
window's tree, and anything that needs a real driver or account (the model menu's effort levels need a driver; Cloud needs
a boxd key). Accessibility identifiers in the app would make tests sturdier: the Settings window is the model, the rest of
the app is mostly addressed by role and label.

## Known limits of this first version

- The setup card for an unset-up project is **skipped**: it shows only for a folder picked in the macOS folder panel,
  whose "Go to the folder" sheet does not open under logical input.
- `watch` is written but was not run end to end (it needs a Swift build, which was not allowed on the busy Mac).
- The desktop engine is experimental: `e2e` and `@e2e-dev/desktop` are pinned to exact versions in `package.json`. Read the
  release notes before upgrading either.

## Driving the test copy interactively (`live`)

`bun run e2e:desktop live` starts the session and prints this entry for the agent's `.mcp.json`:

```json
{ "mcpServers": { "capcomd-desktop": { "command": "<bun>", "args": ["<repo>/e2e/desktop/cli.ts", "live", "--stdio"] } } }
```

`live --stdio` brings the session up (stderr only), takes the GUI lock, and serves `e2e mcp` on the `desktop` target with one
session at a time. Same rules as above.

## Self tests

`bun run e2e:typecheck` (or `bun run typecheck && bun run selftest` in `e2e/`) runs the harness's pure helpers (argument parsing, changed-file mapping, locks, the load
override, the watchdog's decision, result classification, the PNG reader, the accent verdict). No app, no daemon, no Keychain.
`bun run typecheck` typechecks everything.
