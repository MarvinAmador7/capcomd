Kind: fix

# CHANGELOG

- Desktop app: the app keeps its access token in a private file in capcomd's home (`~/.capcomd/app-token`, or `$CAPCOMD_HOME/app-token`; readable only by you) instead of the Keychain, so macOS no longer asks for your Mac password to open the app, including after an update. The token in an older version's Keychain item isn't read: the first launch finds no file and pairs with capcomd by itself (the app needs the `capcomd` command line tool for that, as before; without it, the window says how to install it or to paste a token from `capcomd clients pair --app mac-app`). Pairing again replaces the old app token. The old Keychain item named "capcomd" may remain; remove it in Keychain Access if you like. The app asks the `capcomd` command line tool for its version without loading the tool's saved settings, so that check can no longer trigger a Keychain prompt for the boxd key.
