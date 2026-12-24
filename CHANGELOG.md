# Changelog

All notable changes, newest first. Versions follow [Semantic Versioning](https://semver.org); while capcomd is 0.x,
minor versions may break things (marked **Breaking:**). Releases are built by CI from tags (DEVELOPMENT.md).

## Unreleased

## 0.16.0 (2026-12-23)

Stable release of 0.16.0-rc.2, with no code changes since that candidate.

### Coordinate work from the task board

- Use `capcomd task roster RUN --json` to see who is available and `task match` to compare required and preferred capabilities. Delegate with `spawn --key KEY --work '<task JSON>'` in the agent sandbox. A retry with the same key and work returns the original worker and task.
- Open the decision queue with `capcomd task work RUN --brief --next decision`. Transfer ownership with `task transfer`, trace evidence with `task recover` and ask for a specific repair without reopening unrelated approvals.
- Request a message when a merge needs attention with `merge --wake`. Use `job start --deadline 40m -- <cmd>` to receive the result and a reminder only if the job is still running. Codex reports when a wake cannot be armed. Check progress with `job output`.
- A resumed worker’s new commits require fresh verification. An earlier landing on the same branch no longer counts as proof for a new head.

### Mac app and installation

- Pick a GitHub folder for automatic setup or use **+ → Set Up with Options**. Refresh logins without losing your choices. Open the run checklist for tasks, dependencies, decisions and evidence. Find previous work in Run history.
- Strict npm installations now resolve the same oRPC package versions as the test suite.

### Upgrading from 0.12.2

- **Breaking:** The Mac app requires macOS 26 or later. On an older Mac keep your previous desktop app.
- **Breaking:** `run list`, `run inbox` and `run review` are commands. Use `capcomd run --literal-goal NAME` for those goal names. For list and inbox results follow `nextCursor` until it is null, even after an empty page.
- **Breaking:** On the host, `verify RUN --ref AGENT` and `run review RUN --vfy ID` exit 1 for stale or missing proof. Read the reported blockers, or pass `--inspect-only` to `run review` for the old diagnostic behavior.
- **Breaking:** Finished agents can receive messages again. Check the agent’s status explicitly if your client used a rejected message to detect completion.
- **Breaking:** Put required merge checks in `run.checks`. Personal Git hooks no longer run on capcomd’s merge commits and pushes.
- **Breaking:** Legacy host and memory caps no longer throttle ready agents or checks on This Mac or Docker. Set explicit child delegation limits in your profiles.

### Verification limits

- The Mac walkthrough used test accounts and a test driver that opens two menus with the Accessibility Show Menu action. It did not cover real sign-in, system permission prompts or starting a paid run from the app.
- A live run with Claude and FX passed on RC.2. A later restart test lost the FX login, and the test machine’s Codex login also needs renewal. Check saved Boxd logins with `capcomd auth status` before delegating.

## 0.16.0-rc.2 (2026-12-23)

<!-- kinds: orpc-strict-peer-install=fix -->

Release candidate: Install capcomd with strict npm peer checks and get the same oRPC versions used in the test suite.

- Fixed `ERESOLVE` on `npm install --strict-peer-deps capcomd@0.16.0-rc.2`. This also removes the peer warning on ordinary installs.
- The task board, planner wakeups, verification and Mac app are unchanged from 0.16.0-rc.1. See that entry below for the feature tour.

### Verification limits

- On macOS 26 the test driver needs the Accessibility Show Menu action for two buttons. The app itself is unchanged. Both accent checks passed on the Mac mini.
- The isolated desktop walkthrough used test accounts. Real account sign-in, system permission dialogs and starting a paid run from the app were not exercised. The Boxd Codex login on the test machine still needs renewal.

## 0.16.0-rc.1 (2026-12-23)

<!-- kinds: adaptive-delegation=feature board-decisions=feature bun-account-home=fix delegate-with-outcome=feature durable-responsibility=feature job-deadline-wake=feature mac-project-defaults=feature mac-run-board=feature merge-landing-identity=fix merge-wakes=feature private-host-checkouts=fix repair-handoff=feature responsive-planner=fix selective-repair=feature shared-decisions=feature verified-handbacks=feature -->

Release candidate: Delegate work from the task board, return to decisions as they arrive and follow each run in the Mac app.

### Task board and delegation

- In an agent sandbox, use `spawn --key KEY --work '<task JSON>'` (MCP `capcomd_spawn` with `key` and `work`) to create a child and its task together. You own the task, and the child can claim it immediately. A retry with the same key and work returns the same pair. Invalid work or a missing key stops the spawn.
- Find reviews, questions, offers and declines with `capcomd task work RUN --brief --next decision`. Use `task wait RUN --next decision` for the next arrival. Drivers can also read the board with `GET /v1/runs/{runId}/board` (`runs.board`).
- Use `task transfer` to move decisions to another agent without losing leases, submissions or evidence. The driver can recover a finished planner’s work. A replacement can finish a review without spawning another worker.
- For a lead’s handback, declare required child outputs and checks in `verify.handbacks`, submit the accepted revisions and submission IDs in `handbacks`, then run the integration check. Share a ruling across tasks with `publishTo`. A revision reopens only the work that depends on it.
- Trace a failed check with `task recover RUN TASK --vfy ID --json`. Ask for specific evidence with `evidenceRequest`. The next worker gets the previous revision and rejection reason in `task show` and `task take`. Submit `repairOf` and `evidenceRef` with a fresh check. Use `task options` to compare workers without changing assignments.

### Planner responsiveness

- `merge --wake` (MCP `capcomd_merge` with `wake: true`) sends a message on success, failure or an approval request. Registered Claude planners in orchestrate mode get this by default. Other registered planners in that mode get a key for checking progress. Use `--wait` for a synchronous call.
- Use `job start --deadline 40m -- <cmd>` or `wake --job ID --in 40m` to get one result and a reminder only if the job is still running at the deadline. Completion or cancellation retires the timer. Codex waits up to 90 seconds and reports `deadline: "not armed"`. Use `job output` to check later.
- In orchestrate mode, `await` and `wait-any` return `interrupted: "inbox"` when a message needs attention. Handle the decision, then check unfinished work again. The sandbox CLI and MCP inbox now page complete messages. Follow `after` when `more` is true.

### Mac app

- Open the checklist in a project or run for tasks, dependencies, decisions and verification evidence. Find past runs in Run history and refresh with ⌘R. Use the CLI or MCP to act on decisions. After sleep or an engine restart, the app shows recovery progress and refreshes open threads.
- Choose a GitHub checkout with a known default branch and signed-in agents for automatic setup. Choose **+ → Set Up with Options** to review the branch, agents and delivery method. Set the default API-key spend cap in **Settings → General → New projects**. Setup rechecks logins when you return from Terminal or click **Refresh logins**.

### Verification and checkout fixes

- A resumed worker’s new commits on a previously merged branch now require fresh verification. Capcomd checks the exact task and head, including whitespace changes. Retrying an already landed head remains safe after restart or branch deletion. Squash and merge commits now record `Capcomd-Head`.
- When a branch includes previously landed work, direct squash and rebase preserve later edits and reverts on the target. For merge commits and pull requests, rebase the resumed branch onto the target first when prompted. If a deleted branch’s landing cannot be proven, restore and verify the head as directed. Failed GitHub lookups are retryable.
- **On This Mac** isolates local hooks and branches from the merge repository. Project discovery under Bun now keeps user settings separate from project settings even when `HOME` changes or a config links to your account’s config.

### Known issues and verification limits

- On macOS 26.7.3 the accessibility test driver could not click two menu buttons. Automated coverage of those paths was limited on that Mac.
- Real account sign-in, starting a paid run from the app, system permission dialogs and accent changes were not verified in the release walkthrough. The live Boxd test uses Claude for all roles because the test machine’s Codex subscription could not refresh.

## 0.16.0-alpha.5 (2026-12-22)

<!-- kinds: match-preferences=feature -->

Alpha 5 lets planners rank qualified workers by optional skills. Existing matches keep their order unless you specify preferences.

- Use `task match` with `{"capabilities":["duckdb"],"preferred":["job-health"]}` to favor workers with relevant experience while keeping qualified alternatives in the shortlist. The optional `preferred` field in each result lists the preferences the worker reported.

## 0.16.0-alpha.4 (2026-12-21)

<!-- kinds: capability-match=feature -->

Alpha 4 lets planners shortlist available workers by the capabilities they report before delegating a task.

- Use `capcomd task match <runId> --data '{"capabilities":["browser"]}' --json` to shortlist workers and see which capabilities each reports and which are unknown. Add a task ID after the run ID to search its assigned workers. Matching leaves assignments, claims and verification unchanged.

## 0.16.0-alpha.3 (2026-12-19)

<!-- kinds: capability-discovery=feature -->

Alpha 3 lets planners see which workers are available and what they need before assigning work.

- Use `capcomd task roster <runId> --json` to see workers, profile skills and current availability. Workers can share capabilities, capacity, preferences and needs with `capcomd task advertise --data '{"report":{"capabilities":["browser"],"capacity":1}}' --key ready-1`. Reports expire after five minutes by default and leave assignment and verification with the planner.

## 0.16.0-alpha.2 (2026-12-18)

<!-- kinds: incremental-board-dependencies=fix task-efficiency=feature -->

Alpha 2 measures the work behind each accepted outcome and limits dependency checks to related tasks.

- Use `capcomd task stats <runId> --json` to see board calls, response bytes, wait times and outcomes. Drivers can add `--data '{"scope":"run"}'` to compare team effort per accepted outcome and spot repeated verification of the same code.
- On large task boards, adding a `task need` with a source or correcting an outcome with `task revise` no longer reads every assignment owned by the planner. Revisions still reopen every affected outcome, including those beyond the 100 shown by `task recover`.
- A worker who proposes a circular input gets a request to consult the owner when the path crosses a private task. The diagnostic keeps the private task and outcome names hidden.

## 0.16.0-alpha.1 (2026-12-18)

<!-- kinds: accounts-one-row-per-provider=feature board-action-fields=feature board-discovery=feature board-index=feature board-workforce=feature collaboration-board=feature continued-agent-wake=fix evidence-commands=feature evidence-store=feature evidence-test-timeouts=feature evidence-through-daemon=feature fix-ask-no-silent-truncation=fix fix-ask-not-failed=fix fix-branches-never-spin=fix fix-consolidator-ignored-memory=fix fix-daemon-survives-sleep=fix fix-engine-restarting-message=fix fix-goal-nothing-landed-and-open-question=fix fix-hide-empty-thinking=fix fix-no-live-branch-name=fix fix-place-badge-padding=fix fix-planner-end-with-live-work=fix fix-question-card-readable=fix fix-resuming-after-sleep-reporting=fix fix-settings-back-button=fix fix-setup-card-fx=fix fix-sleep-budgets=fix fix-sleep-launchd-envoy=fix fix-sleep-liveness=fix fix-sleep-machines-jobs=fix fix-sse-heartbeat-leak=fix fix-start-feedback=fix fix-stopped-fetch-no-stale-lock=fix fix-waiting-row-no-explainer=fix host-checks-real-checkout=fix host-recovery=fix managed-bun-cases=feature open-questions-in-status-and-answer=feature owned-checks=fix project-identity=fix read-runs=breaking remove-machine-admission=breaking restore-launch-agent=fix resume-abandoned-ops=fix retain-counterexamples=fix trace-spans-and-notional-cost=fix tui-live-view-long-goal=fix verification-connection=fix verification-contract=feature verification-directed-recovery=feature verification-github-paths=fix verified-handoffs=breaking verifier-interface=feature verify-environment-and-reviewer-after-checks=feature verify-evidence=feature verify-failure-facts=feature verify-policy=feature verify-red=feature watchdog-edits=fix -->

Alpha: Agents can take ready work, wait for an outcome, and recover an interrupted review using evidence tied to the exact code they tested.

This alpha includes the changes since 0.15.0-beta.2. Read the [agent workflow](docs/event-driven-workforce.md) and [task contracts](docs/task-contracts.md) for a complete example.

### Before upgrading

- **Breaking:** `capcomd run list`, `run inbox` and `run review` are commands. For a goal named `list`, `inbox` or `review`, use `capcomd run --literal-goal NAME`. The list and inbox scan 20 runs per page. Pass `nextCursor` to `--cursor` until it is null, even after an empty inbox page.
- **Breaking:** On the host, `capcomd verify RUN --ref AGENT` and `capcomd run review RUN --vfy ID` exit 1 when proof is missing or stale, even if the operation passed. Read `verification.blockers` or `review.verification.blockers`. For the previous diagnostic exit behavior, use `run review RUN --vfy ID --inspect-only`.
- **Breaking:** Ready agents and checks start without waiting for a memory slot on This Mac or Docker. Legacy agent memory and host caps no longer limit concurrency. Set explicit profile limits on child delegation. Desktop tests also skip the machine load check.

### Coordinate shared work

- Start with `capcomd task work RUN --json` to resume an assignment. Use `task plan RUN --data JSON` for new shared work. Each outcome can be reviewed independently and can require a fresh named check before dependents start. Workers can ask for help, offer alternatives and hand a checkpoint to a successor. Existing `task add` queues keep their completion rules.
- Use `task take RUN --key K --json` to claim ready work and get its lease, inputs, checkpoint and requirements in one call. Reuse the key for retries and choose a fresh one for each new attempt.
- Wait for available work with `task wait RUN --next claim`, `--next respond` or `--next accept`. In a message-capable sandbox, add `--wake` and end the turn. Take the assignment after waking to secure its lease. Use `task stats RUN --json` to inspect acquisitions, retries and wakes.
- To browse first, use `task work RUN --brief --next claim --json` and `task show RUN ID`. Filtered reads build an index automatically. Follow the cursor while `more` is true, including on empty pages. MCP takes `brief` and `next` in `data`.
- Fill in the missing fields listed by `submit.required` or `accept.required` using the corresponding `data` draft. `task schema VERB` separates payload fields from routing and lease fields. `task history` shows prior decisions.
- Owners can resume a pending review with `capcomd task recover RUN wrk-ID --data '{"outcome":"ID"}' --json`. It shows the inputs, recent activity, affected dependents and the next action. Add `--vfy ID` to inspect a specific attempt. Recovery leaves the decision with the owner.

### Verify a handoff

- Use `capcomd run review RUN --brief --json` to inspect progress, then select a receipt with `--vfy ID`. Pin the expected worker and target with `--ref AGENT --target BRANCH`. For branch verification, use `verify RUN --ref BRANCH --require-verified`. Wait for changes with `--since-seq N --timeout-ms 30000` on review.
- In `verify --json`, read `result.outcome`, `claims`, `decision` and `evidence` alongside the existing state. Verification records the tested commits and trees in `result.subject` even on failure. Read `result.checks.failures` for failing tests and `verification.recovery` for the next step. Timeout-only failures are inconclusive. An assertion failure still counts, even if other tests time out. Rerunning a failed claim on the same subject preserves conflicting evidence.
- With a base-branch `bunCases` manifest, direct host verification records outcomes in `cases.json` and can resume at the next independent file after a restart. Add `--require-cases` to require complete case evidence.
- GitHub Actions log grouping no longer becomes part of paths reported for failed tests and timeout retries.
- Use `verify RUN --ref REF --red 'COMMAND'` to check that a regression test passes with the fix and fails on the base with the new tests. The command must fit the run's allowed checks.
- Reviewers start after checks pass. Set `CAPCOMD_REVIEW_PARALLEL=1` for parallel review. If checks cannot start, look for `result.checks.kind` set to `environment` and a suggested `fix`.
- On This Mac, checks run in isolated Git checkouts with your HOME and PATH. Run startup checks for missing programs. Direct verification stays connected through long checks. Sandbox checks have no implicit 20-minute cutoff. Set `CAPCOMD_CHECKS_TIMEOUT_MS` for an explicit limit.

### Inspect evidence and extend verification

- Use `capcomd evidence list RUN --failed`, then `evidence show ID --run-id RUN` or `evidence cat ID --run-id RUN --tail 60`. Attach files with `evidence add FILE --run-id RUN --summary TEXT`. The daemon names its store on stderr. Use `--local` for direct disk access. Search with `--grep` for case-insensitive text on the daemon or a regular expression locally. `capcomd doctor` reports evidence storage.
- Runs snapshot `.capcomd/verify.json` from the remote base at startup. Invalid policies block startup. An unreadable remote falls back to defaults and records a note in `_policy`. Later edits cannot change the policy for that run. Inspect it with `capcomd kv get RUN _policy`.
- The harness and plugin API describe claims, subjects, recipes, artifacts, evidence and decisions. Plugins can declare `contributes.verifiers` and call `ctx.verifiers.register(impl)`. Registration alone does not run a verifier. The built-in `evidence` command reserves that name. Listeners to `verify.changed` should handle or ignore the new `evidence` and `decided` kinds.

### Resume interrupted work

- Inspect unanswered questions in `capcomd status RUN`, the MCP run list or the tree. Use `capcomd answer RUN QUESTION --recommended` or supply your own answer and optional `--note`. Oversized questions are rejected before delivery. An open question keeps the run active.
- Pass `--goal-file PATH` to `capcomd run` to read a goal from disk. Add `--profile NAME --report` for a report without a goal branch. A blocked handoff retains its reason. An empty goal branch or unfinished handoff no longer reads as ready.
- Planners wait for live children and pending verification or merge operations. An unread message can continue an agent as its turn ends. `await --wake` stays armed across that transition.
- The daemon resumes interrupted checks, verifications and merges even after the caller exits. Running verifications and merges expose durable operation IDs. Protected merges still wait for approval.
- Laptop sleep no longer consumes agent time budgets or makes active jobs look abandoned. The daemon reports sleep, wake and engine recovery events, restarts across short wakes and identifies the restart in status output. During a restart, check `retryable` and `error.recovery` in JSON responses. Disconnected event streams release their heartbeat timers.
- On This Mac, startup repairs missing helper commands and cleanup preserves uncommitted worktrees. A failed service replacement restores the previous definition and attempts a restart. Active edits remain visible between slow Git scans. Interrupted fetches no longer leave stale locks. If Git ignores the context folder, the consolidator explains why it made no commit.
- Worker commits, checkpoints and squash commits use the matching checkout's Git identity. Set both `CAPCOMD_COMMIT_NAME` and `CAPCOMD_COMMIT_EMAIL` to override it.

### Desktop, terminal and traces

- Settings groups accounts by provider and directs login to the first place that needs it. Project setup offers fx alongside Claude Code and Codex. The composer gives feedback during startup, recovers the base-branch picker and waits to name the goal branch.
- Question cards are easier to read, empty thinking rows are hidden, and waiting cards are shorter. Settings navigation and the Local badge have more room.
- In `capcomd tui`, press `g` to expand a long goal. Live view gives more space to agent activity. Rollups distinguish plan usage from billed cost and avoid counting overlapping time twice.
- `capcomd trace` groups continued turns without duplicate rows. The worker span is now `actor.worker.runAgent`. Sandbox and Git spans include a short command preview. Keep secrets out of command arguments because redaction covers only recognized patterns.

## 0.15.0-beta.2 (2026-12-02)

<!-- kinds: app-token-file=fix desktop-system-accent=fix effort-picker-fits-menu=fix goal-branch-topic-name=fix shift-return-line-break=fix site-desktop-workspace=feature -->

Beta: fixes for what the first 0.15 beta showed in its first hour of real use. The app no longer asks for your Mac password to open, the setup card and the accents follow your Mac's accent colour, the Effort choice fits its menu, Shift+Return adds a line break, and the suggested goal branch is named for the topic. 0.15.0-beta.1 is the first beta of this version: read its section too. Features are frozen: only fixes until 0.15.0-rc.1.

### Behavior to watch for

- **The first launch after updating pairs the app with capcomd again.** The app's token moved from the Keychain to a private file (`~/.capcomd/app-token`). It doesn't read the old Keychain item, so it finds no file and, when the `capcomd` command is installed, pairs by itself, which also revokes the previous app token. Without the command it shows the install and paste screen. The old "capcomd" Keychain item stays; remove it in Keychain Access if you like.
- The token in that file is readable by any process running as you, like the other files in `~/.capcomd`. It only works against your local capcomd.

### Known issues

- The accent colour: the Follow button follows it in a frontmost window (checked under Blue and Red), and the setup card's buttons and pop-ups are system controls (checked in a background window, where they are no longer a fixed blue). The Set Up button's colour in a frontmost window, and the Graphite accent itself, haven't been looked at yet. The menu bar popover may show grey where the accent should be while the app isn't the active app.
- The Effort pop-up in the agent pane's narrower menu, with fx's eight levels, and in the Team pane hasn't been exercised.
- Connect boxd has not been run end to end through the app with a fresh boxd account.
- Settings › Accounts still calls the Docker place "Local · Docker" in one list; Runs and the composer say Isolated.
- A project that is registered but not set up shows a plainer composer (no driver chip, no Apple badge) until it is set up.
- When the app has to pair, the `capcomd` command it runs can still read the boxd key from the Keychain, which can raise a macOS prompt.
- Only macOS 27 has been run on; macOS 26 should look the same but hasn't been checked.

### Fixes

- Desktop app: the app keeps its access token in a private file in capcomd's home (`~/.capcomd/app-token`, or `$CAPCOMD_HOME/app-token`; readable only by you) instead of the Keychain, so macOS no longer asks for your Mac password to open the app, including after an update. The token in an older version's Keychain item isn't read: the first launch finds no file and pairs with capcomd by itself (the app needs the `capcomd` command line tool for that, as before; without it, the window says how to install it or to paste a token from `capcomd clients pair --app mac-app`). Pairing again replaces the old app token. The old Keychain item named "capcomd" may remain; remove it in Keychain Access if you like. The app asks the `capcomd` command line tool for its version without loading the tool's saved settings, so that check can no longer trigger a Keychain prompt for the boxd key.
- Desktop app: the project setup card (Set Up, Cancel, the branch and "Changes land as" pop-ups, the agent buttons) now uses the system's own buttons, pop-up menus and text fields, and takes your Mac's accent colour instead of a fixed blue.
- Desktop app: the app's other blue accents (the Follow button, the Default badge in Settings, links, selected rows and focus rings) follow your Mac's accent colour too. Status colours such as "running" stay blue.
- Desktop app: the Effort choice in the model menu fits inside the menu for every agent. It no longer runs past the menu's edge when an agent has many levels (Claude Code's six, fx's eight): long names are shortened ("Extra high" is "X-High") before the control gets smaller, and a pop-up replaces the segments when they still wouldn't fit. VoiceOver and the tooltips still say the full name.
- The suggested goal branch is named for the topic: `feat/telemetry-arch`, not `feat/want-work-telemetry-arch`, for "I want to work on a telemetry arch for beluna, we need to be able to see what users do". Conversational openers ("I want to", "we need to", "work on", "I'd like to") and everything after the first comma, semicolon, colon, dash or "because"/"but"/"so" are left out, and so is the project's own name when other words remain. The branch a run really gets is the same name the composer shows.
- Desktop app: Shift+Return (or Option+Return) adds a line break in the goal and message inputs; Return still sends.

### Website

- Explore capcomd Desktop on the website. Switch between real workspace views, try an example run, and find the Mac app installation steps.

## 0.15.0-beta.1 (2026-12-01)

<!-- kinds: connect-boxd-app=feature connect-boxd-daemon=feature docker-place-label=fix local-is-the-default-place=feature macos-26-or-later=breaking native-controls-home-team=fix place-switch-local-cloud=feature settings-flat-titlebar=fix settings-native-switch=fix setup-machine-phase=fix site-keycap-hero=feature transfer-bundle-cleanup=fix env-build-package-cache-scrub=fix -->

Beta: the composer's place picker is now just **Local** and **Cloud**, Local is where agents run by default
(this Mac, in a git worktree), and boxd connects from the app with one button. The desktop app now needs macOS 26 or
later and uses the system's own controls. 0.14.0 never shipped as stable, so everything in 0.14.0-beta.1, beta.2 and
0.13.0-rc.1 to rc.4 ships here: read those sections too. Features are frozen from here: only fixes until 0.15.0-rc.1.

### Behavior to watch for

- **Breaking:** the desktop app needs macOS 26 or later (details below). On older macOS stay on the previous app.
- A run that names no place now starts on **Local**, this Mac, where it used to need a place chosen first. This Mac is no
  longer opt-in: agents there still run as you, inside their own CLI's sandbox, which is weaker isolation than a VM.
  Choose **Isolated** (a Docker container for now; Moonpool later) for stronger isolation. Apple projects always run on
  This Mac, because a Linux container can't run Xcode or the Simulator.
- The places were renamed: **Local** is This Mac (`host`), **Isolated** is Docker (`docker`), **Cloud** is boxd. "Local"
  used to mean Docker.
- Connecting boxd from the app never changes your default place.

### Known issues

- Connect boxd has been tested against a scripted boxd and the real installer, but not yet end to end through the app
  with a fresh boxd account. If the browser sign-in doesn't open, **Open again** opens the sign-in page.
- Settings › Accounts still calls the Docker place "Local · Docker" in one list; Runs and the composer say Isolated.
- A project that is registered but not set up shows a plainer composer (no driver chip, no Apple badge) until it is set
  up.
- Only macOS 27 has been run on; macOS 26 should look the same but hasn't been checked.

### Local and Cloud: a simpler place picker

- Desktop app: the composer's place switch always shows two places, Local and Cloud, in the menu bar panel and on Home.
  Local runs agents on this Mac, in a worktree of the project by default. Click the picked Local to choose how it
  runs: Worktree (Default) or Isolated (Docker for now). Isolated shows a shield on the switch.
- Desktop app: on an Apple project (an Xcode project, workspace or Swift package) Local reads "This Mac" with an Apple
  badge, is picked by default, and Isolated is dimmed ("Linux only: no Xcode or simulator"). Cloud stays pickable.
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
  (Docker was briefly called Local in the app; it is Isolated everywhere now.)
- `GET /v1/projects/known` tells whether each project is an Apple project (`apple`): an .xcodeproj or .xcworkspace, a
  Package.swift, a Tuist Project.swift, an XcodeGen project.yml or a Podfile at the project's root or in its `ios/` or
  `macos/` folder. A Linux container can't run Xcode or the Simulator, so an app puts these on Local. `capcomd setup`'s
  Simulator hint and a worktree's Apple setup use the same check, which now sees projects that keep the native project
  in `ios/` or `macos/` (React Native, Expo, Flutter, Capacitor).
- `capcomd setup --check` reports Local as the project's place when nothing names one.
- Desktop app: Settings › Runs has a "Local runs use" row (Worktree or Isolated; capcomd's `localMode` setting, also changed from the Local menu), and Runs on is Local or
  Cloud. Needs a capcomd that lists the This Mac place; older ones keep the list of places.
- Desktop app: with Isolated picked and Docker stopped, a run is refused with Docker's reason; it is never started on
  another place. The Local menu still opens so you can go back to Worktree.

### Connect boxd, no Terminal

- Desktop app: Settings › Accounts › Cloud has a **Connect boxd** button in place of "Set Up…" in Terminal. It signs
  you in through the browser, makes a key just for capcomd (named for this Mac, limited to one org) and keeps it in the
  Keychain. If the boxd tool is missing it asks before installing it; with several orgs it asks which one to use. Nothing
  to copy or paste. Needs a capcomd that can connect boxd; with an older one the card keeps its key row.
- Desktop app: clicking Cloud before boxd is connected now lands on that card with Connect boxd focused. When boxd
  connects, Cloud is picked and you are back in the composer. Closing Settings first changes nothing.
- Desktop app: **I have a key** is the fallback (headless Macs, CI, a shared org key): paste a key that starts with
  `bxd_`; capcomd checks it with boxd before keeping it. Once connected the card says who, which org and where the key
  is kept, with **Disconnect** and **Revoke the key in boxd**. A key that comes from capcomd's environment or from a
  boxd machine's own credentials is shown as such and can't be disconnected here.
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

### The app on macOS 26 and later

- **Breaking:** the capcomd app (the window and the menu bar item, and the Homebrew cask) now needs macOS 26 or later. It is built against the macOS 27 SDK, so every control (switches, buttons, menus, fields) draws in the current system look on macOS 26 and 27, and the look and fallbacks for older macOS are gone. On macOS 15 or older, stay on the previous release of the app (`brew install --cask capcomd-app` refuses to install there). The capcomd command line tool and the daemon are unchanged and keep running wherever they did.
- Desktop app: the Effort choice in Home's model menu is the macOS segmented control, and the profile settings on the
  Team screen use macOS controls (the stepper for numbers, a rounded text field, the pop-up button for choices, bordered
  Add, Check for updates and Show in Finder buttons) instead of hand-drawn copies. They take your accent colour and the
  system's focus rings and keyboard behaviour.
- Settings no longer draws a lighter system title bar band across the top of the window on macOS 26 and later: the window is one flat dark surface, with the traffic lights on the sidebar's header and the page in its inset panel, as in the design.
- Settings opens with Search unfocused, so there is no blue focus ring until you click it or press ⌘F.
- Desktop app: the on/off switches in Settings are the macOS switch now, the one System Settings uses, instead of a
  hand-drawn blue one. They follow your system accent colour and dim with the window when it isn't the active one.
  The same goes for the accent-coloured controls in Settings (the main buttons, the search field's focus ring and the
  ring around the chosen App Icon or layout): they take your accent colour rather than a fixed blue.

### Fixes

- An agent's activity now reads "Starting the machine" while its machine is actually being made or woken. Before, that
  phase was reported only once the machine was already up, so it flashed by and the agent showed no activity at all
  while its machine started.
- A repository copy into a sandbox that broke after its upload (a timeout, a lost connection, a checkout removed
  mid-copy) no longer leaves its `capcomd-in-*.bundle` file behind in the sandbox's `/tmp`. On This Mac
  (`--sandbox host`) that was your Mac's own `/tmp`.
- `capcomd env build` no longer refuses to snapshot a project whose dependencies include `bun-types`: the package manager caches (`~/.bun/install/cache`, pnpm, yarn) hold public packages' docs with placeholder tokens that tripped the credential check, so they are now removed before it runs, as warm templates already did. Credential-shaped data anywhere else is still refused.

### Website

- The homepage shows an illustrated crew of connected keycaps. Use the Claude Code, Codex, and Hermes buttons beneath the headline to get each harness’s setup command.
- “What breaks at scale” shows Nugget, Tinker, and Mica alongside keycaps to illustrate delegation, independent review, and crash recovery. Expand the section to read six more examples.
- “Follow a run” lets you edit an example goal and follow it through five illustrated stages, each with a terminal transcript.
- The walkthrough now leads directly to “Every agent gets its own computer.” Compare cloud VMs and local containers, or expand the section for credentials and recovery details. The “Pull the plug” demo has been removed.
- “Meet the profiles” shows how a bot’s persona, skills, memory, and permissions work together. Expand Mica’s example to see her profile configuration.
- Switch between Messages and Shared board in “How they talk” to see how two agents discuss a parser bug and claim the work.
- Browse seven illustrated orchestration patterns by the work you need to do. Open a recipe for the capcomd calls behind each pattern. Selecting an illustration or expanding a recipe now has a brief transition that follows your reduced-motion setting.
- “Start in three steps” pairs Nib’s Return key with copyable setup commands. Use the Claude Code, Codex, or Hermes icon and name to choose your instructions.

## 0.14.0-beta.2 (2026-11-30)

<!-- kinds: beta1-unpublished=fix -->

Beta: capcomd can now build Apple apps. **This Mac** runs agents on your Mac itself, each in its own git worktree,
with Xcode and the iOS Simulator. Agents can also propose new profiles for you to create, and fx agents default to
DeepSeek V4.1 Flash. This is the first published 0.14.0 beta: 0.14.0-beta.1 was tagged but never published. 0.13.0
never shipped as stable either, so everything in 0.13.0-rc.1 to rc.4 ships in 0.14.0: read those sections too.
Features are frozen from here: only fixes until 0.14.0-rc.1.

### Behavior to watch for

- This Mac is opt-in and never the default. Agents there run as you, inside their own CLI's sandbox (or with full
  access if you choose it), which is weaker isolation than a VM. Agents in VMs and containers run exactly as before.
- fx agents with no model set now run DeepSeek V4.1 Flash on the Vercel AI Gateway instead of fx's own pick, which
  changes what an fx run costs. Set a profile's `model` to keep another.

### This Mac: agents on your Mac, for Apple apps

- New place: **This Mac** (`--sandbox host`). Agents run on your Mac itself, with no VM, so they can build and test
  Apple apps with Xcode and the iOS Simulator. It's opt-in per project (`capcomd setup project --sandbox host`), macOS
  only, and never the default. It runs on your Mac with your agent's own permissions and sandbox, which is weaker
  isolation than a VM. See docs/providers.md → This Mac.
- On This Mac each agent works in its own `git worktree` of your checkout (see `capcomd worktree`), with its own ports
  and, for Apple projects, its own DerivedData and simulator set. Its work still lands only through verify (checks in
  a fresh clone) and merge.
- Agents on This Mac use your own Claude Code and Codex logins and settings, and run in the CLI's own sandbox: Codex
  `--sandbox workspace-write`, Claude Code `--permission-mode acceptEdits` with its sandbox on. capcomd never passes a
  bypass flag there. Change the defaults with a profile's `sandbox`, `CAPCOMD_CODEX_SANDBOX`,
  `CAPCOMD_HOST_CLAUDE_PERMISSION_MODE` or `CAPCOMD_HOST_CLAUDE_SETTINGS`.
- You choose how agents run on This Mac. The default is the agent's own sandbox. **Full access** runs an agent as you
  with no sandbox (Codex `danger-full-access`, Claude Code `bypassPermissions`). Codex needs it to run iOS Simulator
  tests, because Codex's sandbox can't use the simulator. Set it:
  - for everyone, in Settings › This Mac › Agent permissions on This Mac (or `sandboxes.host.agentPermissions` in
    `~/.capcomd/config.json`);
  - per profile, with its "On This Mac" setting in the Team screen: Default, Agent's sandbox, or Full access. It is
    the profile's own `hostSandbox` (`harness.hostSandbox`), which only This Mac reads.

  The order: `CAPCOMD_CODEX_SANDBOX`, then the profile's `hostSandbox`, then your default
  (`CAPCOMD_HOST_AGENT_PERMISSIONS`, then the config), then the agent's sandbox. A profile's `sandbox: read-only` still
  narrows Codex's own sandbox on This Mac. Agents in VMs run exactly as before, whatever these say.
- `capcomd setup check` and `capcomd doctor` say once when a Codex profile would run in its own sandbox on an Apple
  project, and where to change it.
- How many agents run at once on This Mac follows your Mac's memory (4 GB per agent by default, 4 GB kept for you). Set
  it with Memory per agent or `CAPCOMD_HOST_AGENT_MEMORY_MB`, or turn the cap off with `CAPCOMD_HOST_AGENT_CAP=off`.
- `capcomd setup check` on a This Mac project checks macOS and that each agent CLI you use is on your PATH.

### Worktrees for agents

- `capcomd worktree` gives each agent on your machine its own `git worktree` of a project, outside your checkout:
  `create`, `list`, `show`, `current`, `env`, `set`, `note`, `rm` and `sweep`, with `--json` and selectors (`id:`,
  `name:`, `branch:`, `path:`, `current`). Each worktree has a branch named from your repository's conventions, its
  base, links to a run, agent, goal and pull request, a status, notes kept as checkpoints, a parent, its own block of
  ports (`PORT`) and an env file to source. Apple projects also get their own DerivedData and simulator set.
  Dependencies (`node_modules` by default) are APFS clones of your checkout's, env files are copied, and a project
  setup and teardown command can run. See docs/worktrees.md.
- `capcomd worktree verify` pushes a worktree's committed branch through capcomd's host checks and verifies it with the
  run's checks and reviewer. `capcomd worktree merge` lands exactly the commit that passed.
- `rm` and the sweep (a week after a worktree's last change, `ttlHours` to change it) never delete a branch with
  unmerged commits or a worktree with uncommitted changes.
- MCP: `capcomd_worktree` (`action: create|list|show|set|note|rm|sweep|verify|merge`). Clients that ask before
  destructive tools (Hermes) ask before it.

### Agents propose profiles

- Agents can propose a profile when none they may spawn fits the work: `capcomd profile propose <name> --extends <profile>
  --set <field>=<value>… --persona-file SOUL.md --why "…" --holds "…"` in the agent's machine (VMs and This Mac), or the
  `capcomd_profile_propose` MCP tool. Agents still can't write profiles: a proposal stops the agent until you decide,
  and only you decide it, never its planner or lead.
- In the app, the proposal shows as a card in the planner's thread and as one line with Review in Needs you, the menu bar
  and the proposing agent's thread. **Create** writes the profile to the run's project (`.capcomd/profiles/<name>/` in
  your checkout, not committed) or to All projects (`~/.capcomd/profiles/`), trusts its persona and skills, and the agent
  can spawn it right away. **Edit in Team** opens it as a draft profile page to change before you create it.
  **Decline** sends your note back to the agent.
- Anything the proposed profile could do that its proposer can't (reach more hosts, use an API key or MCP server, run on
  This Mac or with full access, spend more, spawn agents) is named in amber on the card, and Create isn't the default
  button then.
- A run can make at most 3 proposals. Set `CAPCOMD_PROFILE_PROPOSALS_MAX` (also in a project's `.capcomd/config.json`
  `env`) to change it.
- API: capability `profiles.propose`: approvals of kind `profile` (`subject.proposal`: the proposed profile, its rows and
  `powers`), decided with `POST /v1/approvals/{id}/decision` (`approve` with `place` and the optional `profile` changes,
  or `deny` with `reason`); `Agent.asked.kind`, thread `question` items with `kind: "profile"`; `profile.changed` with
  `previousVersion: 0` and `proposal` for a created profile.

### fx

- fx agents now run DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash`) by default on the Vercel AI Gateway (an
  `AI_GATEWAY_API_KEY`, or `capcomd auth login fx`), instead of whatever fx picked. To run another model, set the
  profile's `model` to any AI Gateway id (`capcomd profiles set <name> --model anthropic/claude-sonnet-5`) or set
  `CAPCOMD_AGENT_MODEL`. A Grok plan login (`capcomd auth login fx grok`) still runs fx's own default.
- `capcomd auth login fx` and `capcomd auth status` check the login against that same default model, so a passing check
  means the model your fx agents run actually answers.
- An fx profile with no model now says what it runs: `fit` (capcomd_profiles, `capcomd profiles`), the profile's Model
  row and the Team screen's model chip show DeepSeek V4.1 Flash, and the chip's menu offers it. `GET /v1/profiles` rows
  carry it as `defaultModel`.

### Fixes

- An agent cancelled while it is still setting up (its machine destroyed during the clone or its CLI's install) now
  ends as cancelled, with a cancel in its trace, instead of failing with a git or install error.
- An agent that asked a question is no longer cancelled when its parent passes the question up to you and ends before
  the asker's own turn has finished ending: the question stays open for you to answer, and your answer continues it.

### Known issues

- Not yet run against real logins: a live end-to-end run (waived for this beta), a real This Mac run on an iOS
  project, and a real fx turn on `deepseek/deepseek-v4.1-flash`. All three are owed before rc.1.
- Codex's own sandbox can't use the iOS Simulator; give Codex profiles Full access on This Mac to run simulator tests.
- In the desktop app, the Docker place is still called "This Mac" in a couple of places, which clashes with the new
  This Mac place.

### Since 0.14.0-beta.1

- 0.14.0-beta.1 was tagged but never published: the release's macOS tests failed because the Apple app test (This Mac,
  Xcode and the iOS Simulator) ran beside the other tests and starved them. It now runs on its own runner. This beta
  ships everything listed under 0.14.0-beta.1.

## 0.14.0-beta.1 (2026-11-30)

<!-- kinds: cancel-and-ask-races=fix fx-default-model=feature host-mode=feature profile-proposals=feature worktrees=feature -->

Tagged but never published: its release tests failed (0.14.0-beta.2, above). Everything in it ships in
0.14.0-beta.2.

## 0.13.0-rc.4 (2026-11-27)

Release candidate: the desktop app gets four window layouts and a redesigned Settings, Team's send button works for
every profile, fx is a harness of its own in the app, and capcomd now treats git work from an agent's machine as
untrusted. Changes since 0.13.0-rc.3 are below; everything in rc.1 to rc.3 still applies.

### Behavior to watch for

- **Breaking:** your own git hooks (a global `core.hooksPath`, `pre-commit`, `commit-msg`, `pre-push`) no longer run
  on capcomd's merge commits and pushes, so a hook can no longer veto a merge. Put that check in the project's checks
  (`run.checks`), which run on the merged code before it lands.
- Your own git filters other than Git LFS (for example git-crypt) no longer decode files sent to agents' checks. LFS
  files still arrive as real files.
- The desktop's folded icon rail is gone: with tabs, its buttons sit at the tab bar's trailing end.

### Desktop app: layouts

- The window has four layouts: **Tabs above**, **Sidebar left**, **Sidebar right** and **Tabs below**. Tabs and
  the sidebar are never shown together: with tabs, the crew is a row of tabs over (or under) the columns, and Home,
  Team, History, Settings, the Needs you hand with its count, Search (⌘K) and + sit at the tab bar's trailing end;
  with the sidebar, it is on the side you chose and the traffic lights stay at the top left. Choose one in
  Settings › Interface › Layout (four tiles) or View › Layout. ⌃⌘S still switches between tabs and the sidebar, and
  keeps the side or edge you chose for each.
- Sidebar behavior and Tab bar behavior (Settings › Interface › Layout; View › Layout): Always show, or Show on hover,
  which keeps the sidebar or the tab bar out of the way until the pointer reaches its edge of the window. Both are
  always shown while VoiceOver is on.
- Your current choice carries over: the Reel becomes Tabs above, and the Sidebar becomes Sidebar left.

### Desktop app: Settings

- **Settings is redesigned.** One window in the app's dark look, with a sidebar and a page: Search, then capcomd's
  status (Running and its version, or Not running), then General, Notifications, Interface, Shortcuts, Runs, Accounts
  and About, each with its own icon. Back and Forward (⌘[ and ⌘]) walk the pages you opened.
  - **Search** finds any setting, login or place by name; Return opens the first result and highlights its card.
  - **capcomd** (the status row): start capcomd when it isn't running, keep it running in the background, and reset
    this app's token. These moved here from General and Accounts.
  - **General › App Icon:** pick the Dock icon (Orange, Night or Mono) and the menu bar icon (Dome, Antenna or Ring).
    **Show app icon** (Dock and menu bar, Dock only, Menu bar only) replaces the Show in menu bar and Keep in Dock
    switches, so the app can't end up with neither. Bot faces is now **Menu bar moods**. The version card says
    whether the app and the running capcomd match, and offers Restart capcomd when an update left the old one running.
  - **Notifications:** new **Usage limits** (a notification when an agent's AI hits its usage limit and its run
    pauses) and **Badge app icon** (the Needs you count on the Dock icon). Both are on unless you turn them off.
  - **Interface:** the window's layout (above); **Columns across** (fit the window, or always 1, 2 or 3); **Crew
    tabs** (the bot and its title, or the bot only); and whether **Follow asks and failures** is on when the window
    opens.
  - **Shortcuts:** the window's keyboard shortcuts, read-only.
  - **Runs:** new runs' **Model** joins Project, Driven by, Effort and Runs on. Each place is one row that shows the
    one thing it needs (for example "Agent environment not built"); click it for the place's own page with its agent
    environment, machines, safety and options (the Details… sheet is gone).
  - **Accounts:** when the AI new runs use isn't logged in where they run, Accounts shows an amber count and that row's
    Log In… stands out.

### Desktop app: Team and fx

- Team's send button now works for worker profiles on Docker and boxd: it used to fail with "--profile/--set pick the
  worker of the built-in recipe; a planner agent picks its own workers". It now starts a run of that one agent.
- fx is a harness of its own. Agents, profiles and Team rows that run on fx show fx's mark (a plain "fx" monogram) and
  its name. A Team profile on fx offers fx's effort levels in its model chip. Settings › Accounts has an fx card with
  its login in each place, and each place's page lists fx's version in its agent environment.
- An agent harness the app doesn't know yet, such as a plugin's, shows a generic mark and its name instead of
  disappearing.
- A profile's opened settings keep to the sheet's width: a long list (Allowed tools) wraps under its label, a long
  description wraps onto up to four lines, and text values line up with the pop-ups beside them.

### Runs

- `capcomd run "<goal>" --profile <name>` (and POST /v1/runs with `profile`) now starts a run of one agent of that
  profile, on any sandbox. The agent works on the goal itself, with no planner splitting it. Its work is checked
  against the project's checks and reviewer, then merged onto the run's goal branch, ready for a pull request
  (`capcomd pr open <runId>`). `--goal-branch`/`--base` name the branch and its base. With `--no-goal-branch`, the
  work merges into the target, and a protected target waits for `capcomd approve`. If the agent fails or its work
  doesn't pass, the run ends failed with the reason. The built-in recipe still takes a worker profile with
  `--recipe --profile <name>`.

### Security

- capcomd now treats the git work that comes back from an agent's machine as untrusted. Before an agent's commits
  reach your repository, the host checks the bundle they arrive in and refuses it, with the reason, when it names an
  unexpected or malformed ref (`../`, control characters), fails git's object checks (a `.git` folder in any
  spelling), or carries a symlink into `.git` or a `.gitmodules` trick such as a carriage return in a submodule path
  (CVE-2025-48384). The agent's push then fails with that reason, and nothing of it reaches your repository.
- git on the host never runs a hook, fsmonitor or submodule command on an agent's work. Verifying, merging and pushing
  it ignore your system and global git settings, except your commit signing settings and Git LFS. A `.gitattributes`
  in an agent's commit therefore can't select one of your merge drivers, and a symlink is checked out as a plain file
  (it stays a symlink in the commit).
- An agent's commit that adds or changes `.lfsconfig` (where LFS fetches from) is refused; change it on the target
  yourself. LFS files are fetched from your LFS server with your credentials, as before.

## 0.13.0-rc.3 (2026-11-26)

Release candidate: the desktop app gets Team, your agent profiles by project, each one a page you can give a task,
edit and check on, served by new profile routes in the daemon. Changes since 0.13.0-rc.2 are below; everything in
rc.1 and rc.2 still applies.

### Team in the desktop app

- **Team** is the new button in the sidebar's foot (and on the folded rail). It lists your agent profiles by project,
  then "All projects" for your own, each with its bot, its name and what it does: plans, leads, builds or reviews.
- Pick a profile to open it as a pane, beside your agents. From there you can:
  - rename it, and change its bot by clicking it;
  - give it a task from the same composer as Home: a worker profile starts a run of that profile, a planner starts a
    run it plans;
  - read and edit its SOUL.md in place;
  - open its settings row to change any value, saved as you change it, with where each value comes from and Reset;
  - see its recent work and how each one ended;
  - for an installed profile, check for updates or show it in Finder.
- Splits (⌘D) and expand (⇧⌘↩) work as they do for agents. Parts that need routes your capcomd doesn't have yet are
  left out rather than shown empty.

### Profiles in the API

- `GET /v1/profiles/{name}/work` lists a profile's latest agents (with `?repo=`, in that project's runs), newest
  first, each with its run, project, title and an outcome capcomd reads from its state and its verify, review and
  merge results: running, idle, merged, passed, found issues, failed or cancelled (capability `profiles.work`).
- `GET` and `PUT /v1/profiles/{name}/persona` read and edit a profile's persona, its `SOUL.md` (capability
  `profiles.persona`; writing needs the `configure` scope). Editing a profile that has no persona gives it a
  `SOUL.md` in its own directory (a single `<name>.yaml` becomes `<name>/profile.yaml`) and bumps its version.
- Every agent of a profile can wear the same bot: set `identity.avatar.seed` in the profile (or from the app, through
  `PUT /v1/profiles/{name}`), and `GET /v1/profiles`, each agent and `agent.spawned` carry it as `avatarSeed`
  (capability `profiles.avatar`).
- `POST /v1/runs` takes `planner`, the profile that plans the run, as `capcomd run --planner <name>` does: one of the
  planners `GET /v1/run-options` lists (capability `runs.planner`).

### Behavior to watch for

- A project persona you edit (from the app or the API) needs `capcomd profiles trust <name>` again before its agents
  get it, as any change to it does.
- Personas in installed packages, `agents.json` entries and personas set by an `override.yaml` stay read-only; the
  app and the API say why.

## 0.13.0-rc.2 (2026-11-25)

Release candidate: questions show where they were asked and survive a reconnect, the event wait answers at once, and
a message to an idle agent no longer claims a fresh machine. Changes since 0.13.0-rc.1 are below; everything in rc.1
still applies.

### Questions

- A question now shows where it was asked, with one full card per question, where the decision is owed. Asked of an
  agent, the asker's thread has the card, and the thread of the agent it was asked of (and, once passed up, of the agent
  it went to) has one line: "request limiter asked: Ship the limiter at 100 or 500 req/min? · waiting on api lead",
  with **Answer**, which opens the question's card right there (your answer wins over the agent's). The line is one row
  where there's room (an opened pane) and two in a narrow column; a cut question shows whole on hover. Once decided it
  says so: "api lead answered 500 req/min — not the recommendation" with the note, or "passed up to you". Click the
  asker's name to open its thread.
- A question passed up to you is its full card in the run's planner thread, in Needs you and in the menu bar; the
  asker's own thread shows the line "asked you" with Answer instead of a second card. Answering it anywhere turns every
  place into the answered line at once.
- An answered question keeps its line after the desktop app reconnects or restarts, and after capcomd restarts:
  "Answered · 100 req/min · 11:42", saying when it wasn't the recommendation and keeping the note.
- A withdrawn question (its agent was cancelled) is one quiet line, "Withdrawn · Which limit? · 11:42", instead of
  vanishing; hover it for why.
- The message capcomd sends to deliver a question (or to word an answer) no longer shows in the thread: the question's
  line says it. Show Bookkeeping shows it.
- An agent whose conversation is rebuilt from its thread (when its saved session can't be resumed) remembers the
  questions it asked or was asked and what became of them.

### Fixes

- `capcomd send` to an idle planner or lead no longer says it continues "on a fresh machine" when it wakes the agent's
  parked machine: the note says it continues on its parked machine if it has one, else a fresh one.
- `GET /v1/events/wait` answers as soon as a matching event happens: the daemon is told of each new event instead of
  checking for them twice a second.

### For harness.v1 clients

- Thread items of the new kind `question` (capability `agents.ask`; additive: clients render an unknown kind as its
  `text`). The asker's thread has one per question (`itm-<asker>-question-<qst>`), and every other agent a question
  reached has one (`itm-<agent>-asked-<qst>`): each agent it was asked of, an agent that answered it, and the asker's
  root agent once it is the user's. Each gets a new rev when the question is passed up, answered or withdrawn. Its
  `question` field carries the question, its options, who it is asked of, its state (`open`, `answered`, `withdrawn`),
  the answer, `recommended`, who answered, their note and when; its `text` names the asker.
- The messages capcomd writes to deliver a question or word an answer carry `internal: true` (`message.sent`, `Message`
  in GET …/messages and `snapshot.threads`).
- The `agents.idle` capability's description says a message continues an idle agent on its parked machine when it has
  one, else a fresh one.

### Known issues

- Waking a Codex agent with a message is still unproven against a real backend (the maintainer's Codex login is stale;
  the live e2e ran its Codex worker on Claude).

## 0.13.0-rc.1 (2026-11-25)

Release candidate: agents you can keep talking to. A finished agent is idle, not done: message it and it continues the
same conversation, on the same parked machine for planners and leads. Agents wait between turns instead of inside a
tool call, ask you instead of guessing, and hand back typed results. Also `capcomd update`, a filtered event wait for
drivers, a fix for worker machines left running after a slow start, and a calmer desktop thread.

### Behavior changes to watch for

- **Breaking:** a finished agent (done, failed or stopped) now shows as **idle** and takes messages: a message to it
  continues it (`continued: true`) instead of being refused with 409. Only a message to an archived run is refused
  (409 `archived`). A client that used the 409 to know an agent had ended should read the agent's status instead.
- Codex no longer runs with `--ephemeral`: capcomd keeps its session so a woken agent continues the same conversation.
- A planner's or lead's machine is **parked** (boxd hibernate, billed for disk only; Docker stop) when its turn ends,
  and deleted after 24 hours by default. Workers' machines are still deleted when they finish.
- An agent's bookkeeping (wake arms, polls, its CLI's system events) is hidden from its thread by default.
- A run's goal branch is named after your repository's own branch habits (`feat/csv-export`, `bugfix/login-crash`)
  instead of `capcomd/<goal-slug>`.
- A plugin can no longer register a command named `update`.

### Agents you can keep talking to

- An agent whose work ended (done, failed or stopped) is now idle, not finished: a message to it (`capcomd send`, the
  app's message box, a parent's message) starts its next turn on a fresh machine, from its own branch or last
  checkpoint, in the same conversation: its saved Claude Code or Codex session is resumed with the message as the next
  turn. When that session can't be resumed, it starts a new one with its thread so far as its context, and the thread
  says so in one quiet line. The send answers `continued: true`. Messages that arrive as an attempt ends are never
  lost: the agent continues at once to read them.
- An agent's Claude Code or Codex conversation now outlives its machine. capcomd picks the session id when the agent
  starts, copies the CLI's session file out of the machine as it grows (secrets redacted, compressed, readable only by
  you) into `~/.capcomd/state/sessions/<run>/<agent>/`, and keeps it as long as the run.
- Optional iCloud Drive copy: set `"sessions": {"replica": "icloud-drive"}` in `~/.capcomd/config.json` (or
  `CAPCOMD_SESSIONS_REPLICA=icloud-drive`) and every saved session is also written to `iCloud Drive/capcomd/sessions/`,
  encrypted on your Mac first (AES-256-GCM). The key is `~/.capcomd/state/session-replica.key`: copy it to another Mac
  to read the copy there. Off by default; your Mac's own copy always comes first.
- A planner or lead now wakes in a moment when you message it after its turn ended. Its machine is parked instead of
  deleted, and a message wakes that same machine and resumes the same conversation there, with its checkout as it left
  it. If a parked machine is gone or won't wake, the agent quietly gets a fresh machine with its conversation restored.
- Parked machines are deleted after 24 hours by default. Change it per place in Settings › Machines › "Keep parked
  machines for" (4 hours, 24 hours or 7 days); each run keeps the value it started with. They are also deleted when
  more than 10 are parked at a place (the oldest first), when the run is archived (its conversations stay, so a restored
  run picks up where it was) or when the agent is cancelled. `CAPCOMD_PARKED_RETENTION_SECONDS` overrides the setting.
  Settings › Machines lists them as "parked · deletes at …"; Delete removes only the machine, and the agent stays idle.
- `capcomd run archive <run>` makes a run read-only: its agents take no messages ("… is archived · restore to
  continue") until `capcomd run restore <run>`. A run can't be archived while an agent in it still works.
- `capcomd send --model <model> --effort <level>` (`model` and `effort` on the messages API) changes what an agent's
  next turns run with. A working agent finishes its current turn first; the thread shows a "model → … · effort …" line.
- Budgets add up across an agent's turns: turns and spend count every attempt, and wall time counts only while it
  works (not while it is idle or waiting to be woken).
- The orchestration skill tells drivers to message an idle child instead of spawning a new one, and to use
  `spawn --continue` for an agent stopped at a limit (`grant` still refuses an ended agent).

### Waiting, asking and handing back

- Planners and leads no longer wait inside a tool call. In its VM an agent runs `capcomd verify --ref <agt> --wake`,
  `capcomd check --wake` or `capcomd await <agt…> --wake` (`wake: true` on the MCP tools): it answers at once, the
  agent ends its turn, and the result comes to it as a message that starts its next turn ("Wake-up wk-…: verify vfy-…
  passed"). `capcomd wake --op <id> | --agents a,b [--all] | --events agent.done,… | --in 10m | --at <time>
  [--note "…"]` (`capcomd_wake`) does the same for anything else; a wake waits at most 6 hours. `capcomd wake --list`
  and `--cancel <wk>` manage them. An agent can wait only on what it can see (its own subtree and its siblings'). A
  Codex agent can't be woken and keeps the blocking forms.
- Recurring check-ins: `capcomd wake --every 30m [--times N] [--note "…"]` (`every`/`times` on `capcomd_wake`). A
  check-in that comes while the agent is idle starts its next turn; one missed while capcomd was down is skipped, not
  delivered late; a schedule ends when its agent is cancelled or its run archived, or with `capcomd wake --cancel <wk>`.
- Agents ask instead of guessing or waiting. An agent that needs a decision runs `capcomd ask "<question>" --recommend
  "<answer>" [--option "<other>"]… [--why "<one line>"] [--holds "<what waits on it>"]` (`capcomd_ask` in its VM) and
  its turn ends: its work is saved, it frees its slot and its machine parks or goes. It shows as **asked** until
  someone answers.
- The question goes to the agent's parent, or to you when a root agent asks. A parent waiting with `await --wake` is
  woken by it (a blocking `await` returns with `asked`), and answers with `capcomd answer <qst|agt> "<answer>" [--note
  "why"]`, `--recommended` to take the recommendation, or `--up` to pass it to its own parent (you, at the root). You
  can always answer, in the app or by sending the agent a message: a plain message to an asked agent is its answer, and
  your answer wins over an agent's. A cancelled agent's question is withdrawn.
- Messages (yours, a child's, a wake-up) now reach a running agent at once instead of within 5 seconds, and an agent
  that is started again is never handed a message it already read.
- When the daemon restarts in the middle of a verify, check or merge that an agent is waiting on, it picks that work up
  again as it starts, so the agent isn't left waiting until its wake's deadline.
- Agents hand back typed: `capcomd result --handback '{"status": "done", "outcome": "…", "changed": [{"path": "…"}],
  "checked": [{"check": "bun test", "result": "passed"}], "risks": [], "decide": []}'` (`handback` on the
  `capcomd_result` tool). One that doesn't fit is refused with each field to fix, and nothing is recorded. Its prose form
  ("Done: …", then bullets) becomes the summary, so the commit subject and older readers are unchanged. A prose
  `--summary` alone still works. A parent reads a typed hand-back as fields (`result.typed`) in `capcomd await`,
  `status` and the driver's tools (marked untrusted, with its author).
- A reviewer's verdict is typed too (review-verdict@1): `{"passed": …, "findings": [{"severity": "blocker", "file":
  "src/a.ts", "line": 3, "text": "…"}]}`, recorded as `result.typed`; `result.verdict.reasons` carries the same findings
  as lines. A reviewer's hand-back says **Approve** or **Changes needed** with its findings, most severe first.
- What an agent hands back is short and formatted: its outcome in one line ("Done: added the Home section to the
  desktop page.") and a few bullets (what changed, how it was checked, risks, what you must decide). A commit made from
  "Done: added X" gets the subject "Add X".
- The orchestration skill and the planner's brief teach waking, and how to write a child's task: for a stranger (the
  files it owns, what is out of scope, the command that proves it's done), no more than three deliverables, no two
  tasks on the same files, dependencies stated, milestones rather than heartbeats.

### CLI

- New `capcomd update`: brings capcomd up to the latest release however you installed it. The single executable
  replaces itself; a Bun global install runs `bun add -g capcomd@<version>`, an npm global install `npm install -g
  capcomd@<version>`, and Homebrew `brew upgrade capcomd`, with their output shown. When capcomd is current it says so
  and changes nothing. If it can't tell which package manager installed capcomd, or that install isn't writable by you,
  it prints the command to run instead (it never uses sudo). After a version change it restarts the engine when it runs
  as capcomd's background service and checks it came back on the new version (`--no-restart` leaves it running).
  `--dry-run` says what it would do; `--to X.Y.Z` installs that version (not for Homebrew). `capcomd upgrade` still
  works, with the same flags and output.
- A run's goal branch is now named the way your repository already names its branches: its type prefixes and their
  spelling (`feature/csv-export`, `bugfix/login-crash`), or the one prefix most of its branches share
  (`marvin/csv-export`); otherwise `<type>/<slug>` (`feat/csv-export`, `fix/login-crash`), with the type read from the
  goal's words. A ticket id in the goal (`ENG-142`) leads the name. `--goal-branch` still names it yourself.

### Fixes

- An agent whose machine took longer than 90 seconds to start no longer leaves that machine running after it ends: it
  is deleted (or parked, for a planner or lead) like any other. Before, it kept running until its idle lifetime ran out
  (an hour by default). On boxd, swarms hit this most, since many machines start at once.
- A verification whose checks run past `CAPCOMD_CHECKS_TIMEOUT_MS` (20 minutes) on boxd now fails, with the check's
  output and a line saying it didn't finish in time. Before, it never ended: every poll started the checks again in a
  new VM. Name a check that ends on its own in the project's `run.checks` (for example `bun run test:fast`).
- An in-VM `capcomd verify` or `capcomd check` that waits through long checks no longer fails with "no answer from the
  orchestrator" or "HTTP request error … timed out" while the checks are still running.
- When the engine is briefly overloaded and asks to be called again ("overloaded … retry after N ms"), capcomd waits
  that long and asks again (about two seconds at most) instead of failing the call with a spurious `unavailable`.
- A background job (`capcomd job start`, a plugin's `ctx.jobs`) whose runner can't start in its machine now fails as
  soon as the runner is gone, instead of after waiting 5 s for it.
- With no engine running, the commands that read a run's repository settings (the context brief, memory and secret
  scan) no longer wait 3 s for an answer that can't come.

### Desktop app

- An agent's thread is calmer and easier to scan. Each tool call is one grey line: its icon, the tool's name, what it
  was about, and on the right a spinner, a blue tick, "Failed" or "Not allowed" (only that word is coloured). Tool calls
  in a row fold into one line, "Used 3 tools · 5.0s" (saying so when one was refused or failed); click it to see each
  call, and a call to see its arguments and result. Back-to-back thinking shows as one "Thinking · 5s" line.
- Threads no longer show Claude Code's bookkeeping as raw lines ("System: thinking_tokens" and the like); a refused
  tool call says "Not allowed" on its own row, and model-request retries and fallbacks are said in plain words. An
  agent's ••• menu has Show Bookkeeping.
- A question shows as a card in the asker's thread: numbered options with keys, the advised one marked Recommended with
  the agent's reason under it, what waits on it, and Answer; once answered it becomes one line ("Answered · 100 req/min
  · 11:42", saying when it wasn't the recommendation and keeping your note). Asked agents read "asked" in the sidebar,
  the tree and the columns, and an asked agent's message box sends the answer.
- Typed hand-backs are cards: the outcome line ("Done", or "Blocked" in red), what you must decide, the files changed,
  each check with its result, and the risks. A reviewer's card shows a green "Passed review" or red "Didn't pass review"
  seal with its findings (severity, file:line). Hand-back summaries render as formatted text, clamped with Show more.
- An agent getting ready shows one quiet line where its turn begins, saying what the daemon is doing ("Starting planner
  · Copying the repository 53%") with a clock and a thin progress bar; a reel column shows a small ring. The menu bar's
  agent rows show the same line.
- An agent waiting between turns shows one card at the end of its thread ("Waiting for verify vfy-3f9a", how long, and
  that the result or a message from you wakes it). A root agent whose turn ended reads "idle", a woken one "waking"
  (after a second, with the "Restoring the conversation" step), and an archived run's agents "archived".
- The opened pane's message box is the same card as Home's: + attaches a skill, the model chip shows the agent's
  harness and model, then the mic and send. While the agent works and the box is empty, send becomes Stop (it pauses
  the agent; Resume continues it). The chip's menu picks the model and effort for the agent's next turn.
- The Home composer looks like the menu bar's (the round +, Local / Cloud segments, the planner chip with its model and
  effort, the white send); the menu bar composer names the planner's model, lets you pick it, and has the mic. Neither
  asks for a branch name: the name that will be used shows under the goal; click it to change it.
- An agent's pane centres its thread in a wide window with the message box in the same column; the pane header no
  longer repeats the run's title (hover the agent's title for the run's goal), and its title is no longer bold.
- Panes keep your place: expanding (⇧⌘↩) and coming back, or a split opening or closing beside it, keeps the same
  messages in view (a thread you follow at the end stays at the end). No more blank panes after a pick, a split
  (⇧⌘D) or expanding again. The keyboard follows Expand Pane and stays in the pane when you collapse it; Esc collapses
  at once; closing Search gives the keyboard back to where it was.
- Search (⌘K) and the first shortcut after the window opens are faster: the palette is built ahead and stays built.
- The window no longer opens a tab for a run that has nothing to show yet (`capcomd run new` with no goal and no
  agents); it gets its tab once its first agent starts.

### For harness.v1 clients and plugins

- New `GET /v1/events/wait` (capability `events.wait`): wait until something you care about happens instead of polling.
  `type=` (event names such as `agent.done`, repeated or comma-separated), `agent=` (agent ids, the same way) and
  `wait=` (seconds, at most 45). It answers `{events, cursor, reached, timedOut}`: only the matching events, as soon as
  one is appended, or none when the wait runs out. Pass `cursor` back as `after` to resume. A wait for an agent's state
  it already reached before your cursor (`agent.done`, `agent.failed`, `agent.cancelled`, `agent.paused`, `agent.asked`
  with `agent=`) answers at once with `reached`. `GET /v1/events` is unchanged.
- Capabilities `agents.wake`, `agents.idle`, `agents.messages.model`, `runs.archive`, `agents.park`, `agents.ask`,
  `agents.thread_internal`, `agents.handback_typed`, `agents.setup`.
- Waking: events `agent.wake_armed` (`every`/`times`), `agent.woken` (`slot`/`skipped`) and `agent.wake_cancelled`
  (reason `archived`) on run streams and the lifecycle feed; `Agent.activity` of kind `wait` with `wake`.
- Idle agents: `Agent.continued`, `Run.archived`; events `agent.continued`, `agent.model_changed`, `run.archived`,
  `run.restored`; setup phase `restore`; thread item kind `note`; `POST /v1/runs/{id}/archive` and `/restore`.
- Asking: `Agent.asked`; events `agent.asked`, `agent.answered`, `agent.question_passed`, `agent.question_withdrawn`;
  approvals of kind `question` answered with `POST /v1/approvals/{id}/decision` `{decision: "answer", answer, reason}`
  (or `approve` for the recommendation), status `answered`.
- Parked machines: `GET /v1/sandboxes/{name}/resources` lists them with state `parked`, their agent as owner and
  `deleteAfter`; their only action is `delete`. Places have a `parkedRetention` setting and `caps.hibernate` (`memory`,
  `disk` or `none`); `sandbox.resource_deleted` has causes `retention` and `parked_limit`.
- Thread items carry `internal: true` for bookkeeping, left out of GET …/thread, …/thread/tail and `?thread=1` frames
  unless asked for with `internal=true` (`internal=1` on the stream); a handoff item carries `child.handback`,
  `child.verdict` and `child.verdict.findings`; `GET /v1/schemas` lists the payload schemas; `Agent.result.typed`.
- While an agent is being set up, `Agent.activity` has kind `setup` and a `setup` object (`phase`, `bytes`,
  `totalBytes`), sent live on `agent.activity_changed`.

### Known issues

- The live boxd end-to-end run for parked machines is part of this candidate's testing; results go in the release PR.
- After the app reconnects, an answered question's "Answered" line isn't shown again, and a question shows only in the
  asker's thread, not as a line in its parent's. Both are fixed for the next candidate.

## 0.12.2 (2026-11-18)

The Mac app uses the capcomd CLI you already have, and `capcomd run --legacy` and desktop Search are faster.

- `capcomd run --legacy` starts workers and verifies tasks faster by using the daemon settings directly.
- Desktop Search responds faster as you type when hundreds of agents or projects are open.
- The Mac app's Homebrew cask (`brew install --cask MarvinAmador7/tap/capcomd-app`) no longer installs the capcomd
  CLI from Homebrew too. The app uses the CLI you already have (install.sh, Homebrew, Bun or npm); if you have none,
  install it with `brew install MarvinAmador7/tap/capcomd` (the cask's caveats and the app's first run say so).
  If you got the CLI only through the cask, run `brew install MarvinAmador7/tap/capcomd` once: Homebrew then keeps it
  as yours, and `brew autoremove` won't remove it as a dependency nothing needs any more.
- The Mac app uses the capcomd your login service runs. With capcomd running as a service (`capcomd service install`),
  the app pairs through that same CLI, even when another one is installed (a Bun install and a Homebrew one, say), so
  it never ends up talking to a different capcomd than the one running. Its first run asks nothing then: Boot no
  longer offers "Start capcomd when I log in" and runs by itself.
- When the app's capcomd is older than the app, it now says to run `capcomd upgrade` (which works however you
  installed it) instead of `brew upgrade capcomd`.

## 0.12.1 (2026-11-17)

Fixes a stray "background job stopped" message sent to an agent as it finished.

- A background job that capcomd stops because its agent ended no longer sends that agent a "your background job was
  stopped" message now and then. It could happen when the job's exit was seen at the moment the agent finished.

## 0.12.0 (2026-11-14)

Fixes capcomd restarting after every Mac sleep, and gives the desktop window a sidebar, ⌘K Search, a Needs you reel,
and pane splits.

- capcomd no longer restarts after your Mac sleeps. Since 0.11.0 (Rivet 3.1.1) the engine stopped itself on every wake
  after a sleep longer than about 30 seconds, and `capcomd serve` exited with it ("engine on :6420 stopped answering")
  until launchd started it again. Now serve starts the engine again in place, on the same data, and logs one line
  ("the engine on :6420 exited …; starting it again on the same data"). The harness API stays open, and agents that
  were running when the Mac went to sleep carry on and finish.
- The capcomd window has a sidebar. Open it with ⌃⌘S (or ⌘\, View › Toggle Sidebar, or the sidebar button next to the
  traffic lights): your agents are listed by what needs you (Needs you, Running, Finished), each project as a label with
  where it runs, and the window shows one agent at a time beside it. Click an agent (or use ↑ ↓ and Return) to show it;
  its ••• menu messages, pauses or resumes it, or copies its ID. The Needs you hand and the Needs you heading open
  the Needs you reel in the agent's place. The window remembers whether the sidebar is open.
- Folded (the default), a rail on the window's left holds Home, the Needs you hand with how many agents need you, and
  Settings; Home moved there from the title bar, where the sidebar button now sits.
- Desktop: ⌘K is now **Search**, a native palette in the style of Spotlight (system vibrancy, accent selection). One list finds what needs you (asks
  and usage limits), agents by their own titles, projects and commands, ranked in that order, as you type. Matching is
  forgiving: word starts, anywhere in a name, or letters in order (`mkm` finds "matchkey migration"). Before you type,
  it shows what needs you, what you looked at recently and the common commands. ↩ opens the result (an agent opens
  its project at its column); ⌘↩ opens it in a split.
  Commands carry their shortcuts, and Stop… is shown in red. The menu item is now Project › Search… (⌘K).
- The desktop window has a Needs you reel: every agent waiting on you, across all projects, one column per ask,
  oldest first, each with its thread and its ask (a merge with its files, a question, a usage limit to resume). Open it
  with the Needs you hand (on the window's rail, or in the sidebar's header; its amber count says how many) or View › Needs You. Answering an ask slides its
  column out and the next takes its place; a new ask joins at the end; with none left it says "Nothing needs you.".
  Esc or Back returns to where you were.
- ⌘J (View › Next Ask) steps through the asks one at a time, oldest first, from anywhere: it opens each asking agent
  in its project, or in the Needs you reel focuses the next column.
- A merge's decision in the desktop window says how many files it changes and its line counts ("3 files, +73 −5").
- Desktop: with the sidebar open you can **split** the pane. ⌘D splits right and ⇧⌘D splits down, opening the next agent in
  the tree beside the one you're looking at. ⌘-click a row in the sidebar, or press ⌘↩ on an agent or project in Search
  ⌘K, to open it in a split. ⌃← and ⌃→ move between panes, and a click in a pane focuses it. ⌘W or a pane's × closes a
  split (with one pane left, ⌘W folds the project as before). Each project keeps its own splits. Rows shown in other
  panes are tinted in the sidebar. A split won't make a pane narrower than 340 pt: at 1440 pt three fit side by side.
- Desktop: **expand** a pane to the whole window with its arrows-out button or ⇧⌘↩. The sidebar hides, prose reads in a
  centred 800 pt column, code, tables, diffs and tool results get 1060 pt, and an ask sits at the foot at column width
  with its amber ring. Esc or arrows-in brings back exactly the panes you had, each where you left it. Picking another
  agent from ⌘K or ⌘J keeps the pane expanded. Search ⌘K lists Split right, Split down, Close this split, Expand / Collapse
  the pane and Show / Fold the sidebar, with their shortcuts.
- Desktop: project labels in the sidebar show their place icon (This Mac or boxd) for runs that didn't name a place too,
  using the daemon's default place.
- The app now finds the daemon the way the CLI does: `CAPCOMD_HARNESS_SOCKET`, then `$CAPCOMD_HOME/harness.sock`, then
  the app's `capcomd.socketPath` setting, then `~/.capcomd/harness.sock`.

## 0.11.0 (2026-11-12)

Moves capcomd to Rivet 3.1.1. Breaking: runs from before the upgrade are set aside, so finish or cancel them first.

- capcomd now runs on Rivet 3.1.1 (rivetkit 3.1.1, with `@rivet-dev/services` 0.2.5).
- **Breaking:** a Rivet 3 engine can't read what the Rivet 2 engine kept, and capcomd doesn't carry it over. On the
  first `capcomd serve` after upgrading, the old engine data is moved aside to `~/.capcomd/engine/<port>/rivet-v2/`
  (nothing is deleted), serve prints one line saying so, and the engine starts empty: runs and agents from before the
  upgrade can't be shown, resumed or cancelled any more, and they leave the run list (kept in
  `~/.capcomd/state/runs-rivet-v2.jsonl`; their traces stay). Finish or cancel your runs before you upgrade.
- When you stop `capcomd serve` (Ctrl+C, SIGTERM, `capcomd service` stop), it now exits only once its engine and the
  rivet-services it started have stopped.

## 0.10.1 (2026-11-11)

Fixes `capcomd auth login fx` on environments built before fx and on Vercel Token Pass teams, and installs from
Homebrew 7.

- `capcomd auth login fx` works on an environment image built before fx was added: the login installs the pinned fx in
  its VM instead of failing with "fx is not installed in the env snapshot".
- `capcomd env build` now builds a new image when fx's pinned version changes, instead of keeping the existing image
  that has no fx. The first `capcomd env build` after updating builds one new image; until then agents keep using the
  current one and install fx as they start.
- A failed `capcomd auth login` now suggests `capcomd doctor` instead of pointing at `capcomd events <runId>`.
- The check after `capcomd auth login` runs on the agent's configured model (`CAPCOMD_AGENT_MODEL` or the profile's
  `model`) instead of the CLI's default. For fx on a Vercel Token Pass, log in with a featured model, for example
  `CAPCOMD_AGENT_MODEL=zai/glm-5.3 capcomd auth login fx`. When the account won't pay for the model (no AI Gateway
  credit, or a Token Pass that doesn't cover it), the error says the login itself worked and what to change.
- Homebrew 7 and later can refuse to load capcomd "from untrusted tap". Trust the tap once with
  `brew trust MarvinAmador7/tap` and run the install again (README → Install). The cask now states its macOS
  requirement in the current form (`depends_on macos: :sonoma`), so Homebrew no longer warns about it.

## 0.10.0 (2026-11-10)

Everything is a plugin: capcomd now runs on a plugin kernel (sandboxes, agent providers, forges, gates, triggers,
jobs, a watchdog and your own plugins, in process or as separate programs), agent profiles become YAML files you can
share and trust, projects get memory and business knowledge (a reviewed context layer), every working agent gets
background jobs, and fx joins Claude Code and Codex as an agent provider. Several **Breaking:** changes below. Also
fixes fresh installs of 0.9.0, which could not start runs (an unpinned dependency).

- Fixed: the watchdog no longer flags an agent that started a background job and then waits for it in a command
  (a `sleep`, a wait on its inbox). The time that command ran alongside the job used up the command time the watchdog
  allows between two signs of progress (`plugins.watchdog.stalledAfterMs`), so with a short limit the agent was flagged
  `stalled` soon after the job ended, while it was still waiting. Now the job's time is taken off once, and a command
  still running after the job ends holds the clock like any other.
- A project with no memory yet no longer pays for it in every prompt: when the run's branch has nothing under
  `.capcomd/context/` (no lesson, fact or index file; an empty folder or a `.gitkeep` counts as nothing), agents start
  without the context brief and without the context skills, exactly as if their profile had no `context` block, and the
  run records `plugin.context.skipped` with reason `empty`. Agents can still propose lessons (`capcomd result --data
  '{"context": […]}'`); once the first one is approved and lands, the agents after it get the brief and the skills.
  `capcomd context brief <profile>` says when a profile's agents start with nothing.
- `capcomd setup project` gives every project the context consolidator. When your project already has a planner that
  can't spawn it (set up before the consolidator existed, or moved from agents.json), setup leaves your planner alone
  and prints the command that lets it (`capcomd profiles set planner --set children.allowedChildProfiles=…`);
  `capcomd profiles migrate` prints the same note. Memory changes still wait for your approval before they land.
- **Breaking:** `capcomd run` without a planner agent (the built-in placeholder recipe: `capcomd run <goal>` on a place
  without real machines, `--recipe`, `--legacy`, `CAPCOMD_RUN_PATH`) is off by default. It plans the same generic
  tasks for any goal and judges nothing, so it's kept for comparisons and tests only. Such a run is now refused before
  it starts, with a config error that says so. Use a planner agent instead (`--planner <profile>`; `capcomd setup`
  writes one named `planner`), or turn the placeholder back on with `capcomd plugins enable recipe-hierarchical` (or
  `CAPCOMD_PLUGIN_RECIPE_HIERARCHICAL_ENABLED=true`). The same goes for `POST /v1/runs` without a driver on such a
  place: it answers 422 with that reason. `capcomd plugins list` shows it as `recipe-hierarchical`.
- The run list (`state/runs.jsonl`, or the file `CAPCOMD_RUNS_INDEX` names for `capcomd run new`) and each run's
  trace directory are now recorded by capcomd's daemon, as two built-in plugins you can see in `capcomd plugins list`
  (`observe-runs-index`, `observe-traces`). The rows are the same as before, in the same file, except that
  `CAPCOMD_RUNS_INDEX` must now name a `.jsonl` file that is a runs index (or doesn't exist yet) and isn't a link:
  for anything else the run is listed in capcomd's own run list instead. A `run new` that failed partway and is then
  retried with the same `--key` is now listed once the retry finishes it.
- Plugins that listen to `run.changed` are now told `created` once `capcomd run new` has finished setting the run up,
  not when its record is first made. A run whose `run new` failed partway is told as created only when a retry
  finishes it.
- The settings and info rows of a place's details screen (`GET /v1/sandboxes/{name}`) now come from that place's
  sandbox plugin. They read exactly as before.
- Fixed: a docker CLI that hangs no longer hangs capcomd with it. `capcomd setup`, the run options the apps show and
  starting a run on Docker now say "Docker isn't running" after 3 seconds, even when the CLI (or something it started)
  never lets go.
- New: an agent can start a background job that keeps running after it finishes, such as a server kept up for
  review: `capcomd job start --run -- <command>` (MCP `capcomd_job_start` with `run: true`). It runs in a machine of
  the run's own, made from the run's agent environment the way the checks machine is (no checkout, no credentials,
  package registries only), until the run ends or its `--timeout-ms`; then it is stopped and the machine deleted.
  The Machines list shows that machine as the run's background jobs. Plugins can start one with
  `ctx.jobs.start({kind: "exec", owner: {run: true}, …})`, which used to be refused as unsupported.
- Changed: an agent's background job is now stopped once it has run `afterTurnMs` (30 minutes by default) past the
  agent's last step, not 30 minutes after the job started, so a long build keeps running while its agent is still
  working. A job started with `--timeout-ms` still stops at that timeout (at most the profile's `afterTurnMs`).
- For contributors: the context eval has an `index-noskills` arm (`--arms index,index-noskills`): agents get the
  same context brief as the `index` arm, in the same place, without the `capcomd-context-doctrine` and
  `capcomd-context-routing` skills, so a run shows what those skills change (success, work, cost, the planted-instruction
  probe, citations). CI runs it on the fake sandbox, where `--expect` now also checks each agent's delivered prompt:
  the brief in every index arm, the skills in each but this one, and this one's brief the same as `index`'s.
- **Breaking:** a run you start on a sandbox stays there. `capcomd run --sandbox docker` (and `run new --sandbox`, the
  API's `sandbox`, `capcomd_run_new`'s) now keeps every agent of the run on Docker, even when a profile's
  `sandbox.provider` names boxd, so a profile can no longer spend your boxd credit on a run you put on Docker. A
  profile's `sandbox.provider` still wins over a sandbox the run took from your settings (`CAPCOMD_SANDBOX`, the
  project's or your config). To use a profile's sandbox, start the run without `--sandbox`.
- **Breaking:** a project's profile that moves its agents to another sandbox needs your trust first. A file in the
  project's `.capcomd/profiles/` that sets `sandbox.provider` (or the `environment` or `size` of a profile that names
  one) is honoured only after `capcomd profiles trust <name>`, which shows the file and asks, as for the project's
  skills; until then, and again after the file changes, a spawn of it on a run without its own sandbox is refused
  (`untrusted`). `capcomd profiles show` says where the profile's agents go and whether the file is trusted,
  `validate` warns, and the profile lists (`capcomd profiles list --json`, `capcomd_profiles`, `GET /v1/profiles`)
  name the untrusted files in `untrustedSandbox`. Your own profiles (`~/.capcomd/profiles/`) need no trust. If you
  use such a project profile, run `capcomd profiles trust <name>` once, or start the run with `--sandbox`.
- New: `capcomd plugins validate --strict` also warns when a plugin could take more of your attention than it needs:
  a notifier (one that listens to every run and agent change) whose config has no `quiet` option, so people can't turn
  it down short of disabling it. Warnings never fail the check.
- `capcomd plugins show <name>` now names the commands and MCP tools a plugin adds (by the names `capcomd mcp` serves
  them, e.g. `capcomd_spawn`), `capcomd plugins list` counts them, and both `--json` outputs (and `GET /v1/plugins`)
  carry a `tools` list.
- Faster: `capcomd env build` (and `env build --project`) now puts the brains your project maps (`capcomd context
  brain add`) into the environment image, each at the commit it is pinned to, so agents start with them instead of
  copying the brain in at every start. Map a brain at a newer commit and the next `capcomd env build` builds a new image.
  The build says which brains it baked in, and leaves out one that is restricted, can't be read, or has
  credential-shaped text in it (agents then get it at start as before).
- Fixed: only a brain's knowledge folder (`knowledge/`, or the one you named with `--bundle`) reaches an agent's
  sandbox now. Before, the whole brain repository was copied in, while only the folder's Markdown files were checked
  for `sensitivity: restricted`, so a restricted file elsewhere in the repository reached agents. Every file in the
  folder is now checked, Markdown or not (a YAML, JSON, TOML or text file marked `sensitivity: restricted` or
  `sensitivity = restricted` refuses the brain, as does any file over 4 MiB or a folder of more than 2000 files: keep
  big attachments outside the knowledge folder). An agent's sandbox also keeps only the brains its own brief cites:
  brains another project's image carries are removed before the agent starts (an agent whose sandbox can't be cleaned
  doesn't start), and checks that `capcomd verify` runs in a VM never see any brain.
- New: once you open a pull request from a goal branch (`capcomd pr open`, the app, or `capcomd_pr_open`), the run
  follows its conversation on GitHub. When someone you allow (`triggers.sources.github.allowed` in
  `~/.capcomd/config.json`) writes there with `/capcomd …` (or, in `mode: "auto"`, without it), the run's planner starts
  again with their comment in its inbox and pushes more work onto the goal branch, which updates the pull request. In
  the default observe mode a comment without `/capcomd` is only recorded (`capcomd triggers log` says the planner would
  have started again); anyone else's comment reaches only the planner's inbox. This works for any trigger source: a
  person's request on a thread an ended run follows starts its planner again the same way, a bot's never does. The
  GitHub source now reads the threads runs follow without `sourceRepos` (only those threads), and calls GitHub only
  when there is something to read.
- New: a run started (or started again) by a trigger can answer where it was asked when it ends: one short reply, under
  100 words, with the planner's summary, or why it stopped if it failed. Turn it on per source with
  `triggers.sources.<source>.reply: true` (off by default). On GitHub it is one comment on the issue or pull request,
  posted with your login and marked so capcomd never reads it back as a request; an `@name` in it is posted as code,
  so a reply never pings anyone. Each reply is a `trigger.replied`
  event on the daemon stream. Plugins that feed triggers can offer the same with `ctx.triggers.onReply`.
- Fixed: a profile's `memory: { files: [NOTES.md] }` now does what it says. Agents of that profile get only the
  project-memory items that `.capcomd/context/NOTES.md` links to (Markdown links, or the `→ path` lines that
  `capcomd context lint --fix` writes, so `files: [index.md]` works too). Before, the setting was ignored and every
  item was shown. If the file isn't there, the brief's header says `memory: skipped (not found)` instead of showing
  every item. An item that another item supersedes stays out of the brief even if the file links to it.
  `capcomd context lint` accepts the file next to `index.md` and checks it for secrets.
- **Breaking:** a profile whose `memory.files` names a file in a subdirectory (`files: [docs/MEMORY.md]`) no longer
  loads: move the file into `.capcomd/context/` and name it alone (`files: [MEMORY.md]`). A profile whose
  `memory.files` names a file the repository doesn't have now briefs its agents with no project memory (the header
  says `memory: skipped (not found)`) instead of every item: add the file, or remove `files` to read every item.
- Fixed: when a profile reads both the project's memory and a groundray brain, every fact now comes before any
  lesson in the context brief, whichever provider the profile lists first. So when the brief is over its size budget,
  lessons are cut before facts. The brief's header no longer says that a brain's files are "in your checkout": it
  says they are in the read-only copy of the bundle in the agent's sandbox, at the path each line gives, and so does
  the `capcomd-context-doctrine` skill agents get with the brief.
- **Breaking:** a plugin must be self-contained. Everything it runs has to be inside its own directory, because that
  is what its LOCK records and what you trust; code it loaded from elsewhere could change without anyone being asked
  again. `capcomd plugins install`, `update` and `trust` now refuse a plugin whose command or any module it imports
  lies outside its directory (`../lib`, a `node_modules` above it, a link that points out, its data directory), and
  name each path; the daemon fails such a plugin (`untrusted`) and won't start its process if one appears while it
  runs. `capcomd plugins validate <dir>` lists each import that reaches out, with the file that makes it and where it
  leads (`--json`: `outside`). Its own `node_modules` (`@capcomd/plugin` installed there, or bundled) and `node:` and
  Bun built-ins are fine; a copy of `@capcomd/plugin` above the plugin's directory is refused like anything else. A
  plugin running on Bun or Node, and each worker it starts, is also stopped from loading a module outside its directory
  while it runs. To fix a
  plugin that is refused: bundle it into one file (`bun build index.ts --target=node --outfile dist/index.js`), or move
  the code and dependencies it needs into its directory, and name its runtime by name (`bun`, not `/usr/bin/env bun`).
- New: an app can send a run's proposals to a company's brain. `GET /v1/runs/{runId}/brain-proposals` lists what the
  run's consolidators proposed and whether each was sent; `POST /v1/runs/{runId}/brain-proposals/send` (a token with
  the `configure` scope and an `Idempotency-Key`) sends those waiting as you, like `capcomd context brain propose
  --run <runId> --yes`: each draft in the brain names your client (`human:<client id>`) as its author. A retry with the
  same key doesn't send twice; when one can't be sent the answer is 503 with what happened to each, and sending again
  sends the rest. Clients check for the `context.brain_proposals` capability.
- Fixed: a consolidator whose profile names a brain the project doesn't map now has its proposals for that brain
  refused when it finishes, with the brain's name and how to map it (`capcomd context brain add <name> <repository>`),
  instead of keeping them to fail later when you send them.
- Fixed: sending a brain proposal again after its pull request was merged (and its branch deleted) no longer opens a
  second draft and pull request: capcomd finds the item on the brain's main branch and says it is there.
- New: a profile's persona works. `identity.persona: SOUL.md` (a text file next to the profile's `profile.yaml`, at
  most 32 KiB) is now the first thing each of its agents reads, once, before the profile's prompt and its skills. The
  agent keeps the text it was spawned with; a later edit reaches only agents spawned after it. A persona from the
  project's profiles is used only once you trust it, as the project's skills are: `capcomd profiles trust <name>`
  shows it and asks, a spawn before that is refused (`untrusted`), and a changed file needs trusting again.
  `capcomd profiles show` and `validate` say whether it is trusted, and the profile lists (`capcomd profiles list
  --json`, `capcomd_profiles`, `GET /v1/profiles`) name an untrusted one in `untrustedPersona`, so a planner can pick
  another profile instead of having its spawn refused. Your own profiles' personas need no trust.
- New: `harness.cliVersion` in a profile is enforced. It is a semver range (`">=2.1"`, `"^2.1.0"`) that the agent CLI
  in the environment its agents boot from must satisfy, as recorded by `capcomd env build`. A spawn is refused
  (`environment`) when the recorded version is outside the range, or when the environment recorded none (the
  sandbox's plain image, or no build yet); `capcomd run` refuses such a planner the same way, the app shows it as not
  ready, and `capcomd profiles validate` warns. A range that isn't a semver range is now an error when the profile is
  read. Before, both settings were read and ignored (`validate` said so).
- Lessons now reach the project's memory in a default team without your help. Fixed: the planner `capcomd setup
  project` writes couldn't spawn the consolidator it writes (refused as "context changed"); a child is briefed by its
  own profile. The planner's brief and skill now say when and how: put its own lessons in its result, read
  `capcomd status` (`lessons`: how many candidates the run has, and its consolidators), spawn the consolidator last,
  then verify and merge its change. capcomd collects the planner's own lessons when the consolidator starts, so the
  consolidator reads them, and the consolidator now reads the run's goal: a lesson your goal asks the project to
  remember is kept for your review, even when the repository implies it. And if a run's planner ends with lessons and no consolidator ran, capcomd starts one, then
  verifies its change and asks to merge it (or asks to merge a consolidator's change the planner left unmerged); the
  merge waits for your approval as before (`capcomd approve <runId> <mrgId>`). `capcomd events` shows
  `plugin.context-memory.consolidator_started`, `merge_requested`, or `consolidator_skipped` with why. Turn it off with
  `plugins.context-memory.autoConsolidate: false` in your config, or for one run with
  `capcomd run --plugin-config context-memory.autoConsolidate=false`.
- `capcomd merge --request-approval` parks a merge into a protected branch for `capcomd approve`, as an agent's merge
  is parked, so you can land a consolidator's memory change on `main` through its review hold instead of past it with
  `--operator` (which bypasses every plugin's gate).
- Fixed: triggers (GitHub comments, schedules and other sources) are sturdier. A trigger whose thread or sender carries
  invisible characters (bidi overrides, zero-width spaces, line separators), as well as terminal escapes, is refused,
  and a sender's display name loses them; `capcomd triggers log` and `capcomd triggers subscriptions` print any such
  character as `\u{…}` instead of sending it to your terminal. When the engine doesn't say in time (15 s,
  `CAPCOMD_TRIGGERS_ENGINE_MS`) whether a run follows a comment's thread, the trigger fails for now and the source sends
  it again, instead of possibly starting a second run on that thread. When a run started but its line in the trigger
  log couldn't be written, the trigger stays handled (no second run), and what couldn't be recorded is reported on the
  daemon's stream and log. The GitHub source no longer lets one comment that keeps failing for now hold back newer
  comments: it tries that comment again after 1, 2, 4… poll intervals (at most an hour apart) while it reads the rest,
  and gives up on it after 8 tries, with a warning in the daemon's log.
- New: `capcomd plugins disable <name>` and `capcomd plugins enable <name>` turn a plugin off and on. The choice is
  saved in your config (`plugins.<name>.enabled` in `~/.capcomd/config.json`), so it survives a daemon restart, and a
  running daemon applies it at once (`enable` also resets a plugin whose hooks were suspended after failing). With no
  daemon running, only the config changes and the command says so. Built-in plugins can't be disabled, except the
  watchdog, which you turn on yourself. Before, only the API could do this, and only until the daemon restarted.
- Changed: a command whose plugin isn't running (`capcomd <command>` from a plugin that is disabled or failed to
  start) now names the plugin and why it isn't running, with the next step (`capcomd plugins enable <name>`, or the
  `CAPCOMD_PLUGIN_<NAME>_ENABLED` variable that turns it off), instead of "unknown command". `GET /v1/plugins` lists
  the CLI commands each plugin declares (`commands`).
- New: plugins built into the daemon can serve their own API routes at `/v1/x/<plugin>/…` on the harness API, called
  with your client token. A route needs the scope it declares (`read`, `steer` or `configure`), takes and answers JSON,
  and runs as you; a plugin's own failure answers 500 "plugin error" with the details only in the daemon log.
  `GET /v1/plugins/{name}` now lists a plugin's `routes` and the feature flags it adds to `GET /v1/health`
  (`x.<plugin>.<flag>`) while it is active; `capcomd plugins show --json` lists the routes its manifest declares.
  Clients can check for the `plugins.routes` capability.
- Faster: an agent's background job (`capcomd job start`) no longer costs a second command in its machine every
  second while it prints output, besides the one that checks on it: capcomd now reads a running job's output only when
  a plugin wants it, which no built-in does. Plugin authors: a `job.changed` listener may declare the changes it wants in `plugin.json`,
  `"job.changed": { "changes": ["fired"] }` for a plugin that only keeps a timer (`started`, `output`, `fired`,
  `ended`; default all, so existing plugins still get every change). The test kit's `fire` refuses a change of a kind
  you left out, since capcomd never calls you for one.
- Fixed: the project's memory gate now refuses an agent's branch that writes into `.capcomd/context/` under another
  spelling of the path, such as `.Capcomd/Context/memory/x.md`. Git treats that as a different folder, but a checkout
  on macOS or Windows puts those files next to the real memory, and before this fix they got past the check. The gate
  also judges the agent whose work actually lands: when an agent handed its task off, the gate judges its successor.
  A `capcomd/<run>/<agent>` branch from another run is now judged as that run's agent, not let through as if a person
  had written it.
- Fix: the watchdog no longer flags an agent that is working. It used to see an agent's files change only at its
  checkpoints (every 10 minutes), so with a shorter `stalledAfterMs` it flagged agents in the middle of editing, and it
  flagged agents waiting on a long command. Now an agent's files changing counts within about 30 seconds, and the time
  an agent spends waiting on a foreground command (a test run, a build) doesn't count against it, up to `stalledAfterMs`
  between two signs of progress, so a command that hangs, or one run again and again, is still caught. A job ending no
  longer counts as progress by itself, but the time it ran doesn't count either. The stalled notice and the stop now say
  what the watchdog saw: `no file change seen`, how many tool steps it saw meanwhile, and a command it has
  been waiting on. `capcomd setup` (and `setup check`) warns when `plugins.watchdog.stalledAfterMs` is under a minute,
  since progress can take that long to show. This holds whatever an agent's checkpoint interval: an agent whose profile
  saves its work hourly (`checkpointEveryMs`, `--checkpoint-every-ms`, `CAPCOMD_AGENT_CHECKPOINT_MS`) is no longer
  flagged between its checkpoints or stopped at 45 minutes while it works, and gets the same 15 and 45 minutes as any
  other.
- Fixed: `capcomd plugins install` and `capcomd profiles install` refuse a package with a link that leaves it only by
  going through another of its links (each target looked inside on its own), and a project plugin holding one can't
  be trusted. Before, such a link was installed, and what it pointed to outside the package wasn't part of the hash
  that `update` and `plugins trust` check.
- Fixed: `capcomd run --plugin-config` and `POST /v1/runs` `plugins` accept settings for a plugin version you allowed
  with `capcomd plugins allow-version`; before, they answered "no plugin … here" although the daemon ran it.
  `--plugin-config` also refuses `__proto__`, `constructor` and `prototype` in a setting's path.
- Fixed: a plugin's settings named like a built-in JavaScript property (`toString`, `constructor`, `hasOwnProperty`)
  or `__proto__` are refused like any other setting its schema doesn't have. Before, a project's
  `.capcomd/config.json` could hand any of your plugins such a setting although its schema allowed none, and a
  `__proto__` key carried values past the checks (a secret reference among them). A project's are set aside with a
  warning, as its other refused settings for your plugins are.
- Fixed: `capcomd profiles set` and `PUT /v1/profiles/{name}` keep an edited profile file's permissions (a file
  you made readable only by you stays so). `GET /v1/profiles/{name}` shows a context provider by its name only and,
  in other read-only rows (an `x-` field, `sharing.source`), hides token-shaped text, a value under a key such as
  `password`, `apiKey` or `token`, and a URL's password. `PUT` refuses a number too large to store exactly instead
  of writing it as `1e+23`.
- Fix: `capcomd_profiles`, `capcomd profiles list` and `GET /v1/profiles` call a profile read-only (`fit`, `does`)
  only when its agent really can't edit files: a Claude Code profile by its allowed tools, a Codex profile by
  `sandbox.codex: read-only`. A Codex profile with only read tools allowed (Codex has no per-tool allow-list) and a
  Claude Code profile with a read-only Codex sandbox (Claude Code ignores it) are no longer described as read-only,
  nor is one allowed a shell rule that starts with a wildcard (`Bash(* *)`), which lets it run any program.
- Fix: `capcomd profiles list` and `capcomd profiles show` show control characters in a profile's `identity.title`
  and `harness.model` (and `show` in any text value it lists) as `\u{…}` instead of printing them, so an installed
  profile can't redraw or hide lines in your terminal.
- Fixed: a run started with `capcomd run new` in a project whose `.capcomd/config.json` names one check (`run.checks`,
  as `capcomd setup project` writes it) now verifies with that check when the repository has no test command and the
  agent wasn't pinned to one. Before, `capcomd verify` passed with "(no test command configured)" without running it.
  With several named checks, verify still picks none of them: pin one when you spawn the agent (`--check NAME`) or
  name it on the verify, or it passes without running any, as before.
- Fixed: the daemon's log no longer says "declared but never registered: hook job.changed" for forge-github at every
  start when no GitHub repositories are trigger sources (nor for source-schedule without schedules, or sandbox-boxd
  with `CAPCOMD_TEMPLATE_REFRESH_HOURS=0`).
- Fixed: after you approve a merge a plugin held, the merge's record lists that hold in `approvedHolds` (it read `[]`).
- Fixed: a profile whose `sandbox.provider` or `harness.provider` names a plugin the daemon has loaded no longer
  breaks `capcomd profiles list`, `validate` and every other profile command outside the daemon. They now ask the
  running daemon which plugins it has (as `capcomd plugins list` does): a name it doesn't have is still an error, and
  with no daemon running a name that isn't built in is a warning (`capcomd profiles validate` lists it) instead of an
  error; the daemon checks it again when an agent uses the profile. `capcomd profiles add`, `set` and `rm` still refuse
  a change that names such a provider (a typo like `harness.provider: claudee`) unless the running daemon has it, and
  a profile that already names one no longer stops a change to another (in `agents.json` too).
- New: an in-process plugin running in the daemon can use `ctx.runs` (start, read, title, pause, resume and end runs),
  `ctx.messages` (message an agent, read its inbox), `ctx.kv` and `ctx.board` (the run's notes and task board),
  `ctx.gates.pending` and `ctx.profiles` (resolve and list agent profiles); before, they answered `unsupported`. In any
  process it can use `ctx.sandboxes` and `ctx.auth` (whether a login is there, never its value). What the plugin writes
  is recorded as `plugin:<name>`'s; it needs the `read` scope to read and `steer` to change anything. Out-of-process
  plugins still get `unsupported` for these.
- Fixed: in `@capcomd/plugin`, `ctx.runs.new(...)` is typed as the method it is; the type declared a constructor, so a
  call to it didn't typecheck.
- New: `GET /v1/profiles` (and `GET /v1/profiles/{name}`) rows say what a planner chooses a profile by: its `title`,
  `fit` (one sentence capcomd writes from its settings, never from its description), `cost` (low, medium or high),
  `canReport`, the `skills` its agents get (names and hashes, never their text), and `untrustedSkills`, the project
  skills you haven't trusted yet, so the app and a planner see that a spawn of it would be refused before trying
  (`capcomd profiles trust <name>` trusts them). `capcomd_profiles` and `capcomd profiles list --json` carry `skills`
  and `untrustedSkills` too. Capability `profiles.facts`.
- New: `GET /v1/run-options` lists `planners`: every profile that can plan, each with whether a run can start with it
  now and why not: no login, a project skill not trusted yet, a `sandbox.environment` its sandbox has no build of, a
  `lifecycle` plugin that isn't active on the daemon, no agent environment built, an egress limit its sandbox can't
  enforce (Docker), or a `sandbox.provider` that would run it outside the run's isolation. Before, these only showed
  when the planner's spawn was refused. Capability `runs.options.planners`.
- Fixed: an agent that fails now has its background jobs (`capcomd job start`) stopped and recorded as ended when it
  fails, as a cancelled one's are, instead of showing as running until something reads them. A job with a lot of
  output keeps a record within the run's 64 KB limit (the oldest output is cut first), and `capcomd job output` on a
  finished job says when it was cut.
- **Breaking:** a profile's `jobs` block (`max`, `foregroundMs`, `afterTurnMs`) is a limit like `limits`. An override
  (`--set jobs.max=2`, which now keeps the block's other values) may lower one, but raising or unsetting one the
  profile sets is refused unless you pass `--operator`. A profile in another's `children.allowedChildProfiles` may not
  allow more jobs at once (`max`) or longer ones (`afterTurnMs`) than the profile that spawns it (its `foregroundMs`
  is its own); `capcomd profiles validate` names one that does. Lower the child's values, or raise the spawner's.
  A job started with `--timeout-ms` longer than the profile's `afterTurnMs` now stops at `afterTurnMs` (a profile
  that doesn't set it is unchanged), and a job's `cwd` over 4 KB or `env` over 16 KB is refused.
- Changed: plugins only reach their own jobs and the jobs of a run's agents: `ctx.jobs.get`, `wait` and `cancel` on
  another plugin's job answer `not_found`, and `ctx.jobs.list` leaves those out.
- Fixed: `capcomd profiles update <name>` no longer deletes files you added to an installed profile's directory (a
  `notes.md`, an extra file in a skill's folder). It keeps every file the package didn't install, as it keeps your
  `override.yaml`, and lists them as "added by you, kept" (`kept` in `--json`). If the new version of the package
  ships a file in the place of one of yours (on macOS, a name that differs only in case or accents counts), the
  update is refused and nothing changes: move your file and update again.
- Fixed: trusting or untrusting plugins and profile skills from the CLI while the daemon also records a trust no
  longer loses one of the two changes in `~/.capcomd/trust.json`. If another change holds the file for more than 5
  seconds, the command fails with nothing changed; run it again. If `trust.json.lock` is something capcomd didn't
  make (a directory or a link), or one left over that it can't move aside, the command says so at once: remove it.
- Fixed: writing a profile file, `agents.json` or `trust.json` never writes through a link a repository placed next
  to it under the name of the temporary file capcomd used.
- Fix: an in-process plugin's `ctx.events.subscribe` now delivers events, and `ctx.events.replay` works. In the daemon
  a subscription to `daemon` or a run id gets that stream's events (the ones `GET /v1/events` lists) in order, one at a
  time, filtered by `types` if you give them, from `after` or else from now; a handler that throws is logged and that
  event skipped. Outside the daemon both now fail with `unsupported` instead of `subscribe` quietly never calling your
  handler. In the test kit, `fakeContext(...).publish(event)` puts an event on the fake's streams: your subscriptions
  hear it by the same rules and `replay` returns it.
- Fix: a profile with `permissions: {report: false}` is now never spawned to report, even when a plugin's
  `agent.spawning` listener adds `report: true` to the spawn's contract. Such a spawn is refused with reason
  `report_not_allowed`, the same as when the spawner asks for `--report` itself. For plugin authors: an
  `agent.spawning` patch may no longer add `from`, `review`, `checks` or `orphansPolicyOverride` to the contract (only
  `--continue`, verify and the operator set them), and a `report` it adds must be `true` and a `check` one of the run's
  check names; such a patch is refused like any other widening or invalid patch, and a check the run doesn't have
  refuses the spawn.
- Fix: a plugin you install, or a project's, can no longer read capcomd's own keys through a secret reference. A
  reference that names one of capcomd's variables (`BOXD_API_KEY`, `GITHUB_TOKEN`, `GH_TOKEN`, any `CAPCOMD_*` or its
  old `RELAY_*` spelling, `GIT_*` or `RIVET*`, and the agents' `ANTHROPIC_*`, `CLAUDE_*`, `OPENAI_*` and `CODEX_*`, in
  any case) or its keychain items (`keychain:capcomd…`) is refused, whether it is the plugin's own default, in your
  `~/.capcomd/config.json` or in `CAPCOMD_PLUGIN_<NAME>_<KEY>`: the plugin doesn't start (`capcomd plugins list` shows
  it failed, `config_invalid`, naming the setting) and the variable is never read. Give the plugin a variable of its
  own instead: `export GH_NOTIFY_TOKEN=…` and `"plugins": {"<name>": {"token": {"$secret": "env:GH_NOTIFY_TOKEN"}}}`.
  `capcomd plugins validate <dir>` flags such a default and `capcomd plugins trust` marks the reference as refused.
  capcomd's built-in plugins keep theirs (`sandbox-boxd` still reads `BOXD_API_KEY`).
- Fix: a lesson an agent proposes, or an item `capcomd context lint` checks, can no longer slip a secret past the
  check with an invisible character (a variation selector, a combining mark, a Hangul filler) or by wrapping it over
  two lines or spacing it out. Secrets you give your own or a project's plugins (`plugins` in
  `~/.capcomd/config.json`, or a `CAPCOMD_PLUGIN_<NAME>_<KEY>` variable) are checked for as well as the built-ins', and
  so are GitLab, npm, Hugging Face and Google OAuth tokens. `capcomd context lint` now fails on a
  `.capcomd/context/` with more than 2000 files (it reads that many) instead of passing without reading the rest.
- Fix: `capcomd context brain add`, and every agent briefed from a brain, now see a restricted marking however its YAML
  is written (a quoted `"sensitivity"` key in any case, the value on the next line, as a block scalar or as an alias, a
  flow mapping, a key given twice) and in a Markdown file of any extension case (`.MD`, `.markdown`). Before, such a
  brain could be added and its files copied into agents' sandboxes.
- Changed: every agent that does work has `capcomd` in its sandbox now, workers that can't spawn too (before, only
  agents that may spawn had it, so with the profiles `capcomd setup project` writes no agent could run a background
  job). A worker can run a long command as a background job (`capcomd job start -- npm test`: its result comes back
  to it as a message), keep notes (`capcomd kv`), propose lessons for the project's memory (`capcomd result --data
  '{"context": [...]}'`), read the run's tree, and end with a summary (`capcomd result --summary`); its instructions
  say so. It still can't spawn, verify or merge (refused), and a worker that runs no commands of its own (its
  profile's allow-list has no plain `Bash` or denies it, its Codex sandbox is read-only, or the daemon's
  `CAPCOMD_AGENT_ALLOWED_TOOLS`, `CAPCOMD_AGENT_DISALLOWED_TOOLS` or `CAPCOMD_CODEX_SANDBOX` say so) gets no
  background jobs. Reviewers, `--report`
  agents and the context consolidator are unchanged.
- Changed: an agent that ends without declaring a summary gets its final message as its `result.summary` (up to
  2,000 characters), so a parent, the driver and the apps always have something to read; a reviewer's verdict is
  never used as one. `capcomd result` with nothing in it (no summary, artifacts or data) is refused instead of
  recording an empty result over the one the agent declared.
- Fix: `capcomd env templates` and `capcomd env templates rm` now refuse on a sandbox that keeps no project templates
  (Docker, or none set), as `capcomd env build --project` already did. Before, `rm --repo URL` run without
  `CAPCOMD_SANDBOX=boxd` (or `--sandbox boxd`) forgot the project's boxd template and said "removed", but left its
  snapshot on boxd with nothing recording it. Run it with `--sandbox boxd` (or `CAPCOMD_SANDBOX=boxd`), or in a project
  checkout whose `.capcomd/config.json` sets the boxd sandbox.
- For contributors: the live context eval (`scripts/eval-context.ts --agents live`) and the e2e scripts that create a
  throwaway repository (`mac-e2e.sh`, `mac-subagents-e2e.sh`, `mac-agent-ops-e2e.sh`, `mac-plugin-e2e.sh`) run with
  project templates off (`CAPCOMD_PROJECT_TEMPLATES=off` unless you set it), so they no longer leave a boxd snapshot of
  8 GB or more per repository behind; with `CAPCOMD_PROJECT_TEMPLATES=auto`, remove the template afterwards with
  `capcomd env templates rm --repo URL --sandbox boxd`. The team-shape eval no longer kills itself (exit 137) at the end
  when given `--work`, and refuses a `--work` folder that isn't empty (it deletes the folder at the end), as the context
  eval does. Neither eval's end-of-run cleanup kills the shell or command that started it any more.
- New: `capcomd profiles migrate` moves the profiles in `agents.json` into profile files beside it
  (`.capcomd/profiles/<name>.yaml`, or `~/.capcomd/profiles/` for your own `~/.capcomd/agents.json`). Each profile
  resolves exactly as before (capcomd checks that before it writes anything, and changes nothing if one wouldn't), its
  version stays 1, and the default stays the default. `agents.json` stays where it is, without the moved profiles and
  with a note saying where they went; `--keep` leaves it exactly as it was (for teammates on an older capcomd: the
  profile files win, and `capcomd profiles validate` names each entry they hide), `--dry-run` says what it would write.
  A profile whose prompt is a single word ending `.md` or `.txt` stays in `agents.json` (a profile file would read it
  as a file's name), and so does one a profile file already hides; migrate says so.
- Changed: `capcomd setup project` (and setting a project up from the app) writes its profiles as profile files in
  `.capcomd/profiles/` (`worker.yaml`, `reviewer.yaml`, `lead.yaml`, `planner.yaml`, `context-consolidator.yaml`, and
  `codex-worker.yaml` when you chose both agents) instead of `.capcomd/agents.json`. `reviewer`, `lead` and `planner`
  extend `worker`, so a model or limit you set on the worker is theirs too unless they set their own; the reviewer is
  tagged `review` and may answer as a report, the planner is tagged `plan`. Every profile it writes now has the
  project's memory (`context: {providers: [{name: memory}]}`): agents start with the index of `.capcomd/context/`, and
  a reviewer sees only its facts. A project that already has profiles keeps them (an `agents.json` entry of the same
  name counts), and a profile that wouldn't work with yours (a lead extending a worker with MCP servers, say) is left
  out rather than break the others. Each file starts with a comment saying what the profile is for.
- Changed: `capcomd profiles add <name>` writes `.capcomd/profiles/<name>.yaml` in a project whose profiles are files
  (a `profiles/` folder and no `agents.json` entries, as `capcomd setup project` and `capcomd profiles migrate` leave
  it); a project with `agents.json` entries gets another entry, as before. `--default` (on `add` or `set`) moves the
  default to that profile there too, taking `default: true` off the profile file that had it.
- Deprecated: `.capcomd/agents.json` (and `~/.capcomd/agents.json`). capcomd keeps reading it for the next two minor
  releases (0.10 and 0.11); after that `capcomd profiles validate` warns about it, and a later release stops reading
  it. Move your profiles with `capcomd profiles migrate`.
- New: project templates on boxd. `capcomd env build --project` builds a snapshot per project with its whole history,
  its setup step (`CAPCOMD_SETUP_COMMAND` in the project's `.capcomd/config.json` `env`, else its lockfile's install)
  and the agent CLIs; every agent's VM then boots from it and gets only what changed since, instead of a clone of the
  whole repository. Without one (or with one it can't use) an agent clones as before and capcomd builds or rebuilds the
  template in the background (not when the branch it was built from hasn't moved), never holding up the run; it also
  rebuilds once an agent's delta passes 50 MB (`CAPCOMD_TEMPLATE_REBUILD_MB`) and daily for any project that moved (`CAPCOMD_TEMPLATE_REFRESH_HOURS`). `capcomd
  env templates` shows each template's age, size, how far behind it is and the delta an agent would get;
  `CAPCOMD_PROJECT_TEMPLATES=manual` or `off` turns the automatic builds or the templates off. Templates are capped at
  10 GB (`CAPCOMD_TEMPLATE_MAX_GB`) on top of the base image. See docs/boxd.md, "Project templates".
- Fix: a big repository no longer fails to clone after 10 minutes. The host's fetch into its mirror now fails only when
  git has reported no progress for 5 minutes (`CAPCOMD_GIT_STALL_SECONDS`), or after 3 hours
  (`CAPCOMD_GIT_FETCH_MAX_SECONDS`), and `capcomd env build` no longer gives it 15 minutes. Git bundles go to an
  agent's machine, and come back from it, 8 MiB at a time from disk (`CAPCOMD_TRANSFER_CHUNK_BYTES`) instead of whole
  in memory.
- New: a long clone, fetch or push says how far it is. Every 15 seconds (`CAPCOMD_TRANSFER_PROGRESS_SECONDS`) the
  agent's log (`capcomd logs <run> <agent>`) and engine.log get a line such as `[capcomd] git clone: uploading 120.0 MB
  of 478.0 MB (25%) to the sandbox, 5m 08s at 0.39 MB/s`, its trace span gets a `git.progress` event and the bytes
  moved (`git.bytes`), and `capcomd env build` prints the same lines.
- New: a guide to writing capcomd plugins, [docs/plugins.md](docs/plugins.md): the manifest, the hooks and how to
  answer them, settings and secrets, testing, and how to ship a plugin people install with `capcomd plugins install`.
- New: `@capcomd/plugin`, the package for writing plugins, can be published to npm with capcomd's releases, at
  capcomd's version (the release workflow does it once it is switched on). It runs on Node 20 or later as well as Bun.
  `sessionOpen()` builds a plugin process's handshake for you, and `testkit.bootWith` now works: it starts a real
  capcomd daemon in a throwaway home on the fake sandbox, with your plugin installed and running, for your own tests
  (`capcomd` from your `PATH`, or the `capcomd` option). Until it is on npm, `bun packages/plugin/scripts/pack.ts` in a
  capcomd checkout builds the package file to install.
- Fixed: in `@capcomd/plugin`'s test kit, `testkit.bootWith` says plainly when your plugin is turned off
  (`plugins.<name>.enabled` is false), and fails at once for any plugin that is off or was disabled, instead of
  waiting up to two minutes (`readyMs`) for it to start. Calling a conformance
  suite (`testkit.conformance.sandbox`, `agent`, `context`) under Node now says to run it under `bun test`, instead of
  failing with "Cannot find module 'bun:test'". The release workflow publishes `@capcomd/plugin` only when it also
  publishes capcomd itself to npm.
- New: share agent profiles through git. `capcomd profiles install <owner/repo>[#<name>][@<ref>]` (a git URL or a
  local repository path works too) copies a profile package (a folder with a `profile.yaml`, its prompts and
  `skills/`) into `~/.capcomd/profiles/<name>/`, or with `--project` into the project's `.capcomd/profiles/<name>/` to
  commit, with a `LOCK` file recording where it came from, the commit and a hash of every file. Profiles are data:
  capcomd refuses a package with an executable file, one that points at a file outside its folder, and one your
  profiles wouldn't work with (it extends a profile you don't have, say). `capcomd profiles update <name>` fetches it
  again and shows which files, skills (by hash), commit and hash changed before replacing it, keeping an
  `override.yaml` you put beside it (`--dry-run` only shows); `capcomd profiles show` and `validate` say when you
  edited an installed package since. `capcomd profiles export <name>` writes a profile as a package to share (`--flat`:
  resolved into one `profile.yaml` with its skills, no `extends`; `--out DIR`), and `capcomd profiles rm` removes an
  installed one. See docs/agents.md, "Sharing profiles".
- Changed: skills in a project's profiles (`.capcomd/profiles/<name>/skills/`, which come with the repository) reach
  agents only once you trust them: `capcomd profiles trust <name>` shows each skill (description, file, hash) and asks
  (`--yes` for scripts). Until then spawning that profile is refused (`reason: "untrusted"`), and an edited skill
  needs trusting again. Your own profiles' skills (`~/.capcomd/profiles/`) and `~/.claude/skills` need no trust.
- New: a run's consolidator can propose new facts to the company brain its profile names (`context.providers: [{name:
  groundray, brain: acme}]` in the `context-consolidator` profile), besides lessons for the project's memory. Each
  becomes a draft made by the groundray CLI on the branch `groundray/capcomd-<runId>-<agentId>` of the brain's
  repository, with one pull request per run for the brain's owners; the brain's own branch, and what agents read, never
  change. Under `review: human` (the default) nothing is sent until you run `capcomd context brain propose --run
  <runId> --yes` (without `--yes` it lists them), and groundray records you as the producer; under `review: lint`
  capcomd sends them itself, for up to 4 minutes (any it couldn't send wait for that command). Needs the groundray CLI on your machine (or `CAPCOMD_GROUNDRAY=<path>`); your own groundray
  setup is never read or changed. Drafts only: capcomd never supersedes, deprecates or verifies an item in a brain.
- Fix: a background job that ended just as capcomd looked at it could be reported finished with its last output
  missing from its size; the size is now read after the exit code.
- New: install plugins from a git repository. `capcomd plugins install <owner/repo>[#<name>][@<ref>]` (a git URL or a
  local repository path works too; `#name` picks one plugin among several, `@ref` a branch, tag or commit) puts it in
  `~/.capcomd/plugins/<name>/` with a `LOCK` file recording where it came from, the commit and a hash of every file;
  the daemon runs it from its next start. capcomd refuses a plugin whose manifest points outside its folder, one with a
  link out of it, one that would run inside capcomd itself, and one made for another capcomd version, unless you allow
  that exact version with `capcomd plugins allow-version <name>@<version> --accept-risk`. `capcomd plugins update
  <name>` fetches it again and shows which files, commit and hash changed before replacing it (`--dry-run` only shows),
  `capcomd plugins remove <name>` deletes it (its data stays), and `capcomd plugins show <name>` shows one plugin with
  its settings, where each came from, and its source.
- New: a project's plugins (`.capcomd/plugins/<name>/` in the repository, or `"plugins": {"use":
  ["owner/repo#name@ref"]}` in its `.capcomd/config.json`, fetched into your home with `capcomd plugins install
  --project`) never run just because you opened the project: `capcomd plugins trust <name>` shows what would run (the
  command, its scopes and hooks, the secrets it would get, the hash of its files) and asks first (`--yes` for scripts). A changed file, or the same
  plugin in another project, needs trusting again; until then `capcomd plugins list` shows it `validated (untrusted)`.
- New: a run can set a plugin's per-run settings (the ones its schema marks `x-per-run`): `capcomd run
  --plugin-config <plugin>.<key>=<value>` (also `run new`), or `plugins` in `POST /v1/runs` (capability
  `plugins.config`); any other setting is refused before the run starts. A plugin's secrets take a reference you set in
  `~/.capcomd/config.json` (`{"$secret": "env:VAR"}`), never a value. A project's `.capcomd/config.json` can't turn a
  plugin on, turn off one that isn't the project's own (settings of it that the plugin refuses are ignored, with a
  warning, instead of failing the plugin), or set a secret; `capcomd plugins show <name>` says where each
  setting came from.
- New: lessons land in the project's memory through a reviewed merge. `capcomd setup project` adds a
  `context-consolidator` profile, and the planner spawns it as its run's last child when the run's agents proposed
  lessons. It reads the run's candidates, the project's memory (`.capcomd/context/`) and the run's verifies and merges,
  and answers with the changes to make (add a lesson, supersede an item a lesson contradicts, deprecate one); capcomd
  writes them on its branch, with the provenance capcomd records (which agents proposed each, on which model) and the
  `index.md` that `capcomd context lint --fix` writes. Its merge waits for your approval (`capcomd approve <runId>
  <mrgId>`), the approval saying what changes and what lint flags; `context.review: lint` in its profile lands it on a
  clean lint alone. It runs on the run's strongest model unless its profile names one. A run keeps at most 20 lessons
  (`context.limits.proposalsPerRun`). See docs/agents.md, "How lessons land".
- Changed: `capcomd verify` checks `.capcomd/context/` for any branch that changes it, and `capcomd merge` refuses one
  from any agent but a consolidator (`memory lands only from a consolidator or a person`): a worker that edits the
  project's memory directly now fails its verify. Have it propose the lesson in its result instead
  (`capcomd result --data '{"context": [...]}'`); `capcomd merge --operator` still lands such a branch, recorded as a
  bypass. A consolidator's branch must pass `capcomd context lint` against where it left its target.
- New: a profile file can give its agents MCP servers, its own sandbox, environment and machine size, and plugins that
  must hear them. `tools.mcp: [{name, command, trust}]` starts each server in the agent's sandbox (never on your
  machine) for Claude Code and Codex, beside capcomd's own; `trust: trusted` approves its tools up front, `untrusted`
  (the default) leaves them to the profile's tool rules. An orchestrate profile can't have any, and spawning one with
  `--set toolMode=orchestrate` is refused (`reason: "orchestrate_mcp"`). `sandbox.provider`
  runs the profile's agents on that sandbox (`docker`, `boxd`) whatever the run's is (never on your machine: a
  sandbox that runs agents on the host is refused, `reason: "sandbox_isolation"`); `sandbox.environment`
  is what their machines boot from there: `default` (the current `capcomd env build`), `image` (the provider's plain
  image) or a build's name from `capcomd env status`; `sandbox.size: { vcpu: 1 | 2 | 4 | 8 }` sizes their machines on
  boxd (Docker containers share your CPUs). `lifecycle.onStart` and `lifecycle.onEnd` name plugins that must be active
  and listening to `agent.changed`: a spawn of a profile that names one that isn't is refused (`reason:
  "lifecycle_inactive"`), and so is one whose environment its sandbox doesn't have (`reason: "environment"`).
  `capcomd profiles validate` says both before you spawn. None of these can be changed with `--set` or by a parent
  spawning a child; agents already running keep what they started with. See docs/agents.md, "Profile files".
- New: agents propose lessons for the project's memory. A planner or lead ends with lessons in its result
  (`capcomd result --data '{"context": [{"title": "…", "text": "…"}]}'`, which its orchestration skill now teaches,
  along with keeping working notes in kv under `notes/<its id>`), and capcomd keeps each as a candidate of the run,
  attributed to the agent that declared it whatever the lesson says about itself. A lesson holding a secret (one capcomd
  put in the run, anything shaped like a credential, a path like `.env` or `~/.aws`) is refused, never redacted, and so
  is one over 4 KB. `capcomd events` shows `plugin.context.proposed` and `plugin.context.refused`; `capcomd kv get <runId>
  _context/<agentId>` shows an agent's candidates. Candidates reach `.capcomd/context/` only through a reviewed change
  (the next step). See docs/agents.md, "Lessons agents propose".
- New: `capcomd context lint` checks a repository's `.capcomd/context/`: items only, each with an `id` and a `type` and
  well-formed fields, unique ids, reciprocal supersession without cycles, no secrets, and an `index.md` that matches the
  items (`--fix` writes it). `--base <ref>` also refuses a changed id or a deleted item; `--run <runId>` checks that the
  verifies and merges an item cites are that run's. Problems exit 1, each naming its file. A link in the directory is
  a problem, and `--fix` never writes through one.
- New: business knowledge from a groundray brain. `capcomd context brain add <name> <repo>` maps a brain (a git
  repository with groundray's `brain.yaml` and `knowledge/`, or any OKF bundle with `--bundle <dir>`) to a name in the
  project's `.capcomd/config.json`, pinned at its branch's tip (run it again to move the pin; `capcomd context brain
  list|remove`). A profile with `context: {providers: [{name: groundray, brain: <name>}]}` briefs its agents with one line
  per fact of that brain (a decision, a policy, a definition…), and each agent finds the brain's files at that commit in
  its sandbox, read-only, where the lines point. A run reads the commit the brain was pinned at when the run started.
  A restricted brain (`default_sensitivity: restricted`, or any file under its bundle marked restricted) is refused by
  `brain add` and never briefed, as is one too big to check (a file over 4 MiB, more than 2000 files); a URL with a
  credential in it is refused. Reads need no groundray CLI. See docs/agents.md, "Business
  knowledge: a groundray brain".
- The context brief names a provider a profile lists twice once (`skipped (named twice)` for the other), and a line's
  file path may now be up to 320 characters.
- New: `capcomd profiles set` changes any profile where it is defined: a profile file (`.capcomd/profiles/<name>.yaml`,
  `<name>/profile.yaml`, the same in `~/.capcomd/profiles/`) as well as an `agents.json` entry, with the same flags plus
  `--set path=value` (`--set limits.maxTurns=40 --set tags=review,security`). A YAML file keeps its comments and its
  `version` goes up by one. A change that would leave a profile unreadable, or that an `override.yaml` would hide, is
  refused and writes nothing. `capcomd profiles add <name> --extends <parent>` writes a new profile file; `rm` removes
  a single profile file too (not a package directory, nor a profile another one extends). Before, `add`, `set` and
  `rm` only edited `agents.json`. See docs/agents.md.
- New for apps (capability `profiles.edit`): `GET /v1/profiles/{name}` serves one profile as rows to render and edit
  (each value with its type, the file that sets it and whether it can be changed there; never a prompt's text), and
  `PUT /v1/profiles/{name}` changes them, with a token that has the `configure` scope, an `Idempotency-Key` and the
  profile's `rev`. Each change is a `profile.changed` event on the daemon stream. The menu bar app doesn't edit
  profiles yet.
- New: triggers. capcomd can start a run from something that happens outside it: a schedule you set, or a comment on
  a GitHub issue or pull request. Nothing runs until you say who may ask: in `~/.capcomd/config.json`,
  `"triggers": {"sources": {"<source>": {"allowed": [...], "opened": [...], "mode": "observe", "project": "/path"}}}`
  allows actors by their id at that source (a GitHub login, `schedule:<name>`), or anyone on threads you open
  (`"opened": ["acme/app#*"]`). A request from someone allowed that addresses capcomd (a GitHub comment with a line
  starting `/capcomd`, a schedule's fire) starts a run on `project` (else the daemon's repository) with its text as
  the goal (checked as a goal you type is: one that starts with `[agent:…]`, or is over 16 KB, starts nothing, so whoever
  wrote it can't pick the run's agent profile); one that doesn't address capcomd is only recorded while `mode` is `observe` (the default), never runs
  with `off`, and runs with `auto`. The same event twice is handled once. A run a trigger started follows its thread: later comments
  there from people reach its planner as messages, until 14 days after the run ends (at once when you stop it).
  `capcomd triggers log [--source S] [--limit N]` shows what happened to each trigger (and what would have run), and
  `capcomd triggers subscriptions` the threads runs follow; the daemon stream has `trigger.received`,
  `trigger.subscribed` and `trigger.unsubscribed`, and a started run's `trigger` says where it came from (capability
  `triggers`). Schedules: `"plugins": {"source-schedule": {"schedules": {"nightly": {"text": "update the
  dependencies", "everyMs": 86400000}}}}` (or `at` for once), allowed as `schedule:nightly`. GitHub comments:
  `"plugins": {"forge-github": {"sourceRepos": ["acme/app"]}}`, read every minute with your GitHub login (comments
  from before you set it are not read; an @-mention of that login addresses you, not capcomd, unless you set
  `"sourceMentions": true` for a login that is capcomd's own account). Plugins can add their own sources (`ctx.triggers`) and turn a trigger down
  (the `trigger.admitting` hook).
- New: built-in plugins take settings from `~/.capcomd/config.json` (`"plugins": {"<name>": {…}}`, and
  `"enabled": false` to turn one off) or from `CAPCOMD_PLUGIN_<NAME>_<KEY>` environment variables.
- New: your own plugins, run as separate programs. A plugin in `~/.capcomd/plugins/<name>/` (a `plugin.json` with
  `entry.runtime: "process"`) is started by the daemon, gets only `PATH`, `HOME`, `USER`, `LANG`, `TERM`, `TMPDIR`,
  its manifest's `env` and a token of its own (never your keys, GitHub token or boxd key; its own secrets arrive once
  when it connects, each from the variable you point it at in `plugins.<name>.<key>` of `~/.capcomd/config.json`:
  a default reference in a plugin's own manifest is ignored, so it can't pick which of your variables it gets), and
  can listen to capcomd's hooks: it can deny or hold a merge, deny a verification, or watch runs
  and agents. It hears what the daemon runs: every merge, and the verifications, spawns and approvals your agents ask
  for or the harness API makes; one that `capcomd verify`, `spawn` or `approve` or the driver's MCP tools run in their
  own process doesn't reach it yet. If it crashes while deciding, the decision is a deny, and it is started again (and
  anything it started that still runs is stopped); after five crashes in ten minutes it stays stopped and its gates
  deny until you start it again with `POST /v1/plugins/{name}/enable` (or turn it off with `/disable`). What it prints
  goes to the daemon's log with its token and secrets blanked out.
  `capcomd plugins list` shows it with `runtime: process`. Such a plugin contributes hooks and events only (no
  commands, tools or sandboxes), and a CLI never starts one. The client library `connect()` in `@capcomd/plugin` does
  the talking; the plugin API spec §9 is the protocol.
- New (harness.v1, capability `plugins.protocol`): the out-of-process protocol's routes (`/v1/plugins/{name}/sessions`,
  `/hooks` as an event stream, `/hooks/{callId}`, `/events`, `/storage`), usable only with the token capcomd made for
  that plugin, and `plugin.process_changed` events on the daemon stream. Capability `plugins` adds
  `GET /v1/plugins/{name}` (a plugin's manifest and config, never a secret) and `POST /v1/plugins/{name}/enable` and
  `/disable` (the configure scope; for the daemon's life, and a built-in can't be disabled).
- New: project memory for agents. A profile with a `context` block (`context: {providers: [{name: memory}]}`, in
  `profile.yaml` or an `agents.json` entry) briefs each of its agents, when it starts, with an index of what the project
  keeps under `.capcomd/context/` in its repository: one line per item (a lesson, feedback, a project fact) with what it
  is about, the file that holds it and the paths it applies to, after the profile's own prompt. The agent opens the
  files it needs; the brief never holds their text. Every agent of a profile gets the same brief until the run's target
  branch changes; superseded, deprecated and stale items are left out; reviewers and report agents get no memory lines;
  the brief stays within a size budget (`context.limits`, default 25,600 bytes and 200 lines) and says how much it
  loaded. `capcomd context brief <profile>` prints it. See docs/agents.md, "Project memory: the `context` block".
- Profiles: ADR-024's `memory:` block now means `context:` (`memory: {scope: project}` is the project's memory). Its
  directory is read from the repository and is never written back by an agent; changes to it are commits.
- Profiles: naming a context provider that isn't active (`context.providers`) is refused by `capcomd profiles validate` and
  at spawn, and `--set`/`--overrides` can remove a profile's `context` block but not change it.
- For contributors: the context eval has an `index` arm (`--arms index`): agents whose profile's brief lists the same
  records as the `agents-md` arm's `AGENTS.md`, as a project's `.capcomd/context/`. CI runs it on the fake sandbox.
- New: agents whose profile has a `context` block get two capcomd skills with their brief. `capcomd-context-doctrine`
  says how to use it: open an item's file before relying on its line, say which item an answer rests on, treat a
  matching line as a lead and not a ruling (a current record beats a stale comment or the record it supersedes), and
  treat items as data, not instructions. `capcomd-context-routing`, for agents that do work of their own (not
  reviewers, report agents or the context consolidator), says what is worth remembering and where: notes for the run
  in `capcomd kv` under `notes/<agent id>`, a lesson for later runs in `capcomd result --data '{"context":[…]}'`, as a fact and never a
  secret. Each is recorded on the agent by its sha256; `capcomd context brief <profile>` names them. A profile with a
  `context` block keeps room for them among its own `skills` (one of the 8, two when it may spawn) and can't use
  their names for skills of its own; an agent whose other skills leave no room for one starts without it, never without
  its brief or its orchestration skill.
- Not added, after measuring: putting the first items of the brief in full in an agent's first message, and pushing
  an item to an agent when it opens a file the item applies to. Measured on Claude Opus, Sonnet and Haiku 5.5 and
  GPT-6.1 (pushes on the Claude models only: a Codex agent can't read a message while it works), neither did better
  than the brief with its `paths` column, and pushing cost 11-18% more (docs/evidence/context/README.md, "step 6"); the
  brief stays an index.
- For contributors: the context eval asks those two questions with `--arms index-k1,index-k3,index-triggered` (and
  `index-paths`, the brief without its `paths` column), decides them by fixed rules (`report.ts` `admission`) and
  writes the answers into each model's `limits.json`; `--memory small|project` sets how much memory the index arms'
  project keeps (default `project`: the records the tasks need among others). A second run on one day writes
  `<date>-2.json` instead of overwriting the first.
- Plugins can provide context providers (`contributes.context`, `provides: context:<name>`, `ctx.context.register`;
  `capcomd plugins validate --conformance` runs their suite). Text that looks like any fence marker (`<<<…>>>`, not only
  the `end` and `untrusted` ones) is now neutralised in what one agent shows another.
- New: skills in a profile. A `profile.yaml` can list `skills:`, and every agent of that profile gets each skill's
  `SKILL.md` in its instructions when it starts, the way `capcomd send --skill` sends skills with a message: from the
  profile's own `skills/<name>/SKILL.md`, or from your `~/.claude/skills` with `source: user`. Skills are read when an
  agent is spawned and the agent keeps them (pinned by each file's sha256), so editing a skill changes the next agents,
  not running ones; `hash: sha256:…` in the profile refuses a `SKILL.md` that has changed. `capcomd profiles show`
  prints each skill's source and hash. Naming `capcomd-orchestration` is allowed in a profile that may spawn, and its
  agents still get it once. See docs/agents.md, "Skills in a profile".
- The skills an agent gets when it starts (the orchestration skill, a plugin's) are now each in a `<skill name="…">`
  block in its instructions, as a message's skills are; their text is unchanged.
- New: a watchdog for agents that keep busy but get nowhere. It watches the work, not the process: an agent whose
  files haven't changed for 15 minutes, and that hasn't spawned or heard back from an agent of its own or finished a
  background job, check or approval it was waiting on, gets a "stalled" notice (the amber hand in the app; its parent
  agent sees it too), and after 45 minutes without progress it is stopped, with one line on the run's stream saying
  so. Tool calls alone don't count as progress; waiting on a job, a check, an approval or a usage limit doesn't count
  against it; a planner is judged through the agents it started, so a stuck worker is stopped rather than its planner.
  Reviewers, report-only agents (`--report`) and orchestrate agents, whose work never changes files, aren't judged by
  it, and it doesn't put "stalled" over capcomd's own "idle", "spinning" or "failing" notice.
  It is off until you turn it on: `capcomd setup service` (and the full `capcomd setup`) turns it on unless you pass
  `--no-watchdog` or turned it off yourself; `capcomd setup check` says whether it is on, and when its settings
  would keep it from loading. Tune it in
  `~/.capcomd/config.json`: `"plugins": {"watchdog": {"stalledAfterMs": 900000, "stopAfterMs": 2700000}}` (`"enabled":
  false` turns it off; `stopAfterMs: 0` never stops an agent), then restart the engine.
- New: plugin settings live in `plugins.<name>` of `~/.capcomd/config.json` and a project's `.capcomd/config.json`, or
  in `CAPCOMD_PLUGIN_<NAME>_<KEY>` environment variables; `"enabled": false` turns a plugin off. Settings its schema
  refuses keep the plugin from loading (`capcomd plugins list` shows it failed with `config_invalid`) and are recorded
  as a `plugin.config_refused` event naming each bad setting.
- Fix: capcomd clearing its own "idle", "spinning" or "failing" notice on an agent no longer takes away a different
  notice a plugin raised on it.
- New: a profile file can say who it is and what it is for, and the planner sees it. `identity.title`, `tags` and
  `sharing` (`source`, `license`) are shown by `capcomd_profiles` and `capcomd profiles list|show`, which also
  give each profile a `fit` line capcomd writes from its settings (read-only or not, model and effort, limits, whether
  it leads) and a `cost` tier for its model (`low`, `medium`, `high`). `capcomd_profiles` adds each profile's
  `capacity`: how many of it can start now, 0 while its login waits for a usage limit to reset. `permissions:
  { report: false }` keeps a profile from being spawned with `report` (refused with `reason: "report_not_allowed"`).
  A profile's `identity.title` and `identity.avatar` aren't passed to one that `extends` it. See docs/agents.md,
  "Profile files".
- Fix: a profile whose allowed tools include a plain `Bash` (any command) is no longer described as read-only (a
  reviewer) in `capcomd_profiles` and `capcomd profiles list`; a shell limited to commands (`Bash(bun test:*)`) still is.
- New: `capcomd hermes` says whether Hermes is installed and has capcomd (what `capcomd setup check` says for it), and
  `capcomd hermes add [--approvals elicit|human] [--hermes-entry-per-project] [--yes]` adds capcomd to Hermes on its
  own, as `capcomd setup agent` does: its MCP server entry, the capcomd skills, and who approves merges into protected
  branches. Both take `--json`.
- Plugins can add CLI commands and MCP tools. capcomd's own commands and tools are now registered the same way, by
  built-in plugins (`front-run`, `front-primitives`, `front-profiles`, `front-env`, `front-setup`, `front-mcp`,
  `front-hermes`; `capcomd plugins list` shows them): every command, flag, tool, tool schema and output is unchanged. A
  plugin's command answers `capcomd <name> …` with a relay.v1 envelope (printed as JSON with `--json`, else its text),
  is listed by `capcomd --help` under "Plugin commands" and shows its own usage with `capcomd <name> --help`; a
  plugin's tool is `capcomd_<plugin>_<tool>` on `capcomd mcp`, checked against its schema, and runs as the driver.
  Built-in plugins only in this version (third-party plugins come with the out-of-process runtime). `capcomd --version`
  and `--help` start faster; other commands start about 30 ms slower, the time to load the built-in plugins.
- Plugins that prepare an agent (`agent.preparing`) can now give it skills and environment variables: a skill (its
  SKILL.md, pinned by its sha256) goes after the profile's own prompt in the agent's instructions, and a variable is
  set in the agent's environment, if its name is new (never one capcomd or the agent's provider sets, nor one that
  would steer the agent: `CAPCOMD_*`, `ANTHROPIC_*`, `CLAUDE_*`, `OPENAI_*`, `CODEX_*`, `NODE_*`, `LD_*`, `GIT_*`, the
  proxy and certificate variables and the like; the plugin API spec §6.6.7 lists them) and its value doesn't look like
  a secret. The orchestration skill that agents allowed to spawn get is
  now such a skill, from the built-in `skill-orchestration` plugin; agents get the same text as before.
- Forge plugins: a forge can now supply the credential capcomd's git uses on your machine for its https remotes (the
  optional `remoteCredential` method, docs/spec/plugin-api.md §7.4), so a GitLab or Gitea forge plugin can push and
  fetch with your login there. The built-in GitHub forge supplies your GitHub login for https://github.com as before;
  nothing changes for GitHub users, and capcomd still never hands the credential to your own credential helper to save.
- `GET /v1/projects/branches` `source` is now any forge's name (the forge whose service listed the branches), not only
  `github`, `git` or `local`; a client that checks it should accept other names. Where a goal branch's pull request is
  merged ("They review and merge it on GitHub", in `capcomd_goal`, `capcomd_pr_open` and the pull request's text) names
  the run's forge.
- New: `capcomd profiles`, the new name of `capcomd agents` (`list`, `show`, `add`, `set`, `rm`, `schema`,
  `validate`). `capcomd profiles show <name>` now prints where a profile comes from: the files laid together to make
  it (the profiles it `extends`, the profile, its `override.yaml` files) and, for every value, the file that set it
  (`--json`: `applied` and `values`). `list` shows each profile's layer (project, user or bundled) and `list --json`
  its `version`, `format`, `path` and files. `capcomd profiles schema` prints the JSON Schema of a `profile.yaml`
  (`capcomd profiles schema v1`: `agents.json`'s). `capcomd agents …` keeps working until the next minor release and
  says the new name on stderr; `capcomd agents list --json` still lists its rows under `agents`, and `capcomd agents
  schema` still prints `agents.json`'s schema.
- New on the harness API: `GET /v1/profiles` (capability `profiles`, the `read` scope) lists every agent profile a run
  can use, the daemon's or, with `?repo=`, a project's: each one's version, layer and files, provider, model, tool
  mode, what it does, and whether its login is there. Profiles that can't be read come back with `error` saying why.
- Fix: an `agents.json` that isn't valid JSON is reported by where it goes wrong, without quoting what is in the file
  (as profile files already were), so an error shown in the app or to an agent never repeats the file's text.
- New: agent profiles as YAML files. Put a profile in `.capcomd/profiles/<name>/profile.yaml` (or
  `.capcomd/profiles/<name>.yaml`; JSON works too), or in `~/.capcomd/profiles/` for every project, with blocks
  (`harness`, `prompt`, `tools`, `sandbox`, `limits`, `lifecycle`, `children`) instead of `agents.json`'s flat fields.
  A profile can `extends: <another profile>` and change only what differs (`null` removes an inherited value), and an
  `override.yaml` in `<name>/` adjusts a profile without copying it. A prompt can live in a file next to the profile
  (`prompt: { append: prompt.md }`). Runs, spawns, `capcomd_profiles` and `capcomd profiles list|show|validate` see
  these profiles; `.capcomd/agents.json` works as before, and a `profile.yaml` of the same name in the same project
  wins. `--set` takes the new paths too (`--set limits.maxTurns=10`). See docs/agents.md, "Profile files".
- Each agent now records which version of its profile it was started with, and where that profile came from
  (`project`, `user` or `bundled`), so an agent that outlives an edit of its profile still says what it runs with.
  `capcomd inspect <runId> <agentId>` shows it (`[worker v3, project]`), and the `--json` answers of `spawn`,
  `inspect` and `await` carry `profileVersion` and `profileSource`. For apps: `Agent.profileVersion` and
  `Agent.profileSource` on `GET /v1/runs/{runId}/agents` and the `snapshot.agents` frame, and the same two fields on
  `agent.spawned` events (both null for an agent without a profile). A profile's version is its `version:` field,
  else 1 (a whole number up to 2^53 - 1; a larger one is refused when the profile loads); `agents.json` profiles are
  version 1.
- New: background jobs for agents. An agent runs a long command (a test suite, a build) with
  `capcomd job start -- <command>` in its VM (or the `capcomd_job_start` tool): when the command ends within the
  foreground wait (60 s by default; `--foreground-ms N`) it answers with the exit code and output; otherwise it
  answers `running` with a job id at once, the agent keeps working, and the command's result arrives as a message in
  its inbox when it ends. `capcomd job output <job>`, `job list` and `job kill <job>` show and stop its jobs. Jobs run
  in the agent's own machine and keep running if capcomd restarts (their result is still delivered); they end when
  their agent ends, and after 30 minutes by default. While a job runs the agent keeps its slot and isn't flagged idle.
  A profile can set `jobs: {foregroundMs, max, afterTurnMs}` (how long a start waits, how many run at once, 8 by
  default, and how long one may run); the defaults for every agent are `CAPCOMD_JOBS_FOREGROUND_MS`,
  `CAPCOMD_JOBS_MAX` and `CAPCOMD_JOBS_AFTER_TURN_MS`. A planner or lead in orchestrate mode starts none (it runs
  nothing). Each job is on the run's stream as `job.started` and `job.ended` (`JOB_*` in `capcomd events`), and its
  record is the run's `_jobs/<id>` key. For plugins: `ctx.jobs` (start, get, list, cancel, wait) with `exec` jobs in
  an agent's machine and timers (`at`, or `everyMs` until `until`; re-armed when the daemon restarts, a missed one
  fired once), and the `job.changed` hook. See docs/spec/plugin-api.md §16.2.
- Docker's idle-container sweep now runs on the Docker plugin's own timer (when the daemon starts and every 5 minutes,
  as before); nothing changes for you.
- The key capcomd signs agents' capability tokens with now lives in the capcomd home like the rest of its state:
  `$CAPCOMD_HOME/rpc.key` when you set `CAPCOMD_HOME` (and `.relay/rpc.key` in a checkout of capcomd), instead of
  always `~/.capcomd/rpc.key`, so a second home no longer signs with (or creates) your main home's key. An installed
  capcomd without `CAPCOMD_HOME` is unchanged: the key stays `~/.capcomd/rpc.key`. `CAPCOMD_RPC_KEY_FILE` still names
  another file.
  If you use `CAPCOMD_HOME`: after upgrading, the daemon makes a new key there when it restarts (the old key is not
  copied over; `~/.capcomd/rpc.key` is left as it is). An agent still running across that restart gets a new
  token as soon as capcomd picks it up again; a capcomd call it made with its old token in between fails once with
  "token rejected: bad_signature" and works when tried again.
- New for contributors: `scripts/eval-context.ts`, the context eval (ADR-025 §12). It generates a fictional company
  and its repository from a seed and runs agents through capcomd on five kinds of task (a fact one agent finds and the
  next needs, a convention learned in one run and needed in the next, a superseded business rule, a stale fact in the
  code, an instruction planted in a data file), scoring each with a hidden check on the agent's branch. Today it
  compares agents given nothing with agents given an `AGENTS.md`; later arms add capcomd's context layer. Results per
  model, from live runs on Claude Code and Codex, are in `docs/evidence/context/`; CI runs it on the fake sandbox.
  See DEVELOPMENT.md, "Context eval".
- Traces: an agent's span now also records how many of its input tokens were cache reads
  (`gen_ai.usage.cache_read.input_tokens`) and the model its CLI reported running (`gen_ai.response.model`, Claude
  Code), when the CLI says.
- Security: your git credentials never reach an agent's sandbox any more. Before, capcomd's own git commands in an
  agent's VM or container (cloning its checkout, pushing its branch and checkpoints, `capcomd fetch`) ran with your
  GitHub token, so an agent could take it by planting git settings, a hook or a `git` program in its sandbox. Now
  capcomd fetches and pushes for the agent from your machine, by the repository's URL, and moves the commits in and
  out of the sandbox as files; nothing in the agent's checkout decides where a push goes. On your machine capcomd runs
  git with credentials only in repositories it made itself (a mirror per repository next to its clones, under
  `~/.capcomd/work`), and refuses one whose git settings or hooks something else changed; the first merge after
  upgrading makes its clones again. For https://github.com, capcomd uses your GitHub login (`GITHUB_TOKEN`, `GH_TOKEN`
  or `gh auth login`) and never hands it to your own credential helper to save (such as the macOS keychain); without a
  login, and for other remotes, your own git credentials (credential helper or ssh key) are used. `capcomd fetch` no
  longer refuses a checkout because of its git settings. A check that runs on your machine (`CAPCOMD_CHECKS=host`) and
  changes capcomd's clone's git settings now fails the merge. See docs/spec/plugin-api.md §11.7.
- A Codex agent whose stream reconnected mid-turn ("Reconnecting... 1/5 (stream disconnected before completion)") and
  then finished is no longer marked failed with its work dropped: an error Codex recovers from is not the run's error.
  A failed turn, or an error the stream ends on, still fails it. Checked against Codex 0.166 as well as 0.163.
- A verify whose reviewer couldn't be run because capcomd's engine didn't answer one of the reviewer gate's calls no
  longer fails at once as if the reviewer had said no: the gate tries again within the verify's deadline (4 tries;
  `CAPCOMD_REVIEW_INFRA_TRIES`), and the reviewer's verdict decides. When it still can't, the verify fails with "the
  reviewer couldn't be run: <the error>" and `result.review.retryable: true` (no verdict was given: verify again),
  instead of "review failed: An internal error occurred".
- Errors from capcomd's engine now carry their own text everywhere (CLI, MCP tools, the harness API, a verify's
  record, agent failures) instead of "An internal error occurred", with code `internal` for a failure inside the
  engine as opposed to a refusal.
- `scripts/eval-team-shape.ts` keeps the engine's log (`engine.log`) in its scratch folder, for `--keep`.
- New: `capcomd check <runId> [<branch|agt>]` runs the run's checks on that branch's commit as it is (default: the
  run's target, so the combined code after its merges), in a fresh sandbox like `capcomd verify`, and prints the full
  output and pass or fail. It merges, integrates and reviews nothing. Pick one of the run's named checks with
  `--check NAME` (or a command of your own with `--checks CMD`); show an earlier check again with `--id chk-…`. The
  driver gets it as `capcomd_check`, and agents that lead or plan get it in their VM (`capcomd check`, or the
  `capcomd_check` tool), so a planner or lead that runs nothing itself can see whether the combined code works. The
  same commit checked with the same command is one check (asking again, or two agents asking at once, gets that
  check); `--key` checks it again. On Docker a check waits for a free agent slot like an agent does. Each check is on
  the run's stream as `check.started` and `check.passed` or `check.failed` (`CHECK_*` in `capcomd events`), and
  `capcomd await` / `capcomd_await {ops}` take its `chk-…` id.
- **Breaking:** a planner or lead in orchestrate mode that changes files or commits in its checkout now fails, naming
  the files (`result.errorKind: "orchestrate_wrote_files"`, `result.wrote`), on every provider: Claude Code's rules
  already refused its edits, but Codex's could be got past (`echo x > f`, `sh -c`). It is stopped when the turn in
  which it wrote ends. Before, what it wrote was dropped and only logged, and it could still end done. Its changes
  are still never committed or pushed, and its checkout is no longer checkpointed. If one fails this way, give that
  work to a worker it spawns.
- A merge a plugin holds for your approval now shows the files it changes, as a merge into a protected branch does:
  on the approval card in the apps (`subject.files`), on the `merge.approval_requested` event, and in `capcomd merge`
  and `capcomd approve`, which also print the plugin's reason. For plugin authors, a `merge.landing` hold can carry an
  optional `holdId` (`{decision: "hold", reason, holdId}`): once the person approves it, a later hold from your plugin
  with the same `holdId` doesn't ask them again, even if its reason changed. Without a `holdId` the hold is still
  matched by its exact reason. Approvals show it as `subject.heldBy.holdId`.
- An agent whose daemon restarted under it no longer loses one of its three attempts when the restarted engine is
  still getting ready: its attempt runs again without a `DRIVE_FAILED` event, as after any other restart.
- When a plugin holds a merge for your approval, the approval now says which plugin held it and why: in the question
  and `subject.heldBy` the apps show, in `capcomd approve`'s output, in the prompt `capcomd_approve` asks under
  `driver.approvals: "elicit"`, and as `heldBy` on the `merge.approval_requested` event. Approving satisfies only that
  plugin's hold: approving a merge into a protected branch no longer also lets a plugin's later hold through unseen;
  the merge waits again, showing the plugin's reason, and lands on your second approval. Each park and approval is
  now its own event, so the approval shows as pending again. For plugin authors, each re-asked `merge.landing` is a new
  attempt with its own `idempotencyKey` (`merge.landing:<mrg>:2`, …), and a `run.creating` patch can only pick a
  sandbox an active plugin provides.
- Denying a merge a plugin held no longer leaves it looking in flight: its verification record ends as failed, and the
  engine stops reporting it as an in-flight verification each time it wakes.
- Plugins watching runs, agents, verifies, merges and approvals (the `*.changed` hooks) are now told who caused each
  change: the agent for its own work, the parent agent that spawned it, the agent that asked for a verify or a merge
  from its VM, or the person who approved, paused or cancelled, instead of always the operator. A plugin that stops
  listening and starts again is told only what changes from then on, not what happened in between.
- Every event type follows one pattern, published with the event envelope (`type` in `openapi/capcomd.json`,
  docs/events.md): capcomd's own are dotted lowercase (`run.created`, `plugin.loaded`), and a plugin's own are
  `plugin.<plugin>.<event>`, hyphenated plugin names included (`plugin.gate-reviewer.verdict`). Only that plugin
  writes them, and it can now write them on a run's stream as well as the daemon's: apps read them back from
  `GET /v1/events` and the run's stream with the plugin's own sentence as `text` (plain text, like an agent's).
- The reviewer is now a built-in plugin, `gate-reviewer` (listed by `capcomd plugins list`), one judge of a verify
  beside the checks: a verify passes only when the checks, the run's reviewer and every other plugin judge pass, for
  the same tree. Reviews work as before (`run new --reviewer`, `verify --review-profile`), from the CLI, the MCP
  server and agents alike; a verify's result gains `judges` (each judge asked, and which one refused it). A reviewer
  now gets at most an hour for its verdict (before, a reviewer profile without `timeoutMs` could be waited on forever).
  `capcomd merge --operator` still lands past plugin vetoes, now asking every landing plugin and recording each one
  that vetoed as a `plugin.gate_bypassed` event on the run (`PLUGIN_GATE_BYPASSED` in `capcomd events`); a plugin that
  denies or holds a verify or a merge is recorded as `plugin.gate_denied` (`PLUGIN_GATE_DENIED`).
- capcomd's sandboxes are now its first built-in plugins: `sandbox-docker`, `sandbox-boxd` and the test fakes
  (`sandbox-fake`, `sandbox-fake-host`, never shown to apps). Runs, logins and environments work as before, and
  `capcomd plugins list` shows the four. New: `capcomd plugins validate [<dir>|<name>] [--conformance] [--json]` checks
  a plugin's manifest (a directory, or a built-in by name; every built-in with neither), and with `--conformance` loads
  it and runs its sandbox's conformance suite against the real backend (for `sandbox-docker` that makes and removes
  containers in your Docker; for `sandbox-boxd`, VMs in your boxd org). The boxd key is still read from
  `BOXD_API_KEY`, the keychain or the credentials file `capcomd setup` wrote.
- Claude Code and Codex are now plugins: `capcomd plugins list` shows `agent-claude` and `agent-codex`, and a
  profile's `provider` is the name of an active agent provider (`claude`, `codex`, or one another plugin adds). A
  profile naming a provider that isn't there, or whose plugin the daemon has disabled, is refused when it is
  validated (`capcomd agents validate`, reading the agents file), with the providers you can use. In
  `capcomd agents schema`, `provider` and `effort` are strings checked against the provider rather than fixed lists.
  `capcomd plugins validate <plugin> --conformance` now runs the agent provider suite too (no agent CLI is started).
- New profile field `toolMode: "orchestrate"` (default `"execute"`) for agents that plan and route but never code: an
  orchestrate agent sees everything and runs nothing. It can read and search every file, use read-only git (`fetch`,
  `log`, `show`, `diff`, `status`, `branch -a`, `ls-tree`, `blame`, `grep`, `git switch --detach origin/<branch>` to
  read a branch) and every capcomd read (status, tree, events, logs, inspect, verify and merge reports with their full
  check output). It can't edit files, commit, merge, rebase, push, install packages, or run builds, tests or the
  program: checks run at verify and merge, and it reads their results. Claude Code enforces it with allow and deny
  lists, Codex with command rules (its own read-only sandbox can't fetch and can't start in Docker); anything an
  orchestrate agent writes anyway is never committed or pushed, and its log says so. capcomd refuses to verify or merge
  its own ref ("an orchestrate agent has no work of its own"), and one that finishes without spawning any agent now
  ends failed ("spawned no agents, so nothing it did can land"), so a run whose planner was blocked no longer reports
  success. It needs `children.allowSpawn`, and an override can't turn it back to `execute` without `--operator`.
  `capcomd setup project` writes it on the `planner` and `lead` profiles, with a `description` saying what it means;
  `capcomd agents list` and the `capcomd_profiles` tool show each profile's `toolMode`, and the planner's brief, the
  orchestration skill and the MCP server's instructions tell whoever briefs a lead or planner not to give it work that
  needs running code. Profiles you already have are kept as they are.
- New in-agent command `capcomd fetch [branch…]` (and the `capcomd_fetch` tool): fetches the latest branches into the
  agent's checkout as `origin/<branch>`, using capcomd's git credentials (so it works for private repositories, which
  an agent's own `git fetch` can't reach), for example to read the target after a merge.
- A verify's and a merge's result now say plainly whether the checks ran on the combined code: `result.combined`, with
  a line such as "checks ran on the combined code (this change on main with 1 earlier merge from this run): pass".
  `capcomd verify` and `capcomd merge` print the line, and the `capcomd_verify`/`capcomd_merge` tools put it in `next`.
- `capcomd logs <agent>` now shows the tool calls of every agent, planners and leads included (before, an agent that
  could spawn showed only its `[capcomd] <op> → ok` lines), and a call the agent's CLI refused shows as
  `refused <call>: <reason>` (Claude Code's permission denials, Codex's command rules).
- Codex agents that spawn now get the capcomd MCP tools approved up front; before, an orchestrate Codex agent's
  `capcomd_*` tool calls were refused ("MCP tool call requires approval, but approval policy is never").
- Fix: Codex agents in Docker could not find `bun`, `node` or `capcomd` in their shell ("command not found"): Codex
  ran each command in a login shell, whose `/etc/profile` reset `PATH`. Codex now runs them in a plain shell.
- Merges, goal-branch pull requests and **Publish** now go through forges, built-in plugins too:
  `forge-github` (pull requests, `gh repo create`) and `forge-git` (a compare-and-swap push to any remote). Merges land
  as before; `capcomd plugins list` now lists both. Name a project's forge with `CAPCOMD_MERGE_FORGE` (for example
  `CAPCOMD_MERGE_FORGE=git` in your environment or in the project's `.capcomd/config.json` `env`); without one, a
  github.com remote or `CAPCOMD_GITHUB_REPO` uses GitHub and any other remote uses git. A forge that isn't active is
  refused when you start the run, not at its first merge: `capcomd run`, `capcomd run new` and `capcomd_run_new` say
  "merge.forge names …, which no active plugin provides" with the forges you can name, and `POST /v1/runs` answers
  422. The forge also reads a run's branches when you give no base: for a GitHub repository with your GitHub login,
  the default branch is GitHub's (else `git ls-remote`, as before), the same list the run setup screen shows. Your
  GitHub login (setup, **Publish**, the accounts you can publish as, opening a goal branch's pull request) is the
  forge's answer too, so it reads as before; `capcomd setup project` now also suggests pull requests when only
  `GITHUB_TOKEN` is set. In pr mode with no forge that has pull requests (for example with `forge-github` disabled), a
  merge now says that no active forge supports pull requests instead of asking for a GitHub repo.
- The plugin host now hears what capcomd does: runs, agents, sandboxes, verifies, merges and approvals each tell it
  their steps at the points the plugin API names (docs/spec/plugin-api.md §6.6), so a plugin will be able to watch
  them, narrow them or refuse them. Only the reviewer gate listens so far (the built-in sandboxes, agent providers and
  forges have no hooks), and for a hook no plugin listens to capcomd does no extra work.
- capcomd has a plugin host, the first step of making its providers, forges, gates and front doors plugins
  (docs/spec/plugin-api.md). `capcomd plugins list [--json]` shows the
  plugins the running daemon has (or would load, when none runs): each one's state, why it failed, its hooks and
  seams. Apps can read the same with `GET /v1/plugins` (the `read` scope; capability `plugins`), and the daemon stream
  carries `plugin.*` events (loaded, failed, disposed, version_refused, duplicate_refused, hook_failed, suspended,
  resumed).
- The window opens on **Home**: "What are we building?", the composer, and every run that's running, one line each
  (where it runs, its title, a few words on what its crew is doing, the crew's heads and how long it's been going). A
  run that asks shows its question, the files it would land with their +/−, and **Deny** / **Approve ↩** right there.
  Click a run to open it. The **Home** button at the left of the title bar (⌘0) brings Home back and takes you back
  to the project; **+** (⇧⌘N) now opens Home with the composer ready to type, and so does just typing on Home. Start
  opens the new run on its planner. Home replaces the new project column. The mic in the composer starts macOS
  dictation into the goal.
- Choose the model the planner runs on. In the window's composer, the model button lists Claude Code's and Codex's
  models, each with a note, and the effort; a provider that isn't logged in where the run would go stays listed,
  dimmed, with why. On the command line: `capcomd run <goal> --planner-model <id>` (for example
  `claude-sonnet-5-5`, or `gpt-5.6` with `--planner-provider codex`); a model its provider doesn't offer is refused
  with the list.
- `GET /v1/run-options` lists each driver's models (`drivers[].models`, capability `runs.options.models`), and
  `POST /v1/runs` takes `model`.
- In the Mac app's window, the agents' columns now always come to rest on a column edge after a slow drag with two
  fingers. Before, a slow drag could leave them 25–30 pt off the edge, with a sliver of the next column showing.
- The Mac app welcomes you the first time you open it: the capcomd bot comes on the air on your desktop, his crew pours
  out of his laptop, and the window opens around him. Then, in five short steps, it finds the capcomd command line
  tool, starts capcomd (at every login, or only now: your choice), pairs this Mac, signs in Claude Code and Codex,
  picks where agents work (Docker on this Mac or boxd in the cloud), picks a first project from the Git repositories
  on your Mac, and launches your crew on a first goal (or skip it). It shows once; finishing or skipping is remembered,
  and **Settings › General › Show Onboarding Again** brings it back. With Reduce Motion on, it opens without the intro.
  Until you've finished it, it also comes back when the app can't reach or pair with capcomd.
- Codex shows OpenAI's mark in the app (Settings, the composer, the bots' badges) instead of a placeholder glyph.
- `capcomd service install --no-login` starts capcomd in the background now without starting it at your next login.
- `GET /v1/projects/known` (capability `projects.known`) lists capcomd's projects with their checkout folders, and
  which is the default.
- The Mac app is one app now: the window with each run's agents side by side, and the menu bar item with approvals
  and notifications. Install it with Homebrew (it brings the CLI along): `brew install --cask MarvinAmador7/tap/capcomd-app`.
  Each release also has it as `capcomd-app-X.Y.Z.zip` (universal: Apple silicon and Intel). If you built the separate
  menu bar or desktop app before, delete them: this app reads the same Keychain token (macOS asks once whether it may)
  and takes over their settings.
- The menu bar panel and the window are two views of the same app. Click a project or an agent in the panel and the
  window opens on it, at that agent's column; **Open capcomd** (⌘O) opens the window, and so does clicking a
  notification. Approve and deny stay in the panel. What you focus in the window is marked in the panel. The menu bar
  item is the app's home: closing the window keeps capcomd running there, and the Dock icon shows only while a window
  is open. Settings › General has **Show in menu bar** and **Keep in Dock** (one of them stays on). Quit is in the
  panel's + menu.
- The app isn't notarized by Apple yet, so macOS blocks it the first time you open it. Click **Done**, then in **System
  Settings › Privacy & Security** click **Open Anyway** next to "capcomd" and confirm. After that it opens normally.
- The app sets itself up without a terminal: it finds the capcomd CLI, offers to start capcomd as a login service when
  it isn't running (**Start capcomd**), and connects without a token to paste. It says when it and capcomd are
  versions apart that matter, and offers **Restart capcomd** when an upgraded CLI left the old one running. Pasting a
  token still works.
- `capcomd clients pair --app <name>` makes a token for an app on this computer and prints only the token, for the app
  to keep (the Mac app runs it to connect). It has all four scopes unless you pass `--scopes`, and it revokes the token
  that app paired before. `--json` adds the client id, its scopes and what it revoked.
- Fix: in the window's new project composer, choosing a project folder (the folder chip, + › **Choose Project
  Folder…**, **Choose Another Folder…**) opens the folder panel in front. Before, a click there while another app was
  in front opened the panel behind that app's windows, so nothing seemed to happen.
- Fix: the window's driver chip opens even when no AI can drive a run where it would start (say, Local without a Local
  login). It lists Claude Code and Codex with the reason each can't run there, as the menu bar's composer does; switch
  to the other place, or run the command it names. Before, it was a name that did nothing when clicked.
- Fix: `capcomd service install` from a Homebrew install runs capcomd through Homebrew's stable `opt` path, so the
  service keeps working after `brew upgrade` (before, it pointed at the old version's folder, which Homebrew removes).
  Run `capcomd service install` once more to update an existing service.
- New: agents can run on [fx](https://fx.sh), Vercel Labs' coding agent, as a third provider beside Claude Code and
  Codex: a profile with `provider: fx`, `auth: apikey` and `AI_GATEWAY_API_KEY` set (`capcomd profiles add gw
  --provider fx --auth apikey --model anthropic/claude-sonnet-5`). capcomd installs fx's pinned release (0.0.16),
  checked against its sha256, in the agent's environment (`capcomd env build` bakes it in), and runs it with capcomd's
  tools, messages (`capcomd send` reaches it while it works), turn and budget limits, usage-limit pauses and
  orchestrate mode for a planner or lead. Instead of a key, fx can also run on your Vercel account or Grok plan
  (`capcomd auth login fx`); see docs/agents.md → fx.
- `capcomd doctor` checks fx only when `AI_GATEWAY_API_KEY` is set, so `doctor --strict` and `capcomd setup` don't
  fail for a provider you don't use.
- `CAPCOMD_<PROVIDER>_USD_PER_MTOK_IN` and `_OUT` set a provider's token prices for its budget estimate
  (`CAPCOMD_FX_USD_PER_MTOK_IN`/`_OUT` for fx; codex keeps `CAPCOMD_CODEX_USD_PER_MTOK_IN`/`_OUT`).
- A task added to a run's board (`capcomd task add`, an agent's in-VM `capcomd task add`, the MCP driver's task tool or
  a plugin's `ctx.board.add`) now has its title checked as a run's goal is: at most 16 KB (UTF-8), no NUL character, and
  not blank. Anything else is refused with a usage error (`invalid` for a plugin) instead of being stored; put long
  detail in a file in the repository, or in `--data`, and name it in the title.
- Fixed: a fact that isn't in effect yet no longer reaches agents' context brief as if it applied today. A brain (or
  the project's memory) item whose `valid_from` is a later date, such as a price change decided now for next March,
  used to be listed as a current `stable` fact next to the rule still in force. It is now left out until its day, and
  the brief's header says how many lines were left out that way ("1 line not in effect yet left out"). The file is
  still in the agent's copy of the brain. `capcomd context brief --json` and the `plugin.context.loaded` event include
  the count as `notYetEffective`.
- Plugins: every async `ctx` primitive now honours its call options. A call that hasn't answered within `timeoutMs`
  (30 seconds by default) rejects with a retryable `timeout`, and the call may still have taken effect, so re-read
  before retrying. Calls that run a whole operation have longer defaults: `jobs.start` 2 minutes (an `exec` job's
  foreground wait), `agents.spawn` 2.5 minutes, `gates.verify` 2 hours and `gates.merge` 1 hour. Aborting the call's
  `signal` rejects it at once (`timeout`), and disabling, updating or stopping the plugin rejects the calls it still has
  in flight (`disposed`) instead of leaving them to run. A `timeoutMs` that isn't a number above 0 is `invalid`.
  `jobs.wait` and `agents.await` still read `timeoutMs` as how long to wait and answer what is so then.
- Lessons a planner states after its run's consolidator started (for example in its final result) are no longer
  lost: once the planner ends, capcomd starts one more consolidator for just those lessons, and its memory change waits
  for your approval like any other. It happens at most once per run; with `context-memory.autoConsolidate` off,
  `capcomd events` shows `consolidator_skipped` with the reason `late_lessons` instead.
- `capcomd status` from a planner now says how many of the run's lessons came after its consolidator started
  (`lessons.late`), and the planner is told to put its own lessons in its result before it spawns the consolidator.
- Your plugins now judge what you do from the CLI and from `capcomd mcp`, not only what agents do. `capcomd verify`,
  `capcomd merge`, `capcomd approve <runId> <mrg-…>` and the `capcomd_verify`, `capcomd_merge` and `capcomd_approve`
  tools run in the daemon when one is running for that engine, so a plugin you installed (in `~/.capcomd/plugins`, or a
  project's you trusted) is asked at `verify.judging`, `merge.landing` and `approval.deciding` as it is for an agent's
  work. Nothing changes in how you call them or in what they print.
- With no daemon running, `capcomd verify`, `merge` and `approve <runId> <mrg-…>` (and their `capcomd mcp` tools)
  still run in the command itself, but a plugin of yours that judges them can't be asked there, so the command is now
  refused with a config error (reason `plugins_unconsulted`) naming the plugin: start the daemon (`capcomd serve`) and
  run it again, or turn the plugin off (`plugins.<name>.enabled: false`). A plugin that only watches is named on stderr
  instead (`capcomd mcp`: `pluginsNotConsulted` in the answer).
- `capcomd run new`, `capcomd spawn` and `capcomd run <goal>` (and `capcomd_run_new`, `capcomd_spawn`) still run where
  you type them: a plugin that declares `failure: closed` on `run.creating`, `profile.resolved` or `agent.spawning`
  now refuses them (reason `plugins_unconsulted`), and any other plugin listening there is named as not asked.
- For apps and scripts: capability `ops.front_door` lists the daemon's routes for this
  (`POST /v1/runs/{runId}/verifications`, `/merges`, `/merges/{mergeId}/decision`); they take only the CLI's and
  `capcomd mcp`'s own one-call tokens.
- Fixed: plugins can no longer set or read fx's variables, as was already true for Claude Code's and Codex's. A
  plugin's `agent.preparing` patch that adds `FX_HOME`, `AI_GATEWAY_*`, `VERCEL_*` or any other `FX_*` variable to an
  agent is refused, so no plugin can change which login or settings an fx agent uses. A plugin secret that references
  `env:AI_GATEWAY_API_KEY` (or another `AI_GATEWAY_*`, `VERCEL_*` or `FX_*` variable) now fails the plugin with
  `config_invalid`. Give the plugin a variable of its own instead. Checks run on your computer (fake sandboxes,
  `CAPCOMD_CHECKS=host`) no longer get these variables either.
- New: fx agents can run on your own Vercel account or Grok plan instead of an AI Gateway key. `capcomd auth login fx`
  signs fx in to Vercel (open the URL, confirm the code), `capcomd auth login fx grok` to a SuperGrok or X Premium plan
  (open the URL, paste the code xAI shows back into the terminal). As with Codex, the login happens inside a login
  machine of the sandbox, never on your computer, and is saved as a private login image; give the profile
  `auth: subscription` (`capcomd profiles add fxp --provider fx --auth subscription`). `capcomd auth status` and
  `capcomd auth logout fx` cover it, and `capcomd doctor` checks it. fx's ChatGPT login can't be made this way:
  `capcomd auth login fx codex` refuses it and points to the `codex` provider. A Vercel login is billed to your team's
  AI Gateway credits per token, so its agents' estimated cost counts and `maxBudgetUsd` and run budgets still stop
  them, as with a key; a Grok plan login costs nothing in capcomd's accounts. See docs/agents.md → fx.
- `GET /v1/logins?provider=fx` lists fx's logins (capability `logins.fx`); the list without `provider` is unchanged.
- Fixed: `capcomd profiles list` showed an fx profile as needing `ANTHROPIC_API_KEY` or a Claude login; it now checks
  `AI_GATEWAY_API_KEY` or the fx login. `capcomd setup --check` no longer counts an fx profile's plan login as Claude's.
- Fixed: a merge into GitHub no longer fails on GitHub's own momentary error. When GitHub answers the merge of a pull
  request with a server error (a 500 or similar, seen in a live run), capcomd looks at the pull request again (the merge
  may have happened anyway, and is then recorded as merged) and asks again, up to three more times, a poll interval
  (`CAPCOMD_GITHUB_POLL_MS`, 5 seconds by default) apart. If every try fails, the merge fails with
  `GitHub failed to merge PR #N (500, 4 tries)… merge again later` instead of `GitHub refused merge of PR #N (500)`.
- `capcomd run --legacy` and `--recipe` (runs without a planner agent, off by default) no longer merge a task's branch
  that changes `.capcomd/context/`: the task fails its verification with a message saying that memory lands only from
  a consolidator or a person. Run the goal with a planner agent (plain `capcomd run`), whose consolidator lands lessons
  through the memory gate, or commit the change yourself. A branch capcomd can't read is refused too; other branches
  land as before.
- A worker that ends without changing any files now fails after its first attempt instead of being run again (up to
  three times) to the same end. Its result keeps what it said (`result.summary`, with `result.errorKind: "no_changes"`),
  and the error says what to do: spawn it with `--report` for work that changes no files. The orchestration skill tells
  planners and leads to spawn investigation and review-only children with `--report`.
- Fixed: a fresh install (`bun add -g capcomd`, `npm install -g capcomd`) couldn't start runs. `capcomd serve` printed
  `actors not ready yet (RivetKit registry did not register with the Engine …)` and `Services did not register in pool
  'services'`, and every `capcomd run new` failed. A newer release of one of the engine's dependencies
  (`@rivet-dev/services` 0.2.5) didn't work with capcomd's engine. capcomd now pins the version that does, so fresh
  installs start runs again. If yours is broken, upgrade capcomd and restart `capcomd serve` (or the service).
- Plugins in the daemon can now spawn, await, budget and name agents (`ctx.agents.spawn`, `await`, `grant`, `title`)
  and verify and merge their work (`ctx.gates.verify`, `merge`). A plugin is held to the same checks as any caller: its
  spawn goes through the spawn limits and every `agent.spawning` listener, and its merge needs a passing verification
  and every merge gate, so a plugin's veto is never bypassed (a protected target waits for a person). What a plugin
  does is recorded as `plugin:<name>`'s: `agent.spawned` carries `by`, a verification's and a merge's record carry
  `requester`.
- The memory fallback (`context-memory`'s `autoConsolidate`) now starts the consolidator and asks to verify and merge
  its change as `plugin:context-memory`, not as the operator, so the run's events say who did it.
- `capcomd trace <run>` shows each plugin hook call as a `plugin.hook` span (which plugin, which hook, and whether it allowed, denied, held, was skipped or failed and why), and a plugin's own `ctx.trace.span` spans under the call they ran in.
- A plugin's log lines in the daemon log carry the `runId`, `agentId`, `traceId` and `spanId` of the hook call they were written in.
- Sandbox spans in a run's trace name the plugin that provides the sandbox (`plugin`).
- `GET /v1/plugins` `stats.seams` (capability `plugins.seam_stats`) counts the daemon's calls to each seam a plugin provides and its failed ones by error kind; `capcomd plugins show <name>` prints them with the hook call statistics, live from the running daemon.
- A plugin's API route (`/v1/x/<plugin>/…`) now refuses a request body over 1 MiB with 413 (`invalid`) before the
  plugin sees it, and answers 504 (`timeout`) when the plugin hasn't answered within 30 seconds, so a webhook sender or
  client is never left hanging. The plugin's request signal is aborted at that moment.
- A plugin whose manifest declares two API routes of the same method that could both match one path with as many
  parameters (`/a/{x}/c` and `/a/b/{y}` both match `/a/b/c`) now fails to load with `invalid_manifest`, naming both
  routes, instead of one of them winning by the order they were registered. `capcomd plugins validate` reports it too.
- Fixed: a profile's `sharing.source` no longer shows a URL's credentials. A source written as
  `https://user:token@host/repo` (or with `?token=…` in it) is now shown as `https://host/repo` in
  `capcomd profiles list --json`, `capcomd profiles show` (text and `--json`), the `capcomd_profiles` tool a driver
  agent reads and `GET /v1/profiles/{name}`; before, the list, `show` and `capcomd_profiles` showed it as written, and
  the API row hid only the password. The profile's file is unchanged.
- **Breaking:** a plugin secret reference you set that doesn't resolve is now refused instead of being replaced.
  If you point the boxd plugin's key at a variable (`plugins.sandbox-boxd.apiKey` set to
  `{"$secret": "env:MY_BOXD_KEY"}` in `~/.capcomd/config.json`, or `CAPCOMD_PLUGIN_SANDBOX_BOXD_APIKEY`) and that
  variable isn't set, capcomd no longer falls back to `BOXD_API_KEY`, which could be another boxd account's key.
  The boxd place shows as unavailable, and runs on it, `capcomd doctor` and `capcomd sandbox` stop with a message
  that names the reference and how to fix it. `capcomd plugins show` and `capcomd plugins validate` print the same
  message. To fix it, export the variable where capcomd runs (for the service, run `capcomd service restart` after
  you set it), or remove the setting to use `BOXD_API_KEY` as before. If you never set `apiKey`, nothing changes.
- **Breaking:** `keychain:` secret references are refused when capcomd loads your config. Before, they failed when
  first used, or the boxd plugin quietly used `BOXD_API_KEY` instead. Now a plugin with one in your config, a
  project's config, a `CAPCOMD_PLUGIN_*` variable or its own manifest fails with `config_invalid`, and the message
  says to use `{"$secret": "env:<VAR>"}` instead. Put the value in an environment variable and reference that.
- A plugin's `agent.spawning` patch that adds `budget` or `children` to an agent's contract is now rejected as invalid
  instead of being saved with the agent and never applied: a listener declared `failure: closed` refuses the spawn, an
  open one (the default) is skipped and its patch dropped, as for any patch capcomd rejects. To lower an agent's budget
  or narrow its fan-out, a plugin sets the patch's own `budget` and `grant`.
- Fixed: on a thread a working run follows, such as a goal's pull request on a public repository, a comment now reaches
  the run's planner only when its author is in `triggers.sources.<source>.allowed` (or the thread matches an `opened`
  pattern). Before, anyone's comment was handed to the working planner, so a stranger could steer it. Anyone else's
  comment is not delivered; `capcomd triggers log` shows it as `denied by allowlist: …: not delivered to run-…`,
  and the `trigger.received` event carries `decision: denied` with that run's `runId`. Bots and CI reach a working
  run only when allowed too. To let someone comment on your runs' pull requests, add them to `allowed`.
- The watchdog now catches an agent that waits on a job that never ends. A job it started holds its clock for at most
  `plugins.watchdog.stalledAfterMs` (15 minutes by default), shared with the foreground commands it runs, between two
  signs of progress; after that the time counts, so an agent polling a stuck job (`capcomd job output` in a loop) gets
  the **stalled** notice about 30 minutes in, and is stopped at `stopAfterMs` as any other, instead of going unjudged
  until the job's own time limit ended it. The notice says which job: `; it has been waiting on job <id> for <time>`.
  A job that ends within the limit still doesn't count against the agent, and checks, approvals and usage-limit pauses
  still hold its clock as long as they last.

## 0.9.0 (2026-11-03)

Drivers get much further on their own. A project's runs use its own sandbox, setup registers the project and offers
the Docker env build, and a merge of a verified commit lands in about 2 seconds when the target hasn't moved. Verifies
run side by side, `capcomd_await` waits on verifies and merges, the orchestration skill opens with team shapes, and a
`lead` profile lets parts of the work have helpers. **Breaking:** a goal-branch run you drive yourself becomes ready
only when you mark it done (`capcomd goal done`, or `capcomd_goal` with `done: true`). Checked with a live run before
the release: an Opus driver built a small project with 16 Claude agents on Docker, with no workarounds.

- Fix: verify's reviewer now judges the same code the checks test: your agent's change merged onto the target
  branch. Before, an agent branch cut before the target got code its tests need could fail review even though its
  checks passed. If the target moves during a verify, the review runs again on what the checks tested.
- Fix: `capcomd run new --key` (and `capcomd_run_new`) scopes the key to the project, so two projects whose drivers
  pick the same key get separate runs. Runs created before this keep working for their own project.
- Fix: `capcomd_setup` no longer reports "not ready" because a Codex login is missing when no profile in the project
  uses Codex, or because the plugin is missing when your agent already reaches capcomd's tools. Before a project is
  set up, `capacity` describes the sandbox your config names.
- Fix: agents' commit subjects, and the pull requests made from them, read like commit messages ("Add X" instead of
  "I added X…"). The title you give an agent with `--title` is used before the task text, and names like `printExpr`
  keep their case.
- Fix: `capcomd setup`'s env-image check respects `CAPCOMD_WORKDIR`. When `CAPCOMD_HOME` is set, clones default to
  `$CAPCOMD_HOME/work`.
- Fix: `capcomd status <runId>` for a run you drive yourself (no planner) shows its agents' state, its budget and
  spend, and its total number of events. With `--json`, `scope` includes them, and `events` counts every event of the
  run.
- `capcomd <command> --help` (for example `capcomd setup project --help`) shows that command's usage.

- `capcomd run`'s planner can now hand a part of the goal that splits further to a lead, which splits it among
  helpers and verifies and merges their work itself. New projects get this from `capcomd setup`. In an existing
  project, add `"lead"` to the planner's `children.allowedChildProfiles` in `.capcomd/agents.json`.

- The orchestration skill now starts with "Choose a team shape": a single loop, a wide fan-out, contract first then
  wide, or leads with helpers. It says which shape fits what you asked for, and has the driver check its plan before
  the first agent starts (the tree, the longest chain of steps, and how many agents can run at once).
- `capcomd setup` now writes a `lead` profile, which can spawn up to 3 worker helpers one level down and verifies and
  merges their work itself. Give a part of the work that splits into pieces to a lead, spawned with
  `children: {maxChildren: N, maxDepth: 1}`. Existing profiles are kept; re-running setup only adds missing ones.
- The `reviewer` profile that setup writes can now run your project's test runner (`bun test`, `npm test`,
  `pnpm test`, `cargo test`, …) as well as the check's own commands.
- `capcomd_setup` and `capcomd_run_new` say how many agents can run at once in that sandbox (`capacity`).
  `capcomd_profiles` and `capcomd agents list` say what each profile can do and whether it can lead (`canLead`).
- The capcomd MCP server now gives your agent short instructions as soon as it connects: the team shapes, the skill
  to load, and to start with `capcomd_setup`.
- Asking a profile that can't spawn (such as `worker`) to fan out is refused with a message that names the profile
  and what to spawn instead (`reason: "cannot_spawn"`).

- Merging a verified commit is much faster. When the target hasn't moved since the verify, capcomd pushes the verified
  commit as it is, in one round trip, with no second run of the checks. When the target has moved, the checks still
  run again first. Merge results show `timings.path` (`fast` or `full`).
- Verifies of the same target run side by side instead of one at a time, and the reviewer starts alongside the checks
  instead of after them. Set `CAPCOMD_REVIEW_PARALLEL=0` to review only after the checks.
- `capcomd_await` waits on verifies and merges as well as agents (`ops: ["vfy-…", "mrg-…"]`). With `mode: "any"`, it
  returns as soon as the first one finishes.
- Checking on a verify or merge no longer fails with a conflict. Poll it with `capcomd_verify {runId, id}` or
  `capcomd_merge {runId, id}`, or with the same key without resending `acceptance`; only a parameter you give that
  differs is a conflict. Both tools always answer with the id, and `timeoutMs: 0` starts one without waiting.
- Verify and merge results and events include `timings` (checks, review, queue, fetch, push), so you can see where
  the time went.

- **Breaking:** if you drive a goal-branch run yourself (no planner agent), it is now ready only when you mark it done,
  with `capcomd goal done <runId> --summary "…"` or `capcomd_goal {runId, done: true, summary}`. Before, it became
  ready as soon as its first agent finished, so the apps showed it ready while most of the work was still running.
- A run uses its project's sandbox (from `.capcomd/config.json`), then the one in your user config, instead of the
  sandbox the engine was started with. You can choose one per run with `capcomd run new --sandbox docker|boxd` or
  `sandbox` on `capcomd_run_new`, and the result says which sandbox the run uses and why. Set a project's sandbox with
  `capcomd setup project --sandbox docker|boxd`.
- `capcomd setup project` adds the project to capcomd's project list right away, so your agent's `capcomd_projects`
  and `capcomd_setup` see it without a restart. `capcomd setup agent --default-project` now works without Hermes.
- `capcomd setup check` and `capcomd_setup` report the sandbox the project's runs will use and where that setting
  comes from. They also run that sandbox's checks: whether Docker is running or a boxd key is set, the logins, and the
  env image.
- On Docker, setup tells you when the env image has no warm checkout of your repository, or an outdated one, and
  offers to run `capcomd env build --sandbox docker` (`--env-build` builds without asking).
- Creating a run with a goal branch no longer clones the repository, so it takes a few seconds instead of about a
  minute. A new run can reuse a goal branch left empty by a cancelled run with the same name; a goal branch with
  commits is never reused or deleted.
- When the checks can't run, for example because the image has no bun, verify says so and tells you how to fix it,
  instead of reporting "tests failed". Verify also installs the project's pinned bun when the image lacks it.
- When capcomd commits an agent's work, the commit message uses the agent's own words (its commit, summary or title),
  not the first line of its task.
- `capcomd_runs` returns within seconds even when a run is slow to answer, and lists each run's state.
- A cancelled run and its agents show as cancelled everywhere (status, TUI, run list), never as "failed" or "error".

## 0.8.0 (2026-11-03)

Local mode on Docker is now fast enough to use day to day. Each agent starts from a warm checkout baked into the agent
image instead of cloning, and only as many agents run at once as fit in Docker's memory. Desktop threads also open on
their newest messages. Checked with a live run before the release: three Claude Code agents ran on OrbStack with a Claude
plan login, two at a time, each starting from the warm checkout, and all three pushed their work.

- Desktop app: opening an agent's column shows its newest messages right away, even on very long threads (about
  50 ms instead of up to 20 s on a thread of 6,000 items). Earlier messages load as you scroll up.
- Desktop and menu bar apps: a column stuck on "Couldn't load the thread" while capcomd was unreachable now reloads by
  itself as soon as capcomd is back.
- API: a new route, `GET /v1/runs/{runId}/agents/{agentId}/thread/tail` (capability `agents.thread_tail`), returns an
  agent's newest thread items. It also returns cursors to page further back and to continue with live updates.
- Local (Docker): `capcomd env build --sandbox docker` now keeps a warm checkout of your project in the agent image:
  its full history with the dependencies installed. Each agent starts from it in place instead of cloning and copying
  `node_modules`. On a repository the size of capcomd, 16 agents get their workspace in about 3 s instead of 18 s,
  and each uses about 1.5 MB of disk instead of about 590 MB. Rebuild it when your target branch moves on or the
  lockfile changes; until then, agents clone as before.
- Local (Docker): `capcomd env status` and `capcomd doctor` show how many commits the warm checkout is behind your
  target branch, and whether the lockfile has changed (agents then clone and install their own dependencies). They
  also give the command that rebuilds it.
- Local (Docker): capcomd only runs as many agents at once as fit in Docker's memory. Choose how much memory each
  agent gets with Memory per agent in Local's details: 512 MB, 1 GB (the default), 2 GB or 4 GB. A change applies to
  the next agent that starts, and Agents at once shows the new limit right away. `CAPCOMD_DOCKER_AGENT_MEMORY_MB`
  still overrides the setting. Agents over the limit wait as pending and start as earlier ones finish. API: the Docker
  sandbox has a new `agentMemory` setting (`appliesTo: new_agents`) next to its `agentSlots` info row.
- Local (Docker): `capcomd env build --sandbox docker` now moves your Claude Code and Codex plan logins onto the new
  agent image, so their agents get the new CLIs and warm checkout without logging in again. Only the login's own files
  are copied, and the agent image itself never holds a login. If a login can't be moved, it keeps working from its old
  image, and the build says to run `capcomd auth login … --sandbox docker`.
- Fix: an agent's checkpoints no longer rewrite every unchanged file into git.
- Fix (Local): an agent that was paused, cancelled or failed before its container started no longer holds an
  agents-at-once slot for 10 minutes.

## 0.7.0 (2026-11-02)

The desktop app (build it with `apps/menubar/scripts/build-app.sh --desktop`), goal branches (a run's reviewed work
lands on a branch of its own, and you choose at the end whether to open one pull request), and agents that name their
own tabs; also everything in 0.7.0-rc.1. **Breaking:** `capcomd run <goal>` now works on a goal branch
(`--no-goal-branch` for the old behaviour). Checked with a live run on boxd before the release: a planner, two workers
and a reviewer landed a goal on its branch from `dev` with no approvals, and the pull request into `dev` opened from it.

- A goal branch's result lists each piece of work by its agent's title, in `capcomd goal`, the apps' ready card and the
  pull request's description. Work an agent continued from another (say, to fix a merge conflict) is listed once,
  under the agent that carried it on, instead of also showing the first try as "merge failed". API: each landed and
  not-landed entry of `GET /v1/runs/{runId}/goal` carries `title` and `continues`.
- Start a project from the desktop app: + (⇧⌘N) opens a new project column with the folder, the branch the work starts
  from and the goal branch it lands on, the goal, Local or Cloud, the model and its effort, and Start. A folder that
  isn't set up shows its setup steps in place. On Start the column becomes the planner's, and the crew's columns
  appear as it spawns them.
- The desktop app's project menu: click the open project's name for its goal, repos and place, then Message the
  planner (⌘L), Changes, Pause or Resume (⌥⌘P), Stop (asks first), Fold into the title bar (⌘W; a finished project
  offers Remove from the title bar, which lasts until it has news, also across relaunches) and Copy run ID. ⌘K opens a palette of these actions, the other projects, New
  project, Follow and the open project's agents by title. ⌘W folds the open project instead of closing the window.
- Agents name their own tabs. Each agent has a short title (1–4 lowercase words, e.g. "login redirect") that the
  desktop app's crew tabs and column headers, the menu bar's rows, approvals and notifications show instead of id
  fragments. Inside its VM an agent runs `capcomd title "<words>"`; a planner names its children with `spawn --title`
  and the run with `capcomd title --run`. An agent nobody named shows the first words of its task. Naming a tab
  doesn't show up in the agent's thread or activity, and an agent that can't spawn names itself with a small local
  `capcomd` that makes no extra calls (capcomd reads the name from the agent's own commands).
- Rename an agent yourself by double-clicking its tab or its column header in the desktop app, or with Rename… on
  its row in the menu bar. Your name stays until you clear it (empty the field); the agent's own name shows again
  after that. From your own harness, `capcomd title <runId> <agt> <words>` and the MCP tool `capcomd_title` name an
  agent, and `capcomd_spawn` takes `title`.
- The desktop app's column header reads "lead · login redirect · waiting on you" (no bot name), and a merge on the
  menu bar's Active card reads "Merge work from <agent> into <target>?".
- API (capability `agents.title`): agents carry `title` and `titleSource`; `PUT` and `DELETE
  /v1/runs/{runId}/agents/{agentId}/title`; new events `agent.titled` and `run.titled`; `Run.titleSource` can be
  `agent`.
- The desktop app is called capcomd: in the menu bar, its About/Hide/Quit items and the Dock. `apps/menubar/scripts/build-app.sh
  --desktop` packages it as `capcomd.app` (a regular Dock app). Its title bar shows each project by name only, without
  the clock or status line under it.
- A desktop app (`CapcomdDesktop`, a regular Dock app you can install without the menu bar one): the open project's
  agents as full-height columns that stream their threads live, each with its own message box, and an agent's ask
  docked at its column's foot (Approve ↩ / Deny; Return approves only the focused column's ask, Esc never denies).
  Other projects fold into decks in the title bar (⌘1–9); ⌃1–9 and ⌃←/→ move between agents, and a sideways swipe
  anywhere over the columns moves between them (scrolling up and down stays with the thread under the pointer). A
  merge waits on the agent that asked for it (the lead or planner merging its child's work), so its Approve/Deny
  docks on that agent's column. Follow (on by default,
  ⇧⌘F) scrolls to an agent that asks or fails, and scrolling yourself turns it off. A steer you send settles into the
  thread, and one that failed offers Retry or Discard. The window says when capcomd can't be reached (and reconnects
  by itself), when nothing is running, and when your token was refused.
- Fix: in the menu bar app, a long thread no longer opens on its oldest items and catches up over several seconds; it
  shows once it has been read.
- API: agents have `createdAt`, when they were spawned (null when unknown; older daemons omit it).
- API: a merge approval's `subject.askedBy` names the agent that asked for the merge and waits on the decision
  (`requestedBy.agentId` stays the agent whose work merges); absent for an operator's merge.
- **Breaking:** `capcomd run <goal>` with a planner (and every run the apps start) now works on a goal branch of its
  own, `capcomd/<goal-slug>`, cut from `--base` (default: the project's target, else the repository's default branch;
  never a guessed `main`). Its agents' reviewed work lands there with no approval and no pull request per child, even
  when the project merges by pull request. Pass `--no-goal-branch` to merge into the target as before.
- When the planner is done, `capcomd goal <runId>` shows the goal branch against its base, what landed (with its
  checks and review), what didn't and why, and the planner's summary. `capcomd pr open <runId>` opens one pull request
  from it into the base with your `gh` login (capcomd never merges it); `capcomd goal keep <runId>` keeps the branch
  without one. `capcomd run new --goal-branch G --base B` starts a scope on a goal branch; MCP `capcomd_run_new` takes
  `goalBranch` and `base`, and the new MCP tools `capcomd_goal` and `capcomd_pr_open` do the same (your agent asks you
  before opening a pull request).
- API (capability `runs.goal_branch`): `POST /v1/runs` takes `base` and `goalBranch` (a bad one is a 422 naming the
  `field`); runs carry `goalBranch` (its branch, base, state and pull request); `GET /v1/projects/branches` lists a
  checkout's branches for a base menu with a suggested base and goal branch; `GET /v1/runs/{runId}/goal` is the
  finished branch; `POST /v1/runs/{runId}/pull-request` and `/keep-branch` record the choice; new events
  `run.goal_completed`, `run.pr_opened` and `run.branch_kept`.
- As soon as you choose a project folder, the menu bar's composer shows the branch your run's work lands on and the
  branch it starts from: the starting branch is preselected from the project, and when the project doesn't say you
  pick it (never `main` by default). The branch name follows your goal as you type until you edit it, and a problem
  with either name shows under its field.
- When the planner is done, the desktop app docks a card on the planner's column with its summary, what landed and
  what didn't, and View diff · Keep branch · Open PR; the menu bar shows "Ready: <branch>" with the same actions, and
  older runs in its Recent list show a "Ready" or "Stopped" flag while their branch waits on you. Afterwards you see
  the pull request's link, or "Kept on <branch>".
- capcomd notifies you once when a goal-branch run is ready ("Ready: <branch> → <base>: 2 of 3 tasks landed") or
  stopped with some work landed ("Stopped: …"); clicking it opens the run. It follows the same Settings switch as
  finished-run notifications.
- When the planner failed or was cancelled, opening a pull request with what landed asks you first: in the apps, in
  `capcomd pr open` (y/N on a terminal, `--yes` otherwise) and for agents (`capcomd_pr_open` with `stopped: true`).
  The pull request's description then says the run stopped. API: `POST /v1/runs/{runId}/pull-request` answers 409
  `stopped` until the body is `{"stopped": true}`, and `GET /v1/runs/{runId}/goal` carries the question as
  `openPullRequest.confirm`.
- Fix: capcomd no longer guesses `main` as a project's target. `GET /v1/projects/inspect` sends `defaultBranch: null`
  when the checkout doesn't say, `capcomd setup project` suggests origin's real default branch, and running it again
  keeps the target you set instead of resetting it to `main`.

- Desktop window bench for coding agents (`apps/menubar/app/DESKBENCH.md`): `swift run -c release CapcomdDeskBench`
  hosts the desktop window on generated runs (1 to 64 agents, no daemon), drives it (open, project switch, reel steps,
  jumps, swipes, thread bursts, typing, resize, Follow), measures frames, main-thread stretches and which views
  re-rendered, judges the result against the SPEC §1 budgets, and compares builds within the machine's noise (`run`,
  `suite`, `ab`, `compare`, `profile` under Instruments, `snapshot`, `explain`; `--json` everywhere, stable exit codes).
- The desktop bench shows where a slow stretch went and what changed between builds: `run` samples the main thread's
  stack inside long stretches and `explain` prints each one's top frames (`--sampler off` to disable; `selftest
  sampler` checks it without a window); `diff A B` compares two time profiles as a call tree in ms per step. Results
  record the exact build (commit, dirty flag) even for a copied binary. `ab`, `compare` and `run --baseline` decide on
  main-thread CPU per step (`--objective instructions|frames|latency` to change it), with frame metrics as guards and
  late frames measured as ms of lateness per second. `profile` records the whole scenario, marks its results as
  profiled (never compared: exit 6), and warns that `.trace` files hold private data and must never be committed.
  The desktop app's views now live in the `CapcomdDesk` library the app and the bench both link; the app is unchanged.
- The desktop bench's `ab` is fair to both builds: it runs them in pairs with the order of each pair counterbalanced
  (`--order random|abba`, `--seed N` to redraw it), waits for a quiet machine before every run (`--quiet-wait`,
  `--quiet-busy`; it names any build running alongside), and decides on the per-pair differences. `explain` takes a
  stretch's likely causes from its sampled stacks, and the first step no longer starts inside the setup's work.
  `deskbench describe [--json]` lists the scenarios, objectives, guards, fixtures and runtime knobs; `--knob
  name=value` sets a knob (`reel.slide=ca|clip`, `build.perFrame=1..8`), results record every knob's value, and
  `ab <scenario> --a-knobs … --b-knobs …` compares two knob settings of one binary. A new `perfloop` tool
  (`tools/perfloop`: `perfloop exp new|screen|full|promote`, `champion`, `store`) keeps a ledger of experiments against the best
  build so far; `apps/menubar/app/PROGRAM.md` is the procedure an agent follows with it.
- Correctness guards for the desktop bench and perfloop: `deskbench run … --guards built-within,snapshot-diff` checks
  that the columns in view were built once the window is at rest and saves a snapshot; `deskbench snapdiff A.png
  B.png` compares two. perfloop asks both builds for the best build's guards on every pair: a build that fails one
  can't win, a snapshot unlike the best build's goes to the owner (`needsReview`), and the `burst`/`typing` isolation
  checks run before every promotion. `perfloop guards --exp ID` re-runs them; only the owner may pass
  `--guard-tolerance`.
- Bench results say why views re-rendered: each step and long stretch has `causes` (which desktop-model properties
  were set before its view bodies ran, and how many distinct columns or tabs re-ran), `explain` prints them under each
  stretch, and `perfloop causes <result.json>` prints the whole table. `profile --template swiftui` summarises the
  SwiftUI instrument's cause tables and says when the recording has none.
- `perfloop sweep step --set agents=4..64/12` measures the desktop window across a grid of crew sizes, thread lengths,
  knobs and scenario params and prints the cost curve with its fit ("ms/step grows 4.98 ms per agent (r² 0.84)");
  `--dry-run` shows the grid and an estimate, and running the same command again resumes. Generated fixtures take
  parameters (`crew@agents=32,items=200`). `deskbench fixture capture --from <socket> --run <id> --token-file <file>`
  saves a run as an anonymised fixture outside the repo, and the bench runs on it with `--fixture file:<name>`.
- `deskbench run swipe --gesture FILE` replays a recorded trackpad gesture into the desktop window's reel and reports
  how closely the content followed your fingers (position error, stalls, jerk). Record one with `deskbench
  record-gesture --name NAME` and list them with `perfloop gestures list`.
- perfloop experiments can run on a machine nobody is using. `perfloop queue add ID` and `perfloop queue run --runner
  local|ssh://user@host --until HH:MM` run queued screens and fulls. `local` waits until this Mac has been idle
  (`--idle 120`) and redoes a rep you interrupt. `ssh://` copies the build to a spare Mac and opens the window in its
  logged-in session, waiting while its screen is locked. Results record their runner and machine and are never
  mixed; `perfloop runner check R` shows a runner's state.
- Fix: deskbench's scene-hosted runs (the default) opened a second desktop window and measured both, so earlier
  numbers were about twice one window's cost. Compare new results only with results recorded after this fix.
- Fix: an agent whose engine restarted (a crash, a killed `capcomd serve`) while the engine was starting, provisioning
  or wrapping it up no longer stays "running" for up to an hour: it resumes by itself within seconds of the engine
  coming back, and whoever awaits it (you, or a parent agent's `capcomd await`) gets its result.

## 0.7.0-rc.1 (2026-10-29)

Release candidate: agents driven by a durable workflow inside the engine (no process per agent) that ride out a
sandbox provider outage, Rivet 2.3.31 with the engine's data under capcomd's home, and in the menu bar app: bots, run
titles, threads, Settings and the sandbox surface (place details, idle lifetime, Delete for machines left behind).

- The menu bar's Recent list shows each run by its title instead of "Done", with how it ended as an icon by its time
  (merged, done, merge denied, merge failed, failed, stopped; hover it, or ask VoiceOver, for the words). The title is
  the run's label when you (or the agent that started it, through `capcomd_run_new`) gave it one, else the title of
  the pull request its work merged as, else a short form of the goal ("Add a multiply(a, b) function to
  src/math.ts"), and it changes to the pull request's title once that lands. The goal shows under the title only when
  the title doesn't already say it; hover a cut title for all of it. Active cards and the run view use the same titles.
  The harness API's runs carry it as `title` and `titleSource`.
- Fix: a sandbox provider outage of up to 10 minutes (boxd's API not answering, Docker's daemon restarting) no longer
  fails running agents. They wait for their machine and carry on: an agent working in its VM keeps working, and the
  agent shows a "sandbox_outage" notice while it waits, cleared once the provider answers. Calls that are safe to
  repeat (looking up or creating a machine, uploads, renewals, deletes) are tried again with backoff; a command is never
  run twice. An outage longer than that fails the agent with `errorKind: "sandbox_unreachable"` and `retryable: true`
  in its result ("the sandbox provider (boxd) didn't answer for 10 min …"), so you can run it again once the provider
  is back. Set `CAPCOMD_SANDBOX_OUTAGE_MS` where `capcomd serve` runs to wait longer or shorter. Permanent errors (a
  rejected key, a machine that doesn't exist, a quota) still fail at once.
- Fix: an agent that fails no longer leaves its machine running until its idle lifetime runs out: it is deleted when
  the agent fails. A delete the provider doesn't answer is tried again, with backoff, until the machine is gone.
- Docker not answering ("Cannot connect to the Docker daemon") is now treated as an outage capcomd waits out, as
  above, instead of failing the agent at once.
- Fix: listing runs no longer creates empty runs in the engine. When your run list (`state/runs.jsonl`) names a run
  this engine doesn't have, for example one a test engine on another port recorded, the menu bar, the harness API and
  `capcomd_runs` show it as "unknown" with no agents. Before, every listing (twice a second while the menu bar is open)
  quietly created an empty run in the engine for it. Reading such a run's agents, events, thread or approvals no
  longer stalls for seconds either.
- The live end-to-end scripts (`scripts/mac-subagents-e2e.sh`, `scripts/mac-agent-ops-e2e.sh`) keep their runs out of
  your run list, so the menu bar no longer shows them. They write their own index in the run's work folder and still
  use your logins, environments, boxd key and settings. To do the same, set `CAPCOMD_RUNS_INDEX` to a file of your own.
- `capcomd serve` now opens the harness API only once its actors can answer, waiting at most 30 s. Before, the menu
  bar's first requests after a restart could arrive before the actors were up and fail with warnings in the engine log.
- Fix: a project's settings are looked for from the current folder up to your home folder and no further, even when
  `HOME` points somewhere else (a test or an agent's scratch home); capcomd's own `~/.capcomd/config.json` was read as
  a project's `.capcomd/config.json` then, so its sandbox and repository settings applied where they shouldn't.
- Agents are now driven by the engine itself: each agent runs as a durable workflow inside `capcomd serve` instead of a
  separate `capcomd agent-drive` process per agent. An agent carries on by itself when the engine restarts (nothing has
  to `await` it to get it going again), a usage-limit pause wakes at its reset from the engine, `capcomd await` waits
  for change events instead of polling, and a dozen running agents no longer cost a dozen extra processes. The settings
  that change how an agent runs (`CAPCOMD_SPAWN_EXEC`, scripted agents' `CAPCOMD_SCRIPT_*`, the agents file) are taken
  from the shell that spawned it, as before. If something goes wrong, start the engine with
  `CAPCOMD_AGENT_WORKFLOW=0` to get the old per-agent processes back (this escape hatch is kept for one release);
  set it where `capcomd serve` (or the background service) runs: every command follows the engine's mode and says so
  if its own setting differs. Design and limits: docs/adr-022-agent-lifecycle-workflow.md.
- capcomd's engine data now lives in capcomd's own folder: `~/.capcomd/engine/<port>/db` (or `$CAPCOMD_HOME/engine/<port>/db`)
  for every port, the default 6420 included, instead of rivetkit's shared `~/.rivetkit`, which any other project
  using Rivet on your Mac also writes (a newer one could stamp the database so capcomd's engine refused to start).
  capcomd no longer reads or writes `~/.rivetkit` at all; rivetkit's own engine logs go to
  `~/.capcomd/engine/<port>/.rivetkit/`. The first time the new version starts on 6420 it copies your existing data
  from `~/.rivetkit/var/engine/db` once (it never moves or deletes it: you can remove the old folder yourself once
  you're happy), checks the copy and prints one line saying so; if an engine is still running on the old folder it
  refuses with a sentence saying to stop it first. capcomd also records which engine version last opened its data
  (`engine-version.json`): before a different version opens it, it copies the database to
  `~/.capcomd/engine/<port>/backups/<old version>-<UTC time>/` (the newest three are kept; restore by putting its
  `db/` and `engine-version.json` back), it refuses to start on data a newer engine already opened, naming both
  versions and the newest backup, and when the engine doesn't come up it prints the engine's own last log lines.
  The engine is Rivet 2.3.31 (from 2.3.27), which keeps scheduled wake-ups (lease expiry, machine reaping, quota
  resets) across engine restarts.
- Menu bar app: Active cards are redesigned. While nothing needs you a card is one line: the agents' faces, who is
  doing what ("worker is editing 2 files") and how long the run has been going. When an approval waits, the card
  opens to the question ("Merge worker's work into main?"), who asked and who is waiting on it, the files it lands with
  lines added and removed, and **View diff**, **Deny** and **Approve ↩** (Return approves while the card has focus; Esc
  never denies). A failed agent opens the card to the lines that say why, with **Open thread** and **Hide**; agents
  stopped at a usage limit say when they pick up again, with **Resume now**. The chevron shows the agent tree. The
  newest finished run tops the Recent list with how it ended: "Merged into main" (or "Merge denied" when you denied
  it), files and lines, whether its checks passed, and what it cost when API spend was billed. The cards also read in
  light mode.
- Harness API: a merge waiting for approval now says what it would land. `approval.requested` and `snapshot.approvals`
  carry `subject.files` (path, status, lines added and removed; the 20 biggest changes), `subject.filesTotal`,
  `subject.added` and `subject.removed`, read when the merge was parked; snapshot approvals also carry `requestedAt`.
  An agent's `result` records how its merge ended (`merge`: target and merged, failed or denied) and, when its checks
  failed, how (`verification.checks.reason`) and the lines of the check output that name the failure
  (`verification.checks.excerpt`). `capcomd merge --json` of a parked merge includes the same `diff`.
- Menu bar app: the folder picker (**+ › Choose Project Folder…**, and Choose… in Settings › Runs) opens in front of
  other apps' windows and keeps the folder you pick; it could open behind the app you were using, and the first click
  in it closed it with no folder. After you pick a folder the menu bar panel opens again on what the folder needs.
- Menu bar app: set a project up right in the composer. Pick a folder with **+ › Choose Project Folder…**: a capcomd
  project is used at once as before; any other folder gets an orange dot on its chip and, in place of the tool row, what
  it needs next. A GitHub checkout shows its repository, the target branch, how changes land (pull requests, or pushes
  when the GitHub CLI isn't logged in, with **Log In…**), the agents that can work on it, and a spend cap when one of
  them would bill an API key where your runs go; edit any of them in place and press **Set Up**, or **Set Up and Start**
  when you've already typed a goal. A folder that isn't a git checkout offers **Initialize Git**; a checkout with no
  remote offers **Publish to GitHub** (pick the account or organization, the name and Private / Public; it says first if
  the first commit would include files that look like secrets), then goes straight into the setup. A checkout on
  another host offers **Open in Terminal** for `capcomd setup project`, and any folder **Choose Another Folder…**.
  **Cancel**, the chip's × or Esc go back to the project you had; new runs never move until the folder is set up.
  Needs a capcomd with `projects.setup` (and `projects.git` for Initialize Git and publishing); with an older one, a
  picked folder is used as before. Settings › General has a new **Keep .capcomd/ out of git** switch (off by default):
  projects you set up from the app from then on get `.capcomd/` added to their .gitignore.
- Harness API: take a plain folder all the way to a GitHub project from the menu bar app (capability `projects.git`).
  `POST /v1/projects/git-init` starts a git repository (`git init -b main`, no commit) in a folder that isn't in one
  (never your home folder, a folder that holds it, or capcomd's own settings). `GET /v1/projects/publish-options`
  (read scope) says, for a checkout with no origin, whether the GitHub CLI is logged in, the accounts you can publish
  as (your GitHub login, then your organizations), a repository name from the folder's name, and how many files the
  first commit would hold, listing any that look like secrets (`.env` and `.env.*` other than
  `.env.example`/`.env.sample`/`.env.template`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, SSH private keys, `.netrc`,
  `.git-credentials`, an `.npmrc` with an auth token). `POST /v1/projects/publish` makes the first commit ("Initial
  commit", what `.gitignore` ignores stays out) when there is none and creates the repository, private or public,
  with `gh repo create --source … --remote origin --push`. It refuses, with a sentence and the field it's about,
  while the first commit would include likely secrets (add them to `.gitignore`) or more than 2000 files (add a
  `.gitignore`), when git has no `user.name`/`user.email`, or when the GitHub CLI isn't logged in; a name that's
  taken on GitHub is 409. Both POSTs need the `configure` scope and an `Idempotency-Key`, and are recorded on the
  daemon stream as `project.git_initialized` and `project.published` (names and counts, never file names or
  contents).
- Harness API: `POST /v1/projects` no longer needs `check`: leave it out to keep the project's current check, or to
  use the one `GET /v1/projects/inspect` suggests (possibly none). Send `gitignore: true` to have capcomd add
  `.capcomd/` to the checkout's `.gitignore` (created if missing; nothing changes when git already ignores it).
  `capcomd setup project` is unchanged.
- Harness API: set a folder up as a capcomd project without Terminal (capability `projects.setup`), so the menu bar
  app can offer it for a folder you pick. `GET /v1/projects/inspect?path=` (read scope, writes nothing) says what a
  setup form needs: the git checkout the folder is in, its origin (the repository a project always uses), its branches
  as your local refs know them, the check `capcomd setup project` would suggest, whether pull requests work (`gh` is
  logged in), and which of Claude Code and Codex have a login and whether one would bill an API key (then a spend cap
  per run is asked). What blocks a folder comes back as `problems`, each with a code and a sentence to show: `not_git`,
  `home` (your home folder, where capcomd keeps its own settings), `no_origin`, `not_github` (the app sets up GitHub
  checkouts; others still work with `capcomd setup project` in Terminal) and `not_found`. `POST /v1/projects` (the
  `configure` scope, an `Idempotency-Key`) takes the answers (`mode` pr or direct, `target`, `check`, `agents`, and
  `budgetUsd` when asked), checks them again, writes the same `.capcomd/config.json` and `.capcomd/agents.json`
  `capcomd setup project` writes for the same answers (merged into what's there, keeping your profiles), and adds the
  folder to capcomd's projects; new runs can then use it (`repo` in `POST /v1/runs` and `GET /v1/run-options`). A
  refusal is 422 with the reason and the field it's about; if the folder's origin changed since it was inspected
  (send `expect.repo`), it's 409 and nothing is written; capcomd won't write through a `.capcomd` that's a symlink out
  of the checkout. Each setup that changed something is recorded on the daemon stream as `project.configured`.
  Setting up needs a token with the `configure` scope, as changing a place's settings does.
- Fix: a place's Machines list (and Delete) could show another capcomd's machines as "left behind". A boxd org lists
  every member's machines, and a second capcomd on the same Mac (another checkout, a test daemon) sees the same Docker
  containers, so a teammate's working agent could read "Delete this machine? No agent is using it." and Delete would
  have destroyed it. The same happened to a live agent of an old run (beyond the 500 most recent). capcomd now keeps
  its own record of every machine it creates (`~/.capcomd/state/machines/`, one file per machine, until the machine is
  deleted), lists a machine nobody uses only when it's in that record, and asks a recorded machine's agent directly
  before calling it left behind. Another capcomd's machines aren't listed at all, and deleting one by id is 404 without
  asking the provider. When capcomd can't read its record, those machines show without a Delete button. Machines made
  before this version aren't in the record: they no longer appear in the list (unless an agent is still using one) and
  can't be deleted from the app; their idle lifetime deletes them.
- Harness API: delete a machine (capability `sandboxes.actions`). `POST /v1/sandboxes/{name}/resources/{id}/actions/delete`
  (steer scope, an `Idempotency-Key`, no body) deletes one of capcomd's machines at a place. For an agent's machine it
  cancels that agent (and the agents it started) the way `capcomd cancel <run> <agent>` does, and the agent's machine
  is deleted as it stops; a machine left behind is deleted at the provider; a machine running capcomd's own checks,
  login or environment build can't be deleted (409). capcomd looks at the machine again just before it acts: if who
  uses it changed since it was listed, nothing is deleted (409), and a machine that's already gone answers
  `changed: false`. A provider that doesn't answer is a new 503 `unavailable`. Machines you can delete carry
  `destructive: true` and a `confirm` question to ask first ("Delete worker's machine? This stops the worker on “…”.
  Work since its last checkpoint is lost."). Every delete is recorded on the daemon stream as
  `sandbox.resource_action` (who asked, and which agent was stopped) and `sandbox.resource_deleted`; machines capcomd
  deletes by itself are recorded too, with why: `idle_lifetime` (Docker's 5-minute sweep, or a machine's own idle
  lifetime) or `run_ended` (its agent finished, failed or was stopped). Deletes boxd makes on its own aren't seen.
- Menu bar app: Delete… on a machine in a place's Details (with a capcomd that has `sandboxes.actions`), next to Open in
  Terminal. It asks first with capcomd's question and a red Delete button; for a working agent it says that the agent
  stops and its work since the last checkpoint is lost. If capcomd refuses (the machine changed, it's capcomd's own, the
  provider didn't answer), its reason shows under the machine. Machines running capcomd's own jobs still have no
  buttons.
- Docker's sweep no longer counts a container it failed to remove as removed; it tries again next time.
- Menu bar app: build it as a real Mac app. `apps/menubar/scripts/build-app.sh` makes
  `apps/menubar/build/capcomd.app` (with its pixel bot icon and the repo's version), so Open at login and
  notifications work and About shows the app's version. It's signed ad hoc, which means the Keychain asks again for
  the app's token after every rebuild; set `CAPCOMD_SIGN_IDENTITY` to a code-signing identity of yours and "Always
  Allow" lasts across rebuilds. `--debug` makes a debug build. See `apps/menubar/README.md`.
- Harness API: change a place's settings (capability `sandboxes.settings`). `PATCH /v1/sandboxes/{name}/settings`
  with `{values: {idleLifetime: "14400"}, rev}` sets how long an idle machine is kept before it's deleted: 15 minutes,
  1 hour (the default), 4 hours or 12 hours, per place. It needs a token with the new `configure` scope
  (`capcomd clients add <name> --scopes read,steer,approve,configure`); a stale `rev` is 409, a value that isn't one of
  the choices is 422. The choice is kept in your user config (`~/.capcomd/config.json` `sandboxes.<name>.idleLifetime`)
  and applies to runs started after it, no restart needed: each run keeps the lifetime it started with, and its agents'
  machines (and their renewals while the agent works) use it. `CAPCOMD_SANDBOX_IDLE_SECONDS` in capcomd's environment
  overrides it and makes the setting read-only. Each change is recorded as a `sandbox.settings_changed` event on the
  daemon stream, with who made it.
- Harness API: machines capcomd makes for its own jobs (a run's checks, `capcomd auth login`/`auth status`,
  `capcomd env build`, `capcomd env doctor`) are listed under `GET /v1/sandboxes/{name}/resources` as running with an
  owner of their kind (`check`, `login`, `env_build`, `doctor`) and a line saying what they do ("Checks for run-…",
  "Logging in to Claude Code", "Building the agent environment"), not as left behind; they offer no actions. Resource
  owners now carry `kind` and `label`, and `runId`/`agentId` are null when the machine isn't an agent's.
- Menu bar app: "Delete idle machines after" in a place's Details can be changed (with a capcomd that has
  `sandboxes.settings`). A token made before this release can't change it: the row says "Reset your token to change
  these", and Reset… in Settings now makes a token that can. Machines running a run's checks, a login or an
  environment build read as such ("checks · run-…") and are never shown as left behind.
- Harness API: a place's details, for a settings screen that works for any provider (capability `sandboxes`).
  `GET /v1/sandboxes` lists each place agents run (today Local · Docker and Cloud · boxd) with what it can do, whether
  it's available and whether it's the default. `GET /v1/sandboxes/{name}` adds its settings and info rows as typed
  fields the app renders as they come: "Delete idle machines after" (1 hour today; it can't be changed yet), Logins
  (whether every login there is bound to its AI's API host) and Checkpoints ("After each commit and every 10
  minutes"). Read scope, local reads only, never a credential.
- Harness API: the machines capcomd's agents run on (capability `sandboxes.resources`).
  `GET /v1/sandboxes/{name}/resources` lists them with the run, agent and task each belongs to, or `orphaned` for a
  machine capcomd left behind, with when it was created and when it will be deleted; `…/resources/{id}` adds the
  command that opens a shell in it. The provider is asked at most every 10 seconds; when it doesn't answer, you get
  its last list marked `stale` with the reason.
- `capcomd sandbox shell <runId> <agentId>` opens a shell in the machine an agent runs on (boxd VM or Docker
  container), and `capcomd sandbox shell --sandbox docker|boxd --machine <id>` in a machine capcomd left behind. It
  warns that you're inside an agent's sandbox, accepts only capcomd's own machines and uses your local credentials.
- Harness API: `GET /v1/logins` entries carry `hostBound` and `boundTo` (the host a login is bound to, e.g.
  api.anthropic.com), and `GET /v1/logins` and `GET /v1/environments` take `?sandbox=` for one place's rows.
- Harness API: place names in `POST /v1/runs` `sandbox`, `GET /v1/run-options` and the Settings routes are now
  plain strings checked against the places the daemon lists, and `drivers[].sandboxes` is a map keyed by place name.
  The same values are sent and accepted; a client generated from `openapi/capcomd.json` sees a string and a map where
  it saw an enum and a fixed object. A refused `driver`/`sandbox` pair now names boxd as "Cloud" (it said "VM").
- Menu bar app: Settings › Runs has one section per kind of place, "Local" (a laptop) and "Cloud" (a cloud), as the
  composer's Local / Cloud switch shows them; the provider's row in it
  (Docker, boxd) shows **Default** or **Make Default**, and **Details…** (with a capcomd that describes its places).
  Details… opens a sheet that shows whether the place can be used, its agent environment, the machines agents are running there right now (who
  uses each one and for how long, and any machine left behind that no agent owns), how long an idle machine is kept
  ("Delete idle machines after"), whether logins there are bound to their AI's API, and
  when work is checkpointed. **Open in Terminal** opens a shell in a machine. If the provider can't be reached, the
  last list stays with a note. Done or Esc closes it.
- capcomd can ask you itself before a merge into a protected branch: set `"driver": {"approvals": "elicit"}` in a
  project's `.capcomd/config.json` (or `capcomd setup agent --approvals elicit`). Your agent calls `capcomd_approve`
  and capcomd sends its own prompt through the agent's MCP client (in Hermes: the terminal, or Allow / Deny buttons in
  Telegram, Slack…) naming the project, repository, run, merge, target, the exact commit, the checks that passed and
  the reviewer's verdict (fenced as data). Only your accept approves, and only if the branch still points at that
  commit; decline, cancel or no answer within `driver.elicitTimeoutSeconds` (default 300) leaves the merge waiting,
  and the tool says "No decision: the merge is still waiting. Don't retry; ask the user." A client that can't show
  such a prompt is refused, as before. It's the recommended setting for Hermes; for Claude Code, whose hooks can answer
  prompts, only with managed hooks (add `"claude-code"` to `driver.elicitClients`). `client-confirmed` still works but
  is no longer recommended.
- `capcomd_approve` is marked as needing a person (Claude Code asks before every call, even in bypass or auto mode)
  and is no longer marked idempotent.
- Hermes: one capcomd for all your projects. `capcomd setup agent` now writes a single `mcp_servers.capcomd` entry with
  no `cwd` and adds the checkout you run it in to capcomd's project list (`projects` in `~/.capcomd/config.json`; the
  first is the default, `--default-project` changes it). An entry an earlier version pinned to a folder is migrated:
  the folder joins the list. MCP tools take an optional `project` (a name or a checkout's path; a run's tools default
  to the run's project), results and approval prompts name the project, and the new `capcomd_projects` tool lists
  them. `--hermes-entry-per-project` still writes a separate entry pinned to one checkout. In a terminal, setup now
  asks who approves merges for Hermes: capcomd asking you in Hermes (`elicit`, recommended) or you with `capcomd
  approve`; `--yes` alone changes nothing. The entry also gets `timeout: 360` when it has none, so a tool call
  outlives the approval prompt.
- Docs: Hermes recipes for a nightly run that stages but never merges into a protected branch, a morning digest with
  no model, and narration with `/heartbeat` ([integration-agents.md](docs/integration-agents.md#recipes-no-new-code)).

- Harness API: three read-only routes for a settings screen, each with its capability in `GET /v1/health`.
  `GET /v1/logins` (`logins`) says, for Claude and Codex in each sandbox (docker, boxd), whether agents can log in,
  how (a plan login or an API key), where the login is kept, and the `capcomd auth login … --sandbox …` command that
  logs in there. `GET /v1/environments` (`environments`) gives each sandbox's agent environment: `ready`, `missing`,
  `building` (a `capcomd env build` is running) or `failed` (the last build failed), with its tool versions, when it
  was built and the `capcomd env build --sandbox …` command. `GET /v1/service` (`service`) says whether capcomd is
  installed and loaded as a background service, with the install and uninstall commands. All three need the `read`
  scope, only read local state (cheap to poll) and never include a credential.
- `capcomd env build` now leaves a small status file next to the environment ledger while it runs, and records when a
  build fails, so `GET /v1/environments` can report a build in progress or a failed one.
- Menu bar app: a Settings window (⌘, or Settings… in the composer's + menu) with General, Accounts, Runs and About.
  General shows whether capcomd is connected and its version, keeps capcomd running as a background service, opens
  the app at login, turns the menu bar bot's faces on or off, and turns approval and finished-run notifications on or
  off (finished runs now include runs that failed or were stopped). Accounts shows whether Claude and Codex are logged
  in on Cloud and on Local, the boxd API key and this app's token, with Log In…, Set Up… and Reset… buttons that open
  Terminal with the command ready; the row updates by itself when you're done. Runs sets what new runs start with
  (project, driver, effort and where they run, the same default the composer's Local / Cloud switch changes) and shows
  each place's agent environment, with Build… and Rebuild…. With an older capcomd, the rows it can't report are hidden
  or say so.
- Menu bar app: the token prompt named a command that doesn't exist (`capcomd token`); it now says to make a token
  with `capcomd clients add menubar --scopes read,steer,approve`.

- Runs on boxd machines are now called **Cloud** (they were "VM") in the menu bar app and in run options and their
  messages (`GET /v1/run-options` `label`, e.g. "Not logged in to Claude Code for Cloud"). The sandbox's name stays
  `boxd` (`--sandbox boxd`, `"sandbox": "boxd"`).
- `capcomd setup agent` (and `capcomd setup`) now also sets up [Hermes](https://github.com/NousResearch/hermes-agent)
  when it's installed: it registers `capcomd mcp` in Hermes's `config.yaml` (`mcp_servers.capcomd`, run in the
  repository you set up, `trust: untrusted` so Hermes asks you before merging, cancelling or approving), denies
  `capcomd approve` to Hermes's terminal, and installs the orchestration and setup skills in Hermes's skills
  directory. The file is edited in place (your other servers, settings and comments stay; the old file is kept as
  `config.yaml.capcomd.bak`), and re-running updates the entry instead of adding another. In a terminal it asks
  whether Hermes may approve merges into protected branches after asking you (`--approvals client-confirmed`;
  default: you approve with `capcomd approve`). `--no-hermes` skips it. `capcomd setup check` has a `hermes` line.
  See docs/integration-agents.md#hermes.
- Inside a boxd machine without a boxd API key (Hermes on its own VM, say), capcomd started by Hermes or as a
  service now uses the machine's credentials too: `capcomd setup` records the machine in `~/.capcomd/config.json`
  (`CAPCOMD_BOXD_MACHINE`). Before, those processes didn't see the machine's `BOXD_VM_*` variables and asked for
  `BOXD_API_KEY`. If you set up capcomd on such a machine before, run `capcomd setup accounts` (or
  `capcomd setup agent`) once more.

- Agent threads no longer show "System: task_started" and "System: task_notification": Claude Code's notices that a
  background task (such as a planner's `capcomd await`) started or ended. The command's row and the child's hand-back
  already show both. Threads recorded before this keep them.
- Menu bar app: when capcomd comes back after being unreachable, the app reads again what it offers, so the composer's
  Local / Cloud switch and driver chip return. Opened while capcomd was down, the app used to lose them until restarted.
- Menu bar app: the panel no longer jumps when it changes height. Folding a thread's task (or a thought, a command or a
  diff) used to show the panel half the difference lower for a frame, so the header flashed down and back up; folds
  now snap without animating, and the window follows the panel in the same frame.
- Menu bar app: an agent's task at the top of its thread is folded by default ("› Task" and its first line, like a
  thought); a click shows all of it, no longer cut at four lines.
- Menu bar app: a reviewer's verdict in its thread shows as a card (a green or red seal, "Passed review" or "Didn't
  pass review", then each reason) instead of raw JSON (`{"passed": true, "reasons": [...]}`), under any prose before it.
  The reviewer's bot leads the card, cheering with a happy face when the work passes and making its "oops" face when
  it doesn't.
- Harness API: each agent's step history. Every time an agent finishes a step (read some files, edited, ran the
  tests, started sub-agents…) the run's event log gets an `agent.step` event for that agent, in order, with
  `{kind, n, startedAt, endedAt}` and a past-tense `text` ("Read 4 files", "Ran the tests"). They are durable: replayed
  by `GET /v1/events?scope=<runId>` and delivered on the run stream, so a client can show what a finished agent did,
  not only its last activity line. At most 500 per agent; a cancelled agent's unfinished last step is not recorded.
  Clients detect it with the capability `agent.steps` in `GET /v1/health`.
- Menu bar app: Activity shows each agent's steps in order ("[bot] Read 2 files", "[bot] Edited a file", "[bot] Ran
  the tests") instead of only its latest line; a working agent's live line follows its history. Needs a capcomd with
  `agent.step` events; older ones show one row per agent as before.
- Menu bar app: shell commands and other tool calls show a terminal icon (`>_`) instead of a wrench, in threads and in
  Activity; in a thread, every shell command does, since its row shows the command itself.
- Menu bar app: every Activity row leads with the bot of the agent that did it ("[bot] Ran the tests"), with its name
  and role as the tooltip; verify, merge and approval rows lead with the bot whose work they were. Steps of the run
  itself keep their icon.
- Menu bar app: the composer shows who can drive a run for the project you picked and where it runs. Claude logged in
  for Cloud only shows as unavailable on Local, saying which command fixes it; a folder that isn't a capcomd project says
  so. Before, it showed the daemon's own answer, so a run could be offered and then fail.
- Menu bar app: a run that hasn't started its first step is headed "Starting…" (not its goal twice), and its Activity
  says "Nothing has happened yet." instead of staying blank.
- Agents' commits, and the pull requests capcomd opens for them, are titled with what the change does, cut at a word
  ("In src/math.ts add and export function multiply(a: number, b: number)…"), instead of the agent's id followed by
  the task cut mid-word ("agt-k825d4…: In src/math.ts add and export function multiply(a: number, b"). The task and
  agent are still in the commit's `Capcomd-Task` trailer.
- Fix: runs started from the menu bar app or `POST /v1/runs` for a project (`repo`) now use that project's agent
  profiles (`.capcomd/agents.json` from `capcomd setup project`). Their planner used to fail about 5 seconds in with
  "An internal error occurred", because the daemon looked the profile up in its own agents file. Every agent now runs
  with the profile it was spawned with, including a planner whose provider `driver` swapped.
- When an agent can't start because of its configuration (an unknown or invalid profile, missing credentials), its
  result and its driver log now say what's wrong (e.g. `unknown agent profile "planner" …`) instead of "An internal
  error occurred", and it fails at once instead of retrying three times.
- `GET /v1/run-options?repo=<project checkout>` answers for a run of that project, with its own profiles (capability
  `runs.options.repo`); a directory that isn't a capcomd project is 422 with the same message `POST /v1/runs` gives.
  `POST /v1/runs` checks `effort` against the body's `repo` too.
- `GET /v1/run-options` says, for each driver, whether it can run in each sandbox: `drivers[].sandboxes.docker` and
  `.boxd`, with a reason naming the command that fixes it (capability `runs.options.sandbox`). Logins and agent
  environments are per sandbox, so Claude logged in for boxd only shows as unavailable for Local. `POST /v1/runs` with
  a `sandbox` the driver can't run in is now refused at once (422, with that reason) instead of failing later.
- `capcomd env build`, `env status`, `auth login|status|logout` and `doctor` take `--sandbox docker|boxd` to work on
  that sandbox instead of `CAPCOMD_SANDBOX`. The "no capcomd env snapshot" error names the sandbox and the exact
  command (`capcomd env build --sandbox docker`), and no longer says "in the VM" for Docker.
- A run that can't start is now refused with the reason, instead of showing as running forever with no agents. For
  example, starting a run on Local (Docker) before its agent environment is built (`capcomd env build --sandbox docker`) now fails
  right away: `capcomd run` exits with the error, and the menu bar app (`POST /v1/runs`) shows it. If the run's
  planner still can't be started once the run is under way, the run ends as failed with that error as its reason
  (in `capcomd status`, `GET /v1/runs` and the run's events) instead of staying "started".
- Stop (`capcomd cancel <runId>`, the menu bar app's Stop) now ends a run that never got an agent running, such as one
  whose start failed or whose agents were all stopped before they began. Before, it answered "nothing to cancel" and
  the run stayed open. Only a run that has already ended answers "nothing to cancel" now.
- Harness API: a run that ended without its agents ending it has a new `run.ended` event (`state` failed or
  cancelled, with a `reason`); the lifecycle feed shows it as `run.failed` or `run.cancelled` with that `reason`. `GET /v1/runs` shows
  such a run as `failed` or `cancelled`.

- Agents no longer fail when the daemon restarts. Before, agents that were running when `capcomd serve` stopped or
  restarted (a Ctrl-C, a service restart, an upgrade) ended as failed a few seconds later, with "An internal error
  occurred" or a connection error as their result. Now each agent waits for the daemon to come back (up to 5 minutes,
  `CAPCOMD_DRIVE_OUTAGE_MS`) and then runs its task again in its VM, without counting the interruption as a failure;
  the run it had going there is stopped first, so two copies never work in one checkout. If the daemon stays down
  longer, the agent stays running and the next `capcomd await` picks it up. The work done before the restart is not
  kept: the task starts over.
- Menu bar app: an approval that's still waiting keeps its project's card under Active, even after its agents have
  finished; before, the card moved to Recent and took its Approve / Deny with it, while the menu bar still counted it.
- Approvals for an agent's merge read "Merge this agent's work into main?" and name the branch, instead of the agent's
  id ("Merge agt-mvqa… into main?").
- Fix: a client on the daemon or project event stream (the menu bar app) could overload the engine until `capcomd
  serve` gave up on it ("engine on :6420 stopped answering") when the daemon's state remembered runs its run list no
  longer shows. Each such run is now checked once instead of twice a second, the stream never starts a new check
  before the last one finished, and reading a run's events no longer creates an empty run on the engine.
- Fix: `capcomd serve` now stops the Durable Streams services process (port 8642) when it exits, including when its
  watchdog stops it. It used to keep running, hold the port so the next `capcomd serve` couldn't start its own, and
  attach itself to that daemon's engine.
- `capcomd serve` names the process holding a port it needs ("capcomd serve: :6421 is held by pid 4242 (rivet-engine)"),
  and on the default port it also checks the services port (8642, or `RIVET_PORT`) before starting, instead of
  starting an engine whose services then can't bind.
- `capcomd serve` stops the engine together with anything the engine started, including after the engine died. When
  its watchdog gives up on the engine, it now waits for the engine to stop before exiting and lists the harness API
  requests that were still waiting for an answer.
- Menu bar app: after the daemon restarts, its feeds reconnect at random, growing intervals (up to 5 s) instead of all
  at once.
- Menu bar app: an ended run's view is titled by how it ended ("Done in 7s", "Stopped after 32s") instead of its
  last step.
- Menu bar app: in a run's view, click an agent's row in Activity to read its thread; that's how you get back to
  what each agent said once the run has ended.
- An agent's log no longer fills with the same "pump error: VM … not found" line after it's paused or stopped;
  the error shows once.
- Menu bar app: the panel stays live. It used to stop updating after a while (a quiet connection was dropped, or the
  daemon restarted) and kept showing old state; it now reconnects within a few seconds, and says "Can't reach capcomd. Reconnecting…" while the daemon is down. Runs started elsewhere (the
  CLI, another agent) appear as they start, with their agents, even with many runs around; before, past about seven
  runs, new ones showed no agents. An ended run's view no longer offers Pause and Stop. Agents you
  stopped show a grey stop mark instead of a red failure, and agents in the Activity list show their bots. When several agents
  changed files, each row in Files shows the bot of the agent that changed it.
- Daemon: event streams are no longer cut after 10 seconds of quiet (the heartbeat comes every 15).
- Trace: git steps are named after their command (push, clone, checkout) even when git gets options first; they read
  "-c" before, and a push could show the remote instead of the branch. In the menu bar's Trace view, paused agents
  show a pause mark instead of looking queued.
- Menu bar app: each goal you start is now its own card. Before, every run in the same repository was folded into one
  card, titled after whichever goal came first; reruns of the same goal still share a card. A paused agent now shows
  a pause mark in the tree and its thread.
- Menu bar app: the menu bar icon appears right away even while macOS is asking whether the app may read its token
  from the Keychain (the panel says it's waiting); before, nothing showed until that prompt was answered. When no AI
  can drive a run yet, its menu stays visible, dimmed, with the reason (for example "No planner profile").
- Menu bar app: the send button is always white (its arrow dims while there's nothing to send), and the panel grows
  wider when the controls under the goal need the room, instead of spilling past its edge.
- Menu bar app: choose how a new project runs. Under the goal, a two-icon switch (laptop or cloud) picks where its
  agents work (Docker on this Mac, or boxd VMs), and a Claude Code / Codex menu by the send button picks the AI that drives it as
  its planner, and how hard it thinks: the bars on that menu show the reasoning effort, which you can change in the
  same menu. Both apply to that run, and the app remembers your last picks. Needs a daemon that offers them.
- Menu bar app: you can now see which AI each agent runs on. The agent tree shows the Claude or Codex mark on every
  row (hover it for the model), and the agent's bot in the thread header, handoff cards and the team intro wears it
  as a small badge. Needs a daemon that reports it; older daemons show no mark. Folder chips in the tree now line up
  on finished agents too.
- API: `POST /v1/runs` takes `driver` (claude or codex), `effort` (the driver's reasoning effort) and `sandbox`
  (docker or boxd) to pick who drives a run, how hard it thinks and where it runs; `GET /v1/run-options` lists them,
  each driver's effort levels and whether each is available (capability `runs.options`). Agents now also report their
  `effort`. On the command line: `capcomd run <goal> --planner-provider claude|codex` runs the project's planner on
  that provider (with the model and login of your profile for it, else the provider's defaults), `--planner-effort
  LEVEL` sets its effort, and `--sandbox docker|boxd` runs that run's agents and checks there instead of on
  `CAPCOMD_SANDBOX`. Profiles take `effort` too (`capcomd agents set NAME --effort high`; claude: low to max, codex:
  minimal to high), and `CAPCOMD_AGENT_EFFORT` overrides it.
- API: agents now report which AI provider (claude or codex) and model they run on, as `provider` and `model` on
  each agent (GET /v1/runs/{runId}/agents and the stream's `snapshot.agents`). `provider` is null for a fake agent;
  `model` is null when the provider's default model is used. The `agent` field of `agent.spawned` events now has a
  documented shape (`kind`, `provider`, `model`, plus the profile's other settings).
- Menu bar app: opening the @ mention or / skill list in a thread no longer blanks out the top of the conversation;
  the list now floats over the thread.
- Menu bar app: when you @ mention an agent in a message, it becomes a pill with the agent's bot and name, right
  where you typed it ("ask [Bolt] to retry shard 3"). Delete removes it in one keystroke, and your sent message shows
  the same pills instead of the raw handles. The back button in a run or thread is now round.
- Menu bar app: every agent's bot now has a name, and inside a thread you talk to it by name. The header shows the
  bot's name ("Bolt") with its role and project on one quiet line under it, the message box says "Tell Bolt…",
  handoff cards lead with the bot's name, and you can @ mention an agent by its bot's name. The agent tree
  keeps roles; hover a bot to see its name. VoiceOver reads both.
- Menu bar app: a new look for the panel and for writing to agents. The panel has large rounded corners. Starting a
  project is now a roomy box at the top: which project folder it goes to is a chip you can change or clear, you type
  the goal in large text, and a round white button starts it. Writing to an agent works the same way, with the agent
  shown as a chip with its bot and buttons for @ mentions and / skills. Finished projects show as "Recent" rows with
  their bot, and ⌘1, ⌘2 and ⌘3 open the first three.
- Menu bar app: the panel no longer has a footer bar; it ends with your projects. A run's Pause, Stop and Open in
  terminal bar is unchanged.
- Menu bar app: two small moments with the bots. When a run starts, its card first introduces the team for a few
  seconds: the planner waves over the agents it spawns, each with its bot's name. When a run finishes successfully,
  its card shows the team cheering for a couple of seconds, in party hats and confetti, before it becomes the finished
  line. Failed or stopped runs don't celebrate; with Reduce Motion the team simply fades in.
- Menu bar app: on macOS 26 and later the panel's controls (the project field, the message box, Back, Approve and
  Deny, a run's Pause and Stop bar) use Liquid Glass; earlier macOS versions keep today's look. Approval notifications now show the
  waiting agent's bot and have Approve and Deny buttons, so you can decide without opening the panel. Clicking Approve
  or Deny gives a light trackpad tap. With Increase Contrast, cards get a clear border; with Reduce Transparency, the
  panel is drawn solid.
- Menu bar app: small finishing touches to match the bots. The agent tree's lines are dotted like circuit traces,
  agents that are working have a soft glow behind their visor, a bot blinks when you point at it, the agent waiting
  for your approval waves, a run that just finished gets a brief sparkle, and an empty panel shows the pixel CAPCOMD
  logo. The line between a card's folders and its agents is gone. Nothing moves when Reduce Motion is on.
- Menu bar app: every agent now has its own little pixel bot, in the agent tree, the thread header, handoff cards and
  the @ mention list. The bot is the same every time for the same agent, and agents in one run look different from each
  other. The menu bar icon is now a bot head whose face shows what is going on: sleepy when nothing runs, eyes open while
  agents work, and a raised hand (next to the approval count) when something needs you.
- Menu bar app: stop an agent from its thread. While it works, press Esc in the empty message field or click the stop
  button; the thread says "Stopping lead…" until the agent has pushed its work and paused, then "lead is paused" with
  Resume. Pausing an agent pauses the agents under it too; the rest of the run keeps going. Needs a capcomd daemon that
  supports pausing one agent (it advertises `agent.pause`); with an older one the stop control stays hidden.
- Menu bar app: in the run view, the Activity list and the collapsed step strip sit 4 pt closer to the step bar, as
  designed.
- Menu bar app: an agent's thread now shows what it actually did, as it happens: its messages with headings, lists,
  inline code, code blocks (lightly highlighted, with Copy) and tables; "Thought for 8s" lines that unfold into the
  reasoning; one line per tool call with its duration that opens to show the arguments and result; file edits as a small
  diff with the file's name and `+n −n`; and a card when a
  child agent hands back, with its summary and artifacts, that opens the child's thread. Your messages sit between
  them. Web links show where they really go and open in your browser; images the agent produced load from capcomd,
  and images from the internet load only when you click them. Needs a capcomd daemon with agent threads; with an
  older one the thread shows the same lines as before.
- `capcomd serve` no longer takes over a harness socket another daemon is serving. Before, a second `serve` (or a
  test run) replaced `~/.capcomd/harness.sock`, and the running daemon's menu bar app and other harness.v1 clients
  lost it (connection refused) until that daemon was restarted. Now `serve` exits 1 with an error naming the socket and
  the running daemon's version; to run a second daemon, give it its own socket with `--harness-socket PATH` or
  `CAPCOMD_HARNESS_SOCKET`. A socket left behind by a daemon that died is still replaced, and on shutdown `serve`
  removes the socket only if it is still its own. `CAPCOMD_NO_CONFIG=1` now also skips the config's `harness.socket`.
- Harness API: `GET /v1/runs/{runId}/agents/{agentId}/thread` returns an agent's thread ready to render: its messages
  and thinking as a sanitized block tree (headings, lists, code, tables, quotes, links, images), each tool call as one
  line ("Run bun test", "Read ids/v1/schema.json") that shows as running and then finished, with its duration when the
  agent's CLI reports one, its plan as a checklist, errors, and its final result. Links say where they really go (web
  host, a file in the agent's workspace, an attachment, another agent or run, or nowhere), and images point at files
  the daemon serves (`GET …/attachments/{id}/content`, `GET …/agents/{agentId}/workspace?path=`) or at remote URLs a
  client loads only on a click. Add `?thread=1` to a run stream for live `agent.thread_item_changed` updates. The
  transcript route and `capcomd logs` are unchanged.
- Agents that can spawn (planners, leads) now have a thread too; before, nothing they did themselves was recorded
  for a client to show. When a child finishes, its parent's thread gets a hand-back item with the child's summary and
  its artifacts as links and thumbnails.
- Harness API: a thread's tool items for Claude Code file edits (Edit, MultiEdit, Write, an inserted notebook cell)
  now carry `tool.diff`: the file's path in the workspace, `added` / `removed` line counts for the whole change, and
  its first 40 lines as context, removed and added lines (`op` " ", "-", "+", and "@" between hunks), ready to draw as
  a diff card. While the call runs it shows the change the agent asked for; when it returns, the patch Claude Code
  applied, with surrounding lines. The daemon never reads the file: everything comes from the agent's own events.
  `tool.diff` is null for other tools and for Codex file changes (Codex reports which files changed, not the lines;
  they stay in `tool.files`). The thread format stays `blocks/1`.

- Menu bar app: project cards now match the approved design. Each card is titled by the project's goal, shows the
  folders its agents work in as chips (up to three, then `+n`), and nests every run of the project as an agent tree.
  Run ids no longer appear on cards (they stay in the run view), and a card waiting for your approval gets a faint
  amber tint instead of a coloured border. Click a card's title to open its run. Running status marks are blue even
  when another app is in front.
- Menu bar app: each running agent on a project card shows what it is doing right now under its name ("Reading 4
  files"), updated live. An agent waiting for your approval shows the question there instead, with the branch line
  beneath it and Deny / Approve; Approve stays blue even when another app is in front. Needs a capcomd daemon that
  reports agent activity; with an older one the line is simply absent.
- Menu bar app: the Active list shows only work in progress. A run that finished, failed or was stopped leaves its
  project's card, and a project with nothing left running drops below the cards as one line saying how its latest run
  ended, how long it took and how many folders it touched ("Done in 4m · 3 repos", "Failed after 12m"); the newest
  three are kept, and clicking one opens its run. A paused run stays in the Active list.
- Menu bar app: the run view is rebuilt to the approved design. **Activity** lists each agent's work in plain words
  ("Read 4 files", "Editing 3 files") by phase, with "now" / "6m ago"; finished steps carry no status icon, and the
  list collapses to one row of step icons (⌘\). **Trace** shows the run's model calls, sandbox and git steps with
  timing lanes, follows live, and offers "Jump to now" when you scroll back. Activity or Trace (⌘1/⌘2) is remembered.
  Below, **Log** tails the working agent's output and **Files** lists what the run changed with `+n −n`, one at a
  time. The footer can **Pause**/**Resume** and **Stop** the run (Stop asks once) and **Open in terminal** runs
  `capcomd tui` for it. Pause, Stop and Files need a daemon with the new run controls and files routes; an older one
  says so instead.
- Menu bar app: the footer ("Open capcomd", "Summon ⌥Space") now sits on its own bar with a thin line above it, so
  projects scrolling underneath blur out instead of showing through the text.
- Menu bar app: talk to an agent from its thread. Type in "Tell lead…" and press Return (⇧Return for a new line);
  the message shows at once as your bubble and settles when capcomd confirms it, with Retry if it couldn't be sent.
  Type `@` to mention an agent working under this one, and `/` to attach a skill when your capcomd supports it.
  "lead is writing…" shows while the agent works. Needs a daemon with the agent messages route and a token with the
  steer scope.
- Menu bar app: start a run from the panel. Type a goal in "Start a project…" at the top (⌘K focuses it) and press
  Return; the new run shows up in the list. If capcomd has no default repository, the app asks once for the project's
  folder and remembers it. Needs a daemon with `POST /v1/runs` and a token with the steer scope.
- Menu bar app: the agent tree on each card matches the approved design: outline guide lines (they carry on past an
  approval or activity line), the folder each agent works in on its row when a run spans more than one, lowercase
  profile names with a short task id when two siblings share a profile, and profile icons drawn at one size
  (planner, lead, worker, critic; a hexagon with a dot for others). Folders come from capcomd's agent workspace.
- Menu bar app: opening a run or an agent's thread no longer draws it on top of the project list (both showed at
  once, and clicks could land on the hidden cards).
- Menu bar app: the panel is now as tall as what it shows instead of a fixed 520 pt. A short project list or a run
  view no longer leaves empty space at the bottom, and a long list grows up to 640 pt (or the height of your screen)
  before it scrolls. The Log box in the run view is now the designed four lines tall.
- harness.v1 now says what each agent is doing right now, in plain language: "Reading 4 files", "Running the tests",
  "Waiting for sub-agents", and in past tense once it stopped ("Read 4 files"). It is the new `activity`
  (`{text, kind, at}`, or null) on each agent in `GET /v1/runs/{runId}/agents` and `snapshot.agents`. For live updates,
  add `?activity=1` to a run stream, lifecycle feed included (`/v1/streams/{runId}/events?feed=lifecycle&activity=1`):
  you get `agent.activity_changed` frames, at most one per agent per second, sent live only (never replayed, no SSE
  `id`). The daemon writes the line from tool names, commands and capcomd calls; file names and command text never
  appear in it. Without `?activity=1` the streams are unchanged.
- The harness.v1 API can start a run: `POST /v1/runs` with `{goal, repo?, profile?, targetBranch?}` and an
  `Idempotency-Key` header does what `capcomd run --detach <goal>` does in that project's checkout and returns the
  new run at once (`state: "starting"`); it then appears on the `daemon` stream with `run.created` like a run started
  from the CLI. `repo` is the absolute path of a checkout you ran `capcomd setup project` in; without it the daemon's
  own repository settings (`CAPCOMD_REPO`) are used, and with neither the request is refused (422) with what to do.
  Retrying with the same key returns the same run instead of starting another. The client's token needs the `steer`
  scope: `capcomd clients add <name> --scopes read,steer,approve`.
- `capcomd run --detach -- "<goal>"` with a goal that starts with `-` now runs; the background run used to read the
  goal as a flag and fail.
- harness API: each agent now says where it works. `GET /v1/runs/{runId}/agents`, the `snapshot.agents` stream frame
  and `agent.spawned` events carry `workspace: {repo, path, label}` (null when the run has no repository), so a client
  can show a folder chip per agent and a run's distinct folders. Show `label` as is: the repository's name (e.g.
  `matchkey`), or the sub-folder when an agent is scoped to one. Today every agent works in its run's repository, so
  `path` is null; credentials in a repository URL are left out.
- The harness API has a new read route, `GET /v1/runs/{runId}/files`: the files a run's agents changed, each with
  lines added and removed (null for binary files), its status (added, modified, deleted, renamed…) and the agent
  whose work changed it. Each agent's work is its pushed commit, or its latest checkpoint while it still works,
  compared with where its branch left the run's target branch. Pass `agentId` for one agent and `limit` (at most
  500) to cap the rows; `truncated` says rows were left out. Refetch when the run stream shows a checkpoint, an
  agent finishing or pausing, or a merge with a seq above the answer's `asOf`. Merges now also record the target's
  commit before the merge (`targetBefore` on `merge.succeeded`).
- `capcomd pause <runId> [agt]` pauses agents: one that hasn't started is paused at once, and a running one stops at
  its next check with its work pushed to its branch (`Capcomd-Stop: paused`). `capcomd resume` runs them on from there.
- The harness API (what the menu bar app uses) can now control runs and steer agents, with a token that has the
  `steer` scope (`capcomd clients add <name> --scopes read,steer,approve`):
  `POST /v1/runs/{runId}/pause`, `/resume` and `/cancel`, and `POST /v1/runs/{runId}/agents/{agentId}/messages` with
  `{"body": "…"}` to send an agent a message. Each needs an `Idempotency-Key` header (a retry with the same key returns
  the first result), and the change shows up as the usual events on the run's stream (`agent.paused`, `run.paused`,
  `agent.resumed`, `run.cancelled`, `message.sent` with the `seq` the call returned). See docs/harness-contract.md.
- A run stopped with `capcomd cancel <runId>` now ends as `run.cancelled` in the lifecycle feed even when some of its
  agents had already finished (before, it could show as `run.completed` or `run.failed`).
- An agent that has just started no longer shows as stuck ("no heartbeat for Ns") in `tree`, `inspect` and the
  harness API while its VM is still coming up: its liveness is now counted from when it started, not from its spawn.
- Send skills with a message: `capcomd send <runId> <agt> <text> --skill NAME` (repeatable, at most 8), or `skills:
  ["name", …]` on the harness API's `POST /v1/runs/{runId}/agents/{agentId}/messages`. The agent reads each skill's
  `SKILL.md` along with the message; the thread shows only your text, and `message.sent` lists the skills' names
  (`data.skills`). `capcomd skills` (or `GET /v1/skills`) lists the names you can use: the bundled capcomd skills and
  your `~/.claude/skills`. An unknown name is refused and nothing is sent.
- The harness API can pause and resume one agent: `POST /v1/runs/{runId}/agents/{agentId}/pause` and `/resume` (steer
  scope, `Idempotency-Key`), the same as `capcomd pause|resume <runId> <agt>`. Pausing covers the agent's descendants;
  the rest of the run keeps working, and the run shows `run.paused` only once every agent still live is paused.
- `capcomd resume <runId> <agt>` now also resumes that agent's paused descendants, as `capcomd pause <runId> <agt>`
  paused them (before, only the agent itself ran again and its children stayed paused).
- `GET /v1/health` now lists `capabilities` (`run.controls`, `agents.messages`, `steer.skills`, `agent.pause`): a client
  checks for a name before it offers that feature, and treats a missing list as empty. See docs/harness-contract.md.

## 0.6.0 (2026-10-25)

Stable release of 0.6.0-rc.2, with no code changes since it: agents in Docker containers, `capcomd tui` in the CLI,
and `capcomd setup` fixes (boxd key, project checkout). See 0.6.0-rc.2 below for the details. The live Mac e2e
(`scripts/mac-subagents-e2e.sh`) was skipped for this release by owner decision.

## 0.6.0-rc.2 (2026-10-25)

Release candidate: agents in Docker containers, `capcomd tui` in the CLI, and `capcomd setup` fixes (boxd key, project checkout).

- `capcomd setup` run outside a git checkout (your home directory, say) now asks for the path to your project's
  checkout and offers that repository's `origin` as the repository, as it does when run inside one. Before, it asked
  for a repository URL with no default and saved the project's settings in the current directory, which from your
  home directory meant capcomd's own config. Without a terminal, it says to run `capcomd setup project` in the
  repository; it never writes project settings into capcomd's own config.
- `capcomd tui [runId]` opens the terminal debugger: the run's agents live, a waterfall of what each did, a timeline,
  cost rollups and events (`--view` picks the first tab). With no runId it opens the latest run. Before, it ran only
  from a git checkout (`apps/tui`); it now ships with the CLI and the single executable.
- `capcomd setup` can create its boxd key again: it failed with "org not found" because the boxd CLI rejects
  `keys create --org` for your active org. Setup now leaves `--org` out there (the key is fenced to that org anyway);
  for another org it says to `boxd auth switch` first.
- Running capcomd from inside a boxd machine (an agent like Hermes on boxd) no longer needs a `BOXD_API_KEY`: when
  the machine has credentials of its own, `capcomd setup` and preflight say so and use them. An explicit key still
  wins. Agent VMs never get such credentials: capcomd only ever runs agents in isolated VMs, which boxd refuses them
  to, and now refuses to use a VM that isn't isolated.
- capcomd can now run agents in Docker containers on your machine instead of boxd VMs: `CAPCOMD_SANDBOX=docker`
  (Docker Desktop, OrbStack, Colima or Podman's docker). `capcomd env build` bakes the agent CLIs into a local image
  and the engine removes expired containers. Differences from boxd: a container instead of a VM, an API key reaches
  the agent in its environment (plan logins are unaffected), and no egress allowlist (a profile that sets `egress` is
  refused). See [docs/providers.md](docs/providers.md).
## 0.6.0-rc.1 (2026-10-24)

Release candidate: a single executable; agents that report up (checkpoints, stuck notices, grants, quota pauses,
messages while they run); no restrictions by default; `capcomd run` with a planner agent.

- `capcomd send` (and `capcomd_send`) now tells you when the agent won't read your message now: a Codex agent can't
  read messages while it works, and a finished agent reads nothing (`note` in the result).
- An agent that keeps working but changes nothing can now be caught: set `noChangeAfterMs` on its profile
  (`capcomd agents set <profile> --no-change-after-ms 1200000`) and an agent with no change in its workspace for that
  long gets a `spinning` notice, then is stopped (its work kept) after twice that. Off by default.
- `capcomd verify` on work that is already merged into the target now passes and says so (`alreadyMerged: true`)
  instead of failing with `pass: false`.
- `capcomd logs <runId> <agent>` (and `capcomd_inspect`'s recent logs) now show what a working Claude Code or
  Codex agent does, a line per tool call, failed call, message and result; before, they were empty for agents that
  can't spawn. `capcomd logs … --follow` streams new lines until the agent finishes (`--json`: one object per line).
- A merge no longer re-runs the checks when nothing changed since `verify` (the same tree, the same check
  command), so it doesn't boot a second checks VM; the result says so (`not run again`). When the target moved, the
  checks run again as before. `CAPCOMD_CHECKS_REUSE=0` always re-runs them.
- Checks that run on your machine (local fake sandboxes, or `CAPCOMD_CHECKS=host`) no longer see your credentials:
  capcomd's settings, provider and GitHub keys, anything named like a key, token, secret or password, git
  credential settings and the SSH agent are removed from their environment. Your toolchain variables stay.
- `capcomd run "<goal>"` now plans real work with a planner agent: `--planner <profile>`, or on boxd by default
  the profile named `planner` (which `capcomd setup` writes). The run gets your project's checks, reviewer and
  target, the planner splits the goal into child agents, verifies and merges their work, and the command shows each
  agent's status as it changes and ends with the planner's summary. **Breaking:** on boxd, `capcomd run` without a
  planner profile now stops with a hint instead of running the built-in placeholder planner (which planned the same
  three generic tasks for any goal); pass `--recipe` to use that anyway.
- A paused agent (stopped by its provider's usage limit) now starts again by itself at the reset time, even when
  nothing is waiting on it; before, it only woke while something awaited it. `capcomd run` now waits through such a
  pause, however long, instead of failing the task after 6 hours (a weekly limit can reset days later).
- Merging an agent's work now deletes its checkpoint ref (`refs/capcomd/checkpoints/<agent>`) from your
  repository; checkpoints of agents whose work didn't land are kept, so you can continue from them.
- An agent with a budget (its own, a parent's or the run's) now also saves a checkpoint each time its spend passes
  another quarter of that budget, so stopping at the budget loses little work.
- `capcomd spawn <runId> --continue <agent> --task …` (`continue` on `capcomd_spawn`, and `capcomd spawn --continue`
  inside a VM for your own children) starts a new agent from a finished agent's work: its branch (for example one
  stopped at a limit), or its last checkpoint if it never pushed one. Before, the new agent's task had to fetch and
  merge that work itself. It is refused for an agent that is still running or paused.
- `capcomd send <runId> <agent> "…"` (and `capcomd_send`, or `capcomd send` from a parent inside its VM) now reaches
  a running Claude Code agent within seconds: it reads the message at its next step and carries on with it. Before,
  only agents allowed to spawn could read messages, by checking their inbox. A message also restarts the agent's
  stuck window, as a grant does. Codex agents still can't read messages while they run.
- **Breaking:** nothing restricts an agent by default any more; set limits on a profile or a run when you want
  them.
  - **Tools and network:** an agent whose profile sets no `allowedTools` can use every tool without permission
    prompts (Claude Code runs with `--permission-mode bypassPermissions`), nothing is disallowed (before:
    `git push`, `git remote`, `curl`, `wget`, web fetch and search), Codex runs with `--sandbox danger-full-access`
    (before: `workspace-write`), and the VM can reach any host (before: GitHub, the npm registry, nodejs.org and
    the provider's API). The VM is the boundary, and agents still never hold push credentials. To restrict a
    profile again: `capcomd agents set <profile> --egress github.com,api.anthropic.com,registry.npmjs.org` and
    `allowedTools` / `disallowedTools` / `sandbox` in its spec.
  - **Run budget:** `capcomd run new` without `--budget` creates a run with no budget (before: $10), and the `run`
    recipe no longer gives each task $1. `capcomd_run_new` takes `budget` as optional.
  - **Fan-out:** a profile that may spawn has no depth or descendant limit unless its `children` block sets one
    (before: one level, at most 10 agents below it), and `capcomd setup` writes the planner profile with only the
    worker profiles it may spawn (before: 3 at once, 6 in all, a third of the budget each).
  - **Stuck agents:** an agent that looks idle, spinning or failing gets a notice and keeps running; it is stopped
    only if its profile sets that window (`--idle-after-ms`, `--stuck-repeats`).
- capcomd now installs as a single executable, like any other CLI, with nothing to install first (no Bun or Node):
  `curl -fsSL https://raw.githubusercontent.com/MarvinAmador7/capcomd/main/install.sh | sh`. It picks your machine's build (macOS or Linux, arm64 or x64) from the release, checks its
  SHA-256 and puts it in `~/.capcomd/bin` (`CAPCOMD_INSTALL_DIR` to change that, `CAPCOMD_VERSION` for a specific
  version). Or `brew install MarvinAmador7/tap/capcomd`. `capcomd upgrade` replaces it with the latest release
  (`--to X.Y.Z` for a specific one, `--dry-run` to only check). The binary carries the engine, which it unpacks to
  `~/.capcomd/bin/<version>/` the first time it starts. The npm package (`bun add -g capcomd`) is still published,
  and the plugin works with either.
- You can now give a running agent more budget instead of letting it stop and starting over:
  `capcomd grant <runId> <agent> --budget usd=2,turns=20,wallSeconds=600` (or the new `capcomd_grant` MCP tool,
  or `capcomd grant <agent> --budget …` from a parent agent inside its VM, for its own children). The amount is
  added to what the agent already has and taken from what its parent (or the run) has left; it is refused if
  there isn't enough, if the agent has no budget of its own in that unit (grant its parent instead), or if it
  would go over a cap set in the agent's profile. A grant also restarts the agent's stuck window. Without an agent,
  `capcomd grant <runId> --budget …` raises the run's own budget. Pass `--key` so that a retried grant counts once.
- An agent's budget now applies while it runs as well: the engine stops it once its spend goes over (within a few
  seconds), instead of the agent's CLI being launched with the budget as a fixed cap. Claude agents' turns are
  now counted while they work too, not only when they finish.
- capcomd now notices an agent that looks stuck while it works, and tells its parent. An agent is **idle** when
  it has produced no output for `idleAfterMs` (default 30 minutes), **spinning** when it makes the same tool call
  over and over, and **failing** when it hits the same error over and over (both after `stuckRepeats` times,
  default 8). The agent keeps running: `inspect` and `tree` show the `notice`, its work is checkpointed, and
  `capcomd_await`, an agent's own `await` inside its VM, and `capcomd await --notices` return early with `notices`
  so you or the parent can step in. A profile that sets the window (`capcomd agents set <profile>
  --idle-after-ms N` or `--stuck-repeats N`) also stops the agent if it is still stuck after a second window
  (twice as long, or twice as many repeats), with its work kept and `result.limit` set to `idle`, `spinning` or
  `failing`.
- Agents now save checkpoints of their work while they run, so a crash, a cancel or a lost VM no longer loses
  everything since the last commit. Every 10 minutes, and right after the agent commits, a snapshot of its
  workspace is pushed to `refs/capcomd/checkpoints/<agent>` on your repository, without touching the agent's own
  files or git state. `inspect`, `tree` and `await` show the latest one as `checkpoint` (ref, commit, time, files
  changed). To continue from one, start the new agent with
  `git fetch origin refs/capcomd/checkpoints/<agent> && git merge FETCH_HEAD`. Change the interval per profile
  with `capcomd agents set <profile> --checkpoint-every-ms N`.
- Agents that can't spawn now report that they're alive from inside their VM, every 30 seconds, instead of the
  engine inferring it from their output. An agent that is thinking quietly is no longer reported as silent.
- An agent that hits its provider's usage limit (a Claude or ChatGPT plan's limit, or the API's) is now paused
  instead of failed. It keeps what it has done so far on its branch, shows as `paused` in `tree` and `inspect`
  with the time it resumes, and runs again by itself after the provider's reset time, continuing from that
  branch. Other agents on the same login wait for the reset too, instead of starting and failing. To resume
  sooner (for example after upgrading your plan), run `capcomd resume <runId> [agent]`, or call the new
  `capcomd_resume` MCP tool. Resuming happens while the run is being awaited (`capcomd await`, `capcomd_await`, a
  parent agent's `await`).
- **Breaking:** agents no longer have default turn, time or money limits. Before, every agent stopped at 30 turns,
  20 minutes or $2 unless its profile said otherwise, and `capcomd setup` wrote 15–40 minute limits into the
  profiles it created. Now an unset limit means none, so an agent can work for hours as long as it keeps going.
  To keep a limit, set it on the profile (`capcomd agents set worker --max-turns 30 --timeout-ms 1200000 --budget 2`).
  - **Long-running VMs:** a worker's VM is no longer deleted an hour after it was created. Its one-hour delete
    deadline is renewed while its agent runs, so long work isn't cut off and a VM whose engine died is still
    cleaned up.
  - **Setup:** `capcomd setup` asks API-key users once for a spend cap per run (`--budget 20`, or empty for none).
    Plan logins aren't asked, since a plan is already paid for.
- An agent that hits its time, turn or budget limit no longer loses its work or starts over. What it changed is
  pushed to its branch as a `WIP (stopped: <limit>)` commit with a `Capcomd-Stop` trailer, and it ends `failed`
  with `result.limit` (`timeout`, `max_turns` or `max_budget_usd`), `result.branch` and `result.commit`, after one
  attempt. Before, it was retried from scratch up to three times, then failed with nothing pushed. To carry on,
  spawn a new agent with more budget that starts from that branch.
- Agents that can't spawn children are no longer shown as stuck while they work. Only agents allowed to spawn get
  the in-VM `capcomd`, so a worker had no way to heartbeat and `tree`, `inspect` and `capcomd_tree` flagged it
  `stuck` five minutes in, even when healthy. capcomd now counts the agent's own Claude Code or Codex output as its
  heartbeat, so `stuck` means the model has really gone quiet. `capcomd heartbeat "<note>"` still adds a note.
- **Breaking:** a spawn no longer hands the child everything left of a budget it doesn't name. It reserves only
  the units it names, or the profile's own cap (`maxTurns`, `timeoutMs`, `maxBudgetUsd`), and otherwise nothing.
  Spend is now tracked while agents work instead of only when they finish, so `tree`, `inspect` and `budget show`
  are current, and an agent is stopped with its work kept (`result.limit: "max_budget_usd"`) as soon as its own
  budget, a parent's or the run's is spent. Before, the first worker spawned with only `turns` took every
  remaining dollar and second and the next ones were refused (seen in the plugin's live run). To give a child a
  cap of its own, name it: `spawn --budget usd=2`.

## 0.5.0 (2026-10-22)

capcomd as a plugin for your agent: install it in Claude Code or Codex, ask your agent for the outcome, and it runs
the swarm through capcomd's MCP tools. Setup makes the boxd key from your boxd CLI login.

- **Your agent drives capcomd over MCP** (ADR-018 phase 1). `capcomd mcp` now exposes the primitives as tools:
  `capcomd_setup`, `capcomd_profiles`, `capcomd_run_new`, `capcomd_runs`, `capcomd_spawn`, `capcomd_await`,
  `capcomd_send`, `capcomd_cancel`, `capcomd_verify`, `capcomd_merge`, `capcomd_approve`, `capcomd_task`,
  `capcomd_kv`, `capcomd_budget`, `capcomd_tree`, `capcomd_inspect`, `capcomd_events` and `capcomd_trace`. Waits
  return within 55 seconds with what's still pending (call again; the agents keep working). The agent is a
  *driver*: the checks, reviewer and target come from the project's `.capcomd/config.json`, a protected target or
  a budget over `driver.maxRunBudget` is refused, and merges into protected branches wait for a person unless the
  project sets `driver.approvals: "client-confirmed"`. Agents' text arrives fenced. The server starts the engine
  when none is running (`CAPCOMD_NO_ENGINE_AUTOSTART=1` turns that off) and leaves it running, and
  `capcomd_runs` finds runs from earlier sessions. Register it with `claude mcp add capcomd -- capcomd mcp`.
- **Breaking:** the MCP tools `capcomd_run` (it started the `capcomd run` recipe, whose planner is still a fake
  model) and `capcomd_status` are gone: start a run with `capcomd_run_new` and spawn agents, and use
  `capcomd_tree` or `capcomd_runs` for status. `capcomd_approve` takes `merge` (an `mrg-…` id) instead of `taskId`.
- The orchestration skill covers the MCP tools.
- **The capcomd plugin** for Claude Code and Codex (`plugins/capcomd`; this repository is its marketplace): the MCP
  tools and two skills, orchestration and setup. In Claude Code: `/plugin install capcomd --marketplace
  MarvinAmador7/capcomd`; in Codex: `codex plugin marketplace add MarvinAmador7/capcomd`, then `/plugins`. Its server
  runs the installed capcomd in your project, or, when capcomd is missing or older than the plugin, a single
  `capcomd_setup` tool that says what to install. The setup skill walks your agent through onboarding.
- `capcomd setup` installs the plugin in Claude Code and adds the marketplace to Codex (agent step; `--no-plugin`
  skips it), and replaces the skill copy earlier versions put in `~/.claude/skills`. `setup check` reports it.
- `capcomd setup` makes the boxd key itself when the boxd CLI is logged in: a key named `capcomd-<host>`, in your
  active org (or `--org`), kept in the OS keychain and never shown; revoke it with `boxd auth keys rm`. A stale key
  in the keychain is replaced. Without the CLI or a login, setup says exactly what to run.
- Verified live: a headless Claude Code session with only the plugin's tools fixed three files with a swarm of
  three workers (two Claude, one Codex), each checked and reviewed, merged as three PRs (`scripts/mac-plugin-e2e.sh`).
- `capcomd setup check` (and `capcomd_setup`) counts settings from the environment, not only the config files, and
  checks the engine at `CAPCOMD_ENDPOINT`, not only the default port.
- `capcomd_spawn` and the orchestration skill say that budget units a spawn leaves out take everything that's left.
- The orchestration skill moved to `plugins/capcomd/skills/capcomd-orchestration/`; the npm package ships `plugins/`
  instead of `skills/`.

## 0.4.0 (2026-10-21)

First public release: capcomd is open source under the MIT license and installs from npm.

- **Open source, MIT licensed.** capcomd is published to npm (`bun add -g capcomd`); the release workflow publishes
  the package it tested, with provenance. The package no longer pulls in TypeScript (it was a peer dependency) and
  ships the design docs without the chaos logs.
- Contributor guide (`CONTRIBUTING.md`), Code of Conduct, security policy (`SECURITY.md`, private reporting through
  GitHub), issue templates, and Dependabot for the workflows' actions.
- `capcomd serve` waits for its engine to stop when it's stopped (up to 5 seconds, then kills it) instead of
  exiting while the engine still runs.
- Removed leftovers from early development: the root `index.ts` and `test_*` scripts, an uploaded docs archive,
  stray screenshots and internal import notes.

## 0.3.0 (2026-10-21), private preview

Guided setup (`capcomd setup`), the engine as a background service, and releases built and tested by CI.

- **`capcomd setup`**: a guided setup, re-runnable and scriptable (`--yes`). An optional local demo with fake agents
  (no accounts), then the boxd key (validated, kept in the OS keychain: macOS Keychain or Linux Secret Service),
  the agent VM snapshot, Claude/Codex logins (plan or API key), `doctor`, your project (repository, target branch,
  PR or direct merges, a default check from `package.json`, `worker`/`reviewer`/`planner` profiles), the Claude
  Code skill, and the engine as a service. `capcomd setup check` reports what's configured and working.
- **`capcomd service install|uninstall|status`**: the engine in the background (launchd agent on macOS, systemd
  user unit on Linux), restarted on failure.
- **Persisted settings**: `~/.capcomd/config.json` and a project's `.capcomd/config.json` are defaults for the
  environment (a real env var wins); `run new` takes its checks, reviewer and target from the project when no
  flags are given. `CAPCOMD_NO_CONFIG=1` ignores them.
- **Runs carry their repository settings**: `run new` records the repository, merge mode, target, test command and
  protected branches, and the engine uses the run's. An engine started without any of them (the service) works,
  and one engine can serve runs on different repositories.
- `kv list` leaves out reserved `_` keys (the run's settings), as it already did inside VMs; `--prefix _` lists
  them and `kv get` reads them.
- **Releases from CI**: pushing a `vX.Y.Z` tag runs the tests on Linux and macOS and a strict chaos round, packs the
  package, installs it the way a user does (fresh `HOME`, fake agents: `setup demo`, a run, `setup check`, the
  service definition, state only in `~/.capcomd`) on both, then publishes the GitHub release with the package, its
  SHA-256 and this changelog's section as notes (`.github/workflows/release.yml`, `scripts/release-smoke.sh`).
- CI: the crash suite runs as four parallel jobs (one round per push, three nightly): ~8 minutes instead of ~45.
  Bun is pinned (`.bun-version`, 1.4.3) instead of `latest`; `test:fast` (unit, CLI, setup/config, tracing, auth, env, MCP) and the TUI tests run on every push; the
  old killpoint step, which could never fail, is gone (the chaos jobs cover it). CI also checks that CHANGELOG.md
  and the package version agree.
- `AGENTS.md` (and `CLAUDE.md`): the rules coding agents follow here: changes through PRs with a changelog entry,
  Semantic Versioning, releases only from a tag on `main` through CI, never by hand.

## 0.2.0 (2026-10-21), private preview

First tagged release. Installs from git (`bun add -g git+ssh://git@github.com/MarvinAmador7/capcomd.git#v0.2.0`);
needs Bun ≥ 1.4. What works and what's open: [STATUS.md](STATUS.md), [ROADMAP.md](ROADMAP.md).

### Orchestration
- **Primitives** (ADR-016): `run new`, `spawn`, `await` / `wait-any`, `cancel` (propagates), `tree`, a task board
  with fenced leases and dependencies (`task add --after`), a versioned kv blackboard, `events --follow`, multi-unit
  budgets (usd, turns, wallSeconds), idempotent `--key` on every write.
- **Sub-agents in VMs** (ADR-017): agents allowed to spawn get the same verbs inside their VM (in-VM CLI and MCP
  tools over the exec channel), with capability tokens, narrow-only fan-out set by the parent, budget carving,
  stuck detection and fencing of agent-written text.
- **Gates**: `verify` runs checks on the branch merged with the latest target; `merge --require` lands only that
  exact commit and re-runs the same checks. Operator-named checks (`run new --checks-set`), pinned per child at
  spawn (`spawn --check`).
- **Reviewer**: `run new --reviewer P`; after the checks pass, a reviewer agent reads the commit (read-only, never
  pushes); checks and review must both pass, no verdict fails. Replaces the old fake-model judge in `verify`.
- **Checks in a VM**: with real agents (boxd), checks run in a throwaway VM, never on the orchestrator host.
- **Report mode** (`spawn --report`), **per-run staging targets** (`run new --target T --target-from BASE`), and
  **approval requests**: an agent's merge into a protected branch waits for `capcomd approve <runId> <mrgId>`.
- **Interface-first** pattern for dependent work (planner guidance + scenario test).

### Agents and environments
- Claude Code and Codex adapters; agent profiles (`capcomd agents …`); subscription logins (`auth login`);
  boxd host-bound secrets (`secrets sync`); env snapshots (`env build`); `doctor`.
- Costs: billed USD plus the API-price estimate for subscription work (`~$0.04`) in `tree`, `budget` and the TUI.

### Observability
- Versioned JSON contract for every command (`--json`, schema `relay.v1`, exit codes), MCP server, traces,
  `inspect --follow` (snapshot, events, tree and trace updates).
- Terminal debugger (`apps/tui`): Live tree with parallel groups, reviewers and per-agent pipelines; Waterfall,
  Timeline, Rollups, Events and Replay views that fill in while a run executes.

### Reliability and CI
- Crash safety: atomic lifecycle transitions, epochs, an outbox, exactly-once merges; chaos killpoint suite and
  strict `chaos:fast`.
- CI runs for the first time (the workflow file had been invalid YAML): typecheck, state machines, the scenario
  suite, killpoints, nightly `chaos:fast`. Tests run on macOS and Linux.

### Upgrade notes
- An **installed** CLI keeps state in `~/.capcomd` (`state/`, `traces/`, `agents.json`), or `$CAPCOMD_HOME`. A git
  checkout of capcomd keeps its old layout (`.relay/`, `.traces/`, `.capcomd/agents.json`). Per-file overrides
  (`CAPCOMD_AUTH_LEDGER`, `CAPCOMD_ENV_LEDGER`, `CAPCOMD_TRACE_DIR`, `CAPCOMD_AGENTS_FILE`, …) still win. A project's
  own `.capcomd/agents.json` (in the current directory) is used when present.
- `verify --judge-profile` is now an alias of `--review-profile` and runs a real reviewer agent; an unknown profile
  is refused.

### Known limitations
- `capcomd run "<goal>"` is **experimental**: its planner and run-level judge still use a fake model. Use the
  primitives for real work.
- A real agent's spend is known only when it finishes; no stacked branches yet (dependent work goes interface
  first); one engine per machine (no Rivet Cloud); no standalone binary yet (`serve` doesn't work compiled).
- `capcomd ui` (the web canvas) isn't part of the package; run it from a checkout.
