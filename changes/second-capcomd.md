Kind: fix

# CHANGELOG
- **A second capcomd on the same Mac no longer replaces the first one's boxd key.** Each `CAPCOMD_HOME` keeps its own key in the keychain. `~/.capcomd` keeps the one it has.
- **`capcomd auth login` uses a login that is already on the account.** When another capcomd (on this Mac or another one) already logged Claude, Codex or fx in and that login works, you don't sign in again and its login isn't replaced. `--force` makes a new one. `capcomd auth logout` then only forgets it here; `--force` deletes it for every capcomd on the account.
