Kind: feature

# CHANGELOG

- The Mac app now ships its own `capcomd`: one download gives the app, the engine and the command, always on the same
  version. `brew install --cask MarvinAmador7/tap/capcomd-app` (or the app's zip) is all a Mac needs; the CLI-only
  install (install.sh, Homebrew formula, Bun or npm) stays for Linux and servers.
- The app starts its engine from its own `capcomd` as the login service, and after an app update restarts the engine
  on the new version by itself.
- If another `capcomd` (npm, Bun, Homebrew, install.sh) already runs the engine as a service, the app keeps using it and
  changes nothing. Settings › capcomd › Service says which one runs (`capcomd 0.14.2 from ~/.bun/bin/capcomd is running;
  this app is 0.15.0`) and offers **Use the app's capcomd**. Your data in `~/.capcomd` is shared either way. An engine
  run from a development checkout is never touched.
- Settings › General › **Command Line Tool** › **Install** puts `capcomd` on your PATH as a link to the app's copy in
  `~/.local/bin` (or `/usr/local/bin`, with your password). It names any other `capcomd` already on your PATH and asks
  before going ahead, offers to fix PATH when the other one would still come first, and **Uninstall** removes only its
  own link. The onboarding offers Install too.
- `capcomd service restart` restarts the engine service and waits for this version to answer.
- `capcomd update` run from the app's copy says to update the app instead of changing a file inside it.
- The app is released as one zip per architecture, `capcomd-app-X.Y.Z-arm64.zip` (Apple silicon) and
  `capcomd-app-X.Y.Z-x64.zip` (Intel), instead of one universal `capcomd-app-X.Y.Z.zip`; the cask picks the right one.
