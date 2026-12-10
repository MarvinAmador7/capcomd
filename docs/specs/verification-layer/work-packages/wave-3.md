# Wave 3: run conformance, tooling, evals

Read [../work-packages.md](../work-packages.md) §1-2 before your package. Starts when WP-01 has merged; most
packages here depend on nothing else.

Input material for fixtures: the run-4 recordings are in a session scratch folder that will be deleted:
`/private/tmp/claude-501/-Users-dnamic-Developer-capcomd/9b667ef2-b856-4bc5-b2e1-fcd0062ef3f0/scratchpad/events4.txt` (the kernel events as `capcomd events` printed them), `life4.sse` (the lifecycle feed as
SSE) and `trace4.txt` (the rendered waterfall, not span NDJSON) in the same folder. A span fixture therefore
has to be exported by the owner from the daemon that ran it (`capcomd trace <run> --json`), or synthesized. **WP-25 copies and redacts them into the repository first**; packages that
need a recorded run (WP-22, WP-26, WP-27, WP-31) use WP-25's fixture, or a hand-built event list until it lands.

---

## WP-22 Monitor engine and six lifecycle invariants, offline

**Goal.** `capcomd invariants check --events <file>` reports L1, L2, L3, L5, L6 and L7 on a recorded feed, and
other packages can add a monitor in one file.

**Read.** [../trace-invariants.md](../trace-invariants.md) §2-3, §6.

**Touch.** `src/verification/monitors/types.ts`, `engine.ts` (`runMonitors(monitors, events)`; interleaves the
lifecycle projection, or a recorded lifecycle feed when given), `lifecycle.ts` (the six), `registry.ts` (one
line per monitor), `parse.ts` (NDJSON and SSE readers); `src/cli/commands/invariants.ts` (`list`, `check`);
`tests/verification/monitors.test.ts`. L4 is added here only if the goal branch is on `main`.

**Deps.** WP-01 (event names only).

**Red-first acceptance test.** For each of the six, two hand-built event lists (10 to 20 events each, in the
test file): one violating, one not. The violating list yields exactly one violation with the right `seq` and
at most 5 witness seqs; the clean list yields none. Plus: an unknown event type is ignored; monitors keep no
per-event state (feed 10,000 no-op events and assert the state object's JSON size is unchanged).

**Reviewer checks.** `grep -n "Date.now\|setTimeout" src/verification/monitors/lifecycle.ts` prints nothing.

**Size / risk.** M / low. **Do not touch.** `src/api/lifecycle.ts`.

---

## WP-23 Monitors online in the daemon

**Goal.** A live run's violations are emitted as `run.invariant_violated` and stored as evidence.

**Read.** [../trace-invariants.md](../trace-invariants.md) §6-7.

**Touch.** `src/verification/monitors/online.ts` (subscribe to committed events per run through the plugin
events service or the scope's event hook; keep monitor state per run; tick every 30 s; drop state when the run
ends); `src/api/contract.ts` (the event); a scenario test helper option (`tests/helpers/…`: `withMonitors: true` attaches the monitors to that file's
runs and fails on `error` unless expected; opt-in per file, default off); generated files; `tests/scenarios/invariants-online.test.ts`; change note.

**Deps.** WP-22. Evidence recording needs WP-04; without it, emit the event only.

**Red-first acceptance test.** A scenario where a fake planner ends with a live child (or the nearest
reproducible violation on current `main`; if every v1 invariant now holds on `main`, inject one by a fake agent
script that asks and ends, then force-finish the run through the test engine) emits exactly one
`run.invariant_violated`; a clean scenario emits none; the daemon's memory for a finished run's monitors is
released (state map size 0 after `run.completed`).

**Reviewer checks.** Turn the option on in three existing scenario files, one at a time; list any violation
they raise as findings, not as test failures to silence. Turning it on everywhere is a later change, after
one full CI run with it.

**Size / risk.** M / medium (a monitor bug must never break a run: wrap in try/catch, count errors).
**Do not touch.** Event ordering or commit code in `src/actors/scope.ts`.

---

## WP-24 Span invariants and protected telemetry

**Read.** [../trace-invariants.md](../trace-invariants.md) §4-5.

**Goal.** S1 to S6 run over a span file; a manifest of protected event types and span names is enforced by a test.

**Touch.** `src/verification/monitors/spans.ts`; `src/verification/monitors/protected-telemetry.json`;
`tests/verification/span-invariants.test.ts`, `tests/verification/protected-telemetry.test.ts`.

**Deps.** WP-22.

**Red-first acceptance test.** Hand-built span lists violating each of S1 to S6 (one each) and one clean list;
the manifest test fails when an event type listed in the manifest is absent from the contract's list (prove by
adding a fake name in the test's copy of the manifest) and when a scenario's trace lacks a listed span
attribute. `sandbox.command` on `sandbox.exec` is listed only if the goal branch's trace work is on `main`;
otherwise the entry is left out and the hand-back says so.

**Size / risk.** M / low. **Do not touch.** `src/utils/tracing-simple.ts`, `src/dependencies.ts`.

---

## WP-25 Replay fixtures and bug reproductions

**Read.** [../replay-and-evals.md](../replay-and-evals.md) §2-3.

**Goal.** Recorded runs are test inputs; the first two real bugs have a folder.

**Touch.** `src/verification/monitors/record.ts` (`capcomd invariants record <run> --out <dir>`: export,
cut texts to 200 characters, redact); `tests/replays/replays.test.ts`; `tests/replays/run4-nothing-landed/`,
`tests/replays/run4-completed-while-asking/`; `docs/bug-reproductions/2026-12-07-ready-with-nothing-landed/README.md`,
`docs/bug-reproductions/2026-12-07-completed-while-asking/README.md`, `docs/bug-reproductions/README.md`.

**Deps.** WP-22.

**First step.** Convert the scratch recordings (paths in this wave's header; ask the owner if they are gone)
with the recorder's redaction; `events4.txt` needs a small one-off parser for the printed form. Open the result and check by eye that no brief text beyond 200 characters, no
token and no home path remains. Say what you checked.

**Red-first acceptance test.** `replays.test.ts` runs each fixture: the lifecycle projection of the recorded
kernel events equals `expect.json`'s sequence on the fixed code and differs on the commit before the lifecycle
fix (state the sha in the README); the monitors report the violations listed in `expect.json` when given the fixture's `lifecycle.ndjson`,
the feed the real run emitted (which did contain the bug). A fixture with a 300-character text
field fails a size guard test.

**Reviewer checks.** `grep -rn "Users/\|sk-\|ghp_" tests/replays docs/bug-reproductions` prints nothing.

**Size / risk.** M / low. **Do not touch.** The scratch folder (copy, never move).

---

## WP-26 `trace --summary`

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §4.

**Touch.** `src/cli/commands/trace.ts` (`summarize(spans, events)`), `src/cli/groups/run.ts` (`--summary`),
`src/mcp/tools.ts` (`capcomd_trace` gains `summary: true`), help, tests, change note.

**Deps.** WP-24 (anomalies). Phases and slowest spans do not need it.

**Red-first acceptance test.** On the run-4 fixture: output is at most 60 lines; the phase times sum to the
wall time within 1%; `agent.claude_code` does not appear with a total above the wall time; the five slowest
spans are sorted; plain `capcomd trace` on the same fixture prints at most 200 lines plus a footer naming
`--summary`.

**Size / risk.** M / low. **Do not touch.** The span writer.

---

## WP-27 `follow`

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §1, §3.

**First step.** Reproduce on `main` what `capcomd events <run>` and `events --follow` print for a scenario run,
and record in the hand-back which of the two statements in agent-tooling §1 row 2 is true.

**Touch.** `src/cli/groups/run.ts` (`follow`: a renderer over the existing stream), `src/cli/status-text.ts`
or a new `src/cli/follow-format.ts`, help, tests, change note.

**Deps.** None.

**Red-first acceptance test.** A pure formatter test: given 12 recorded lifecycle events, the default output is
N lines of the form `+<s>s  <title>  <type>  <text≤80>`, timer wakes absent, two events 1 s apart on one group
line; `--all` prints all 12; `--since 7` prints only later ones; `--until asked` exits 0 at the first
`agent.asked` (scenario test with a fake agent that asks).

**Size / risk.** M / low. **Do not touch.** The stream route.

---

## WP-28 `peek` and agent `inspect`

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §3.

**Touch.** `src/cli/groups/run.ts` (`peek`; extra lines in `inspect <run> <agt>`), a small API addition only
if the agent record lacks the checkout path (check first), help, tests, change note.

**Deps.** None.

**Red-first acceptance test.** Scenario with two fake agents: `peek <run>` prints, per agent, status, title,
last activity age, the last 5 tool calls cut to 100 characters, in under 60 lines; `peek --since <cursor>`
right after prints `nothing new since <cursor>`; `inspect <run> <agt>` prints `checkout:`, `branch:`, `head:`,
`clean:` for a fake-host agent.

**Size / risk.** M / low. **Do not touch.** Thread storage.

---

## WP-29 `questions` and `answer`

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §3.

**Touch.** `src/cli/groups/run.ts`; the ask op (`answerWith` optional field, additive:
`packages/agent-thread` limits + `src/subagents/skill.ts` one line); `decide[]` of a finished hand-back listed
as acknowledgeable items; contract + generated files; tests; change note.

**Deps.** None.

**Red-first acceptance test.** Scenario: a fake agent asks with two options and `answerWith`; `capcomd
questions` lists it with run title, agent title, options and the `answerWith` line; `capcomd answer <run>
--option 1` answers it and the agent continues; with two open questions `answer <run> text` is refused naming
both ids; a hand-back with `decide: ["ship the event?"]` appears under `questions` until acknowledged.

**Size / risk.** M / medium (touches the ask contract). **Do not touch.** Approval decision semantics.

---

## WP-30 `ps`, pending reason, stalled

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §3, §5.

**Touch.** Agent record: `pendingReason` (contract, additive); `src/actors/agent-workflow.ts` (set it where the
slot wait is logged); a `stalled` derivation in the status view; `capcomd ps`; parent wake text when a spawn is
queued; tests; change note. **Not** the admission rule: measuring a parked agent's memory and proposing the
change is a separate line in the hand-back.

**Deps.** WP-19 for the lock lines in `ps` (omit them if not merged); WP-22 for monitors L8 and L9, which this
package adds (two feeds each) now that a pending reason is recorded.

**Red-first acceptance test.** Scenario with 1 slot and 2 agents: the second agent's record has
`pendingReason.kind == "slot"` and text naming the holder's title; `capcomd status` shows it; a fake agent
silent past a 2 s test threshold is shown `stalled` with its last action; `capcomd ps` on the fake-host place
lists each agent's pid and cwd.

**Size / risk.** L / medium. Split `ps` into WP-30b if over 600 lines. **Do not touch.** `admits()`.

---

## WP-31 Output budget and its test

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §2.

**Touch.** `src/cli/output-budget.ts` (`capLines(lines, limit, footer)`, `--fields`, NDJSON helper);
apply to `status` (one-line goal, `--full-goal`), `events`, `trace`, `tree`, `logs`, `inspect`;
`tests/cli/output-budget.test.ts` with the command table; change note.

**Deps.** WP-25 (fixture). Use a synthetic 3,000-span fixture if it has not landed.

**Red-first acceptance test.** The table test: for each listed command against the fixture, default output is
within its limit and, when cut, ends with the footer naming a narrowing flag. On base `trace` and `status`
fail it (3,087 lines; a 19 KB goal). The test walks the CLI's command registry: a command with no row gets the default limit (200 lines / 16 KB)
and is run with `--help`-safe arguments from a small per-command fixture map; a command the test cannot run
is listed in an explicit `skipped` array with a reason, so adding a command never requires editing this test
unless it needs a different limit.
`--json` output of `events` parses as NDJSON; `--fields type,ts` yields only those keys.

**Size / risk.** M / medium (changes default output people may script against: the change note says
**Breaking:** for `trace` and `status` defaults and names `--limit 0` and `--full-goal`).
**Do not touch.** The JSON envelope (`relay.v1`) of existing `--json` outputs.

---

## WP-32 `manual` and digest

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §7.

**Touch.** `src/verification/manual/index.ts` (split by heading, BM25, no dependency), `capcomd manual`,
`capcomd_manual` MCP tool, `.capcomd/manual.json` schema, `capcomd manual digest` (writes a draft for a person
to edit), tests, change note.

**Deps.** None.

**Red-first acceptance test.** Over a fixture of three markdown files: `manual "change note kind"` returns the
section whose heading matches, first; at most 6 hits; `--read <id>` returns that section only, paged at 200
lines; a file not matched by `include` is never returned.

**Size / risk.** M / low. **Do not touch.** `AGENTS.md`, skills (a later docs change adopts the digest).

---

## WP-33 `check:changed`

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §7.

**Touch.** `scripts/check-changed.ts`, `scripts/changed-map.json` (source globs → test paths), `package.json`
script `check:changed`, `DEVELOPMENT.md` (Testing), a test of the mapper.

**Deps.** None.

**Red-first acceptance test.** Mapper unit test: `src/api/lifecycle.ts` → `tests/api/**lifecycle*`;
a changed test file → itself; `apps/menubar/**` → adds the `e2e:desktop run --changed` step; an unmapped path →
prints `no mapped tests for <path>: run the suite for its folder` and exits 0 after typecheck. A second run with
no changes since a pass prints `nothing changed since the last passing run`.

**Size / risk.** S / low. **Do not touch.** CI workflows.

---

## WP-34 Reviewer calibration eval and sink

**Read.** [../replay-and-evals.md](../replay-and-evals.md) §5.

**Touch.** `evals/lib/types.ts`, `evals/lib/sink.ts` (NDJSON), `evals/reviewer-calibration/run.ts`,
`DEVELOPMENT.md` section. The fixtures are WP-49's.

**Deps.** WP-16, WP-49.

**Red-first acceptance test** (no model; a scripted fake reviewer): a fake that always passes scores
`caught 0/10, false_alarm 0/10`; a fake that fails everything scores `10/10, 10/10`; a fake that fails with a
finding 30 lines from the planted line is not counted as `caught`; results are appended as valid `EvalResult`
NDJSON. Then one real run with the project's reviewer profile, reported in the hand-back with both rates and
the cost (ask the owner before spending if the estimate is over $5).

**Size / risk.** M / medium. **Do not touch.** CI's `evals` job.

---

## WP-35 Brief premises, `--goal-file`, `--task-file`

**Read.** [../replay-and-evals.md](../replay-and-evals.md) §6; [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §3.

**Touch.** `src/schemas/builtin.ts` (`handback@2`: `premises[]`, additive); `src/subagents/skill.ts` (hand-back
text: Observed / Believed, premises); the orchestration skill's brief template
(`plugins/capcomd/**/capcomd-orchestration`); `capcomd run --goal-file`, `spawn --task-file`; premise claims
recorded as exhibits; tests; change note.

**Deps.** WP-05.

**Red-first acceptance test.** A hand-back with `premises: [{text, holds: false, because}]` validates, shows
the refuted premise first in the parent's summary, and yields a `premise_holds` claim whose only evidence is an exhibit (verdict `not_run`), printed as
`refuted by the worker: <text>`; `--goal-file` with a 20 KB file starts a run whose stored goal equals the file;
passing both a goal argument and `--goal-file` is a usage error.

**Size / risk.** M / low. **Do not touch.** `handback@1`.

---

## WP-36 Fixture screenshot for one SwiftUI view

**Read.** [../environments.md](../environments.md) §5.

**First step.** Confirm a SwiftUI view of the app can be rendered off screen to a PNG from a test target with
no window and no Accessibility permission (`ImageRenderer` or an offscreen hosting view). If controls render
without the accent or as inactive, record that as the limit.

**Touch.** `apps/menubar/app/` (a small `FixtureShot` test helper or executable target; one fixture for one
Settings row), `apps/menubar/README` or `e2e/README.md` (how to run it; states fidelity `fixture`, never a
substitute for the harness).

**Deps.** None.

**Red-first acceptance test.** A Swift test renders the fixture to a PNG of the expected pixel size in under
2 s and the file is non-empty and not a single flat color (sample 9 points). One Swift build at a time, through
the lock.

**Size / risk.** M / medium (may not be feasible for all controls). **Do not touch.** Existing views' code.

---

## WP-37 Conventions: designs, Spotlight, focus

**Read.** [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §9.

**Touch.** `apps/menubar/design/README.md` (the export convention); worktree creation code: write
`.metadata_never_index` into known build folders (`.build`, `node_modules`) of worktrees capcomd creates;
`DEVELOPMENT.md` (one switch for background launch); a test for the marker.

**Deps.** None.

**Red-first acceptance test.** Creating a worktree through the fake-host provider leaves
`.metadata_never_index` in `<worktree>/.build/` and `<worktree>/node_modules/` when those folders exist or are
created by setup; on base the files are absent.

**Size / risk.** S / low. **Do not touch.** The owner's Spotlight settings.

---

## WP-49 Calibration fixtures: ten change pairs

**Goal.** Ten small changes on a tiny repository, each in a correct version and a version with one planted
defect that the checks do not catch.

**Read.** [../replay-and-evals.md](../replay-and-evals.md) §5.1.

**Touch.** `evals/reviewer-calibration/fixtures/<n>-<slug>/{base/, good.patch, bad.patch, task.md, defect.json}`
(`defect.json`: `{ file, line, kind }`); `evals/reviewer-calibration/fixtures.test.ts`.

**Deps.** None.

**Red-first acceptance test.** For every fixture: both patches apply to `base/`; the fixture's check command
passes with either patch; `defect.json`'s line is inside `bad.patch`'s added lines and absent from
`good.patch`; the ten cover at least five defect kinds (off-by-one, missing branch, weakened test, hard-coded
expected value, out-of-scope edit). On base the folder is empty and the test fails on the count.

**Size / risk.** M / medium (fixture quality decides what the eval's number is worth; a reviewer reads each
pair and says whether the defect is findable by reading). **Do not touch.** Anything outside `evals/`.
