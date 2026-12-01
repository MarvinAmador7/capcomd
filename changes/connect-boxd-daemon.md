Kind: feature

# CHANGELOG

- **Connect boxd** from the app, with no Terminal: the daemon runs the boxd tool's browser sign-in, makes a key just for
  capcomd (named `capcomd-<your Mac's name>`, limited to one org, revocable on its own), checks it with boxd and keeps it
  in the Keychain (a 0600 file where there is none). Cloud works the moment the key is kept, with no restart, and
  connecting never changes your default place (Local stays the default). The steps, for a client to draw: `GET
  /v1/sandboxes/boxd/connect` answers `idle`, `needs-install`, `installing`, `waiting-for-signin` (with the boxd.sh page
  the tool opened, as `signinUrl`), `choose-org` (several orgs, none active), `making-key`, `connected` or `failed` (with
  a `reason` and the `step`); `POST` starts it (`{installCli, org}`), `POST …/cancel` stops it, `DELETE` disconnects
  (`{revoke: true}` also removes the key in boxd), and `PUT /v1/sandboxes/boxd/key` takes a key you made yourself,
  checked with boxd before it is kept. All need the `configure` scope; capability `sandboxes.connect`.
- A missing boxd tool is installed only after you agree (`installCli`), with boxd's own installer from boxd.sh, for you
  only. The sign-in has five minutes. A `BOXD_API_KEY` in the environment capcomd started with is reported
  (`storedIn: "environment"`) and never removed: Disconnect refuses with the reason.
- capcomd now finds the boxd tool in `~/.local/bin` (where boxd's installer puts it) when it runs as a background
  service, whose PATH doesn't include it; `capcomd setup` is unchanged.
