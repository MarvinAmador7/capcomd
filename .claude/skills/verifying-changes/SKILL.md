---
name: verifying-changes
description: How to verify a capcomd change before anyone says it is done, merges it or ships it: the verification ladder (unit, real daemon, the window under the e2e harness, a walkthrough of the real app, upgrade and first run, the release gates), the rules for what counts as evidence, how to brief and judge a verifying agent, and the recipes (a second daemon, a token, the app against it, screenshots in the right accent). Use when finishing or reviewing any change a user can see or feel (the desktop app, the composer, Settings, the CLI's output, daemon behavior), when writing the verification part of an agent's brief, before merging a PR whose report lists anything as unverified, and before cutting any release or beta.
---
# Verifying changes in capcomd

Green CI and a passing `swift test` mean the code agrees with itself. They do not mean a person can use the thing.
0.15.0-beta.1 shipped with CI, the live e2e and the stage check all green, and broke the basics within the owner's
first hour (an unexplained password prompt, a button ignoring the system accent, a picker overflowing its menu, a
send that hung). Nothing in the loop had used the real build the way a user does. This skill is the loop that does.

[AGENTS.md](../../../AGENTS.md) and [DEVELOPMENT.md](../../../DEVELOPMENT.md) (Testing) are the rules; the desktop
window is verified with the e2e harness ([e2e/README.md](../../../e2e/README.md)). If this skill disagrees with them,
they win, and fix this file in the same PR.

## The rules

1. **"Verified" means someone used it.** Evidence is a thing you ran or looked at on the real build (a command and its
   output, a screenshot with its path), never "the agent said so" or "CI is green". Say what you ran, what you saw,
   and what you did not run.
2. **An unverified item is not mergeable.** A report that lists anything as unverified (keyboard, VoiceOver, the
   accent, the real daemon, an upgrade) is not done: verify it, or the PR and, at a release, the changelog's Known
   issues name it as a risk the maintainer has read. Nobody merges around it silently.
3. **The author does not sign off their own change.** For anything a user sees, a second pass (another agent or the
   maintainer's own use) walks it. The author's report is input to that pass, not the pass.
4. **Test with the worst data, not the sample.** The longest list (six effort levels), the longest name, no network,
   an empty project, a project that is registered but not set up, two accents (blue and the owner's Graphite).
5. **A finding on the first-run path is a blocker,** even when it was "already like that". The first-run path is:
   launch, connect, set a project up, start a run, read the result.
6. **Don't verify on a busy Mac.** Check `uptime` first; a load average over about 10 makes timings meaningless and
   starves the daemon (a run start hit "The command deadline elapsed" at a load of ~190). One Swift build or test at
   a time on the maintainer's Mac while they are using it; pause the rest (`kill -STOP`, resume with `kill -CONT`)
   or use the Mac mini runner. `swift test --parallel` can spawn hundreds of processes.
7. **Never touch what is the maintainer's:** the daemon on :6420 (launchd `dev.capcomd.engine`), `~/.capcomd`, their
   Keychain, their installed app, their boxd account and keys, their screen. Use a second daemon and fakes below.

## The ladder: what each kind of change needs

| Change | Needs |
|---|---|
| Docs, design, site | Review; run what the page shows |
| Daemon / CLI behavior | L0 and L1 (and `test:scenarios` for `src/`) |
| Desktop app, anything visible | L0, L1, L2 (the e2e harness), L3 (walkthrough), and L4 if it touches launch, tokens, storage or updating |
| A release or beta | All of the above on the BUILT artifacts, plus L5 |

**L0 static and unit.** `bun run typecheck`, `bun run test:fast`, `bun run test:scenarios` (for `src/`), and `swift
build` + `swift test` in `apps/menubar/app`. CI runs these; run them once locally before saying done.

**L1 the app and the CLI against a REAL daemon, not the mock.** The mock (`apps/menubar/client/mock`) drifts: it
lacked six effort levels, and the client's OpenAPI copy was far behind the daemon. The mock is for fast UI states;
every route the change uses is also exercised against a real daemon (recipe below).

**L2 the window under the e2e harness** (a desktop change that adds or alters a feature; the loop, its rules and how to read a failure are in [verify-desktop](../verify-desktop/SKILL.md), the commands below are the summary): `bun run e2e:desktop up` once
(a second daemon, fixture projects and a persistent test copy of the app, a few seconds), then `bun run e2e:desktop run`
(the suite, under a minute) or `run @composer` / `run --changed` for the screens you touched (one file takes about 2 s),
`swap <executable>` to put a new build into the test copy without copying the app (under a second), `watch <test>` for the
edit-build-swap-rerun loop (one Swift build at a time, through a lock every agent shares), `shot <screen>` to look at a
screen (a screenshot and the accessibility tree), and `down` when you are done. It drives the BUILT app through the
accessibility tree with logical input, scoped to the test copy's window, against the throwaway daemon; it needs a build
WITH the `-capcomd.tokenPath` override (never a build that reads the Keychain). Add or extend a test for what you changed
(`e2e/README.md`, *Adding a test*): it asserts the desired behaviour, and a known bug is a `known-red` test, not a weaker
assertion. The summary is one line per test (green, known-red, RED, skipped): report it, with the failure screenshot paths.
It cannot see colours (the accent check needs `run --accent`, which brings the app to the front), timing or jank (say so when a
change is about performance; measure it with Instruments), or menu bar items. Never point
it at the maintainer's installed app.

**L3 walkthrough of the real app** (checklist below), on a build of the branch, against the second daemon. The e2e suite
is the first pass of it: every line it has a test for (connect, composer, place switch, setup card, model menu with its
effort levels, Settings pages, relaunch) is checked by `bun run e2e:desktop run`; the lines it skips or cannot see (the
accents, which need `run --accent` with the Mac's owner not typing; a real run start) are still walked by hand with
screenshots.

**L4 upgrade and first run.** Install the new build over the previous release (ad hoc builds are a new code identity
every time: that is what made macOS ask for the Keychain password twice), and once with an empty `CAPCOMD_HOME`.
Say what a user sees the first time, including every system dialog and why it appears.

**L5 release gates.** The live e2e (`scripts/mac-subagents-e2e.sh`), then the walkthrough again on the PUBLISHED
artifacts (npm package, binary, app zip) in a fresh `HOME`, then `capcomd --version` and the app's About.

## The walkthrough (L3): do all of it, with screenshots

Each line is something a user does in the first hour. Note pass / fail / not run, with the screenshot path.

1. Launch the app: any system dialog appears? Is the reason on screen before it appears?
2. Connection state: connected, and the wording when the daemon is down.
3. Add a project that is NOT set up: the setup card (Repository, Target branch, Changes land as, Agents), Set Up.
   Controls are system controls and follow the system accent (check blue and Graphite).
4. The composer: type a multi-line goal (Shift+Return and Option+Return add a line, Return sends), check the
   suggested goal branch reads as the topic, open the model menu with the longest effort list.
5. The place switch: Local and Cloud; the Local menu; an Apple project (badge, "This Mac"); Isolated with Docker
   stopped; Cloud with and without a key (the Connect boxd flow).
6. Start a run on Local and watch it: the start spinner says what it is doing, a slow start says so, an error says
   what failed (not "couldn't reach" for a timeout).
7. Message an agent; cancel a run.
8. Settings: every page opens, switches are system switches, the Runs page, Accounts.
9. Quit and relaunch: state comes back; no dialog.
10. Anything the change touches that is not on this list.

Drive the app with the e2e harness (`e2e/README.md`: `run`, `shot`, or `live` for interactive MCP) or the `cua-driver` skill, never by guessing coordinates on the
maintainer's screen: check the app is frontmost (`osascript -e 'tell application "System Events" to get name of first
process whose frontmost is true'`) before every click or key, and skip a step rather than click in another app.

## Recipes

**A second daemon from a checkout or a build, with its own state** (never :6420):

```sh
S=$TMPDIR/verify-$$ ; mkdir -p $S/home $S/data
export HOME=$S/home CAPCOMD_HOME=$S/data CAPCOMD_ENGINE_DATA=$S/data/engine \
       CAPCOMD_HARNESS_SOCKET=/tmp/capcomd-verify.sock CAPCOMD_ENDPOINT=http://127.0.0.1:28300
# CAPCOMD_DOCKER_BIN=/usr/bin/false makes Docker "not running" on purpose (Isolated's refusal path)
bun src/cli/index.ts serve --port 28300 &  echo $! > $S/pid     # kill THIS pid when done
```

- The **API is the unix socket** (`CAPCOMD_HARNESS_SOCKET`, keep the path under ~104 chars). `:28300` is the Rivet
  engine, `:28301` its peer, `:28310` metrics: none of them is the API. `GET /v1/health` needs no token.
- A token: `bun src/cli/index.ts clients add <name> --scopes read,steer,approve,configure` (JSON; the token is shown
  once), then `curl -s --unix-socket $CAPCOMD_HARNESS_SOCKET -H "Authorization: Bearer $T" http://localhost/v1/...`.
  Revoke it afterwards: `clients revoke <id>`.
- Projects the app lists come from the user config (`projects.list`, `projects.default`): write them with
  `writeConfig(userConfigPath(), …)` from `src/config/store`; an Apple project is a folder with a `Package.swift`
  (or `.xcodeproj`, etc.). A project that should be fully usable also has `.capcomd/config.json` with `CAPCOMD_REPO`
  (the run options route answers 422 "not a capcomd project" without it).
- `capcomd run new` only creates an empty run; it is NOT a run start. Start one with `capcomd run "<goal>" --detach`
  and cancel it right away, in a throwaway project. The daemon needs ~2 minutes to be ready after a (re)start.
- Stop it with the pid file (SIGINT), then check the port and socket are gone and `$S` is removed. Do not `pkill -f`.

**The app against it:** `swift build --product CapcomdApp` (about a minute), then launch with the same `CAPCOMD_*`
environment plus `CAPCOMD_TOKEN=<token>` (read before the Keychain, so no dialog). A bare debug executable has no
activation policy: make it `.regular` and frontmost, or its windows draw inactive (grey controls, no accent).

**Two accents:** launch once with `-AppleAccentColor 4 -AppleHighlightColor "0.698 0.843 1.000 Blue"` and once with
the Mac's own accent, and compare. A control that looks the same in both is not using the system accent.

**Fakes for money and accounts.** No real boxd accounts, keys, devices or installers in a test: use the fake boxd
binary (`tests/helpers/fake-boxd.ts`). A real boxd test is the live e2e and only the maintainer starts it
(temporary key: `boxd auth keys create <name> --expires-in-secs 10800 --json`, never printed, removed by name after).

## Briefing an agent that verifies (paste into the brief)

- Which levels apply (from the ladder) and which are explicitly out of scope, and why.
- The exact commands, the worst-case data to use, the two accents, the walkthrough lines that apply.
- "Do not run more than one Swift build or test at a time; check `uptime` first; kill only your own PIDs."
- The report format below, and: "anything you did not run is listed as NOT RUN with the reason; do not call the
  change done while a NOT RUN item is on the first-run path."

## Judging a verification report

Read it for what is missing, not for what passed. Ask: did it use the real daemon? the longest data? both accents?
did a person-like path run (keys, clicks), or only unit tests? are the screenshots there (open two of them)? is every
"unverified" item either resolved or named in the PR? Reject a report that only says "tests pass".

```
Verified (ran it): <what> — <command or step> — <evidence path>
Not run:           <what> — <why> — <risk if it is wrong>
Findings:          <what looked wrong> — <severity: blocks first run / annoying / cosmetic> — <screenshot>
```

## Things we have already been bitten by

- A mock-driven app check passed while the real flow failed: the unset-up project path hid the place switch.
- `capcomd run new` working says nothing about starting a run (a run start timed out on an overloaded machine).
- Every non-refusal error in the app's start path shows as "Couldn't reach capcomd", timeouts included.
- A signed-in boxd CLI makes `boxd auth --json` start a sign-in on its own: never poll it; read its credentials file.
- Real-account side effects from "just trying it" (a boxd device, a displaced launchd job): use fakes, or ask first.
- Reading a 400 MB log with `sed` over the whole file hangs the shell: `tail -n` first.
- Screenshots of an inactive window show grey accents; a passing screenshot of the wrong state is worse than none.
