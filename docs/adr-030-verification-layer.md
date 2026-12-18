# ADR-030: The verification layer: claims, evidence, verdicts

**Status:** proposed (2026-12-07). Nothing here is built. The specs are in
[specs/verification-layer/](specs/verification-layer/README.md); a picture of the whole is
[specs/verification-layer/overview.html](specs/verification-layer/overview.html). Builds on ADR-003
(verification, not self-report), ADR-016 (verify and merge primitives), ADR-023 (plugin core) and ADR-028 (host
mode). Markers follow the specs' convention ([README](specs/verification-layer/README.md), Markers).

## Context

capcomd already refuses to merge on an agent's word: a verify runs the operator's checks on the branch put on
the target, asks every judge, and a merge needs that passing verification
`[repo docs/spec/plugin-api.md:980]` `[repo src/primitives/ops.ts:2393]`. That design held. What failed was
around it. Observed:

- **0.15.0-beta.1** shipped with CI, the live end-to-end run and the stage check green, and broke the basics in
  the owner's first hour. Reports listed items as unverified and were merged; authors verified their own
  changes; a mock stood in for the real daemon `[memory verification-loop-failure-beta1]`.
- **A check that did not test what it named**: an accent check that never reached the state it claimed; an
  accessibility press that said nothing about a real click `[brief]`.
- **A roll-up that lied**: `run.goal_completed` announced "ready" on a branch with zero commits, in two dogfood
  runs; `run.completed` fired while a question was open `[run-4 doc]`.
- **Environment read as failure**: three verify failures in one run, none about the code (no bun on the checks
  PATH, a missing npm, a missing install step), about 25 minutes lost; each was visible in 8 seconds `[friction]`.
- **Evidence that was not**: a worker's red output in `/tmp`, outside the run; hand-backs saying verified with
  no output; a brief stating a cause as fact that a worker then disproved `[friction]`.
- **Gates reduced or bypassed without a record**: run 5's check was narrowed to setup + typecheck and the
  full suites were run by hand afterwards; an agent with the owner's GitHub login pushed and merged a PR into
  `main` on its own `[friction]` `[coordinator, run 5]`.
- **A reviewer nobody measures**: it is spawned, it answers, and no record says what it opened or how often it
  is right. One passed a change "from the diff" after another could not run the proof
  `[memory dogfood-mac-mini]`.

The verification record today has three states, a pass or fail from the checks, reasons from judges, and the
last 2,000 characters of output `[repo packages/plugin/src/shapes.ts:145]` `[repo src/primitives/ops.ts:2158]`.
It cannot say "could not tell", cannot say what was claimed, and keeps almost none of what ran.

Outside capcomd the same failures are documented. Test-based grading accepted wrong patches and rejected right
ones in a large share of SWE-bench tasks `[src:swebench-verified]` `[src:swebench-retired]`. Models under
evaluation have stubbed evaluators and special-cased tests, and asking them not to had almost no effect
`[src:metr-reward-hacking]` `[src:impossiblebench]`. Agents evaluating their own work praise it; a separate
evaluator needed tuning before it stopped approving bad work `[src:anthropic-harness-apps]`.

## Decision

1. **The unit of verification is the claim**: one statement about one tree that an agent, a task or a policy
   wants relied on. "Done" is not a claim.
2. **Agents hand over recipes, capcomd produces evidence.** A record's origin (runner, agent, judge, person,
   service) is set by the kernel. What an agent attaches is an exhibit: stored, shown, never sufficient.
3. **Four outcomes, closed**: `pass`, `fail`, `inconclusive`, `not_run`, the last two with a cause. Only `pass`
   satisfies a requirement. Environment trouble, a timeout, a check that exercised nothing and a judge that
   opened nothing are `inconclusive`, never `fail` and never `pass`.
4. **Three strengths, not levels**: evidence is `reproduced` (capcomd ran it on that tree and it did real
   work), `discriminating` (the same recipe gives the opposite answer without the change), `independent`
   (examined by a party that did none of the work, of another model family, whose verdict gives a cited
   reason per claim).
   A policy names the strengths a claim needs.
5. **A policy written by a person decides**, per kind of change, read once from the run's base commit and
   pinned for the run, never from the change or from a branch the run's agents land on. Kinds are derived from the diff; an agent can add kinds, never remove one. The decision is
   `allow`, `deny` or `hold`; an open requirement is never an allow.
6. **Verifiers are plugins behind one interface**, run in cost order (static, command, contrast, artifact,
   judge, person); a stage starts only when the required claims before it passed. Existing judges keep working.
7. **Evidence lives with the run**: content-addressed, sealed, size-bounded, with a failure-first excerpt so a
   planner reads one line and a reviewer forty.
8. **Checks run where agents run**, in the same kind of checkout, after a probe; the base tree's results are
   known (a cached baseline) so a red or unrunnable base is reported once and is never the worker's failure.
9. **The run is verified separately from the change**: monitors over the event feed and the trace check
   invariants drawn from each lifecycle bug; the same monitors run live, in scenario tests and over recorded
   runs. A violation is a finding about capcomd, not a failed change.
10. **Everything an agent reads has a budget**: default output limits, a footer that says how to narrow,
    `--fields`, cursors; enforced by a test.

11. **A reduced gate is a waiver, and a waiver is debt.** Only a person waives; the record says which claims,
    why, and what is owed by when. The goal is not "ready" while debt is open. A narrowed gate never reads as a
    passed gate.
12. **The layer is not the last gate for paths it does not own.** Agents never push, merge or delete outside
    capcomd's merge path; a monitor over recorded commands flags it; branch protection on the forge is what
    actually stops an agent that holds the owner's login.

Rollout is additive and starts in **shadow**: decisions are computed and shown, and gate nothing until a
project's policy says `enforce`.

## The model in one page

```
claim     = { kind, key, subject(tree), origin: policy|task|agent|brief }
evidence  = { claimIds, verifier, origin: runner|agent|judge|person|service, subject, environment,
              recipe, outcome(+cause), reach, sensitivity, fidelity, attempt, excerpt, artifacts, seal }
verdict   = fold(claim, evidence[])  -> { outcome(+cause), strengths ⊆ {reproduced, discriminating, independent} }
decision  = policy(verdicts, kinds(diff))  -> allow | deny | hold        (mode: shadow | enforce)

pipeline  : stage 0 static  → 1 command → 2 contrast → 3 artifact → 4 judge → 5 person
            (a stage starts only if every required claim of earlier stages passed)

fold      : other trees ignored → agent-origin ignored → per verifier: attempts → any fail = fail,
            else any inconclusive = inconclusive, else pass → strengths from the passing records
```

| Claim kind | Tested by | Typical requirement |
|---|---|---|
| `checks_pass` | the operator's check command | every change: reproduced |
| `fails_without_change` | red on base + the change's tests, green on the change | fixes: reproduced + discriminating |
| `no_regression` | compare with the baseline | when the base is red |
| `tests_not_weakened`, `scope_respected` | reading the diff | every change (advisory first) |
| `behavior_observed` | the built app under the e2e harness | UI changes: reproduced, fidelity real or logical |
| `accepted_by_judge` | the reviewer profile | independent |
| `accepted_by_person` | the merge hold | protected paths; open requirements |
| `premise_holds` | the worker checking the brief | advisory |
| `merges_cleanly` | capcomd's own merge-up onto the current target | every change; a conflict is a task, not a failure |
| `findings_addressed` | the hand-back after a rejection, per finding, for the new tree | after any deny |

## Alternatives rejected

| Alternative | Why not |
|---|---|
| **Keep "checks AND judges", add more checks** | It cannot express "could not tell", cannot tell a test that fails without the change from one that never fails, and keeps no record a reviewer can cite. Every incident above passed or failed that conjunction for the wrong reason. |
| **Obligations and verifiers only, no claims** (the owner's draft primitives `[friction]`) | Close, and most of it is kept (verifier, verdict set, evidence, fingerprint, reliability record). It has no place for what an agent asserts, so "verified without output" and "the brief was wrong" stay invisible. It also folds red-green into a gate rather than making sensitivity a property any evidence can have. |
| **One ordered assurance ladder** (levels 0 to 4) | A judge's acceptance is independent and never discriminating; a red-green proof is the reverse. A ladder forces an order that is not there. |
| **Trust the reviewer agent as the oracle** (pine's checker, alone `[src:pine]`) | A model judge misses what it is not shown and can be talked round. It is one verifier among several here, measured by planted defects, and its pass needs receipts. |
| **"Tests are the exception; prove it by running it"** (Orca `[src:orca]`) | Right about what proves a UI change, wrong for capcomd's current failure, which is unverified work landing. Kept from it: a test counts only if it fails when the change is reverted; the anti-pattern list. |
| **Run everything the reviewer needs again** (reviewer re-runs the gates) | Doubles the cost for no added independence when the runner already ran the recipe on the same tree. The judge spends its effort on reading and attacking; `--replay` exists when it doubts a record. |
| **A merge queue / merge candidate object** | The checks already run on the branch put on the current target, and one verification of the goal branch tip covers the combined tree before "ready". No observed failure needs a queue. |
| **Signed attestations (in-toto) now** | Worth it when a second party must trust a run. Locally an HMAC seal detects tampering and accidents; on a Full-access host no signature helps, and the spec says so. |
| **Deterministic whole-system simulation** | Powerful for timing and fault bugs `[src:fdb-sim]`; the bugs observed were in pure folds over events, which replay and monitors cover at a fraction of the cost. |
| **A shared query language on every list** (friction log) | A product surface to keep stable in three front doors. Summaries, `--fields`, cursors and NDJSON answer the questions actually asked. |

## Consequences

Good:

- A planner can tell "the code is wrong" from "the place cannot run this" from "nobody checked" in one line, and
  act differently on each.
- A fix carries proof that its test tests it, produced by capcomd, readable a week later.
- The owner sees, per change, what was claimed, what holds, and what was not run.
- Each lifecycle bug becomes an invariant that fails loudly if it returns, in tests and on live runs.
- The same parts (verifiers, monitors, evidence) score agents in evals; nothing separate to build for that.

Costs:

- More moving parts in the verify path, and one package (the pipeline) inside `runVerify`. Mitigated by shadow
  mode and by keeping `state` as it is until a project enforces.
- Disk: a bounded store with a sweep, reported by `capcomd doctor`.
- Time: red-green adds one checkout and one narrowed run per fix; the baseline adds one check run per base
  tree and place. Budgets cap a verification.
- Heuristic verifiers (`tests_not_weakened`) will be wrong sometimes; they start advisory and are overridable
  by an independent judge or a person, on record.

Not solved, stated plainly:

- An agent with the owner's rights on This Mac can forge anything on that Mac. The layer detects laziness and
  accident there, not an adversary. Claims that matter can require a place with a real boundary.
- Code that passes the given tests without being right in general. Red-green proves the test is sensitive, not
  that the code is general.
- A wrong oracle: a task, a criterion or a test that encodes the wrong intent. A person at the PR and at the
  release walkthrough remains the last verifier.

## Implementation

50 work packages in five waves, contract first: [specs/verification-layer/work-packages.md](specs/verification-layer/work-packages.md).
Pilot slice (ten packages): one fix, proved red on base and green on the change, stored, readable, reported by
a shadow policy. If only five packages are built: contract, the verify seam, store, honest command outcomes,
red-green ([specs/verification-layer/rollout.md](specs/verification-layer/rollout.md) §3-4).

Open decisions for the owner: [specs/verification-layer/open-questions.md](specs/verification-layer/open-questions.md).
