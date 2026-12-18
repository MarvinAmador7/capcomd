# Work packages

Status: proposed. 50 packages in five waves. One worker per package, about 1 to 2 hours, a few hundred lines.
A worker reads this file, its wave file, and only the spec files its package names.

## 1. Rules for every package

1. **Start state.** `main` with branch `fix/run-lifecycle-and-trace-findings` merged
   ([rollout.md](rollout.md) §1). If it is not merged, stop and say so.
2. **Setup.** `bun run setup` first `[repo AGENTS.md:8]`. New code goes under `src/verification/`; new tests
   under `tests/verification/` (WP-01 adds that folder to the `test:fast` list `[repo package.json:50]`).
3. **Red first.** Write the acceptance test named in the package. Run it on the base commit: it must fail for
   the reason the package states (not for a missing import of your own new file: create the file with the
   exported names throwing `not implemented` first, commit that as the red commit). Then make it pass. Put both
   outputs in the hand-back.
4. **Commands that must pass:** `bun run typecheck`; `bun test --isolate <the files you added or touched>`;
   the scenario files the package names, one at a time. Not the whole scenario suite on a shared Mac
   `[memory agents-saturate-the-mac]`.
5. **Contract changes** regenerate and check: `bun scripts/gen-harness-contract.ts --check`
   `[repo .github/workflows/ci.yml:63]`, and the Swift client's OpenAPI copy
   (`apps/menubar/client/Sources/CapcomdClient/openapi.json`).
6. **Change note** `changes/<slug>.md` with the honest kind for anything a user would notice; a plugin-spec
   change puts its row in the note's `# Spec` section `[repo AGENTS.md:28]`.
7. **Verify facts first.** Every `[assumption]` in the spec text your package relies on is checked against the
   repository before you build on it. If it is false, say so in the hand-back's risks and adapt or stop.
8. **New commands go in new files.** A package that adds a CLI command, an MCP tool or a route writes it in
   its own file (`src/cli/commands/<name>.ts`, `src/mcp/tools-<name>.ts`) and adds one registration line and
   one help line to the shared files (`src/cli/groups/*.ts`, `src/cli/help.ts`, `src/mcp/tools.ts`,
   `src/plugins/front/mcp.ts`). Conflicts on those single lines are resolved by rebasing, second onto first.
9. **An invariant you own.** If [trace-invariants.md](trace-invariants.md) §3 names your package as the owner
   of an invariant and WP-22 has merged, add the monitor with one violating and one clean feed. If WP-22 has
   not merged, list it as owed in the hand-back.
10. **Do not touch** (all packages): `apps/menubar/**` unless the package says so; the daemon on :6420;
   `~/.capcomd`; `CHANGELOG.md`; `version` in `package.json`; other packages' files listed in their "Touch".
11. **Hand-back.** `checked[]` lists each command with its summary line; anything not run is listed as not run
   with the reason. The red and green outputs are attached (`capcomd evidence add` once WP-05 exists; pasted
   until then).

## 2. How the independent reviewer verifies any package

The reviewer did none of the work and, where the project has two logins, is a different model family.

1. Check out the package's red commit (the stubs that throw `not implemented` plus the tests, §1 rule 3) and
   run the acceptance test: it must fail with the stated reason, at an assertion or a `not implemented`, not
   at an import.
2. Check out the branch, run the same command: it must pass.
3. Run `bun run typecheck` and the touched test files.
4. Read the diff: nothing outside the package's "Touch" list; no assertion removed or skipped in an existing
   test; no new `[assumption]` introduced silently.
5. Run the package's own "Reviewer checks" line.
6. Verdict: pass or fail, each claim with what was run or the file and line. A fail points at something.

## 3. Index

Deps are package ids. "Spec" is what to read. Size: S under 150 lines, M 150 to 400, L 400 to 600 (split if
larger). Details: [wave 0](work-packages/wave-0.md), [wave 1](work-packages/wave-1.md),
[wave 2](work-packages/wave-2.md), [wave 3](work-packages/wave-3.md), [wave 4](work-packages/wave-4.md).

| Id | Title | Wave | Deps | Spec | Size | Risk |
|---|---|---|---|---|---|---|
| WP-01 | Contract: shapes, events, OpenAPI | 0 | none | model §4, verifier-interface §6 | M | medium |
| WP-02 | Verifier interface, registry, test kit | 0 | 01 | verifier-interface §2-3 | M | medium |
| WP-03 | Verdict fold and decision (pure) | 0 | 01 | model §7, policies §4 | M | low |
| WP-04 | Evidence store | 1 | 01 | evidence-store §2-6 | M | medium |
| WP-05 | Evidence routes, CLI, MCP tool | 1 | 04 | evidence-store §7 | M | low |
| WP-06 | `command` verifier with honest outcomes | 1 | 02, 04, 46 | verifier-interface §3, §4.1 | M | medium |
| WP-07 | `scope` verifier | 1 | 02, 03 | verifier-interface §4.2 | S | low |
| WP-08 | `test-integrity` verifier | 1 | 02, 03 | verifier-interface §4.5 | M | medium |
| WP-09 | Policy file, kinds, `policy` and `run checks` commands | 1 | 03 | policies §2-3, §7-8 | M | low |
| WP-10 | Pipeline in `runVerify`, shadow mode | 1 | 02, 03, 04, 09, 46 | verifier-interface §5-6 | L | high |
| WP-11 | `red-green` verifier and `verify --red` | 1 | 06, 09, 10 | verifier-interface §4.3 | M | medium |
| WP-12 | Enforce mode, hold, three strikes | 2 | 09, 10 | policies §4, independence §4 | M | high |
| WP-13 | Probe in the daemon, environment record | 2 | 02, 10 | environments §3, §4.1 | M | medium |
| WP-14 | VM checks in a clone | 2 | 06 | environments §2 | M | high |
| WP-15 | Baseline before the first agent | 2 | 06, 13 | environments §4.2 | M | medium |
| WP-16 | Judge: claims in the brief, verdict v2, receipts, family | 2 | 05, 10 | independence §3-4 | L | medium |
| WP-17 | Hand-back cross-check and in-machine exhibits | 2 | 05, 10 | independence §5 (T5), evidence-store §7 | M | low |
| WP-18 | `verify --explain` and `--replay` | 2 | 06, 10 | verifier-interface §6, evidence-store §8 | S | low |
| WP-19 | Named locks | 2 | none | agent-tooling §6 | M | medium |
| WP-20 | Reliability record, maturity, quarantine | 2 | 04, 09, 48 | policies §6 | M | low |
| WP-21 | `desktop-e2e` verifier | 2 | 02, 04, 13, 19 | environments §5-6 | M | medium |
| WP-22 | Monitor engine and six lifecycle invariants, offline | 3 | 01 | trace-invariants §2-3, §6 | M | low |
| WP-23 | Monitors online in the daemon | 3 | 22 | trace-invariants §6 | M | medium |
| WP-24 | Span invariants and protected telemetry | 3 | 22 | trace-invariants §4-5 | M | low |
| WP-25 | Replay fixtures and bug reproductions | 3 | 22 | replay-and-evals §2-3 | M | low |
| WP-26 | `trace --summary` | 3 | 24 | agent-tooling §4 | M | low |
| WP-27 | `follow` | 3 | none | agent-tooling §1, §3 | M | low |
| WP-28 | `peek` and agent `inspect` | 3 | none | agent-tooling §3 | M | low |
| WP-29 | `questions` and `answer` | 3 | none | agent-tooling §3 | M | medium |
| WP-30 | `ps`, pending reason, stalled (L8, L9) | 3 | 19, 22 | agent-tooling §3, §5 | L | medium |
| WP-31 | Output budget and its test | 3 | 25 | agent-tooling §2 | M | medium |
| WP-32 | `manual` and digest | 3 | none | agent-tooling §7 | M | low |
| WP-33 | `check:changed` | 3 | none | agent-tooling §7 | S | low |
| WP-34 | Reviewer calibration eval and sink | 3 | 16, 49 | replay-and-evals §5 | M | medium |
| WP-35 | Brief premises, `--goal-file`, `--task-file` | 3 | 05 | replay-and-evals §6, agent-tooling §3 | M | low |
| WP-36 | Fixture screenshot for one SwiftUI view | 3 | none | environments §5 | M | medium |
| WP-37 | Conventions: designs, Spotlight, focus | 3 | none | agent-tooling §9 | S | low |
| WP-38 | Waivers: record, commands, decision | 4 | 09, 10, 12 | policies §10 (rules 1-3, 5-6) | M | medium |
| WP-39 | Authority monitor X1, protection report | 4 | 22, 24 | independence §7 | M | medium |
| WP-40 | Reviewer command allow-list | 4 | 16, 19 | independence §8 (I10) | M | low |
| WP-41 | Restated evidence after a rejection | 4 | 10, 16 | independence §8 (I9) | M | low |
| WP-42 | Cancel is final; cancelled work verifiable | 4 | 10, 22 | trace-invariants L16, verifier-interface §6 | M | medium |
| WP-43 | Merge-up and goal integration | 4 | 10, 12, 46, 50 | policies §11 | M | medium |
| WP-44 | Optional agents do not fail the run | 4 | 22 | trace-invariants L15 | S | medium |
| WP-45 | Verifier acceptance replays of runs 4 and 5 | 4 | 25 | rollout §8 | M | low |
| WP-46 | Verify seam: integrate and run-check as two steps | 1 | 01 | verifier-interface §1, §3, §5 | M | high |
| WP-47 | `spawn --kind` | 1 | 09, 10 | policies §3 | S | low |
| WP-48 | `regression` verifier and test-id parsing | 2 | 06, 15 | verifier-interface §4.4 | M | medium |
| WP-49 | Calibration fixtures: ten change pairs | 3 | none | replay-and-evals §5.1 | M | medium |
| WP-50 | Debt blocks "ready" and the PR | 4 | 38 | policies §10 (rule 4) | M | medium |

## 4. Order and parallelism

- **Wave 0** is sequential for WP-01, then WP-02 and WP-03 together. Nothing else starts before WP-01 merges:
  it owns the shared types.
- **Wave 1**: WP-46, WP-04, WP-07, WP-08, WP-09 start together. WP-05 follows WP-04; WP-06 follows WP-04 and
  WP-46. WP-10 follows WP-02, WP-03, WP-04, WP-09, WP-46 and is the one wave-1 package that edits
  `src/primitives/ops.ts` `runVerify`; WP-46 owns `src/merge/direct.ts` and `src/actors/verifier.ts`. WP-11
  and WP-47 are last.
- **Wave 2**: WP-13, WP-19, WP-20 start together; then WP-12, WP-15, WP-16, WP-17, WP-18; WP-14, WP-21, WP-48
  last. `src/verification/pipeline.ts` is edited by WP-12, WP-13, WP-15, WP-17 and WP-19, and the verify flow
  by WP-12 and WP-16: the planner merges these one at a time, each rebased on the one before.
- **Wave 3** can start as soon as WP-01 merges. WP-22 first; WP-27, WP-28, WP-29, WP-32, WP-33, WP-36, WP-37,
  WP-49 have no dependency and are the widest fan-out in the plan (load permitting). They add commands in
  their own files (rule 8), so they do not collide.
- **Wave 4**: WP-44 and WP-45 can start once WP-22 and WP-25 have merged; WP-39 after WP-24; WP-42 after
  WP-10 (it edits `src/primitives/ops.ts`); WP-38 and WP-43 after WP-12; WP-40 and WP-41 after WP-16; WP-50
  after WP-38, and WP-43 after WP-50 (both edit `src/primitives/goal.ts`).
- Any package whose Touch includes `src/api/contract.ts` or the generated contract files merges one at a
  time; the planner sequences them.

## 5. Pilot and the five-package cut

- **Pilot slice:** WP-01, WP-02, WP-03, WP-46, WP-04, WP-05 (CLI part), WP-06, WP-09 (policy load and
  `narrow`), WP-10, WP-11. Acceptance walk in
  [rollout.md](rollout.md) §3.
- **If only five:** WP-01, WP-46, WP-04, WP-06, WP-11 (run by request, no policy, as plain functions). Reasons and what is lost in
  [rollout.md](rollout.md) §4. WP-45's rows for those five are the acceptance of the cut. In that cut WP-06 and WP-11 are called
  directly from `runVerify` and `capcomd verify --red`, without WP-02's registry or WP-10's pipeline.
