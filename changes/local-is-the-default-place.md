Kind: feature

# CHANGELOG

- A run that names no place now starts in **Local**: your agents work on this Mac, each in a capcomd git worktree of the
  project's checkout, under their own CLI's sandbox (Codex's, Claude Code's) and with your own logins. Before, a run
  with no configured place used the engine's own (a test fake), so a project had to pick one first. Where this Mac can't
  run agents (not macOS, or no git), Local falls back to Docker, then to boxd if a key is set. A place you already chose
  (`--sandbox`, `CAPCOMD_SANDBOX`, the project's or your config) is never replaced, and a profile's own
  `sandbox.provider` still applies.
- New setting **Local runs use** (`localMode` on `GET /v1/sandboxes/host`, `PATCH /v1/sandboxes/host/settings`, or
  `CAPCOMD_LOCAL_MODE`): `worktree` (the default) is This Mac, `isolated` is a Docker container instead. Cloud is
  never the default.
- The places are now called **Local** (This Mac, `host`), **Isolated** (Docker, `docker`) and **Cloud** (boxd, `boxd`)
  in `GET /v1/sandboxes` and the run options; "Local" used to be Docker. An app decides to say "This Mac" itself.
- `GET /v1/projects/known` tells whether each project is an Apple project (`apple`): an .xcodeproj or .xcworkspace, a
  Package.swift, a Tuist Project.swift, an XcodeGen project.yml or a Podfile at the project's root or in its `ios/` or
  `macos/` folder. A Linux container can't run Xcode or the Simulator, so an app puts these on Local. `capcomd setup`'s
  Simulator hint and a worktree's Apple setup use the same check, which now sees projects that keep the native project
  in `ios/` or `macos/` (React Native, Expo, Flutter, Capacitor).
- `capcomd setup --check` reports Local as the project's place when nothing names one.

# Spec

With the place switch: the sandbox descriptor's `settings` (§7.2, §17.1) gains `localMode` (`worktree` or `isolated`, additive), listed and served by the built-in `host` sandbox only; the built-in descriptors are labelled Local (`host`), Isolated (`docker`) and Cloud (`boxd`), and a run that names no place goes to Local as that setting has it.
