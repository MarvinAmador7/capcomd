# Wave 1: evidence and the first verifiers (shadow mode)

Read [../work-packages.md](../work-packages.md) §1-2 before your package. Starts when wave 0 has merged.

---

## WP-46 Verify seam: integrate and run-check as two steps

**Goal.** The verifier actor exposes what the pipeline needs: the merged worktree and tree after integrating,
and a check run that returns its exit code, stage, timeout flag and whole output. Behavior is unchanged.

**Read.** [../verifier-interface.md](../verifier-interface.md) §1, §3 (outcome table), §5 (integrate step).

**Touch.** `src/merge/direct.ts` (split `trial` / `directVerify` into `integrate()` →
`{ ok, sha, tree, targetSha, taskSha, worktree, conflictFiles? }` and `runCheck()`); `src/merge/verify.ts`
(`runTests` additionally returns `code`, `timedOut`, `outputFile` (a temp file with the whole output; the
caller deletes it), keeps `passed`, `output`, `where`, `stage`); `src/actors/verifier.ts` (two actions,
`integrate` and `check`, plus the existing `verify` built from them); `src/merge/types.ts`;
`tests/merge/verify-seam.test.ts`.

**Deps.** WP-01.

**Red-first acceptance test** (temp git repositories, host fake): (1) `integrate()` on a clean branch returns
the merged tree hash and a worktree path that exists and holds the merged files; (2) on a conflict returns
`ok: false` with the files; (3) `runCheck` with a script that exits 3 returns `code: 3`, `timedOut: false`,
and `outputFile` holding all 20,000 characters it printed; (4) a script past the limit returns
`timedOut: true`; (5) a missing first program returns `stage: "setup"`; (6) the existing `verify` action gives
byte-identical outcomes to base for pass, fail and conflict (compare with recorded outcomes of three cases).
On base (1)-(5) fail because the functions and fields do not exist (stubs throw).

**Reviewer checks.** `bun test --isolate tests/merge` and `tests/scenarios/gates.test.ts` pass unchanged;
the worktree is removed after `verify` in every path (list the temp dir after each test).

**Size / risk.** M / high: the one package inside the merge code. **Do not touch.** `src/primitives/ops.ts`;
the pass-reuse cache; the VM path's security settings (egress, env).

---

## WP-04 Evidence store

**Goal.** Records and artifacts can be written, sealed, bounded, read back and swept.

**Read.** [../evidence-store.md](../evidence-store.md) §2-6.

**Touch.** `src/verification/store.ts` (new): `openStore(stateDir)`, `putArtifact`, `putRecord`, `getRecord`,
`listRecords`, `readArtifact({ from, lines, grep, tail })`, `excerptOf(text, pattern?)`, `seal`, `verifySeal`,
`sweep(now)`, `usage()`. `src/verification/store-limits.ts` (defaults + `evidence.*` settings); `src/verification/writer.ts`
(the kernel's `EvidenceWriter`: fills verifier, origin, subject, environment, times, seal; used by WP-06 and
later by the pipeline).
`tests/verification/store.test.ts`. One line in `capcomd doctor`'s output for `usage()` (find the doctor
command; if adding the line needs more than 15 lines there, leave it and say so).

**Implements.** `EvidenceWriter` for the kernel (the verifier-facing wrapper is WP-10). Consumes WP-01 types.

**Deps.** WP-01.

**Red-first acceptance test** (`tests/verification/store.test.ts`, own temp dir, removed in teardown):
1. `putArtifact` twice with the same bytes writes one blob (same digest, file count 1);
2. a 10 MiB text artifact is stored as head 1 MiB + elision line + tail 3 MiB, `kept: "head_tail"`, original
   size recorded;
3. a 9 MiB binary artifact is refused;
4. `excerptOf` on a 5,000-line output with `error: boom` at line 1,200 returns at most 40 lines, contains the
   `boom` line, the 5 lines before it and the last line of the output; with no match returns the last 30 lines;
5. ANSI escapes are stripped; a string matching a redaction pattern is not in the stored blob;
6. a record over 4 KB without its excerpt is rejected; the writer overwrites a caller-supplied `origin`;
7. `verifySeal` is true for a stored record, false after one byte of `records.ndjson` is changed;
8. `sweep` at a 1 KiB store bound removes the blobs of the oldest ended run and keeps a blob still referenced
   by a newer run;
9. `readArtifact({ grep })` returns at most 400 lines.

**Reviewer checks.** No write happens outside the temp dir (`CAPCOMD_HOME` set in the test); the key file's
mode is 0600 (`stat`).

**Size / risk.** M / medium (disk bounds; a wrong sweep deletes evidence).

**Do not touch.** `src/merge/verify.ts`; `src/primitives/ops.ts`.

---

## WP-05 Evidence routes, CLI and MCP tool

**Goal.** A person and an agent can list, show, slice and add evidence.

**Read.** [../evidence-store.md](../evidence-store.md) §7; [../agent-tooling-and-tokens.md](../agent-tooling-and-tokens.md) §2.

**Touch.** `src/api/contract.ts` + the route file the other run routes use (four routes);
`src/cli/commands/evidence.ts` (new) and its registration line; `src/mcp/tools.ts` + `src/plugins/front/mcp.ts`
(`capcomd_evidence`); `src/subagents/rpc.ts` + `token.ts` (a read-only `evidence` op so an agent inside a
machine, a reviewer included, can `list`, `show` and `cat`; `add` is WP-17); `src/cli/help.ts`; generated contract files; `tests/verification/evidence-cli.test.ts`,
`tests/api/evidence-routes.test.ts`; `changes/evidence-commands.md` (`Kind: feature`).

**Implements.** The surface in evidence-store §7. Consumes WP-04.

**Deps.** WP-04.

**Red-first acceptance test.**
1. `POST …/evidence` with a steer token stores a record whose `origin` is `agent` even when the body says
   `"origin": "runner"` (the field is ignored);
2. no route accepts a body that creates a `runner` record (a table of attempted bodies, all end `agent` or 422);
3. `GET …/evidence?outcome=fail&fields=evidenceId,summary` returns only those two keys;
4. `capcomd evidence list` on a run with 30 records prints 20 lines and the footer with the count;
5. `capcomd evidence cat <id> --lines 120:180` prints 61 lines;
6. a read token cannot `POST`;
7. from inside a fake machine, `capcomd evidence show <id>` prints the record, and the read is logged with the
   calling agent's id (the receipt WP-16 collects).

**Reviewer checks.** The output of `capcomd evidence list` and `show` on the test fixture is under 60 lines;
`capcomd_evidence` appears once in `MCP_TOOLS`.

**Size / risk.** M / low.

**Do not touch.** `src/verification/store.ts` (ask WP-04's owner for a missing function instead).

---

## WP-06 `command` verifier with honest outcomes

**Goal.** A check run produces an evidence record with the whole output, an excerpt, units of work, and
`inconclusive` when it could not run.

**Read.** [../verifier-interface.md](../verifier-interface.md) §3, §4.1; [../model.md](../model.md) §6;
[../rollout.md](../rollout.md) §1.

**Touch.** `src/verification/verifiers/command.ts` (new); `src/verification/outcome.ts` (new: the outcome table
as one function `outcomeOf({ code, stage, timedOut, aborted })`); `src/verification/reach.ts` (new:
`parseUnits(output)` for bun test's summary);
`tests/verification/command-verifier.test.ts`.

**Implements.** `Verifier` (kind `command`, claim `checks_pass`). Consumes WP-46's `runCheck` result, WP-04's
store and writer.

**Deps.** WP-02, WP-04, WP-46.

**Red-first acceptance test** (host mode with the fake sandbox, a temp git repository with a `check.sh`):
1. exit 0 with `3 pass 0 fail` in the output → `pass`, `reach.units == 3`, record `origin == "runner"`;
2. exit 1 → `fail`; the excerpt contains the first failing line;
3. the check's first program missing from PATH → `inconclusive/environment` (on base: there is no such
   outcome, the function does not exist; red reason = stub throws);
4. exit 0 with `0 pass 0 fail` → `inconclusive/vacuous`;
5. exit 0 with unparseable output → `pass`, `reach: null`;
6. a timeout → `inconclusive/timeout`;
7. the stored artifact holds the entire output, not the last 4,000 characters (write 20,000 characters, read
   them back).

**Reviewer checks.** `git diff --stat` shows nothing under `src/merge/` or `src/actors/`.

**Size / risk.** M / medium.

**Do not touch.** `src/primitives/ops.ts`; `src/merge/**` (WP-46 owns it).

---

## WP-07 `scope` verifier

**Goal.** A change that touches a path its task forbids fails a claim, in milliseconds.

**Read.** [../verifier-interface.md](../verifier-interface.md) §4.2.

**Touch.** `src/verification/verifiers/scope.ts` (uses `globs.ts` from WP-03; params = the policy's `scope`
merged with the claim's params); `tests/verification/scope-verifier.test.ts`.

**Deps.** WP-02, WP-03.

**Red-first acceptance test.** With a fake diff of three files: `deny: ["apps/menubar/**"]` and a changed
`apps/menubar/x.swift` → `fail`, excerpt lists that path; `allow: ["src/**","tests/**"]` and a changed
`docs/a.md` → `fail`; all inside `allow` → `pass`, units 3; a policy `scope.deny` alone (no claim params) is applied; neither → `applies` is false.

**Reviewer checks.** No sandbox or git process is started by the verifier (`needs` is `[]`).

**Size / risk.** S / low. **Do not touch.** Anything outside `src/verification/` and its test.

---

## WP-08 `test-integrity` verifier

**Goal.** A diff that deletes a test, adds a skip, removes assertions or edits a protected path fails
`tests_not_weakened`, with file and line.

**Read.** [../verifier-interface.md](../verifier-interface.md) §4.5; [../policies.md](../policies.md) §5;
[../independence-and-threats.md](../independence-and-threats.md) §5 (T2, T8).

**Touch.** `src/verification/verifiers/test-integrity.ts`; `tests/verification/test-integrity.test.ts`;
fixture diffs under `tests/verification/fixtures/integrity/`.

**Deps.** WP-02, WP-03 (`globs.ts`; `testGlobs` and `protected` come from `ctx.policy`).

**Red-first acceptance test.** One fixture pair (base text, head text) per rule, each asserting outcome and the
reported line:
1. a `test("…")` block removed → `fail`;
2. `test(` changed to `test.skip(` on an existing test → `fail`;
3. two `expect(` calls removed inside an existing test, none added → `fail`;
4. an `expect(x).toBe(3)` changed to `expect(x).toBeDefined()` with the count unchanged → **pass** (documented
   limit; the summary still says `1 assertion line changed in an existing test`);
5. a new test file added → `pass`;
6. a file under a `protected` glob changed → `fail` with `protected path`;
7. a Swift `XCTSkip(` added in an existing test → `fail`;
8. a diff with no test files → `applies` is false.

**Reviewer checks.** Row 4 exists and is labelled as a known limit in the test name.

**Size / risk.** M / medium (heuristic; false positives are expected and must be reported as overridable).

**Do not touch.** No AST parser dependency may be added (`package.json` unchanged).

---

## WP-09 Policy file, kinds, `policy` and `run checks` commands

**Goal.** The policy is loaded from the run's base commit and pinned for the run, kinds are derived from a
diff, and an operator can see and validate it.

**Read.** [../policies.md](../policies.md) §2-3, §7-8.

**Touch.** `src/verification/policy.ts` (`loadPolicy(git, baseSha)`, `pinPolicy(runId, policy)` /
`runPolicy(runId)` over the reserved kv key `_policy`, `kindsOf(policy, diff, declared)`,
`narrowAllowed(policy, check, command)`); the run-start path (pin once, where `_checks` is recorded);
`src/cli/commands/policy.ts` (new: `policy show|check|explain`, `run checks`); `src/cli/help.ts`; `tests/verification/policy.test.ts`; `changes/verify-policy.md`.

**Deps.** WP-03 (policy types and `decide`).

**Red-first acceptance test.**
1. a run started on a base with `.capcomd/verify.json` A: `runPolicy` returns A after a worker's merge has
   put B on the goal branch; an agent's token cannot write `_policy`;
2. no file → the built-in default;
3. an invalid file → error with a JSON pointer to the first problem;
4. `kindsOf`: a diff under `apps/menubar/` → `ui`; a diff adding `changes/x.md` with `Kind: fix` → `fix`;
   declared `refactor` plus a `ui` path → both (monotone);
5. `narrowAllowed("unit", "bun test --isolate tests/a.test.ts")` true with the example pattern;
   `narrowAllowed("unit", "true")` false;
6. `capcomd run checks <run> unit="bun test"` prints the old and the new value and writes the `_checks` kv
   (scenario with the test engine).

**Reviewer checks.** `capcomd policy check` on the example in policies §2 exits 0.

**Size / risk.** M / low. **Do not touch.** `src/primitives/ops.ts` except through existing exported functions.

---

## WP-10 Pipeline in `runVerify` (shadow mode)

**Goal.** A verification runs registered verifiers by stage, writes evidence, folds verdicts, records a
decision in shadow mode, and its `state` is exactly what it is today.

**Read.** [../verifier-interface.md](../verifier-interface.md) §5-6; [../policies.md](../policies.md) §4;
[../rollout.md](../rollout.md) §1, §5.

**Touch.** `src/verification/pipeline.ts` (new: `runPipeline(ctx)`: integrate through WP-46's action, plan,
stage loop, lock classes left as a no-op hook for WP-19, `Workspace` over the integrated worktree;
`environment.envId` is the constant `"unprobed"` until WP-13); `src/primitives/ops.ts`: in
`runVerify`, call `runPipeline` in place of the single verifier call and attach `claims`, `decision`, `evidence`, `outcome` to the result; emit the
three events and the two `verify.changed` kinds; `src/verification/verifiers/legacy-judge.ts`;
`tests/verification/pipeline.test.ts`; `tests/scenarios/verify-evidence.test.ts`;
`changes/verify-evidence.md` (`Kind: feature`).

**Implements.** The pipeline. Consumes WP-02, WP-03, WP-04 and whichever verifiers are registered (it must work
with none: then it only wraps the existing checks result as one `command`-origin record via a fallback).

**Deps.** WP-02, WP-03, WP-04, WP-09 (`runPolicy`), WP-46.

**Red-first acceptance test.**
- `tests/verification/pipeline.test.ts` with fake verifiers: (1) a stage-1 required fail → stage 2 and 4
  verifiers are not run and their claims are `not_run/upstream_failed`; (2) an advisory stage-0 fail does not
  stop stage 1; (3) a thrown verifier → `inconclusive/verifier_error`; (4) a resumed verification with a
  recorded stage-1 record does not run stage 1 again; (5) the decision's `mode` is `shadow`.
- `tests/scenarios/verify-evidence.test.ts` (fake agents): a passing verify emits `evidence.recorded` and
  `verification.decided`; its `state` is `passed`; a verify whose check exits 1 has `state: failed`,
  `outcome: failed`; a verify whose check program is missing has `state: failed`, `outcome: inconclusive`.
  On base, the events do not exist: red.

**Reviewer checks.** Run `tests/scenarios/gates.test.ts` and `tests/scenarios/goal-branch.test.ts` on the
branch: unchanged results. Measure one verify's duration in the primitives eval before and after
(`bun evals/primitives/run.ts --report-latency`): report the delta.

**Size / risk.** L / high: the only wave-1 package inside `runVerify`. If it passes 600 lines, split the
`Workspace` implementation into WP-10b and say so. It also enables monitors L10 and L11 when WP-22 has merged.

**Do not touch.** `src/plugins/gate-reviewer/**`; the reviewer ordering; `src/merge/**` (use WP-46's actions).

---

## WP-11 `red-green` verifier and `verify --red`

**Goal.** A test is shown to fail on the base with the change's test files and pass on the change; a test that
passes without the change fails the claim.

**Read.** [../verifier-interface.md](../verifier-interface.md) §4.3; [../policies.md](../policies.md) §3
(narrowed commands).

**Touch.** `src/verification/verifiers/red-green.ts`; `src/verification/overlay.ts` (checkout base + copy
`testPaths` from the subject tree); `src/cli/groups/primitives.ts` and `src/mcp/tools.ts` (`--red`, `--claim`);
`src/api/contract.ts` (`FrontVerifyBody.claims?`); generated files; `tests/verification/red-green.test.ts`;
`tests/scenarios/verify-red.test.ts`; `changes/verify-red.md`.

**Deps.** WP-06, WP-09 (`narrowAllowed`), WP-10.

**Red-first acceptance test** (temp git repository: base has `add()` returning `a - b`; the change fixes it
and adds `add.test`):
1. real fix + real test → `pass`, `sensitivity.kind == "red_green"`, the detail names the test, two
   artifacts (red, green);
1b. the same with a runner whose output is not parsed → `pass` with `sensitivity.kind == "none"` and detail
   `red by exit code only`; a test that fails on base and still fails on the change is not in the red set;
2. real fix + a test that asserts `true` → `fail`, summary contains `passes without the change`;
3. no fix + real test → `fail`, summary contains `not green on the change`;
4. the runner missing in either run (exit 127) → `inconclusive/environment`;
5. the command `rm -rf /` (not an allowed narrowing) is refused before anything runs;
6. the overlay copies only `testPaths`: a non-test file changed by the fix is at its base content during the
   red run (assert by reading it in the check script);
7. scenario: `capcomd verify <run> --ref <agent> --red "<cmd>"` returns a result with a
   `fails_without_change` claim verdict.

**Reviewer checks.** Reproduce row 2 by hand in a scratch repository with the built CLI.

**Size / risk.** M / medium (overlay correctness; the red run must use the same place as the green).

**Do not touch.** `src/merge/verify.ts`.

---

## WP-47 `spawn --kind`

**Goal.** A planner declares the kind of a task when it spawns the worker, so the policy does not depend on
what the worker writes.

**Read.** [../policies.md](../policies.md) §3.

**Touch.** The spawn options (CLI flag, MCP `capcomd_spawn` `kinds`, the spawn contract, where the task is
recorded in `src/primitives/ops.ts` `spawnAgent`); `kindsOf`'s `declared` input read from the task in
`pipeline.ts`; the policy key `kindRequired`; tests; change note.

**Deps.** WP-09, WP-10.

**Red-first acceptance test** (scenario): `capcomd spawn … --kind fix` records `fix` on the task and a later
verification's decision lists the `fix` rule as matched although the diff adds no change note; with
`kindRequired: true` a worker spawn without `--kind` is refused with a one-line reason; a reviewer or
orchestrating profile is never asked for a kind.

**Size / risk.** S / low. **Do not touch.** Spawn limits and budgets.
