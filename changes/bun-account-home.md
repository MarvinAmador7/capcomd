Kind: fix

# CHANGELOG

- Project discovery no longer mistakes your user config for a project's when capcomd runs under Bun with a different `HOME` (a scratch or sandbox home): from a checkout inside your home folder, the search for `.capcomd/config.json` again stops at your account's real home, so `~/.capcomd/config.json` is never read as the project's settings and the folder isn't listed as a project. A project's own `.capcomd/config.json` is still found.
- The search also stops at your account's home when `HOME` is set to a folder above it (such as `HOME=/`), so its `~/.capcomd/config.json`, or a project config that links to it, is never taken for a project's; projects below it are still found. If capcomd can't look up your account's home, it finds no project config and treats every folder as a home rather than risk reading your user config as a project's.
