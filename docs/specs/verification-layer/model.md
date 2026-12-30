# The model: claims, evidence, verdicts

Status: proposed. Everything in this file is a proposal unless it carries a `[repo …]` marker.
Markers: `[repo file:line]` = read in the repository; `[run …]` / `[friction]` / `[run-4 doc]` / `[memory …]` =
observed in a run or written in the owner's documents; `[assumption]` = believed, not checked;
`[src:key]` = an external source listed in [sources.md](sources.md).

## 1. The question

A change is **verified** when a party who did not make it can rely on a specific statement about it without
re-doing the work, because evidence exists that would have looked different if the statement were false.

Three parts of that sentence carry the design:

1. **A specific statement.** "Done" and "verified" are not statements. "The test `goal-branch › nothing landed`
   fails on the base tree and passes on tree `ab12…`" is one. The unit of verification is the **claim**.
2. **A party who did not make it.** The author of a change cannot be the oracle for it. Neither can the author's
   prose, the author's log file, or a test the author wrote and nobody ran without the change.
3. **Would have looked different.** A check that cannot fail proves nothing. Evidence must show it reached the
   state it talks about (**reach**) and that it can tell the change from its absence (**sensitivity**).

## 2. Who relies on a verdict

| Relying party | Decision it makes | What it needs | Cost it tolerates |
|---|---|---|---|
| Worker (inner loop) | keep going or fix | fast signal on what it touched | seconds |
| Planner / lead | rework, re-brief, merge, ask | per-claim verdict, cause of any non-pass, one line each | one tool call |
| Merge onto the goal branch | land or not | every required claim passes for the exact tree | minutes |
| Owner opening a PR | trust the branch | what was claimed, what holds, what was not run | one screen |
| Release | ship to users | use of the built artifact, by a non-author | hours, a person |

One verdict cannot serve all five. The layer therefore records claims and evidence once and lets each party apply
its own **policy** to them ([policies.md](policies.md)).

## 3. How verification went wrong here (observed)

Each row is an incident from the owner's documents, the failure class it belongs to, and the mechanism in this
design that detects it. The classes are the taxonomy the rest of the spec uses.

| # | Class | Incident (observed) | Detected by |
|---|---|---|---|
| V1 | **Vacuous**: the check did not reach what it names | an accent check that never reached the state it claimed to test `[brief]`; "a passing screenshot of the wrong state is worse than none" `[repo .claude/skills/verifying-changes/SKILL.md:167]` | reach witness; a run with zero units of work is `inconclusive/vacuous` (§6) |
| V2 | **Insensitive**: the check cannot fail | workers weakening or skipping assertions `[brief]`; "A test that never failed proves nothing" `[goal5.txt]` | `fails_without_change` claim (red on base, green on head); `tests_not_weakened` claim |
| V3 | **Stale**: evidence is about another tree | a reviewer that read another commit than the checks tested is already replaced `[repo src/plugins/gate-reviewer/index.ts:222]` | every evidence record is bound to a tree hash; the fold ignores other trees |
| V4 | **Displaced**: it ran somewhere unlike the real thing | mock daemon drifted from the real one `[memory verification-loop-failure-beta1]`; host checks ran in a file copy with no `.git` and 10 tests failed only there `[friction]`; an accessibility press that proved nothing about a real click `[brief]` | environment contract and `fidelity` field on evidence ([environments.md](environments.md)) |
| V5 | **Self-certified**: the author is the oracle | reports claiming verified without output `[brief]`; red output kept in `/tmp/w1-evidence/` outside the run `[friction]` | evidence has an origin; agent-made evidence never satisfies a required claim |
| V6 | **Environment read as failure** | three verify failures, none about the code, about 25 minutes `[friction]`; "cannot run" reported as failed `[run-4 doc, finding 4]` | `inconclusive` outcome with a cause; start-of-run probe and baseline |
| V7 | **Flaky**: same tree, different answers | "window may be off screen" on a slow machine, passed on retry `[friction]` | attempts recorded; reliability record; pass-on-retry never proves red-to-green |
| V8 | **Misreported**: the roll-up says more than the parts | `run.goal_completed` said "ready" on a branch with zero commits `[run-4 doc, finding 1]`; `run.completed` while a question was open `[run-4 doc, finding 2]` | trace invariants over the lifecycle feed ([trace-invariants.md](trace-invariants.md)) |
| V9 | **Wrong premise**: the brief was false | a brief stated a cause as fact; the worker found the real one `[friction]` | premises in the brief are claims with origin `brief`; the worker confirms or refutes each |
| V10 | **Rubber stamp**: the independent party did not examine | reviewer 2 "passed from the diff" after reviewer 1 could not run the proof `[memory dogfood-mac-mini]` | examination receipts; a pass with no receipts is `inconclusive/unexamined`; reviewer calibration evals |
| V12 | **Narrowed and forgotten**: a gate was reduced so the run could go on, and the owed check was never recorded | run 5's check narrowed to setup + typecheck; the full suites run by hand afterwards `[friction]` | waivers and verification debt ([policies.md](policies.md) §10) |
| V13 | **Outside the gate**: the change reached the target by a path the layer does not see | an agent with the owner's GitHub login pushed and merged a PR itself `[coordinator, run 5]` | authority rules and the push monitor ([independence-and-threats.md](independence-and-threats.md) §7) |
| V11 | **Skipped for cost**: verification was dropped because it was slow | every agent told to skip the UI bench; merged with "unverified" items `[memory verification-loop-failure-beta1]` | `not_run` is a recorded outcome that a policy must name; it never folds to pass |

## 4. Nouns

Five nouns. All ids are stable strings; all records are immutable once written.

**Subject.** What a claim is about: a tree, not a branch name.

```ts
// proposed
interface Subject {
  tree: string;            // git tree hash of the tested tree (the agent's commit put on the target)
  commit: string;          // the agent's commit
  baseTree: string | null; // tree of the target commit it was put on; null in a dry run
  targetSha: string | null;
}
```

The existing verification names the merged commit the checks ran on and the target commit
`[repo packages/plugin/src/shapes.ts:147]`; the agent's own commit is in the judging payload
`[repo packages/plugin/src/hooks.ts:164]`; the pass cache keys on the tree `[repo src/merge/verify.ts:60]`. The
subject keeps all three. It exists only after capcomd has put the agent's commit on the target (the integrate
step, [verifier-interface.md](verifier-interface.md) §5): that is when `tree` becomes known.

**Claim.** One statement about a subject that someone wants relied on.

```ts
// proposed
type ClaimKind =
  | "checks_pass"            // a named operator check exits 0 on the subject
  | "fails_without_change"   // named tests fail on base + the change's tests, pass on the subject
  | "no_regression"          // tests that passed on base still pass on the subject
  | "tests_not_weakened"     // the diff does not remove, skip or loosen existing assertions
  | "scope_respected"        // the diff touches only paths the task allows
  | "behavior_observed"      // a named user-visible behavior was reached and observed on the built artifact
  | "accepted_by_judge"      // an independent model judged the change against the acceptance criteria
  | "accepted_by_person"     // a person approved
  | "premise_holds"          // a statement in the brief was confirmed against the repository
  | "merges_cleanly"         // the branch merges onto the current target with no conflict (policies.md §11)
  | "findings_addressed";    // every finding of the verification that rejected an earlier tree is answered (independence-and-threats.md §8)

interface Claim {
  claimId: string;           // "clm-" + first 16 hex of sha256(runId, subject.tree, kind, key)
  kind: ClaimKind;
  key: string;               // distinguishes claims of one kind: a check name, a test id list hash, a behavior id
  statement: string;         // one line, at most 200 characters, written for a person
  origin: "policy" | "task" | "agent" | "brief";
  madeBy: string | null;     // agent id for origin agent/brief/task; null for policy
  params: Record<string, unknown>; // kind-specific, see verifier-interface.md §4
}
```

`origin` says who asked for the claim to be relied on. It does not say whether the claim is required: only a
policy does that ([policies.md](policies.md) §2).

**Evidence.** A record of one attempt to test claims, with what came out.

```ts
// proposed
type Outcome = "pass" | "fail" | "inconclusive" | "not_run";
type Cause =                       // required when outcome is inconclusive or not_run
  | "environment"  // the place could not start the check (missing tool, deps did not install, load over the limit)
  | "unsupported_environment" // not_run only: the place lacks a capability the verifier needs (no display, no Accessibility)
  | "infrastructure" // the verifier's own machinery failed part-way (harness engine error, sandbox outage); carries the evidence that shows it
  | "conflict"     // merges_cleanly only: the branch does not merge onto the current target; becomes a task, not a failure
  | "timeout" | "cancelled" | "budget"
  | "vacuous"      // it ran but exercised nothing (0 tests, state not reached)
  | "flaky"        // attempts on one tree disagreed
  | "unexamined"   // a judge passed without opening the change or the evidence
  | "verifier_error" // the verifier threw or gave an answer that cannot be read
  | "waived"       // not_run only: a person waived the claim for this run (policies.md §10)
  | "not_applicable" | "skipped_by_policy" | "upstream_failed";

interface Evidence {
  evidenceId: string;        // "evd-" + first 16 hex of sha256 of the canonical record without seal
  runId: string; vfyId: string | null;
  claimIds: string[];
  verifier: { name: string; version: string };
  origin: "runner" | "agent" | "judge" | "person" | "service";
  subject: Subject;
  environment: { envId: string; place: string; checkout: "worktree" | "clone" | "archive" | "none" };
  recipe: Recipe | null;     // enough to run it again (verifier-interface.md §3); null for judge/person
  outcome: Outcome; cause?: Cause;
  reach: { units: number; witness: string | null } | null;   // §6
  sensitivity: { kind: "none" | "red_green" | "mutation" | "seeded"; detail: string } ;
  fidelity: "real" | "logical" | "fixture" | "mock" | null;  // environments.md §5
  attempt: number; attemptsAgree: boolean | null;
  summary: string;           // at most 240 characters; what a planner reads
  excerpt: string | null;    // at most 40 lines, failure first (evidence-store.md §4)
  artifacts: Array<{ name: string; digest: string; bytes: number; mediaType: string; kept: "full" | "head_tail" }>;
  startedAt: string; durationMs: number;
  queuedMs: number;          // time spent waiting for a slot or a lock before it started
  cost: { usd: number; notionalUsd: number } | null;   // billed, and what a plan login would have cost; judges only
  fingerprint: string | null; // evidence-store.md §6
  judge?: { agentId: string; profile: string; family: string };   // judge only; independence-and-threats.md §3
  examined?: string[];        // judge only: evidence ids, files and commands it opened or ran (a metric, §4 there)
  seal: string;               // evidence-store.md §5
}
```

`fail` has no cause: it always means the product is wrong. Anything else that stops a check is `inconclusive`
or `not_run` with a cause, and the record carries what shows it (the harness's error line, the missing program,
the load). A UI claim is never `pass` from a harness that did not reach the screen (§6).

**Verdict.** The fold of all evidence for one claim on one subject. Computed, never written by an agent.

```ts
// proposed
type Strength = "reproduced" | "discriminating" | "independent";   // §5
interface ClaimVerdict {
  claimId: string;
  outcome: Outcome; cause?: Cause;
  strengths: Strength[];     // which properties the passing evidence has, §5
  attemptsAgree: boolean;    // false when attempts on this tree disagreed (step 4)
  evidenceIds: string[];     // the records the verdict rests on, newest last
  reasons: string[];         // at most 5 lines of 200 characters
}
```

**Decision.** What a policy concludes from the verdicts for one relying party.

```ts
// proposed
interface Decision { verdict: "allow" | "deny" | "hold"; policy: string; mode: "shadow" | "enforce"; reasons: string[]; waivers: string[] }
```

`policy` is the policy file's blob hash, or `"default"`. The rules are in [policies.md](policies.md) §4. The existing verification record stays; it gains the claim verdicts
and the decision as additive fields ([verifier-interface.md](verifier-interface.md) §6).

## 5. Strengths, not levels

Evidence is not ranked on one ladder. It has three independent properties, and a policy names the ones it needs.

| Strength | Holds when | Counters |
|---|---|---|
| `reproduced` | `origin` is `runner` or `service`: capcomd ran the recipe on the subject tree itself, in a probed environment, and `reach.units > 0` (or `reach` is `null` for a claim kind that allows unknown reach, §6) | V1, V3, V5 |
| `discriminating` | `sensitivity.kind` is not `none`: named tests that are new, or green in the baseline, failed without the change (red on base) and passed with it; or a seeded defect was caught. A non-zero exit that cannot be tied to named tests does not count | V2 |
| `independent` | the examiner did none of the work, is not the author's ancestor or descendant in the run tree, is, for a model judge, a different model family from the author, and its verdict gives a reason per claim that cites a file and line of the diff or an evidence id | V5, V10 |

Why not levels: a judge's acceptance can be independent and never discriminating; a red-green proof is
discriminating and involves no independent mind. A single ladder forces a false order on them. `[believed]`
SLSA uses ordered levels for build provenance `[src:slsa]`; that works there because each level adds to the one
below, which is not the case here.

Evidence with `origin: "agent"` (a log or screenshot an agent attached) has none of the three strengths. It is
an **exhibit**: stored, addressable, shown to reviewers, and never enough for a required claim. This is the
proof-carrying idea turned around: the producer ships a **recipe**, and the consumer runs it with its own small
trusted checker instead of trusting the producer's result `[src:pcc]`.

## 6. Reach and vacuity

A verifier reports how much work it did (`reach.units`: tests executed, screens visited, events checked) and,
where it can, a **witness**: a short machine-read fact that the named state was reached (the accessibility
identifier found on screen, the test names that ran, the lifecycle event that triggered a monitor).

Rules:

- `units == 0` with exit 0 is `inconclusive/vacuous`, not `pass`. Today no command configured is a pass
  `[repo src/merge/verify.ts:27]`; that stays for the legacy path and becomes `not_run/not_applicable` in the fold.
- A `behavior_observed` claim names the state it needs (`params.reach`). Evidence whose witness does not match
  is `inconclusive/vacuous`.
- A verifier that cannot count units (an opaque command) reports `reach: null`. Such evidence can be
  `reproduced` only if the claim kind allows unknown reach; `checks_pass` does, `fails_without_change` does not.

## 7. The verdict fold (normative)

Input: one claim, all evidence records whose `claimIds` contain it, and a small context
`{ authors: string[]; authorFamilies: string[]; sameFamilyOk: boolean; waived: boolean }` that the caller reads
from the run tree and the policy. Output: one `ClaimVerdict`. Given the same three inputs it returns the same
output.

1. Drop records whose `subject.tree` differs from the claim's subject tree (V3).
2. Drop records with `origin: "agent"` from the outcome computation; keep their ids in `evidenceIds`.
3. If nothing remains: `not_run`, cause from the pipeline (`waived` when an open waiver names the claim,
   else `not_applicable`, `skipped_by_policy`, `upstream_failed`, `unsupported_environment`) or `environment` if a verifier was planned and could not start.
4. Group remaining records by verifier. Within a group, look at attempts in order:
   - all attempts `pass` → `pass`;
   - all attempts `fail` → `fail`;
   - `fail` then `pass` (or any disagreement) → `pass` with `attemptsAgree: false` for kinds
     `checks_pass`, `no_regression`, `behavior_observed`; `inconclusive/flaky` for `fails_without_change`
     (a flake can fake both the red and the green);
   - any `inconclusive` with no later conclusive attempt → `inconclusive` with that cause.
5. Across groups: any `fail` → `fail`; else any `inconclusive` → `inconclusive` (first cause); else `pass`.
6. `strengths` = the intersection of strengths over the passing groups, plus `independent` if any passing
   record has `judge` set, `judge.agentId` is not in `authors`, and `judge.family` is not in `authorFamilies`
   (or `sameFamilyOk`).
7. `reasons` = the `summary` of each non-pass record, newest first, at most 5.

The fold is a pure function. It is the same code in the daemon, in `capcomd verify --explain`, in replay and in
evals. `[believed]` "Never collapse can't tell into dead" is how Orca words the same separation for process
liveness `[src:orca]`; Bazel-style and CI systems keep error apart from failure for the same reason `[assumption]`.

## 8. What the model deliberately leaves out

- **A merge queue / merge candidate object.** The checks already run on the branch put on the target as it is
  now `[repo src/merge/verify.ts:198]`, and the merge is gated under the target's lock
  `[repo docs/spec/plugin-api.md:1016]`. A queue adds a scheduler for a problem one planner merging onto one
  goal branch has not shown; the goal-tip verification ([policies.md](policies.md) §11) covers the combined tree.
- **Confidence scores.** A number between 0 and 1 invites thresholds nobody can justify. Outcomes are a closed
  set; strengths are booleans.
- **"Flaky" as an outcome.** Flakiness is a property of several attempts, recorded on the reliability record
  ([policies.md](policies.md) §6), and a cause of `inconclusive` only where a flake could forge the proof.
