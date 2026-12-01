# capcomd app (macOS)

The capcomd app: a window (each run's agents side by side, [design/desktop](design/desktop/SPEC.md)) and a menu bar
item (projects and approvals in a panel, [SPEC.md](SPEC.md)), talking to the daemon over its socket. The approved
mockups are in [design/](design/README.md). The menu bar item is the app's home; the Dock icon shows while a window is
open.

- `app/`: the SwiftPM package. `CapcomdApp` is the app (its `@main`, the menu bar panel and Settings); the window is
  the `CapcomdDesk` library, which the bench (`CapcomdDeskBench`, [DESKBENCH.md](app/DESKBENCH.md)) hosts too; both
  draw with `CapcomdUI` and read `CapcomdStore`.
- `client/`: `CapcomdClient`, the transport to the daemon (generated from the OpenAPI contract).
- `scripts/`: building the app bundle and its icon.

## Install

`brew install --cask MarvinAmador7/tap/capcomd-app`, or the `capcomd-app-X.Y.Z-arm64.zip` (Apple silicon) or `-x64.zip`
(Intel) on each [release](https://github.com/MarvinAmador7/capcomd/releases). The app carries its own capcomd, the
single executable for its architecture at `capcomd.app/Contents/Resources/bin/capcomd`, so the app, its engine and
the `capcomd` command are one download and one version; nothing else needs installing. It isn't notarized by Apple yet
(it's signed ad hoc), so the first open is blocked: click **Done**, then **System Settings › Privacy & Security › Open
Anyway** next to "capcomd", and confirm.

The cask doesn't link `capcomd` into Homebrew's bin (the `capcomd` formula links the same name there, so the two would
clash): the app offers the command itself (below). The formula and the cask can be installed together.

### Which capcomd runs the engine

`~/.capcomd` (projects, runs, the app's token) is shared by every capcomd on the Mac, whichever one runs the engine.
The login service (`capcomd service install`, launchd `dev.capcomd.engine`) decides which one does
(`CapcomdStore/BundledCLI.swift`):

1. `CAPCOMD_CLI`, when set, is used for everything (development).
2. The service runs **this app's capcomd**, or one inside an app that's gone (the app was moved): the engine is the
   app's. The app reinstalls a moved one from its own copy, and when the engine's version isn't the app's (after an
   update) restarts it (`capcomd service restart`, once per launch), as `capcomd update` restarts the service.
3. The service runs **another capcomd** (npm, Bun, Homebrew, install.sh, another copy of the app): the app uses that one
   and changes nothing. Settings › capcomd › Service shows one line, `capcomd 0.14.2 from ~/.bun/bin/capcomd is running;
   this app is 0.15.0`, and **Use the app's capcomd**, which reinstalls the service from the app's copy with the same
   port and login choice (not offered when that engine is newer than the app).
4. The service runs a **development checkout** (`bun <checkout>/src/cli/index.ts serve`, outside `node_modules`): never
   restarted, reinstalled or offered to switch.
5. **No service**: the app's capcomd starts one when asked (onboarding, Start capcomd). An engine someone runs in a
   terminal (`capcomd serve`) is left alone.

An app that runs translocated (opened from Downloads without moving it) doesn't offer its capcomd to the service or
PATH: its path changes every launch.

### The command line tool

Settings › General › **Command Line Tool**: **Install** links `capcomd` to the app's copy in `~/.local/bin` (no admin);
its menu has **Install in /usr/local/bin…**, which asks for an administrator when the folder needs it. Before linking:

- another `capcomd` on your PATH (npm or Bun global, Homebrew, install.sh) is named with its version under the row, and
  Install asks before linking; it stays installed. A file or link that isn't the app's in the place itself is moved to
  `capcomd.previous` only when you say so, never deleted.
- after linking, when another capcomd comes earlier on PATH, or the folder isn't on PATH, the row says so and **Fix
  PATH…** asks before adding `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc` (`~/.bash_profile` for bash; other
  shells get the line to copy).
- a link of ours that points into an app that moved is repaired without asking.

**Uninstall** removes only that link. The onboarding's Boot offers Install too, when nothing needs asking. `capcomd
update` run through the link says to update the app instead of replacing a file inside it.

## First run

The app connects by itself (`CapcomdUI/AppSession.swift`, the pure parts in `CapcomdStore/FirstRun.swift`):

1. The token: `CAPCOMD_TOKEN`, else the login Keychain (generic password, service `capcomd`, account your user name:
   the same item the separate menu bar and desktop apps used, so they don't paste again), else it pairs.
2. Pairing: it finds the `capcomd` CLI and runs `capcomd clients pair --app mac-app --json` as you. It looks in
   `CAPCOMD_CLI`, then its own capcomd unless another capcomd runs the login service (above), then the CLI the login
   service runs (read from its LaunchAgent,
   `~/Library/LaunchAgents/dev.capcomd.engine.plist`: the program before `serve`, or for a Bun or npm install the
   package entry bun runs, matched to its bin link such as `~/.bun/bin/capcomd`), then Homebrew's bins,
   `~/.capcomd/bin`, Bun's and npm's global bins, `~/.local/bin`, and a login shell's PATH (GUI apps don't get the
   shell's PATH). With two CLIs installed, the app therefore pairs with, starts and restarts the daemon through the
   one that already runs it. The CLI writes the client and prints the token; the app keeps it
   in the Keychain. Without the CLI the window says how to install it and checks again; pasting a token made with
   `capcomd clients pair --app mac-app` in Terminal always works too.
3. The daemon: when it can't be reached, **Start capcomd** runs `capcomd service install --json` (a LaunchAgent: now
   and at every login). When it already answers (the login service, or `capcomd serve`), nothing is offered.
4. Versions: when the app and the daemon differ in their minor version (0.x), the window and the panel say which to
   update; **Restart capcomd** when the CLI is already new and the old daemon still runs.

The first launch shows the onboarding ([design/onboarding](design/onboarding/onboarding.dc.html)): a borderless
window with the intro, then Boot (the steps above, with "Start capcomd when I log in" choosing `service install` or
`service install --no-login`; when capcomd already runs, the switch is gone and Boot runs by itself), Crew (logins and where agents work), Project, Goal and Launch. Finishing or skipping is
stored (`capcomd.onboarding.finished`); until then it comes back, at Boot, when the app can't reach or pair with
capcomd. Settings › General › Show Onboarding Again replays it. In development builds,
`CAPCOMD_ONBOARDING_CONTROL=<dir>` drives it without the screen (OnboardingDebug.swift: `<dir>/cmd`, `<dir>/state.txt`,
snapshots), and `-capcomd.onboarding.home <dir>` points its repository scan at another home folder.

The window and the menu bar panel are two views of one app, on the session's one store (`CapcomdStore/AppShell.swift`):

- Every panel row opens the window on its run, at its agent's column (`DeepLink`; an agent without a column lands on
  its nearest ancestor's, else the planner's). **Open capcomd** (⌘O) opens the window; a notification click does what
  a row does. Approve and deny stay in the panel.
- What the window focuses is the store's `selection`; the panel marks that card and agent row. Nothing syncs.
- The menu bar item is the app's home: closing the last window keeps the app running, and the Dock icon (with ⌘-Tab)
  shows only while a window is open (`AppPresence` switches the activation policy). Settings › General › **Show app icon**:
  Dock and menu bar, Dock only or Menu bar only, so one of the two always stays (`Presence`). Quit is in the panel's + menu.

Notifications come from the panel's model (one banner per notice).

## Run it while developing

```sh
cd apps/menubar/app
swift run CapcomdApp
```

A `swift run` binary has no app bundle, so Settings disables Open at login and notifications ("Available in the
capcomd app"), the About pane says "dev", and there's no version check. Each rebuild is a new binary to the Keychain,
which asks again before the app can read its token. To skip the Keychain while developing, pass the token in the
environment: `CAPCOMD_TOKEN=… swift run CapcomdApp`. `-capcomd.socketPath /path/to/harness.sock` points it at another
daemon, and `CAPCOMD_CLI=/path/to/capcomd` at another CLI (it inherits the app's environment, so `CAPCOMD_HOME` reaches
it). Against your real `~/.capcomd`, a development build that pairs replaces the installed app's token (the installed
app picks the new one up from the Keychain on its next 401), and Start installs the real LaunchAgent.

Tests: `swift test --parallel` in `app/` (a test per process, across the cores: a fraction of the serial time) and
`swift test` in `client/`. Both start the mock daemon (`client/mock/`) with Bun: `BUN_BIN`, else `bun` on the `PATH`,
else `~/.bun/bin/bun`. `bun client/mock/validate.ts` (after `bun install` at the repository root, for ajv) checks the
mock's answers against `openapi/capcomd.json`; CI runs it when the client or the contract changes.

## Build the app

Prerequisites: macOS 14 or later, Xcode or the Command Line Tools (`swift`, `codesign`, `iconutil`, `lipo`, `ditto`),
and [Bun](https://bun.sh) (it draws the icon and builds the capcomd the app carries).

```sh
apps/menubar/scripts/build-app.sh                     # release build for this Mac, with its capcomd
apps/menubar/scripts/build-app.sh --debug             # debug build (a debugger can attach)
apps/menubar/scripts/build-app.sh --no-cli            # the app alone (it then finds an installed capcomd)
apps/menubar/scripts/build-app.sh --arch arm64 --arch x64 --cli-dir dist --zip   # what a release ships
```

The app lands in `apps/menubar/build/capcomd.app` (gitignored), replacing the previous build; with two architectures,
in `build/arm64/` and `build/x64/`. It carries the single executable for its architecture at
`Contents/Resources/bin/capcomd`: from `--cli-dir` (the release passes the binaries it already built and checked), else
built here with `scripts/build-binary.ts` into `build/cli/`. Signing is inside out (the executable, then the app), and
the script checks that the app and its capcomd report the same version when this Mac can run it.
`--zip` adds `build/capcomd-app-<version>-<arm64|x64>.zip` (made with `ditto -c -k --keepParent`) and its `.sha256`;
`apps/menubar/scripts/check-app-zip.sh ZIP VERSION`, on a Mac of the zip's architecture, unpacks it and checks the
signature, the architectures and `capcomd --version` against the app's (the release runs it on arm64 and Intel). The
app's version is the repository's (`package.json`) and its build number the commit count. The Swift build is one
universal build when another architecture than this Mac's is asked for, thinned per app. `--no-cli --universal` still
makes the old universal app without a capcomd.

Sizes (arm64, measured on 0.14.0-beta.2): the app is about 232 MB unpacked, of which its capcomd is about 170 MB, and
its zip about 86 MB (about 18 MB without a capcomd).

### Signing and the Keychain

The script signs the app (without the hardened runtime or entitlements: it isn't notarized or sandboxed). By default
it signs ad hoc, and macOS sees every build as a different app: after each rebuild the Keychain asks again whether
capcomd may read its token (service `capcomd`), and "Always Allow" only lasts until the next build. Gatekeeper
(`spctl`) rejects an ad hoc app; one you built yourself isn't quarantined, so it opens, while a downloaded one needs
Open Anyway once.

To keep "Always Allow" across rebuilds, sign with a stable identity:

```sh
CAPCOMD_SIGN_IDENTITY="Apple Development" apps/menubar/scripts/build-app.sh
```

Any code-signing identity in your login keychain works (`security find-identity -v -p codesigning` lists them): an
Apple Development certificate, or a self-signed one made in Keychain Access › Certificate Assistant › Create a
Certificate… with the type Code Signing. The value is whatever `codesign --sign` accepts (a unique part of the name
is enough); the script doesn't print it. The first launch after switching identities asks once more.

Notarization (a Developer ID, the hardened runtime, `notarytool` and stapling) isn't set up yet. The script has the
place for it, switched on by `CAPCOMD_NOTARIZE` (it refuses for now), with the steps in a comment there.
