# Verifier interface and the verify pipeline

Status: proposed. Read [model.md](model.md) first (claims, evidence, outcomes, strengths).

## 1. What exists (observed)

- A verify runs the operator's check command on the agent's branch put on the target, then asks every
  `verify.judging` listener (a **judge**); the kernel ANDs the checks and the judges
  `[repo docs/spec/plugin-api.md:980]`. Checks that fail ask no judge.
- A judge answers `allow` or `deny{reason, reasons[]}`; the reviewer gate adds a `review` report
  `[repo packages/plugin/src/hooks.ts:37]`. There is no third answer and no evidence field.
- The check's output is kept as its last 4,000 characters `[repo src/merge/verify.ts:28]`. A stage before the
  command (`setup`, `deps`) is already told apart from the command failing `[repo src/merge/verify.ts:107]`, but
  the verification's state is only `running | passed | failed` `[repo packages/plugin/src/shapes.ts:145]`.
- Checks come only from the operator; a plugin may patch the acceptance criteria and nothing else
  `[repo packages/plugin/src/hooks.ts:160]`.
- A merge needs `--require <vfyId>` of a passing verification, or `--operator` `[repo src/primitives/ops.ts:2393]`.
- On the goal branch `fix/run-lifecycle-and-trace-findings` at `d9930a3c` the reviewer is spawned at
  `verify.judging`, after the checks pass, unless `REVIEW_PARALLEL=1`
  `[branch src/plugins/gate-reviewer/index.ts:54]`; a check that could not start marks the record
  `checks.kind = "environment"` `[branch src/primitives/ops.ts:2149]`. This spec builds on those names;
  [rollout.md](rollout.md) §1 lists the overlap.
- Only an agent whose status is `done` can be verified `[branch src/primitives/ops.ts:1916]`. After the owner
  cancelled a worker whose branch was complete, the planner had to wake it to verify it `[friction]`.

## 2. The verifier

A verifier is a named adapter that tests claims and returns evidence. It never decides a merge.

```ts
// proposed: packages/plugin/src/verifier.ts
export type VerifierKind =
  | "static"     // reads the diff only; no sandbox (scope, tests_not_weakened)
  | "command"    // runs a command on the subject tree (checks_pass)
  | "contrast"   // runs a recipe on two trees and compares (fails_without_change, no_regression)
  | "artifact"   // drives the built product (behavior_observed: the e2e harness)
  | "monitor"    // checks an event feed or a trace (run conformance; trace-invariants.md)
  | "judge"      // a model reads and answers (accepted_by_judge)
  | "person"     // a person answers (accepted_by_person)
  | "service";   // an outside system answers (CI, a scanner)

export type Capability = "git" | "exec" | "network" | "display" | "accessibility" | "screen_recording" | "docker";

export interface VerifierDescriptor {
  name: string;                 // unique; "<plugin>/<name>" for plugin verifiers, bare for built-ins
  version: string;              // part of every fingerprint
  kind: VerifierKind;
  claimKinds: ClaimKind[];      // what it can test
  needs: Capability[];          // checked against the place before it is planned (environments.md §3)
  stage: 0 | 1 | 2 | 3 | 4 | 5; // §5
  hermetic: boolean;            // false = its evidence is never reused by fingerprint
  lockClass: string | null;     // e.g. "heavy", "desktop-e2e"; agent-tooling-and-tokens.md §6
  loadSensitive: boolean;       // waits or gives inconclusive/environment on a loaded host; environments.md §6
  cost: { typicalMs: number; usd?: number }; // for ordering and budgets; a declared estimate
  seesAuthorContext: boolean;   // may it read the author's report and thread? default false for judge
  maturity: "experimental" | "soak" | "blocking"; // policies.md §6
}

export interface VerifierContext {
  runId: string; vfyId: string;
  subject: Subject;
  claims: Claim[];              // only claims of kinds it declared
  task: Untrusted | null;       // the task text of the agent whose work this is
  acceptance: unknown;
  diff: { files: Array<{ path: string; status: "A" | "M" | "D" | "R"; added: number; removed: number }>; read(path: string, side: "base" | "head"): Promise<string | null> };
  workspace: Workspace | null;  // null for static, judge, person
  evidence: EvidenceWriter;     // §3
  prior: Evidence[];            // records already written for this subject in this verification
  signal: AbortSignal; deadline: string;
  heartbeat(note: string): void; // at most 120 characters; shown by `capcomd peek`
}

export interface Verifier {
  describe(): VerifierDescriptor;
  /** Cheap and pure: does it have anything to say about these claims on this diff? */
  applies(ctx: Pick<VerifierContext, "claims" | "diff" | "task">): boolean;
  /** Does the work. Writes evidence through ctx.evidence; returns the ids. Never throws for a failed check. */
  run(ctx: VerifierContext): Promise<{ evidenceIds: string[] }>;
}
```

Registration follows the existing named-implementation pattern used by context providers
`[repo docs/spec/plugin-api.md:204]`: the manifest declares `contributes.verifiers: [{ name, kind }]`, the code
calls `ctx.verifiers.register(impl)` in `activate`. In process only in protocol v1, like the seams. A registration
the manifest did not declare fails activation, as for every contribution `[repo docs/spec/plugin-api.md:191]`.

A verifier that throws, or returns no evidence for a claim it was given, yields one synthetic record:
`inconclusive/verifier_error`. It is never a `fail` (a broken verifier says nothing about the change) and never a
`pass` (fail closed for required claims is the policy's job, [policies.md](policies.md) §4).

## 3. Recipes, workspaces and the evidence writer

```ts
// proposed
export interface Recipe {
  command: string;              // run with `sh -c`
  cwd: string;                  // relative to the checkout root
  tree: string;                 // the tree it ran on
  overlay?: { fromTree: string; paths: string[] }; // files copied from another tree before running (§4.3)
  envKeys: string[];            // names only; values come from the place, never from the record
  timeoutMs: number;
}

export interface ArtifactRef { name: string; digest: string; bytes: number; mediaType: string; kept: "full" | "head_tail" }

export interface Workspace {
  /** A real git checkout of `tree` in the run's place, prepared as agents' are (environments.md §2). */
  checkout(tree: string, o?: { overlay?: Recipe["overlay"] }): Promise<{ path: string; dispose(): Promise<void> }>;
  /** Runs under the verifier's lock class, with the place's check environment. Output goes to the store. */
  exec(recipe: Recipe): Promise<{ code: number; stage?: "setup" | "deps"; timedOut: boolean; output: ArtifactRef; durationMs: number }>;
}

export interface EvidenceWriter {
  artifact(name: string, data: Uint8Array | string, mediaType: string): Promise<ArtifactRef>;
  record(e: Omit<Evidence, "evidenceId" | "seal" | "runId" | "vfyId" | "verifier" | "origin" | "subject" | "environment" | "startedAt">): Promise<string>;
}
```

The kernel, not the verifier, fills `verifier`, `origin`, `subject`, `environment`, the times and the seal. A
verifier cannot claim to be the runner. `origin` is derived from the descriptor's `kind`: `static`, `command`,
`contrast`, `artifact`, `monitor` → `runner`; `judge` → `judge`; `person` → `person`; `service` → `service`.

`Workspace.exec` maps results to outcomes with one table, used by every command-running verifier:

| What happened | Outcome / cause |
|---|---|
| exit 0 | `pass` (subject to reach, [model.md](model.md) §6) |
| non-zero exit after the command started | `fail` |
| `stage` is `setup` or `deps` (the existing distinction `[repo src/merge/verify.ts:107]`), or exit 127 for the recipe's first program | `inconclusive/environment` |
| the sandbox or the tool the verifier drives failed part-way (provider outage, harness engine error) | `inconclusive/infrastructure`, with the error line as the summary |
| the limit was reached | `inconclusive/timeout` |
| aborted by the signal | `inconclusive/cancelled` |

## 4. Built-in verifiers (v1)

Each is one work package ([work-packages.md](work-packages.md)). Params are the claim's `params`.

### 4.1 `command` (kind `command`, claim `checks_pass`, stage 1)

On a host place its `lockClass` is `heavy`, so capcomd's own check runs queue with agents' heavy commands
instead of beside them ([environments.md](environments.md) §1, §6). Params: `{ check: string }` (the name of an operator check; the command is read from the run's recorded checks
`[repo src/primitives/ops.ts:123]`, never from the claim). Wraps the existing `runTests`
`[repo src/merge/verify.ts:26]`: same place, same reuse of a passing tree. New: the whole output is stored as an
artifact, an excerpt is computed, and the outcome uses the table in §3. `reach` is filled when the output matches a
known runner summary (bun test: `N pass`, `N fail`; others `null`) `[assumption: bun's summary lines are stable]`.

### 4.2 `scope` (kind `static`, claim `scope_respected`, stage 0)

Params: `{ allow?: string[]; deny?: string[] }` (globs). `fail` when a changed path matches `deny` or, with
`allow` present, matches no `allow` glob. The excerpt lists the offending paths. Units = files in the diff.

### 4.3 `red-green` (kind `contrast`, claim `fails_without_change`, stage 2)

Params: `{ command: string; tests?: string[]; testPaths?: string[] }`. `command` must be one of the operator's
checks or a narrowing of one that a policy allows ([policies.md](policies.md) §3); `testPaths` defaults to the
test files the diff adds or modifies.

Procedure:

1. **Green.** Run `command` on the subject tree. Not exit 0 → `fail` ("not green on the change").
2. **Red.** Check out the base tree and overlay `testPaths` from the subject tree (the new tests on the old code).
   Run `command`. Exit 0 → `fail` ("passes without the change: the test does not test it").
3. Red exited non-zero before reaching a test (`stage` set, or exit 127) → `inconclusive/environment`.
4. Otherwise `pass` with `sensitivity: { kind: "red_green", detail: "<n> failing on base+tests: <first names>" }`.

Both runs are stored as artifacts on one evidence record. Pass-on-retry in either step is
`inconclusive/flaky` ([model.md](model.md) §7). The overlay matters: running the old tests on the old code only
shows the base was green. This is the fail-to-pass set of SWE-bench, produced locally `[src:swebench]`.

Limit, stated plainly: a red run that fails to compile because the new test names a symbol that does not exist
yet is still red. For a new feature that is honest. For a fix it is weak. The record keeps the first failing
lines so a judge can tell; a policy may demand `params.redMustBeAssertion` once a runner reports it
`[assumption: needs per-runner parsing]`.

### 4.4 `regression` (kind `contrast`, claim `no_regression`, stage 2)

Params: `{ command: string }`. Uses the run's **baseline** ([environments.md](environments.md) §4): the set of
tests failing on the base tree in this place. `fail` only for a test that passed on base and fails on the
subject; tests already failing on base are listed in the excerpt and do not fail the claim. Without a parsed
test list it degrades to `checks_pass` semantics and says so in the summary. This is SWE-bench's pass-to-pass
set `[src:swebench]`.

### 4.5 `test-integrity` (kind `static`, claim `tests_not_weakened`, stage 0)

Reads the diff of test files (paths matching the policy's `testGlobs`). `fail` on, each with file and line:

- a deleted test file, or a removed test case (`test(`/`it(`/`func test` present on base, absent on head);
- an added skip marker (`.skip`, `.todo`, `xit`, `XCTSkip`, `known-red`) on a test that existed on base;
- a net removal of assertion calls inside a test that existed on base;
- a changed file under a policy `protected` glob (snapshots, baselines, the policy itself).

It is a heuristic: it reads text, not syntax trees. False positives are expected, so its findings are
overridable only by `accepted_by_person` or by an `independent` judge that cites the finding
([independence-and-threats.md](independence-and-threats.md) §3). It never passes silently: its summary states
how many test files and assertions it compared.

### 4.6 `judge-reviewer` (kind `judge`, claim `accepted_by_judge`, stage 4)

The existing reviewer gate, unchanged in how it spawns and parses `[repo src/plugins/gate-reviewer/index.ts:97]`
`[repo src/plugins/gate-reviewer/review.ts:47]`. New: its brief lists the claims and evidence ids, its verdict
must cite what it examined, and its report becomes an evidence record
([independence-and-threats.md](independence-and-threats.md) §4).

### 4.7 `legacy-judge` (kind `service`, stage 4)

Every existing `verify.judging` listener that is not the reviewer is wrapped: `allow` → `pass`, `deny` →
`fail` with its reasons, no answer → `inconclusive/verifier_error`. Claim: `checks_pass` with key
`judge:<plugin>`. Nothing about existing plugins changes.

### 4.8 `merge-up` (kind `static`, claim `merges_cleanly`, stage 0) and `findings-addressed` (kind `static`, claim `findings_addressed`, stage 0)

`merge-up`: [policies.md](policies.md) §11. `findings-addressed`:
[independence-and-threats.md](independence-and-threats.md) §8, rule I9. Both read git and records only.

### 4.9 Measured cost and latency

Every evidence record carries `queuedMs`, `durationMs` and, for judges, `cost` (billed and notional). The
verification sums them: `timings.queuedMs`, `timings.byStage`, `cost.usd`, `cost.notionalUsd`. Observed in run
5: a reviewer queued 13 minutes behind the 4-slot cap, a reviewer ran 28 minutes, and one run's notional cost
was $62.9 against $0 billed `[coordinator, run 5]`. `capcomd status`, `peek` and `trace --summary` print both
cost figures, labelled; the TUI does on the goal branch `[branch changes/trace-spans-and-notional-cost.md:17]`.
A verifier's declared `cost` is the estimate the budget uses before it runs; the reliability record keeps the
measured median so the estimate can be corrected.

### 4.10 Later verifiers (specified elsewhere, not in v1's first waves)

`desktop-e2e` (kind `artifact`, [environments.md](environments.md) §5), `invariants` (kind `monitor`,
[trace-invariants.md](trace-invariants.md)), `replay` and `seeded` ([replay-and-evals.md](replay-and-evals.md)),
`person` (the existing merge hold `[repo docs/spec/plugin-api.md:1016]` recorded as evidence).

## 5. The pipeline

One verification runs stages in order. A stage starts only when every **required** claim of earlier stages has
passed; advisory claims never stop the pipeline.

| Stage | Verifiers | Why here |
|---|---|---|
| 0 | static (`merge-up` first, then `scope`, `test-integrity`, `findings-addressed`) | no sandbox; a conflict, a scope or an integrity failure makes everything after it moot |
| 1 | command | the project's checks, as today |
| 2 | contrast | costs one more checkout and run; pointless when stage 1 failed |
| 3 | artifact | slow, takes a lock, needs a display |
| 4 | judge, service | costs tokens; never before cheaper required claims pass (run-4 finding 3) |
| 5 | person | a person's time is the most expensive |

Rules:

- Within a stage, verifiers with the same `lockClass` run one at a time; others run together.
- When a stage does not start, its claims get `not_run/upstream_failed`. They are listed, never dropped (V11).
- An `inconclusive/environment` or `/timeout` is retried once with back-off (10 s) if the verifier is not
  hermetic; the second attempt is recorded as `attempt: 2`. No other automatic retry exists.
- After the last stage, the kernel folds verdicts ([model.md](model.md) §7) and asks the policy for a decision.
- The whole pipeline is keyed by the verification id, as today's verify is `[repo src/primitives/ops.ts:2062]`:
  a resumed verification reuses recorded evidence and runs only what is missing.

## 6. Contract changes (additive)

```ts
// proposed additions to Verification [repo packages/plugin/src/shapes.ts:139]
interface Verification {
  // existing fields unchanged
  outcome?: "passed" | "passed_with_waiver" | "failed" | "inconclusive";   // state stays running|passed|failed for old clients
  claims?: ClaimVerdict[];
  decision?: Decision;                                  // model.md §4
  evidence?: { count: number; bytes: number };
}
```

`state: "failed"` with `outcome: "inconclusive"` is how an old client sees a verification that could not tell.
New clients read `outcome`.

Events (lifecycle feed, durable):

| Type | Data | When |
|---|---|---|
| `evidence.recorded` | `{ evidenceId, vfyId, claimIds, verifier, origin, outcome, cause?, summary, bytes }` | each record |
| `verification.claim_judged` | `{ vfyId, claimId, kind, key, outcome, cause?, strengths, required }` | after the fold, one per claim |
| `verification.decided` | `{ vfyId, verdict, policy, mode, reasons }` | once per verification |

Later packages add their own events, each named where it is specified: `env.probed`
([environments.md](environments.md) §4.1), `run.invariant_violated` ([trace-invariants.md](trace-invariants.md) §6),
`verification.waived` and `verification.debt_paid` ([policies.md](policies.md) §10).

`verify.changed` gains change kinds `{ kind: "evidence", evidenceId, outcome }` and
`{ kind: "decided", verdict, mode }` next to the existing four `[repo packages/plugin/src/hooks.ts:171]`.

CLI and MCP surface: see [evidence-store.md](evidence-store.md) §7 and
[agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §3. `capcomd verify` gains:

| Flag | Meaning |
|---|---|
| `--claim <kind>[:<key>]` (repeatable) | add a claim with origin `task` |
| `--red <command>` | shorthand for `--claim fails_without_change` with that command |
| `--ref <agent \| branch \| commit>` | what to verify. A branch or a commit is verified as it is, whatever the status of the agent that wrote it: a cancelled or failed agent's pushed work stays verifiable. The record names the agent when the ref maps to one |
| `--explain` | print the claims, verdicts and decision of a finished verification; runs nothing |
| `--replay <evidenceId>` | re-run that record's recipe in the same place and print the full output |

## 7. What a verifier author must not do

- Read the author's report unless `seesAuthorContext` is true and the policy allows it.
- Write outside `ctx.evidence` and the workspace it was handed.
- Return `pass` without units of work when it can count them.
- Decide: no verifier calls merge, cancels agents or changes the policy.
