Kind: breaking

# CHANGELOG

- **Breaking:** the capcomd app (the window and the menu bar item, and the Homebrew cask) now needs macOS 26 or later. It is built against the macOS 27 SDK, so every control (switches, buttons, menus, fields) draws in the current system look on macOS 26 and 27, and the look and fallbacks for older macOS are gone. On macOS 15 or older, stay on the previous release of the app (`brew install --cask capcomd-app` refuses to install there). The capcomd command line tool and the daemon are unchanged and keep running wherever they did.
