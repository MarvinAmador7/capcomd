# Rollout

Status: proposed.

## 1. What the goal branch already does (do not rebuild)

Branch `fix/run-lifecycle-and-trace-findings`, read at `d9930a3c` on 2026-12-07; not on `main` (`672b776d`)
then. Observed in its diff against `main`:

| It does | This spec then | Package that touches the same code |
|---|---|---|
| Reviewer spawned at `verify.judging`, after checks pass; parallel only with `REVIEW_PARALLEL=1` `[branch src/plugins/gate-reviewer/index.ts:54]` | keeps it; generalizes to "stage 4 after stages 0-3" | WP-10 |
| `checks.kind = "environment"` and `checks.fix` when the stage is `setup`; verify still ends `failed` `[branch src/primitives/ops.ts:2149]` | maps that case to `inconclusive/environment`; keeps `kind` and `fix` for old clients | WP-06 |
| `firstProgram`, `missingCheckPrograms`, `hostChecksMissing` `[branch src/merge/verify.ts:124]` | reuses them in the probe | WP-13 |
| `capcomd run` refuses on This Mac when a check's program is missing (CLI only) `[branch src/cli/groups/run.ts:112]` | moves the probe into the daemon, for every place and front door | WP-13 |
| Host checks in a `git worktree` with the user's HOME and PATH `[branch src/merge/verify.ts:234]` | records `checkout: "worktree"`; VM checks stay `archive` until WP-14 | WP-06, WP-14 |
| A run with an open question stays alive | adds monitors L2, L3 as regression guards | WP-22 |
| A goal with nothing merged is `stopped` (`nothing_landed`) | adds monitor L1; reuses `stopped` for `verification_debt` and `integration_failed` | WP-22, WP-38, WP-43 |
| `sandbox.command` on exec and git spans; `actor.worker.runAgent`; trace rows printed once `[branch src/dependencies.ts:46]` | protects them in the telemetry manifest; monitor X1 reads the command | WP-24, WP-39 |
| TUI shows notional cost on plan logins | `status`, `peek`, `trace --summary` do the same | WP-26 |

Not on the branch: any new command, event or hook name; any change to the reviewer's inputs; verifying a
cancelled agent's branch `[branch src/primitives/ops.ts:1916]`; optional agents; a lock on verify's own checks.

**Rule for every package:** start from `main` after that branch has merged. If it has not, the package's worker
says so and stops; it does not re-implement the branch.

## 2. Phases

Each phase is shippable by itself and leaves behavior unchanged for projects that have not opted in.

| Phase | Outcome a user can see | Packages | Gate to the next phase |
|---|---|---|---|
| 0 Contract | Nothing. Types, events and the pure fold exist and are tested. | WP-01, WP-02, WP-03 | drift checks pass; plugin spec §18 row in the change note |
| 1 Evidence in shadow | Every verify stores full output and an excerpt; `capcomd evidence` works; red-green can be asked for; a decision line is printed and gates nothing. | WP-46, WP-04 to WP-11, WP-47 | the pilot (§3) passes on a real dogfood run |
| 2 Enforce and environments | A project with a policy file gets `allow/deny/hold`; probe and baseline at run start; `inconclusive` reaches the planner as such; judge verdicts per claim. | WP-12 to WP-21, WP-48 | one week of capcomd-on-capcomd runs in `enforce` with no decision the owner overrides as wrong |
| 3 Conformance and tooling | Monitors on live runs and in scenarios; replay fixtures; follow, peek, questions, ps, trace summary, output budget. | WP-22 to WP-33 | can start after phase 0; independent of phases 1-2 except where a package says so |
| 4 Evals and conventions | Reviewer calibration numbers; worker honesty suite; brief premises; fixture screenshots. | WP-34 to WP-37, WP-49 | none |
| 5 Gaps from runs 4 and 5 | Waivers and debt; the authority monitor; reviewer allow-list; restated evidence; cancel semantics; merge-up and goal integration; optional agents; verifier acceptance replays. | WP-38 to WP-45, WP-50 | WP-45's rows all enabled and green |

Phases 1 and 3 can run at the same time with different workers; they share only WP-01.

## 3. The pilot slice

Goal: prove the whole loop on one real fix with the least code. One claim kind end to end:
**"this fix's test fails without the fix"**, from the worker's request to a stored, sealed record that anyone
can read and a policy line reports.

Packages: WP-01, WP-02, WP-03, WP-46, WP-04, WP-05 (CLI part), WP-06, WP-09 (policy load and `narrow`
only), WP-10, WP-11. Ten packages, about three days with three workers after the contract lands.

The pilot's acceptance, run by a person once:

1. On a throwaway project with one check, start a run whose task is a small bug fix with a test.
2. `capcomd verify <run> --ref <agent> --red "bun test tests/x.test.ts"` returns a decision line in shadow mode.
3. `capcomd evidence list <run>` shows two records: `command … pass R` and `red-green … pass RD`.
4. `capcomd evidence show <id>` prints the red excerpt from the base and the green summary from the head.
5. Revert the fix in the agent's branch but keep the test; verify again: `checks_pass` fails.
6. Make the test trivially true (`expect(true)`); verify again: `red-green` fails with "passes without the
   change".
7. Remove bun from the checks PATH; verify again: `checks_pass` is `inconclusive/environment`,
   `fails_without_change` is `not_run/upstream_failed`, the verification's `outcome` is `inconclusive`, and no
   reviewer was spawned.

Steps 5 to 7 are the three ways verification lied in the incident history (V2, V2, V6), each shown not to.

## 4. If only five packages could be built

WP-01 (contract), WP-46 (the verify seam: exit code, stage, timeout, the merged worktree), WP-04 (store),
WP-06 (honest outcomes for the check), WP-11 (red-green). In this cut WP-06 and WP-11 are plain functions
called from `runVerify` and `verify --red`, not registered verifiers, so WP-02 and WP-10 are not needed. The
sixth, if there is one, is WP-22 (lifecycle monitors, offline): it needs nothing but WP-01.

Why these: they close the classes that cost the most so far. Environment read as failure (V6) and lost output:
WP-46 + WP-06 + WP-04. A test that cannot fail (V2): WP-11. WP-01 is the price of entry. Roll-ups that lie
(V8) wait for the sixth. What is cut and what that costs:

- No policy file (WP-09) and no fold (WP-03): the decision stays "checks AND judges". Red-green is then a
  check a planner asks for, not a requirement. Acceptable for a first month; it is how the dogfood briefs
  already work, minus the hand-made clone.
- No judge changes (WP-16): the reviewer stays as it is, unmeasured.
- No tooling (WP-26 to WP-33): the owner keeps the scripts.

## 5. Compatibility

- **API.** All additions to `Verification`, the hand-back and the events are optional fields and new event
  types. `state` keeps its three values. A client that ignores the new fields sees today's behavior, except
  that in `enforce` mode a verification may be `failed` where it was `passed` (a missing strength) and the
  reason says why.
- **Plugins.** Existing `verify.judging` judges keep working through `legacy-judge`. `ctx.verifiers` is a new
  service; a plugin built against the old API never sees it. The plugin spec change puts its §18 row in the
  change note's `# Spec` section, as the repository requires.
- **Config.** No policy file = default policy in shadow. `evidence.*` settings have defaults.
- **Disk.** The store is bounded (2 GiB default) and swept; `capcomd doctor` reports it.
- **Change notes.** Each user-visible package adds `changes/<slug>.md` with its honest kind. Phase 1 is
  `feature`. The probe refusing a run that would have started before is `feature` with a **Breaking:** line
  only if a previously working setup is refused; the probe refuses only when a check's program is missing,
  which could not have passed.

## 6. Measures that say it is working

Tracked from evidence and events per week of dogfood runs, printed by `capcomd evals record`:

| Measure | Today (observed) | Target |
|---|---|---|
| Verify failures that were environment, reported as code failures | 3 of 3 in run 5 `[friction]` | 0 |
| Wasted reviewer spawns per run | 1 to 4 `[run-4 doc]` | 0 |
| Fixes merged with a recorded red-green proof | 0 (hand-made logs) | all changes of kind `fix` |
| Runs announcing "ready" with nothing landed | dogfood runs 1 and 4 `[run-4 doc]` | 0, and L1 fires if it recurs |
| Tokens to answer "why did this run fail" | about 45,000 for the raw trace `[friction]` | under 3,000 (summary + one evidence excerpt) |
| Reviewer catch rate on planted defects | unknown | measured; target set after the first run of the suite |

## 7. Risks of the rollout itself

| Risk | Mitigation |
|---|---|
| The layer adds wall time to every verify | Stage 0 is milliseconds; stage 2 runs only when a claim asks; budgets; measure verify duration before and after in the primitives eval `[repo evals/primitives/run.ts:1]` |
| Heuristic verifiers block good work | `experimental`/`soak` maturity; shadow mode first; person or independent judge can override, on record |
| Two sources of truth for "passed" during shadow | `state` stays authoritative in shadow; the decision line is labelled `shadow` everywhere it prints |
| The spec's assumptions are wrong | each `[assumption]` is listed in [open-questions.md](open-questions.md) §2 with the package that must confirm it first |

## 8. Self-hosting: the daemon that runs the work is the old code

capcomd builds capcomd. The daemon that orchestrates a run is the installed version, not the branch under
verification `[memory local-install-state]`. So:

| Kind of change | Takes effect | Until then |
|---|---|---|
| Pure functions used by tests only (fold, decide, monitors offline, formatters) | when merged; the tests run the branch's code | nothing owed |
| CLI commands that only read the API (`follow`, `peek`, `evidence list`) | when the CLI in use is the branch's (a checkout run with `bun src/cli/index.ts`) | the installed CLI lacks them |
| Anything inside the daemon's verify path (pipeline, outcomes, probe, baseline, locks, online monitors, waivers) | only after the owner's daemon is upgraded to a build that contains it | **the run that builds it is verified by the old verifier.** Its own new rules do not protect it |

Consequence: a package of the third kind is never accepted on the old daemon's verdict alone. Its acceptance
has two parts, both required:

1. **A second daemon** from the branch, with its own state, as the verifying-changes skill describes
   `[repo .claude/skills/verifying-changes/SKILL.md:105]`, running the package's scenario tests.
2. **Verifier acceptance replays** (WP-45): the recorded failures of runs 4 and 5 fed through the *new*
   verifier code, each asserting the outcome the old code got wrong. For example: the run-5 check output
   "bun isn't in the agent environment image…" must come out `inconclusive/environment`, not `failed`; the
   run-5 e2e result with `ENGINE_FAILURE … 0 windows` must come out `inconclusive/infrastructure`; run 4's
   feed must raise L1 and L2; run 5's feed must raise L15 (consolidators) and L16 (revived after cancel).

After the owner upgrades the daemon, the next dogfood run is the live check; `capcomd verify --explain` on its
verifications is compared by a person with what happened. The release note of the version that carries a
verify-path change says which of these was done.
