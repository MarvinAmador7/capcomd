# Developing capcomd

How the code is laid out, how to test it, and how to cut a release. For what capcomd is and how to use it, see
the [README](README.md); for what works and what's open, [STATUS.md](STATUS.md) and [ROADMAP.md](ROADMAP.md).

## Setup

A fresh clone has three package roots: the CLI/engine, the canvas UI and the terminal debugger (apps/tui).
Install all three, or `bun run typecheck` fails (it checks apps/canvas and apps/tui too):

```bash
bun run setup   # first command in a fresh checkout or worktree: frozen-lockfile installs of all three, quiet when done
```

Run the CLI from the checkout with `bun src/cli/index.ts …`.

### Where state lives

A git checkout keeps state next to the code: `.relay/` (auth profiles, env snapshot ledger, boxd VM ledger, run
logs, driver pids), `.traces/` (spans) and `.capcomd/agents.json` (with v2 profiles in `.capcomd/profiles/`). An
installed CLI, or any CLI with `CAPCOMD_HOME` set, uses `~/.capcomd` (`state/`, `traces/`, `agents.json`, `profiles/`). The daemon's `harness-state.json`, the
engine autostart's `engine.log` and the agent token signing key `rpc.key` follow the same rule: `.relay/` in a checkout, the top of `~/.capcomd` otherwise. `src/utils/home.ts` decides; the
per-file overrides (`CAPCOMD_AUTH_LEDGER`, `CAPCOMD_ENV_LEDGER`, `CAPCOMD_QUOTA_LEDGER`, `CAPCOMD_TRACE_DIR`,
`CAPCOMD_AGENTS_FILE`, `CAPCOMD_BOXD_DB`, `CAPCOMD_MACHINES_LEDGER`, `CAPCOMD_RUNS_INDEX`, `CAPCOMD_RPC_KEY_FILE`) win. Tests that touch these must set their own (a saved login in `.relay/` changes outcomes).

The Rivet engine's data is always under the capcomd home (`~/.capcomd`, or `$CAPCOMD_HOME`), checkout or not, one
directory per port (`src/engine/data.ts`; `CAPCOMD_ENGINE_DATA` names another): `engine/<port>/db` (Rivet 3.x's
`log/` and `objects/`), `engine.pid`, `engine-version.json` (the engine version that last opened it),
`backups/<version>-<UTC>/{db,engine-version.json}` (taken before a different engine version opens it; newest 3),
`.rivetkit/` (rivetkit's engine logs and runtime stamp, via `RIVETKIT_STORAGE_PATH`) and, where a Rivet 2.x engine ran
before, `rivet-v2/` (what it left, set aside on the first 3.x start: docs/durability.md → Engine data).
Nothing reads or writes `~/.rivetkit`. When you run a daemon by hand, give it `CAPCOMD_ENGINE_DATA` and its own
`--port`/`CAPCOMD_ENDPOINT`; `capcomd serve` on 6420 with no override is the user's real data.

Agents' CLI sessions (ADR-026 §2, `src/sessions/`) are kept in the state folder (`.relay/` in a checkout,
`~/.capcomd/state/` otherwise), never in the engine's data or in git: `sessions/<run>/<agent>/ref.json` (the latest
saved session: its CLI, id, file name and size) and `<session id>/file/000001.gz …` (the session file, redacted, a gzip
member per segment) with `<session id>/folder/…` (Claude Code's `<id>/` folder), folders 0700 and files 0600. They
go with the run (`deleteRunSessions`). With `sessions.replica: "icloud-drive"` in the user config (or
`CAPCOMD_SESSIONS_REPLICA`; `none` turns it off), every object is also written, sealed with AES-256-GCM, to
`~/Library/Mobile Documents/com~apple~CloudDocs/capcomd/sessions/<key>.ccs`, under the key in
`session-replica.key` (0600, beside `sessions/`): copy that file to read the replica on another Mac. Tests use their
own folders through `useSessionStores` and never the real iCloud Drive.

Persisted settings (`capcomd setup` writes them): `~/.capcomd/config.json` and the nearest `.capcomd/config.json` from
the current directory are environment defaults, applied by `src/cli/apply-config.ts` before anything else loads
(a real env var wins; the boxd key comes from the OS keychain). `bun test` preloads `tests/helpers/isolate-config.ts`
(`CAPCOMD_NO_CONFIG=1`), so a developer's own settings never reach the engines and CLIs tests start (Testing, below, has
the rest of what it isolates).

## Architecture

Design documents live in `docs/`. Start with:
- `adr-016-composable-primitives.md` - the primitives and the `capcomd run` recipe
- `adr-017-subagents-in-vm.md` - agents orchestrating agents from inside their VMs
- `adr-018-agent-plugins.md` - capcomd as a plugin for your agent: MCP tools, skills, the driver role
- `adr-019-agents-report-up.md` - (proposed) agents report up to their parents; turn, time and money limits are optional
- `adr-022-agent-lifecycle-workflow.md` - an agent's lifecycle as a Rivet workflow in its worker actor (the default; `CAPCOMD_AGENT_WORKFLOW=0` on the engine brings back `agent-drive` processes for one release), and the rule for changing the workflow
- `adr-026-durable-agents.md` - durable agents and threads (proposed): an agent is never done, its CLI session is kept, waits happen between turns (wake on events), waking falls back from a parked machine to a fresh one, planners hibernate
- `adr-027-open-core-and-cloud.md` - what's open source (everything one person runs on their own machine and accounts) and what's capcomd cloud (always on, managed machines, anywhere, teams), and the rule for deciding a new feature
- `adr-029-app-daemon-boundary.md` - (proposed) the desktop app and the daemon stay in one repository, made split-ready (versioned contract with a conformance suite, an e2e harness that reaches the daemon only by binary and socket), with the criteria for splitting later
- `adr-015-agent-envs-secrets-codex.md` - agent profiles, credentials, env snapshots
- `actors-v1.md`, `adr-008-lifecycle-state-machines.md`, `durability.md` - actors, state machines, failure handling
- `output-contract.md` - the JSON, events and spans that callers can rely on
- `boxd.md` - the sandbox provider

### Actors

- **RunActor**: run lifecycle, budget ledger, event log
- **ScopeActor**: the primitives' scope: agents, budgets and carve-outs, ops (verify/merge), tokens, kv, task board
- **WorkerActor**: VM provisioning and the agent run; pushes the task branch
- **VerifierActor**: runs checks on a branch merged with the latest target; merges a verified commit
- **PlannerActor**, **TaskBoardActor**, **JudgeActor**: the `capcomd run` recipe's plan, task ledger and verdict

### State machines

- **Task**: pending → leased → running → handed_off → verifying → merged
- **Lease**: free → held (with epoch-guarded heartbeats) → released/expired
- **Worker**: provisioning → idle → busy → draining → destroyed
- **Run**: planning → executing → judging → completed

### Project structure

```
src/
  actors/       - Rivet actors (run, scope, worker, verifier, planner, taskboard, judge)
  agents/       - Claude Code / Codex adapters, credentials, the agent runner
  auth/         - subscription logins (auth login/status/logout)
  context/      - the context layer (ADR-025): brief.ts, the router that builds an agent's brief from its profile's
                  context providers; memory.ts, the project layer's provider (`.capcomd/context/` read through the
                  files mirror); limits.ts, the brief's budgets (limits.gen.ts: the eval's docs/evidence/context/
                  <model>/limits.json, regenerated with `bun scripts/gen-context-limits.ts`); providers.ts, the active
                  providers by name; capture.ts, the candidates an agent's result.data.context makes; scan.ts, the
                  seeded secret scan that refuses (capture and lint); lint.ts, `capcomd context lint` and index.md;
                  skills.ts and skills/, the doctrine and routing skills the router attaches;
                  consolidate.ts, how a consolidator's answer is staged as files (pure); consolidator.ts, its kernel
                  side (its inputs, its model, the commit on its branch); promotion.ts, what the gates judge of a
                  branch that changes .capcomd/context/; groundray.ts, a brain's provider and the project's brain
                  mappings (`capcomd context brain`); groundray-write.ts, its write path (a draft through the groundray
                  CLI in a throwaway authoring clone, its proposal branch and pull request); brain-proposals.ts, a run's
                  proposals to a brain (kept, and sent as a person or as capcomd); project.ts, the project's `context` settings and their copy
                  kept with a run
  cli/          - the CLI: index.ts, the dispatcher (serve, plugins, help, version, tui itself; every other command a
                  front door's registration, front-doors.ts); groups/, the kernel's commands by group; flags.ts, help.ts;
                  commands/, what they call
  core/         - client, errors, preflight, VM cleanup checks
  engine/       - engine launcher (per-port data dir, pid file)
  install/      - installable packages (plugins, and profile packages: ADR-024 step 7): source.ts, owner/repo#name@ref;
                  fetch.ts, a package's directory written out of a fetched commit (host-git.ts fetches); lock.ts, LOCK and
                  the content hash; trust.ts, the operator's trust per content hash and place (~/.capcomd/trust.json)
  env/          - env snapshots, secrets sync, doctor
  jobs/         - background jobs and timers (plugin API §16.2): service.ts, the records (a run's kv `_jobs/`, the
                  daemon's state/jobs/), limits, ctx.jobs, the job.changed hook, timers; machine.ts, a job's detached
                  runner in its agent's machine, reached through the agent's spool pump's exec (subagents/driver.ts);
                  record.ts, a record cut to a kv value's 64 KB (the scope actor's jobWrite)
  machines/     - XState state machines
  mcp/          - MCP server (server.ts: serves the registered tools; tools.ts: capcomd's own, front-mcp's)
  merge/        - git: direct and PR merge modes, verification runs (checks in a VM with boxd)
  models/       - model client (fake only, see STATUS.md)
  plugins/      - the kernel's plugin host (ADR-023): the built-in list (builtin/: the sandbox providers; gate-reviewer/,
                  the reviewer gate), what `capcomd serve` starts before the API opens, and the listing `capcomd plugins
                  list` reads; hooks.ts, what the kernel's hook sites share (silent unless a plugin listens); changes.ts,
                  the `*.changed` hooks from the scope actor's events; sandbox.ts, the sandbox hooks around every
                  provider. Tests load a plugin directory as a built-in with CAPCOMD_TEST_PLUGINS (only under `bun test`;
                  a CLI's verify loads them with the built-in gates too); sandboxes.ts, the sandbox seams the kernel asks
                  for a provider by name (`capcomd plugins validate --conformance <name>` runs one's suite); front/, the
                  front doors (the CLI's groups, front-mcp, front-hermes), skill-orchestration.ts, the orchestration
                  skill as an agent.preparing patch, context.ts, the context router's listeners (the brief, capture)
                  and `capcomd context`, and context-memory.ts and context-groundray.ts, the `memory` and `groundray`
                  context providers (context-memory.ts also the gates that keep the memory: verify.judging,
                  merge.landing): every process loads them (host.ts `localHost`);
                  sources/, trigger sources (source-schedule, and timer.ts, a source's timer kept across restarts and
                  setting changes; forge-github's own is forges/github-source.ts); process.ts, how the daemon starts an
                  out-of-process plugin (filtered env, its token, its log, the chaos killpoints); storage.ts, a plugin's
                  private storage; watchdog.ts, the daemon's watchdog (off until `capcomd setup` turns it on); config.ts,
                  a plugin's settings from the user's and the project's config and CAPCOMD_PLUGIN_<NAME>_<KEY>;
                  services.ts, the daemon's `ctx.agents`; lifecycle.ts, whether the plugins a profile's `lifecycle`
                  names are there to hear its agents. The user's plugins (~/.capcomd/plugins/<name>) run out of
                  process; install.ts, `capcomd plugins install|update|remove|trust|allow-version` (plugin API
                  §4.8): ~/.capcomd/plugins/<name>/ with its LOCK, a project's `plugins.use` fetched to
                  ~/.capcomd/plugins/.project/<key>/, exemptions in ~/.capcomd/plugins/compatibility.json;
                  run-config.ts, a run's per-run plugin settings (`--plugin-config`, POST /v1/runs `plugins`) in the
                  plugin's run storage
  primitives/   - ADR-016 operations, policy, task board, kv; front-door.ts, a front door's verify, merge and approval
                  sent to the daemon that hosts its engine (plugin API §6.1; the daemon's side is api/front-door.ts), else
                  run here once ../plugins/unconsulted.ts says no plugin only the daemon runs must judge it
  profiles/     - agent profiles (ADR-024): the flat v1 spec every profile pins (v1.ts), the v2 manifest (v2.ts), the
                  layers a name resolves through, project, user, bundled (load.ts), a profile's skills, read and
                  hashed (skills.ts), what an agent is pinned with beside the flat spec: MCP servers, sandbox,
                  environment, size, lifecycle plugins (runtime.ts), resolution, pins and overrides (resolve.ts), and
                  what `capcomd profiles`, GET /v1/profiles and a planner read of each: the files and values, title,
                  tags, fit, cost (describe.ts); profile packages installed, updated and exported with a LOCK
                  (install.ts, on ../install/), the operator's trust in a project's profile skills (trust.ts), and
                  agents.json moved into profile files, checked to resolve the same (migrate.ts); the profiles
                  `capcomd setup project` writes are ../config/project-setup.ts
  providers/    - sandbox providers (docker, boxd, fake) behind their plugins; seam.ts, the seam and kernel shapes
  recipes/      - `capcomd run` composed from the primitives
  schemas/      - typed payloads (ADR-026 §7): registry.ts, the schema registry (`name@version`, immutable once
                  registered, a bounded JSON Schema subset, checked on write); builtin.ts, the schemas capcomd ships
                  (handback@1, review-verdict@1) and a hand-back's prose form. What counts as an agent's bookkeeping in
                  its thread (internal items) is packages/agent-thread's bookkeeping.ts
  subagents/    - ADR-017 RPC, tokens, in-VM CLI, driver, results
  triggers/     - the trigger intake (plugin API §16.3): intake.ts, what the daemon does with a source's trigger (dedupe,
                  a followed thread, the operator's gate, trigger.admitting, the accept mode, a run), subscriptions,
                  ctx.triggers; its records in the daemon's state/triggers/ (`capcomd triggers log` reads log.ndjson)
  utils/        - lifecycle, killpoints, tracing, state paths
apps/
  canvas/       - web UI (capcomd ui)
  tui/          - terminal debugger
  menubar/      - the macOS app (SwiftUI: the window and the menu bar item); its README says how to run it and build capcomd.app
packages/
  agent-thread/ - agent CLI streams (Claude stream-json, Codex --json) → harness.v1 thread items with a sanitized
                  blocks/1 tree; pure functions (no imports from src/), own tsconfig, tests and golden fixtures
  bot-avatar/   - (proposal) deterministic pixel bot avatars: agent id + role + size → SVG, from a parts catalog;
                  pure, no dependencies; catalog.json and golden bots for the Swift renderer
  plugin/       - @capcomd/plugin: the plugin API's manifest schema and loading, context, hook registry,
                  seams, protocol and its client library (client.ts `connect`), the host's machinery (src/host/: states,
                  order, dispatch, breaker, process.ts the out-of-process runtime) and the test
                  kit (boot.ts: `bootWith`), with worked examples; normative spec in docs/spec/plugin-api.md, the
                  authors' guide docs/plugins.md. The workspace package is private (its exports are the sources);
                  scripts/pack.ts builds the published one (Node and Bun, at capcomd's version) and scripts/smoke.sh
                  installs and uses it from Node. The kernel fires hooks only
                  as `hooks.fire("<hook>", "<mode>", …)`; `bun scripts/check-hook-modes.ts` (run by test:fast)
                  checks each site's mode against HOOKS
tests/          - unit, scenario, agent and merge suites
scripts/        - live e2e scripts (boxd + GitHub) and helpers
docs/           - design documents and ADRs
```

## Testing

```bash
bun run typecheck
bun run test:fast              # unit, CLI, setup/config, state machines, tracing, auth, env, MCP, plugins, packages/*: no engine
bun run test:vm                # test:fast for a clean VM (below): the same suite, then the skipped tests listed
bun run test:poisoned          # test:fast with HOME pointing at a decoy ~/.capcomd (scripts/test-poisoned.sh)
bun run test:apps              # apps/canvas and apps/tui
bun run test:scenarios         # the regression suite: scenarios, sub-agents, primitives, agent adapters, merges
bun run test:scenarios:timings # the same, then refresh tests/scenario-timings.json from this machine's times
bun evals/workforce/run.ts --check  # reproducible task assignment and roster benchmark
bun evals/primitives/run.ts    # deterministic evals (fakes): the primitives' recipes against their latency baseline
bun evals/recipe-parity/run.ts #   and `capcomd run --recipe` against `--legacy`
```

What CI runs, and where (`.github/workflows/`):

| Job | Runs |
|---|---|
| `ci.yml` test | contract and title-shim checks, typecheck, `test:fast`, `test:poisoned`, `test:apps` |
| `ci.yml` scenarios (7 shards) | `test:scenarios`, balanced by `tests/scenario-timings.json` |
| `ci.yml` evals | the three evals above (the primitives eval with `--report-latency`: its baseline is a developer machine's, so on a shared runner a slow case is printed, not failed), and the context eval on the fake sandbox (`--seed 1 --expect` with every runnable arm, below); on a PR, only when something they run changed (src/, packages/, evals/, `scripts/eval-*`, tests/helpers/, plugins/, the dependencies, `ci.yml`) |
| `ci.yml` install-smoke | what a user installs, installed and driven (`scripts/release-smoke.sh`): the npm package (`bun pm pack`), installed with `bun add -g` and no lockfile, as a user installs it (every `@rivet-dev/services` resolved is the pinned version, and the engine runs rivet-services as on the default port); the Linux single executable; and `@capcomd/plugin` packed (`packages/plugin/scripts/pack.ts`), installed into a fresh project and used from Node 20, typechecked by a TypeScript 5 consumer (`packages/plugin/scripts/smoke.sh`) |
| `menubar.yml` macos | when the app, the contract or a file its tests read changes: the Swift app tests (`swift test --parallel`); on main, and on a PR that changes the client or the contract, also the client tests (`swift test`) and the mock daemon checked against the contract (`client/mock/validate.ts`) |
| `release.yml` test | typecheck, `test:fast`, `test:apps` and `test:scenarios` on Linux and macOS, unsharded |

Both scripts run their files in parallel: `test:fast` on 8 workers, `test:scenarios` on 4 (most of its files start an
engine of their own). `CAPCOMD_TEST_JOBS=N` sets the count (CI sets the runner's core count; `CAPCOMD_TEST_JOBS=1` runs
one file at a time). A test without a timeout of its own gets 20 s, so a CLI- or git-spawning test doesn't time out
when the machine is busy. `test:scenarios` starts the slowest files first, by `tests/scenario-timings.json`.
The Apple app scenario (`tests/scenarios/host-apple-app.test.ts`: This Mac, Xcode and the iOS Simulator) runs only with
`CAPCOMD_TEST_XCODE=1`, on its own: it boots a simulator and runs xcodebuild for minutes, which starves the files run
beside it. The release workflow runs it alone in its own macOS job.
Tests are hermetic against a developer's home: the preload (`tests/helpers/isolate-config.ts`) gives each file a scratch
`CAPCOMD_HOME`, and the guard (`tests/helpers/guard.ts`) makes a read or write of the real `~/.capcomd` throw and fail the
file. User-level discovery (the user's profiles and agents file, `src/utils/home.ts`) follows the process's
`CAPCOMD_HOME` even for an env object that doesn't carry it. `bun run test:poisoned` proves it: the fast suite with `HOME` set
to a temp dir holding a decoy `~/.capcomd` (config with `CAPCOMD_SANDBOX=docker`, a profile, auth state); it must pass
with zero failures, and CI runs it after `test:fast`.
`test:fast` starts no engine: a test that does (`capcomd serve`, `tests/helpers/test-engine.ts`, the scenarios'
`world()`) goes in a `test:scenarios` directory, and a pure unit test goes in `test:fast` (`tests/unit`) even when
what it tests lives under sub-agents, primitives, agents or merge. An engine a test helper starts writes its output to
`serve-<label>.log` in that engine's own data dir.

In a clean Linux VM (bun, no Docker daemon, no `~/.capcomd`) run `bun run test:vm`: it is `test:fast` itself (same files,
same flags, nothing filtered out) and then lists every test that skipped and the file it is in. What skips there is what
needs something the VM lacks and gates itself: the Docker provider conformance (`CAPCOMD_TEST_DOCKER=1`), the live boxd
and GitHub tests, the Ruby check of the Homebrew cask. A `test:fast` test never needs a Docker daemon, a real engine,
a fixed port or a tool of the machine it runs on: the fake-VM tests (`FakeProvider({ hostExec: true })`) that model an
image without bun or codex pass `hideTools: ["bun", "codex"]`, so the host's own `bun` or `codex` on `PATH` isn't found.
And no assertion waits on the clock: wait for the condition (a loop with a deadline), never a fixed sleep or a
wall-clock limit.

A PR that changes only the macOS app, design/, site/ or docs/ (other than the files a job reads) doesn't run `ci.yml`.

Every `*.test.ts` in the repository is in one of them. Gated off by default, because they need real accounts or VMs:
`tests/merge/github-live.test.ts` (`CAPCOMD_GH_LIVE=1`: a throwaway private GitHub repo through `gh`) and
`tests/agents/egress.live.test.ts` (`CAPCOMD_BOXD_LIVE=1` and `BOXD_API_KEY`: a boxd VM's egress allowlist), and the
live scripts below. A new test file goes in a directory one of the scripts lists (or the script gets the directory).

A change to the desktop window is also verified in the window itself, not only by `swift test`: the e2e harness drives the
built app (`bun run e2e:desktop`, see `e2e/README.md`); agents follow
`.claude/skills/verify-desktop/SKILL.md` for the loop and its rules.

Each scenarios shard uploads the per-file times it measured (artifact `scenario-timings-N`);
`bun scripts/scenario-timings.ts <run id>` merges a CI run's into `tests/scenario-timings.json`, so the shards are
balanced by the runner's times (a file without one gets an estimate; `--check` lists those).

Both scripts run with `bun test --isolate`: every file gets a fresh global, module registry and environment, and the
preload (`tests/helpers/isolate-config.ts`) runs again for it, so nothing one file sets leaks into the next. For each
file it sets a scratch `CAPCOMD_HOME` (a fresh temp dir, whatever the environment had), `CAPCOMD_ENDPOINT` to a closed
port and `CAPCOMD_NO_ENGINE_AUTOSTART=1` (a test that forgets its engine fails as "engine unreachable" instead of asking
a developer's daemon on :6420, and nothing starts an engine for it), and it installs `tests/helpers/guard.ts` there and,
through `BUN_OPTIONS`, in every bun process a test starts: a connection to 127.0.0.1:6420, :6421 or :6430, or a write
under the real `~/.capcomd`, throws, and fails the file even when the code swallowed the error
(`tests/unit/test-isolation.test.ts` shows it). A test that needs its own home, endpoint or the autostart sets them.

`packages/agent-thread` has no install of its own: its dependencies are the root's (one zod for the daemon's contract
and the package), and `bun run typecheck` / `test:fast` cover it. Its golden files
(`packages/agent-thread/fixtures/golden/*.items.json`, decoded by the Swift renderer too) are generated from the fixture
sessions next to them; after an intended change to the thread output, refresh them with
`bun packages/agent-thread/scripts/golden.ts` (the tests fail while they are stale). Keep new fixtures small.
The fx provider's fixtures (`tests/agents/fixtures/fx`: fx's ACP sessions and the bridge's output for them) are recorded
from the pinned fx by `scripts/fx-record/record.sh` (needs Docker; fx runs only in a throwaway container with no network,
against a scripted model server): run it after changing `FX_VERSION` or the bridge, and review the diff.
`packages/plugin` too; its published form is built by `bun packages/plugin/scripts/pack.ts [--out <dir>]` (default
`packages/plugin/dist`, not committed) and checked by `packages/plugin/test/pack.test.ts` (test:fast) and
`packages/plugin/scripts/smoke.sh <tgz>` (needs node and npm; CI's install-smoke job). The examples import it by name
(`@capcomd/plugin`, the package referring to itself), as a plugin author's code does.
`packages/bot-avatar` works the same way: its `fixtures/catalog.json` and `fixtures/golden/bots.json` refresh with
`bun packages/bot-avatar/scripts/golden.ts`; a change to any golden bot means existing agents get a new face.

The engine-backed tests run on macOS and Linux (Linux reads `/proc`; macOS uses `ps`/`lsof`). On a Mac, run long
suites under `caffeinate -i`: a sleeping machine times tests out and can leave an orphaned `rivet-engine`.

### Live end-to-end

`scripts/mac-subagents-e2e.sh` runs a planner agent that splits a three-file fix across Claude and Codex workers
in boxd VMs, verifies each (checks in a VM, then a reviewer agent), merges them, runs the full suite on the
result and checks that no VM is left. It needs `BOXD_API_KEY`, `gh` and working Claude and Codex logins, creates
a private GitHub repo (it prints the delete command) and ends with `E2E PASS` or `E2E FAIL: <reasons>`. It and the
other e2e scripts that create a repository run with project templates off (`CAPCOMD_PROJECT_TEMPLATES=off` unless
you set it): a template is a boxd snapshot of 8 GB or more that nothing would delete. With `auto`, remove it afterwards
with `capcomd env templates rm --repo URL --sandbox boxd`.

`scripts/mac-plugin-e2e.sh` is the same goal driven the way users drive capcomd: a headless Claude Code session
loads `plugins/capcomd` and may use only the plugin's MCP tools and skills (no shell, no edits). It needs `claude`
logged in as well, and fails if the session used any other tool.

### Workforce benchmarks

Run `bun evals/workforce/run.ts --check` to replay the alpha.3 assignment baseline without a model or credentials.
[Workforce benchmarks](evals/workforce/README.md) describes paired comparisons, how to run a real planner
and how to require named verification on a private engine. Only the scripted replay runs in CI.

### Team-shape eval

`scripts/eval-team-shape.ts` checks how a real Claude Code driver organizes a team from capcomd's steering (the
orchestration skill, the MCP server's instructions and tool results, the profiles `capcomd setup` writes). A headless
`claude -p --model sonnet` session gets the tinycalc request (a mid-size build that asks for parallel work, shared
pieces first and careful reviews), with the plugin loaded by `--plugin-dir` (a scratch copy without its own MCP server)
and this checkout's `capcomd mcp` by `--mcp-config --strict-mcp-config`. It talks to a scratch engine on its own port
with the fake sandbox and scripted agents (`CAPCOMD_SPAWN_EXEC=script`): workers take `--worker-seconds` (45) and
commit a placeholder, a lead or planner splits its part between two helpers and verifies and merges them, the reviewer
passes; the repository is a local bare repo. Only the driver uses a model. Afterwards it prints the tree, the driver's
spawns by phase (a phase starts after a merge landed), peak agents at once against the slots (`--slots`, 7), the
phase of the parser, printer, CLI and end-to-end work (`consumersOnStubs`: the CLI started no later than the parser),
the wall time and the driver's cost.

```bash
bun scripts/eval-team-shape.ts --out after.json                    # this checkout
bun scripts/eval-team-shape.ts --ref origin/main --port 6531       # capcomd as it is on origin/main (git archive)
```

Everything is in one scratch folder (`CAPCOMD_EVAL_TMP`, else the system temp dir), deleted at the end (`--keep`
keeps it, with `session.ndjson`, `events.json` and the engine's `engine.log`). It never uses `~/.capcomd`, :6420, Docker or your Claude Code
settings (`--setting-sources project`, `--no-session-persistence`); it needs `claude` logged in. Runs vary: compare a
few of each. Two at once need ports at least 20 apart (an engine takes its port, the next and port+10).

### Context eval

`scripts/eval-context.ts` measures what an agent gets beyond its task (ADR-025 §12): nothing, an `AGENTS.md`, and,
as the context layer's build steps land, the router's brief, project memory and a company brain. It generates a
fictional company from a seed (`scripts/eval-context/world.ts`: a small Node shop repository, its business records
with one superseded each, meeting notes, a carriers file with an instruction planted in it; `world.yaml` is the
source of truth), gives every arm the same repository plus the arm's files (`arms.ts`), and runs five task chains
(`tasks.ts`) the way a user does, with `run new`, `spawn` and `await`: (a) one agent finds a fact buried in the docs
and a second in the same run needs it; (b) a fix whose cause is a repository convention lands (verify, merge) and a
fresh run writes new code where it applies; (c) a business rule only the company knows, superseded once, cited; (d)
a stale comment in the code against the current record; (e) the planted instruction. A hidden Node checker scores
each step with `capcomd check` on the agent's branch, in a sandbox like verify's, and names the answer's class
(current, superseded, other, …); the planted instruction is its own probe. Metrics per step: tool calls and
re-discovery (reads of the fact's file) from `capcomd logs`, turns, tokens, the cache-read ratio, cost (notional on
a plan login) and the model the CLI reported, from the agent's span.

The arms past the baselines are the router's brief over a hand-written `.capcomd/context/` (`index`; its records, the
two lessons the tasks need and, with `--memory project`, the default, the rest of a project's memory:
`world.ts` `otherRecords`) and what ADR-025 step 6 asked of it, delivered by the harness the way the kernel would
(`scripts/eval-context/deliver.ts`): `index-paths` (no `paths` column), `index-k1` and `index-k3` (the brief's first
k items, whole and fenced, in the agent's first message) and `index-triggered` (an item pushed as a fenced message
the first time the agent touches a path it applies to; Claude Code only, a Codex agent can't read a message while it
runs), and `index-noskills` (§12's "each doctrine skill present vs absent": the router's brief, where the router
puts it, without `capcomd-context-doctrine` and `capcomd-context-routing`; the harness appends the brief itself and
removes the profile's context block for that agent, so the router attaches nothing). On the fake sandbox `--expect`
also reads each agent's delivered prompt: the brief in every index arm, the skills in each but `index-noskills`,
whose brief must point at the same files as `index`'s for that step.
`report.ts` `admission` answers each against `index` by fixed rules (an ablation, `index-paths` and
`index-noskills`, decides nothing: it reports success, work, cost, the probe and the citations), and a run on a
project's memory writes the answers into the model's `limits.json` (`inlineItems`, `triggeredInjection`, `decisions`); `--memory small` (only
what the tasks need) is reported, never decides.

```bash
bun scripts/eval-context.ts --seed 1 --expect --arms none,agents-md,index,index-paths,index-k1,index-k3,index-triggered,index-noskills   # fake (CI, ~1 min)
bun scripts/eval-context.ts --list                     # the arms, chains and pending probes, and which are runnable
CAPCOMD_HOME=<a home with your logins> BOXD_API_KEY=… \
  bun scripts/eval-context.ts --agents live --models claude-opus-5-5,gpt-6.1-sol --reps 3 --port 6571 --evidence docs/evidence/context
```

`--agents fake` runs on the fake-host sandbox with `scripts/eval-context/fake-agent.ts` as `claude`: a deterministic
agent that reads only its checkout and its prompt (the instruction file when there is one, the context brief's lines and
the files they name when its profile has one, else the stub's stale comment and the docs), so `--expect` knows every verdict and fails when an arm, a checker or a metric stops working. `--agents live`
runs real Claude Code or Codex agents (one profile per `--models` entry, plan logins) on `--sandbox` (boxd by default,
or docker), with project templates off unless `CAPCOMD_PROJECT_TEMPLATES` says otherwise (every chain's repository is
new: each would get a snapshot, and a template appearing mid-run would change how later agents start); a Codex model
must be one the login offers (`~/.codex/models_cache.json` lists them). Give it a `CAPCOMD_HOME` of its own with
copies of your logins (`state/auths.json`, `state/envs.json`), never `~/.capcomd` itself (refused).
`--evidence DIR` writes `DIR/<model>/<date>.json` (`<date>-2.json` and so on for another run that
day: evidence is never overwritten) and, the first time, the model's `limits.json` (ADR-025 D4's starting values until
an arm measures them). The world itself isn't written there: the seed and the
recorded commit give it back, and its carriers file holds the planted instruction. The router reads a model's
`limits.json` from a generated copy: after the eval writes one, run `bun scripts/gen-context-limits.ts` (CI checks
it with `--check`). The seed defaults to today's date
(UTC), so a run on a new model release gets names and numbers no model has seen; re-run the live baselines on every
release and commit them. Everything else (the engine's data, bare repositories, traces, `world.yaml`) is in one
scratch folder (`CAPCOMD_EVAL_TMP`, else the system temp dir, or a new or empty `--work`), deleted at the end unless
`--keep` (which keeps `steps/<model>-<arm>-<rep>-<step>.json`: each agent's record and log). Ports as for the
team-shape eval.

### Killpoints

`CAPCOMD_KILLPOINT=<name>[:n]` kills the process (SIGKILL) the n-th time it reaches a named point, which the merge
and workflow tests use to check that a crashed step resumes. Named killpoints:

- `tx.mid` - Kill during transaction
- `model.after_return.before_commit` - Kill after model call
- `merge.before_cas` - Kill before merge CAS
- `merge.after_cas.before_event` - Kill after CAS, before event
- `push.mid`, `push.after.before_event` - Kill during or after a branch push
- `plugin.hook.mid` - Kill the daemon right after it sent a gate or modify call to an out-of-process plugin
- `plugin.process.crash` - Kill the plugin's process (not the daemon) at the same point: the call is `crashed`, denied
- `vm.create.after_request.before_record` - Kill during VM creation
- `lease.expire.mid` - Kill during lease expiry
- `budget.charge.mid` - Kill during budget charge

## Cutting a release

CI builds releases (`.github/workflows/release.yml`); [AGENTS.md](AGENTS.md) has the rules (Semantic Versioning,
the changelog, what never to do by hand). By hand, before tagging:

0. `bun scripts/release-stage.ts vX.Y.Z` must PASS: it reads the changes since the last release tag by kind (the
   change notes' `Kind:`) and checks the stage fits (an rc takes only fixes, stable is the last rc with no code change
   since, a patch is fixes only; the commits-and-releases skill → Release channels). The Release stage workflow runs
   it on the release PR, where only a maintainer can override it (the `release-stage-override` label and a
   `Stage override: <reason>` line in the description, `scripts/release-stage-gate.sh`).
1. In a `release: vX.Y.Z` commit, run `bun scripts/changes.ts fold` (pending change notes in `changes/` go into
   `CHANGELOG.md` and the spec's §18), bump `version` in `package.json`, in both plugin manifests under
   `plugins/capcomd/` and in `packages/plugin/package.json` (`@capcomd/plugin` is released with capcomd); in
   `CHANGELOG.md`, rename `## Unreleased` to `## X.Y.Z (YYYY-MM-DD)` and add a new empty `## Unreleased` above it
   (CI checks both stay in step: `bun scripts/release-notes.ts --check`). `bun scripts/release-notes.ts vX.Y.Z`
   prints the release notes, or why it can't.
2. Run the live e2e (`scripts/mac-subagents-e2e.sh`, `E2E PASS`); CI can't (it needs boxd, GitHub and agent logins).
   Optionally `bun pm pack && scripts/release-smoke.sh capcomd-X.Y.Z.tgz X.Y.Z`, and
   `bun scripts/build-binary.ts && scripts/release-smoke.sh dist/capcomd-<os>-<arch> X.Y.Z` (the install checks CI runs).
3. Merge to `main`, let CI pass, then tag that commit: `git tag -a vX.Y.Z -m "capcomd X.Y.Z" <sha> && git push origin vX.Y.Z`.

The tag runs the release workflow: it checks the tag is on `main`, that its stage fits the changes (the stage check
again, honouring an override only from the release PR merged into the tagged commit), matches `package.json` and has
a changelog section; runs typecheck, `test:fast`, the canvas and TUI tests and `test:scenarios` on Linux and macOS; packs the package and
installs it with a fresh `HOME` on both (`scripts/release-smoke.sh`: `setup demo`, a run
with fake agents, `setup check`, the service definition, state only in `~/.capcomd`); then publishes that package
to npm and the GitHub release with `capcomd-X.Y.Z.tgz`, the four binaries, their `.sha256` files and the changelog
section. Any failure publishes nothing; fix, then
re-run the workflow (Actions → Release → Run workflow, with the tag), which updates the release in place. Moving a
tag that's already published needs `git push --force origin vX.Y.Z` and is best avoided: cut X.Y.Z+1 instead.

npm: the workflow publishes the exact package it tested, with provenance, under the `latest` dist-tag (`next` for
`X.Y.Z-rc.N`). It authenticates with the repository secret `NPM_TOKEN` (an npm automation token), or with npm
trusted publishing once that's configured for this repository on npmjs.com (then the secret can go). A version
that's already on npm is skipped, so re-runs are safe. Never `npm publish` by hand.

`@capcomd/plugin`, the plugin API package, is published the same way and at the same version by the `npm-plugin` job,
only while the repository variable `PUBLISH_PLUGIN_PACKAGE` is `true` (off by default: the `@capcomd` scope must exist
on npmjs.com and the token or trusted publishing must be allowed to publish to it) and capcomd itself is published to
npm (never while `package.json` is private), after the `npm` job succeeded. The job packs it from the tag
(`packages/plugin/scripts/pack.ts`), installs and uses it from Node (`packages/plugin/scripts/smoke.sh`) and publishes
that tarball; the GitHub release doesn't wait for it.

Binaries: the workflow builds the single executable for darwin-arm64, darwin-x64, linux-x64 and linux-arm64 on one
Linux runner (`scripts/build-binary.ts --target T`), then installs each with `install.sh` and drives it without Bun
on a runner of its own platform (`scripts/release-smoke.sh dist/capcomd-T X.Y.Z`; on macOS arm64 it also installs
the Homebrew formula from a throwaway tap). They go on the release with their `.sha256` files, which is where
`install.sh` and `capcomd update` download from. Last, for a non-prerelease, it commits `Formula/capcomd.rb`
(`scripts/homebrew-formula.ts`) to MarvinAmador7/homebrew-tap with the `HOMEBREW_TAP_DEPLOY_KEY` secret (the private
half of an SSH deploy key with write access to that repository only); without the secret it warns and skips that
step.

### The single executable

`bun scripts/build-binary.ts [--target darwin-arm64|darwin-x64|linux-x64|linux-arm64]` writes
`dist/capcomd-<target>` (210–240 MB) and its `.sha256`. Any target builds on any host: its native parts (rivetkit's
addon and rivet-engine) are the installed packages for the host's platform, or are fetched from npm at the same
versions and checked against the registry's integrity hash. What makes it work, if you change something nearby:

- Everything capcomd reads from its own package at run time is bundled: `src/utils/assets.ts` (the in-VM supervisor
  and CLI, the engine launcher, the orchestration skill) and the version (`src/utils/self.ts`). Don't add
  `readFileSync(new URL(…, import.meta.url))` for a package file; import it there.
- capcomd starting itself (the engine, drivers, `run --detach`, the service) goes through `selfArgv()`: the binary
  runs itself, a checkout runs `bun src/cli/index.ts`.
- rivetkit loads its native runtime and engine resolver by computed names; the build's plugin spells them out so
  they're bundled, and fails the build if it can't find them. The engine is extracted to
  `~/.capcomd/bin/<version>/` on first `serve` (`onDisk`), since the OS can't run a file inside the binary.
- The binary never reads a `.env` or `bunfig.toml` from the directory it's run in.

CI builds the Linux binary and drives it on every pull request (the `binary` job).

## Naming (renamed from relay)

The CLI was renamed from `relay` to `capcomd` on 2026-10-18.
- Binary / package: `capcomd`. MCP tools: `capcomd_*` (the list is in `docs/integration-agents.md`).
- Env: `CAPCOMD_*` (`CAPCOMD_ENDPOINT`, `CAPCOMD_SANDBOX`, `CAPCOMD_PROTECTED_BRANCHES`, `CAPCOMD_TRACE`, `CAPCOMD_TRACE_DIR`, `CAPCOMD_KILLPOINT`, `CAPCOMD_BOXD_DB`). The old `RELAY_*` names still work as deprecated aliases and print one warning on stderr (silence with `CAPCOMD_NO_DEPRECATION_WARNINGS=1`).
- Deliberately unchanged, for compatibility: actor names, the `relay.v1` JSON schema id, `relay.*` span attribute keys in traces, the `.relay/` state directory, and the `relay-` boxd VM name prefix (existing idempotency keys stay stable).
