# ADR-028: Worktrees for agents, and This Mac (Host mode)

**Status:** proposed (2026-11-30). The direction is the owner's (2026-11-30): Apple apps are developed on the user's own
Mac rather than in macOS VMs; capcomd does not restrict its workers on This Mac (the agent harness does); a worktree is a
first-class primitive of the CLI and MCP, as in Orca, and better at what Orca lacks. Builds on ADR-016 (primitives),
ADR-020/021 (sandbox providers and their descriptors), ADR-026 (durable agents) and the host git hardening of PR #300
(`src/merge/host-git.ts`). Shipped in two stacked pull requests: the worktree primitive, then the This Mac provider on it.

## Amendment (2026-12-01): This Mac is the default Local

The owner approved the place switch (the composer's place picker is two segments, Local and Cloud). This reverses §1's
"opt-in, never the default": a run that names no place now starts in **Local**, and Local is a worktree on This Mac.
What changes, and what doesn't:

- **Local has two modes**, the setting `localMode` (the user config's `sandboxes.host.localMode`; CAPCOMD_LOCAL_MODE
  wins; shown as "Local runs use" on the host place's settings, `GET /v1/sandboxes/host`). `worktree` (the default) is
  the place `host`: agents run on this Mac in a capcomd worktree of the project's checkout, each under its harness's
  own sandbox, as this ADR decided. `isolated` is the place `docker`: a container, which is as far as isolation goes
  until Moonpool ships; it is not a place yet, so Docker stands for it. Cloud (`boxd`) is a choice, never what a run
  defaults to because of this setting.
- **The default place** (`defaultPlace`, `src/config/sandbox.ts`) is used only when nothing names one: not
  `--sandbox` or a request's `sandbox`, not CAPCOMD_SANDBOX, not the project's or the user's config. In `worktree` mode it
  is `host` where it can run agents (macOS with git), else Docker if it answers, else boxd if a key is set; in `isolated`
  mode it is Docker, and a Docker that isn't running is an error the run says, not another place. A profile's own
  `sandbox.provider` still applies. A project or user that already names a place keeps it.
- **Labels** are now Local (`host`), Isolated (`docker`) and Cloud (`boxd`) in `GET /v1/sandboxes` and the run options.
  "This Mac" is no longer a place label: an app says it itself, next to Local, for an Apple project.
- **Apple projects** (`GET /v1/projects/known` `apple`, from the one detector in `src/config/apple-project.ts`) default
  to Local and the app dims Isolated for them: a Linux guest, Docker's or a VM's, can't run Xcode or the simulator.
  The detector counts an .xcodeproj, .xcworkspace, Package.swift (alone, on purpose), Tuist Project.swift, XcodeGen
  project.yml or Podfile at the root or in `ios/` or `macos/` (React Native, Expo, Flutter, Capacitor).
- **What stands:** §4 whole. capcomd adds no sandbox of its own on This Mac, the harness's own sandbox and permission
  mode apply, and Settings › Agent permissions on This Mac stays on "Agent's sandbox" unless the user changes it. The
  worktree layout (§2), the provider (§5) and the memory cap (§6) are unchanged. The consequence that agents on This Mac
  can read what the user can read now applies to every unconfigured run on a Mac, so the app says where a run goes
  before it starts.

## Context

capcomd's places (Docker, boxd, the coming Moonpool) are Linux. Apple apps need macOS: Xcode, `xcodebuild`, the iOS
Simulator. macOS VMs were the other road. Apple's license allows two per Mac, and each needs a 40–60 GB image. So the
owner chose to run agents on the user's own Mac.

The first plan was a capcomd Seatbelt profile around each agent (a private HOME, an egress proxy, escape tests). The
owner dropped it the same day: **"we should not limit the capcomd workers in This Mac mode, that's up to the agent
harness"**. Claude Code and Codex each have their own macOS sandbox and permission modes, which users already set. A
second capcomd sandbox would fight them (nested `sandbox-exec` fails outright) and hide the user's own settings. What
capcomd still owns on This Mac is what keeps parallel agents and git safe: each agent's own checkout, results that land
only through verify and merge, cleanup, and defaults that stop agents from colliding (ports, DerivedData, simulators).

The owner also asked for worktrees "rethought for agents", like Orca's `orca worktree create|list|ps|current|show|set|rm`
(a name and branch, a linked PR, a status, comments as checkpoints, parent/child, setup and archive scripts, shared paths
by APFS clone, `.worktreeinclude`), usable by any driver on its own. Orca isolates no ports or databases, and nothing
verifies what merges back. capcomd does both.

## Decision

### 1. Two pieces

1. **A worktree primitive** (`src/worktrees/`, `capcomd worktree …`, MCP `capcomd_worktree`): a `git worktree` of a
   project's checkout, outside it, carrying what an agent needs (§2). Any driver uses it with no capcomd run.
2. **This Mac** (`sandbox-host`, place `host`, label "This Mac"): a sandbox provider whose machine is folders and
   processes on the user's Mac. Each agent works in a worktree of the project's checkout. It runs its CLI as the user,
   in the CLI's own sandbox and permission mode (§4). macOS only. (Opt-in when decided; the default Local since the
   2026-12-01 amendment above.)

### 2. Worktrees

A worktree record (`<state>/worktrees/<id>.json`) holds:

| | |
|---|---|
| `name`, `branch` | named by the agent (or person) from the repository's conventions (the goal-branch flow); the branch defaults to the name |
| `base` | the ref it started from (`origin/<target>`, else the target, else `HEAD`; the parent's branch with a parent) and its commit |
| `links` | run, agent, goal, PR, issue; `machine` for a This Mac agent's |
| `status` | `active`, `blocked`, `review`, `done`; the bridge sets `verified`, `merged` |
| `notes` | checkpoints: text, time, and the commit the worktree was at |
| `parent` | the worktree it branched from |
| `ports` | a block of its own: `PORT`, `CAPCOMD_PORT_BASE`, `CAPCOMD_PORT_COUNT` (default 10 ports from 41000, lowest free block first) |
| `env` | the above, `CAPCOMD_WORKTREE*`, and for Apple projects `CAPCOMD_DERIVED_DATA`, `CAPCOMD_SIM_SET`, `CAPCOMD_SIM_DEVICE`, `CLANG_MODULE_CACHE_PATH`; written to `.capcomd-worktree/env` |
| `shared`, `copied` | git-ignored folders cloned from the checkout (APFS `clonefile`, default `node_modules`) and files copied (`.env`, `.env.*`, and `.worktreeinclude` lines) |
| `setup` | the result of the project's setup command (`worktrees.setup`), run in the worktree with its env |
| `expiresAt` | a week after its last change by default (`ttlHours`) |

- **Where:** `<CAPCOMD_HOME>/worktrees/<project>/<name>` by default (`worktrees.dir` in the user or project config,
  `CAPCOMD_WORKTREES_DIR`). Never inside the user's checkout, so the checkout's tools never index or watch them.
- **Its own data** (`.capcomd-worktree/`: DerivedData, simulators, caches, the env file) sits inside the worktree, not
  beside it. A harness sandbox that writes only to the working directory (Codex workspace-write, Claude Code's) can
  then use it. It never shows in git: it is in the repository's `info/exclude`.
- **Git:** every git command capcomd runs in the checkout or a worktree goes through `hostGit` (no hooks, no fsmonitor,
  none of the user's global config: #300). Nothing there talks to a remote. The agent's own git calls in its worktree
  are its own, the user's hooks included, as when the user runs Claude Code there. That is why a real `git worktree`
  is acceptable now, where an earlier draft wanted a `clonefile` clone: shared objects and hooks don't reach anything
  capcomd runs.
- **The bridge to verify and merge:** `worktree verify` bundles the worktree's committed tip, checks it on the host
  with `receiveBundle`'s checks (as an agent's work is checked), and pushes it from capcomd's mirror to the run's remote.
  It then runs `capcomd verify` on that branch: the checks in a fresh clean-room checkout merged with the latest target,
  and the run's reviewer. `worktree merge` lands exactly the commit that passed (`merge --require`). A commit made after
  the verify is refused. Uncommitted changes are refused, and a branch that moved on the remote is never overwritten.
- **Removal and the sweep:** `rm` runs the project's teardown, removes the worktree's simulators, the folder and the
  record. It refuses uncommitted changes without `--force`. The branch is deleted only when every commit on it is merged
  (in its base or on a remote). The sweep applies the same rule to worktrees past their lifetime: a clean one goes and
  its unmerged branch stays, and one with uncommitted changes is never touched.

### 3. What Phase 1 found

On this Mac: macOS 27.0.1, Xcode 27.2, iOS 18.x and 27.1 runtimes, 16 GB, 8 cores. The fixture is a SwiftUI app with
hosted XCTest tests (now `tests/fixtures/ios-app`).

1. **`sandbox-exec` still works on macOS 27** (`(deny default)` profiles apply). It's moot for capcomd now, but both
   harnesses rely on it.
2. **The nested-sandbox trap is real, and it now hits under the harnesses.** Swift macros run in `swift-plugin-server`,
   and SwiftPM compiles package manifests. Both start their own `sandbox-exec`, which fails inside the harness's:
   `external macro implementation type 'SwiftUIMacros.StateMacro' could not be found … malformed response`, and for
   manifests `sandbox-exec: sandbox_apply: Operation not permitted`. Supported fixes: xcodebuild
   `OTHER_SWIFT_FLAGS='$(inherited) -disable-sandbox'` (swift-frontend's flag), and `swift build --disable-sandbox`.
   SwiftPM also writes its module cache under `~/.cache`, outside the sandbox's writable roots. Setting
   `CLANG_MODULE_CACHE_PATH` into the worktree fixes it, and the worktree env sets it.
3. **xcodebuild under each harness's sandbox:**

   | | Codex workspace-write (`codex sandbox -P :workspace`, 0.169) | Claude Code sandbox (sandbox-runtime 0.0.83, as CC 2.1.323 uses it) |
   |---|---|---|
   | `xcodebuild build-for-testing`, generic iOS Simulator, own DerivedData | ✓ with `-disable-sandbox` (16.0 s vs 16.1 s unsandboxed) | ✓ with `-disable-sandbox`, the per-user temp and cache dirs writable, and a TMPDIR that exists (16.6 s) |
   | `xcrun simctl` (any set) | ✗ `deny mach-lookup (xpc-service-name-prefix "")`: CoreSimulatorService unreachable, no setting re-allows it | ✓ with `network.allowMachLookup: ["com.apple.CoreSimulator.*", "com.apple.CoreDevice.*", "com.apple.dt.*"]` |
   | `xcodebuild test` on a simulator | ✗ (needs CoreSimulatorService) | needs a device in the default set (below) |
   | `swift build` | ✓ with `--disable-sandbox` and `CLANG_MODULE_CACHE_PATH` | ✓ the same |

4. **Simulator sets:** `xcrun simctl --set <dir>` works fully: create, boot, install, launch, screenshot, shutdown,
   delete. Devices in a private set don't show in the user's default set, and the user's booted devices were untouched.
   **But `xcodebuild` only sees the default set.** The `DVTSimulatorSetLocation` default is read by `-showdestinations`
   only under a redirected preferences home (`__CFPREFERENCES_AVOID_DAEMON=1 CFFIXED_USER_HOME=…`). It is ignored when
   `-destination` resolves, so it can't be used. `CFFIXED_USER_HOME` doesn't move CoreSimulator's default set either.
   So a worktree offers both: a private set for everything simctl does (`CAPCOMD_SIM_SET`), and a named device for
   `xcodebuild test` in the default set (`CAPCOMD_SIM_DEVICE`, created by the agent, deleted with the worktree).
5. **Numbers:**

   | | |
   |---|---|
   | `git worktree add` (this repository) | 0.51 s, 55 MB (checked-out files; objects shared) |
   | `node_modules` (303 MB) into it | APFS clone 3.65 s, no extra disk; plain copy 10.1 s |
   | Simulator, private set | create < 1 s; cold boot 48–57 s; install 9.0 s; launch 1.1 s; screenshot 0.9 s; shutdown 3.3 s; delete 0.2 s; 564 MB per booted device |
   | TinyApp `build-for-testing`, fresh DerivedData | 16.1 s; 16.0 s under Codex's sandbox; 16.6 s under Claude Code's |
   | The same through the This Mac provider (`tests/scenarios/host-apple-app.test.ts`) | build 14.9 s (under Codex's sandbox); its tests, macOS destination, 18.7 s; a private-set device: create 0.3 s, boot 44.5 s, install 68 s right after boot, launch 24 s, screenshot 2.9 s |

### 4. The harness's sandbox, not capcomd's

On This Mac capcomd never passes its VM bypass flags. Defaults, and how to change them:

- **Codex:** `codex exec --sandbox workspace-write` (VMs: `danger-full-access`). Its writable roots are the worktree and
  the temp dirs. Its network follows the user's `~/.codex/config.toml` (`sandbox_workspace_write.network_access`). A
  profile's `sandbox` or `CAPCOMD_CODEX_SANDBOX` changes it. `codex exec` never prompts (its approval policy is never),
  so it can't hang.
- **Claude Code:** `--permission-mode acceptEdits --permission-prompts none --settings '<json>'`, never
  `bypassPermissions`. The settings turn its sandbox on (`sandbox.enabled`, `autoAllowBashIfSandboxed`) and let the
  simulator's XPC services through (`sandbox.network.allowMachLookup`). The user's own settings apply under them.
  `--permission-prompts none` refuses a prompt nobody can answer; without it a prompt would wait on the runner's
  stream-json stdin. `CAPCOMD_HOST_CLAUDE_PERMISSION_MODE` and `CAPCOMD_HOST_CLAUDE_SETTINGS` (JSON, or `none`) change
  them.
- **Full access is the user's choice (the owner's decision, 2026-11-30: option 2, a setting; the default stays the
  agent's sandbox).** It runs the agent as the user with no sandbox: Codex `danger-full-access`, Claude Code
  `bypassPermissions`, as in a VM. Codex needs it to run simulator tests (§3). It is set in two places, with one stored
  value each:
  - per profile, the Team screen's **On This Mac** row: Default (the user's setting), Agent's sandbox, or Full
    access. It is the profile's own key, `hostSandbox` (`harness.hostSandbox` in a profile file; unset or `default` is
    Default). No VM ever reads it, so editing it never changes how the profile runs in a VM. The profile's `sandbox`
    keeps its meaning: Codex's mode in VMs, and on This Mac only an explicit `read-only` counts, narrowing the agent's
    sandbox. fx has no sandbox of its own and always runs with full access, so the row says it doesn't apply.
  - for everyone, **Settings › This Mac › Agent permissions on This Mac** (the place's `agentPermissions` setting;
    `sandboxes.host.agentPermissions` in the user config): Agent's sandbox (the default) or Full access.

  Resolution on This Mac, first that says: `CAPCOMD_CODEX_SANDBOX` (scripts, CI) → the profile's `hostSandbox` → the
  user's setting (`CAPCOMD_HOST_AGENT_PERMISSIONS`, else the user config) → the agent's sandbox (Codex
  `workspace-write`, or `read-only` when the profile's `sandbox` says so). VMs are unaffected: they read only
  `sandbox` (unset: `danger-full-access`), and Claude Code still runs `bypassPermissions` there.

  When a Codex profile would run in its own sandbox on an Apple project, `capcomd setup check` and `capcomd doctor` say
  so once, and name both places to change it. They never change it themselves.
- **Its HOME is the user's:** the CLI uses the user's own login (the Keychain, `~/.claude`, `~/.codex`) and settings.
  capcomd places no credential and installs nothing in HOME. A CLI missing from the user's PATH is a clear error. An
  API key from a profile with `auth: apikey` still reaches the agent's environment, as everywhere.
- **Its environment** is exactly what the runner gives it, over the user's `HOME`, `PATH`, `USER`, `SHELL`, `TMPDIR`
  and `LANG`: none of capcomd's own variables (the RPC key, the endpoint, the repository URL, a boxd key), and none of
  capcomd's git policy.

What the harness's sandbox covers, and what it doesn't:

| | Codex workspace-write | Claude Code sandbox (defaults above) |
|---|---|---|
| Writes outside the worktree and temp dirs | blocked | blocked (its own write rules) |
| Reads of `~/.ssh`, `~/.capcomd`, other repositories | allowed (it reads the whole disk) | allowed unless the user's `denyRead` says otherwise |
| Network | off unless the user's config allows it | through its proxy, the user's allowed domains |
| Launching apps (`open`, LaunchServices), `osascript` | blocked (no XPC) | blocked unless allowed |
| The simulator, Xcode's services | blocked (no XPC; see §3) | allowed (the mach lookups above) |
| Signalling the user's other processes | allowed (same user) | allowed (same user) |
| Commands the harness runs outside its sandbox (Claude Code's `excludedCommands`, `allowUnsandboxedCommands`; Codex's rules) | the user's choice | the user's choice |

This is weaker isolation than a VM, by design: the app and the CLI say so (§7).

### 5. The provider

- **A machine** is a ledger entry (`<CAPCOMD_HOME>/host/machines.json`: name, key, delete-after time, the folders it
  used) plus what runs for it. `exec` runs argv in a process group of its own and kills the group at the deadline.
- **Its folders:** agents' work in `<CAPCOMD_HOME>/host/work/<agent>` (the agent workdir on this place), RPC spools in
  `$TMPDIR/capcomd-rpc/<run>/<agent>` (as the host test fake), job machines in `<CAPCOMD_HOME>/host/jobs/<run>/<key>`,
  and verify's `checks-*` folders. The provider tracks the ones a machine touches.
- **The agent's checkout** is a worktree (§2) of the project's checkout the run was started in, when its origin is the
  run's repository. Otherwise it is a fresh clone, as is every reviewer's. The target comes in through capcomd's mirror
  (a bundle, as a fetch would set `origin/<target>`). The agent's commit leaves the same way (`pushFromSandbox`), and
  the checkout's remote-tracking ref follows the push, so the branch reads as pushed and goes with the worktree.
- **Verify** runs the checks in a fresh clone (the place counts as real: `realSandbox`), never in the worktree.
- **`destroy`** kills what the machine left running and removes its worktrees (their simulators too) and folders. macOS
  27 no longer shows other processes' environments (`ps -E`), so the processes are found two ways: the process groups
  of the pid files in its folders (the runner's `agent.pid` leads the agent's session), and every process of the user's
  whose working directory is inside them (`lsof -d cwd`). `sweep` destroys machines past their delete-after time (the
  daemon's 5-minute timer, as for Docker).
- **Descriptor:** `isolation: host`, `listed: true`, no snapshots, secrets, egress allowlist or shell; settings
  `idleLifetime` and `agentMemory`, info `agentSlots`, action `delete`. Logins and environments aren't listed for it:
  there are none of capcomd's to keep.

### 6. How many at once

This Mac counts agents by memory, as Docker does: the Mac's memory less 4 GB kept for the user, over 4 GB per agent.
An Xcode build (xcodebuild with its swift-frontend jobs, plus a booted simulator) takes 2–4 GB, besides the agent CLI's
0.3–0.6 GB. A 16 GB Mac runs 3 at once. The budget is the place's `agentMemory` setting (`CAPCOMD_HOST_AGENT_MEMORY_MB`).
The cap can be turned off: `CAPCOMD_HOST_AGENT_CAP=off`, or `sandboxes.host.agentCap: false`.

### 7. What the app and the CLI say

The place is "This Mac", with the caveat **"Runs on your Mac with your agent's own permissions and sandbox; no VM."**
(`HOST_CAVEAT`; `capcomd setup check` prints it). It is offered in the place lists because they come from the
descriptors (GET /v1/sandboxes, run options). The app needs no change to show it: it reads the descriptors, and its
mark `host` falls back to the local glyph until the app adds one. `capcomd setup check` on a This Mac project checks
macOS and that each agent CLI its profiles use is on the user's PATH.

## Consequences

- An agent on This Mac can read what the user can read and use the user's own logins. That is the owner's call:
  isolation is the harness's. Projects that need a boundary stay on Docker or boxd.
- Codex agents can build Apple apps but can't use the simulator inside workspace-write. That needs `danger-full-access`
  (a profile's choice) or Claude Code.
- `xcodebuild test` on a simulator needs a device in the user's default simulator set. The worktree names one and
  removes it, but it does show in Xcode's device list while it exists.
- Two agents placing different commits of the same context brain share `<work>/context` (a rare case; noted for
  later).

## Open for the owner

1. The worktree location `<CAPCOMD_HOME>/worktrees/<project>/<name>`; an agent's under its machine's work folder.
2. Port blocks of 10 from 41000.
3. Setup and teardown as one shell command each (`worktrees.setup`, `worktrees.teardown`), and `.worktreeinclude`.
4. Sweep rules: a week after the last change; a clean worktree goes, an unmerged branch stays, uncommitted work stays.
5. The memory cap's numbers (4 GB per agent, 4 GB kept), and whether the cap should exist at all on This Mac.
6. Claude Code's defaults on This Mac (acceptEdits, its sandbox on, the simulator's XPC services allowed).
