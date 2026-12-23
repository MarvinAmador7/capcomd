# capcomd app (macOS)

The capcomd app: a window (each run's agents side by side, [design/desktop](design/desktop/SPEC.md)) and a menu bar
item (projects and approvals in a panel, [SPEC.md](SPEC.md)), talking to the daemon over its socket. The approved
mockups are in [design/](design/README.md). The menu bar item is the app's home; the Dock icon shows while a window is
open.

- `app/`: the SwiftPM package. `CapcomdApp` is the app (its `@main`, the menu bar panel and Settings); the window is
  the `CapcomdDesk` library; both draw with `CapcomdUI` and read `CapcomdStore`.
- `client/`: `CapcomdClient`, the transport to the daemon (generated from the OpenAPI contract).
- `scripts/`: building the app bundle and its icon.

## Install

`brew install --cask MarvinAmador7/tap/capcomd-app`, or the `capcomd-app-X.Y.Z.zip` on each
[release](https://github.com/MarvinAmador7/capcomd/releases). The cask installs the app only: it runs the `capcomd` CLI
you already have (install.sh, Homebrew, Bun or npm), and a second CLI could split the app from the daemon the first one
runs. Without one, install it first (`brew install MarvinAmador7/tap/capcomd`, as the cask's caveats and the app's
first run say). It isn't notarized by Apple yet (it's signed ad hoc), so the first open is blocked: click **Done**,
then **System Settings › Privacy & Security › Open Anyway** next to "capcomd", and confirm.

## First run

The app connects by itself (`CapcomdUI/AppSession.swift`, the pure parts in `CapcomdStore/FirstRun.swift`):

1. The token: `CAPCOMD_TOKEN`, else the file `~/.capcomd/app-token` (`$CAPCOMD_HOME/app-token`; mode 0600, in a
   directory made 0700), else it pairs. It is a file and not the login Keychain because the app is ad hoc signed: every
   build is a new app to the Keychain, which asked for your Mac password the first time a build read an item an older
   one made. The old Keychain item (service `capcomd`) is never read or deleted; it can be removed in Keychain Access.
2. Pairing: it finds the `capcomd` CLI and runs `capcomd clients pair --app mac-app --json` as you. It looks in
   `CAPCOMD_CLI`, then the CLI the login service runs (read from its LaunchAgent,
   `~/Library/LaunchAgents/dev.capcomd.engine.plist`: the program before `serve`, or for a Bun or npm install the
   package entry bun runs, matched to its bin link such as `~/.bun/bin/capcomd`), then Homebrew's bins,
   `~/.capcomd/bin`, Bun's and npm's global bins, `~/.local/bin`, and a login shell's PATH (GUI apps don't get the
   shell's PATH). With two CLIs installed, the app therefore pairs with, starts and restarts the daemon through the
   one that already runs it. The CLI writes the client and prints the token; the app keeps it
   in the file above. Without the CLI the window says how to install it and checks again; pasting a token made with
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

## Project defaults

**+ → Choose Project Folder** sets up a new GitHub checkout when it has a known default branch and usable agents.
It uses the daemon's suggested agents, check and delivery mode (pull requests with a GitHub CLI login, direct
pushes otherwise). Choosing a folder alone never starts a run. **+ → Set Up with Options** lets you review
the choices first. Missing information or a rejected setup brings up the relevant controls.

Set the default API-key spend cap ($5 per run initially) and whether to ignore `.capcomd/` under
**Settings → General → New projects**. Existing projects keep their settings. To adjust a project's own cap,
choose **+ → Show Project Configuration in Finder** and edit `driver.maxRunBudget` in `.capcomd/config.json`
(for example, `"usd=10"`).

Returning from Terminal refreshes the setup card. **Refresh logins** also checks on demand.
The daemon can cache GitHub CLI status for 30 seconds. The desktop test copy uses an isolated daemon
with separate logins, even when a Terminal command signs in successfully on the Mac.

## Run board

Click the checklist on a Home card, in the tab bar or at the foot of the sidebar. **Run history** (the clock)
also finds earlier runs by title or ID, including runs created from the CLI with no agents. **Tasks** shows the
owner, current holder, revisions and blockers. **Decisions** filters to work awaiting a decision by the driver.
**Evidence** lists verification attempts and exhibits. An exhibit alone doesn't establish that a check passed.

Use **Load More** for the next page or ⌘R to reload from the beginning. The board is read-only. Use
`capcomd task show RUN TASK --json` or the MCP task tool for details before acting on a decision. Sections
appear when the daemon advertises `runs.board` or `evidence`.

## Run it while developing

```sh
cd apps/menubar/app
swift run CapcomdApp
```

A `swift run` binary has no app bundle, so Settings disables Open at login and notifications ("Available in the
capcomd app"), the About pane says "dev", and there's no version check. The token is a file, so a rebuild
asks for nothing. To keep a development build off your real token, pass one in the environment: `CAPCOMD_TOKEN=… swift run CapcomdApp`. `-capcomd.socketPath /path/to/harness.sock` points it at another
daemon, `-capcomd.tokenPath /path/to/app-token` at another token file (its parent directory is made 0700 if missing; a test launch of a
copy of the app passes it, because a GUI app's home directory ignores `$HOME` and would otherwise use the real `~/.capcomd/app-token`), and `CAPCOMD_CLI=/path/to/capcomd` at another CLI (it inherits the app's environment, so `CAPCOMD_HOME` reaches
it). Against your real `~/.capcomd`, a development build that pairs replaces the installed app's token (the installed
app picks the new one up from the token file on its next 401), and Start installs the real LaunchAgent.

Tests: `swift test --parallel` in `app/` (a test per process, across the cores: a fraction of the serial time) and
`swift test` in `client/`. Both start the mock daemon (`client/mock/`) with Bun: `BUN_BIN`, else `bun` on the `PATH`,
else `~/.bun/bin/bun`. `bun client/mock/validate.ts` (after `bun install` at the repository root, for ajv) checks the
mock's answers against `openapi/capcomd.json`; CI runs it when the client or the contract changes.

## Build the app

Prerequisites: macOS 26 or later and Xcode 27 (what releases and CI build with; the app links the macOS 27 SDK and runs on macOS 26 and later) with `swift`, `codesign`, `iconutil`, `lipo` and `ditto`,
and [Bun](https://bun.sh) (it draws the icon).

```sh
apps/menubar/scripts/build-app.sh                     # release build for this Mac
apps/menubar/scripts/build-app.sh --debug             # debug build (a debugger can attach)
apps/menubar/scripts/build-app.sh --universal --zip   # what a release ships (the release workflow runs this)
```

The app lands in `apps/menubar/build/capcomd.app` (gitignored), replacing the previous build; `--zip` adds
`build/capcomd-app-<version>.zip` (made with `ditto -c -k --keepParent`) and its `.sha256`. Its version is the
repository's (`package.json`) and its build number the commit count. `--universal` builds arm64 and x86_64 and joins
them with `lipo`.

Run it with `open apps/menubar/build/capcomd.app`, or copy it to `~/Applications` first if you want it to stay put
(Open at login opens the app from where it was when you turned it on). For development, the binary inside still
takes the environment and arguments above:

```sh
CAPCOMD_TOKEN=… apps/menubar/build/capcomd.app/Contents/MacOS/CapcomdApp -capcomd.socketPath /path/to/harness.sock
```

Inside the bundle the app is `dev.capcomd.app`: Open at login and notifications work, and About shows the bundle's
version. Its preferences live under that identifier; on its first launch it copies those of the two apps it replaces
(`dev.capcomd.menubar`, `dev.capcomd.desktop`).

The icon is drawn at build time by `scripts/gen-icon.ts`: the menu bar mark from `packages/bot-avatar` in white on a
rounded square in the brand orange, whole pixels per cell at every size, packed with `iconutil`.

### Signing

The script signs the app (without the hardened runtime or entitlements: it isn't notarized or sandboxed). By default
it signs ad hoc, and macOS sees every build as a different app (the token is a file, so the Keychain isn't involved).
Gatekeeper (`spctl`) rejects an ad hoc app; one you built yourself isn't quarantined, so it opens, while a downloaded one needs
Open Anyway once.

To keep one identity across rebuilds, sign with a stable identity:

```sh
CAPCOMD_SIGN_IDENTITY="Apple Development" apps/menubar/scripts/build-app.sh
```

Any code-signing identity in your login keychain works (`security find-identity -v -p codesigning` lists them): an
Apple Development certificate, or a self-signed one made in Keychain Access › Certificate Assistant › Create a
Certificate… with the type Code Signing. The value is whatever `codesign --sign` accepts (a unique part of the name
is enough); the script doesn't print it. The first launch after switching identities asks once more.

Notarization (a Developer ID, the hardened runtime, `notarytool` and stapling) isn't set up yet. The script has the
place for it, switched on by `CAPCOMD_NOTARIZE` (it refuses for now), with the steps in a comment there.
