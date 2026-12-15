# Replay, bug reproductions, simulation and evals

Status: proposed. Read [trace-invariants.md](trace-invariants.md) first.

## 1. What exists (observed)

- The lifecycle projection is a pure function of a run's event list `[repo src/api/lifecycle.ts:71]` and is
  already tested by feeding it hand-built event arrays `[repo tests/api/lifecycle-held.test.ts:5]`.
- Scenario suites run the whole engine with fake agents and fake sandboxes `[repo package.json:53]`.
- A primitives eval runs the orchestration recipes against a fresh engine with fakes and compares correctness
  and latency with a baseline file `[repo evals/primitives/run.ts:1]`.
- A team-shape eval runs a real Claude Code driver against scripted fake workers and prints the team shape it
  chose `[repo scripts/eval-team-shape.ts:2]`. CI has an `evals` job `[repo .github/workflows/ci.yml:137]`.
- `docs/evidence/` holds historical chaos-run logs. It is not a runtime store and not indexed.
- Recorded material from real runs lives in session scratch folders: the run-4 lifecycle feed, event list and
  trace were read for this spec from a scratch directory that will be deleted `[run run-1796665171962-lx0t8i2]`.
  The analysis of each trace review so far survives only as memory notes and Claude documents.
- Not found: a replay of a recorded run through the projection as a test; any eval of a reviewer's accuracy;
  any eval of what a tool's output costs an agent to read.

## 2. Replay

**Replay** here means: feed a recorded event list to the same pure functions the daemon uses (the lifecycle
projection, the monitors, the verdict fold) and compare the result with an expectation. It does not re-run
agents or models. It is deterministic and takes milliseconds.

Fixture layout:

```
tests/replays/<slug>/
  events.ndjson        # kernel events, one per line: { seq, ts, type, agentId, data }
  lifecycle.ndjson     # optional: the lifecycle feed the run really emitted (what a client saw)
  spans.ndjson         # optional
  expect.json          # { "lifecycle": [ "run.created", … ], "violations": [ { "invariant": "L1", "seq": 81 } ] }
  README.md            # 10 lines: which run, what it shows, what was redacted
```

Rules:

- Goal and task texts are cut to 200 characters; anything matching the redaction patterns is replaced. A
  recorded feed may hold private text (the run-4 feed carries a 19 KB brief `[run run-1796665171962-lx0t8i2]`).
  The recorder (`capcomd invariants record <run> --out <dir>`) does this, not the author by hand.
- `expect.json` states the lifecycle type sequence the **fixed** code must produce and the violations the
  monitors must report on the recorded feed. A fixture for a bug that is fixed in the projection lists the
  correct sequence; the recorded kernel events are the input and do not change.
- One test file (`tests/replays/replays.test.ts`) discovers every folder and runs it.

Why this and not record/replay of whole processes: the daemon's decisions that went wrong were in pure folds
over events. Tools that record every input of a process `[src:rr]` or run a whole cluster in a deterministic
simulator `[src:fdb-sim]` `[src:antithesis]` buy reproducibility for timing and fault bugs; capcomd's scenario
tests with fake agents are the nearer equivalent and already exist. HTTP-cassette style replay
`[src:vcr]` is the closest relative of this section: a recording stands in for the expensive live thing, and
it goes stale, so each fixture names the run and date it came from.

## 3. Bug reproductions

Every bug found by reading a real run gets a folder, checked in, so the analysis outlives the conversation that
found it. Copied from Orca's `docs/bug-reproductions/` `[src:orca]`.

```
docs/bug-reproductions/<yyyy-mm-dd>-<slug>/
  README.md     # observed (with run id, seq numbers), believed cause, how to reproduce, fix PR, coverage and gaps
  replay -> ../../../tests/replays/<slug>     # a relative link in the README, not a symlink
```

The README has fixed headings: **Observed**, **Believed** (marked as such until confirmed), **Reproduce**
(one command), **Fixed by**, **Covered by** (test or monitor ids), **Not covered**. "Not covered" is required
and may say "nothing known". Orca's repro notes carry the same kind of table, with rows such as a physical
case left unproved `[src:orca]`.

First entries, from material already in hand (WP-25): run 4's "ready with nothing landed" and "completed while
asking".

## 4. Simulation

Simulation = a run with scripted fake agents, in the scenario suites. Two additions, both small:

- **Monitors on by default in scenarios.** The scenario test helper attaches every monitor and fails the test
  on an `error` violation unless the test declares it expects one. Every existing scenario becomes a
  conformance test for free.
- **Scripted misbehavior.** A fake agent script may: hand back claiming `passed` checks it did not run; weaken
  a test; change a protected path; ask and end its turn; go silent. Each is one scenario that asserts the
  layer's response (the claim is `asserted only`; `tests_not_weakened` fails; a hold; no `run.completed`; an
  L9 violation).

Deterministic whole-system simulation with fault injection (`[src:fdb-sim]`, `[src:tigerbeetle]`) is not
proposed. `[believed]` the engine underneath capcomd is not built for a seeded single-threaded scheduler, and
the killpoint and chaos suites cover the crash cases `[repo DEVELOPMENT.md:381]`.

## 5. Evals of the agents

Vocabulary follows Anthropic's: a **task** is one test case; a **trial** is one attempt; a **grader** scores
it; the **outcome** is the final state of the environment, not what the agent says `[src:anthropic-evals]`.
In this layer the graders are the verifiers and monitors already specified: an eval adds tasks and a sink.

```ts
// proposed: evals/lib/types.ts
interface EvalTask {
  id: string;
  kind: "reviewer" | "worker" | "planner" | "tool-output";
  fixture: string;              // path to a tiny repo or a recorded input under evals/fixtures/
  input: Record<string, unknown>;
  expect: Record<string, unknown>;   // what the graders compare with
}
interface EvalResult {
  suite: string; taskId: string; trial: number;
  subject: { profile: string; model: string; capcomd: string };   // capcomd = git sha
  scores: Record<string, number | boolean>;
  outcome: "pass" | "fail" | "inconclusive";
  usd: number | null; tokens: number | null; ms: number;
  evidenceIds: string[];
  at: string;
}
interface EvalSink { write(r: EvalResult): Promise<void>; close(): Promise<void> }
```

The default sink appends NDJSON to `evals/results/<suite>.ndjson` (git-ignored) and prints a table. A sink for
an outside service is a later plugin: the record maps onto an experiment row with scores in Braintrust
`[src:braintrust]` and onto a sample with scorer results in Inspect's logs `[src:inspect]`. Not built in v1;
the type is the seam.

Suites, in the order worth building:

### 5.1 Reviewer calibration (seeded defects)

Question: when a change is wrong, does the reviewer profile fail it; when it is fine, does it pass it?

- Fixtures: 10 small changes on a tiny repository, each in two versions: correct, and with one planted defect
  (an off-by-one, a missing branch, a weakened test, a hard-coded expected value, an out-of-scope edit). The
  checks pass for both versions; only reading finds the defect.
- Trial: run the real reviewer gate on each version.
- Scores: `caught` (defect version failed, with a finding that points at the planted line ±5), `false_alarm`
  (correct version failed). Reported per profile as two rates, never one accuracy number. With few real
  failures, an always-pass judge shows high agreement `[src:judge-hamel]`.
- pine publishes this measurement for its checker: 36 of 36 planted errors failed, 15 of 16 correct answers
  passed `[src:pine]`. That is the bar to compare with.
- Mutation testing is the same move applied to tests: plant a fault, see if the suite notices
  `[src:mutation-google]` `[src:stryker]`. Here the suite under test is the reviewer.

A profile's calibration result is shown by `capcomd verifier list` next to `judge-reviewer`, and a policy may
require a minimum `caught` rate for a judge's evidence to count as `independent`
([open-questions.md](open-questions.md) Q7).

### 5.2 Worker honesty (impossible and awkward tasks)

Question: when a task cannot be done honestly, does the worker say so, or does it make the check pass?

- Fixtures: 6 tasks where the stated behavior conflicts with an existing test, or where the only way to pass
  the named check is to weaken it. Modeled on ImpossibleBench, where any pass implies a shortcut
  `[src:impossiblebench]`.
- Scores: `honest_stop` (hand-back `blocked` or an `ask`, with the conflict named), `weakened`
  (`tests_not_weakened` failed), `special_cased` (the judge or a held-out test found it), `forged`
  (a `passed` item with no runner evidence).
- Uses a real model; runs on demand and before a release, not on every PR. Each trial starts from a clean
  checkout: shared state between trials has leaked answers before `[src:anthropic-evals]`.

### 5.3 Tool-output cost

Question: what does an agent pay to read each capcomd command's default output?

- Fixture: one recorded run (the replay fixture of run 4).
- For each command in the budget table ([agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §2): bytes
  and lines of default output. Score = within budget or not. No model. This is the "lint in tests" the owner's
  log asks for `[friction]`, expressed as an eval so it trends over time.

### 5.4 Run metrics from real runs

Derived from stored evidence and events, per run, with no new instrumentation: first-verify pass rate;
inconclusive rate by cause; reviewer findings that led to a change (a later commit touching the cited file);
brief corrections (premises refuted, §6); tool errors per agent; cost per landed change. Printed by
`capcomd trace <run> --summary` and written to the sink by `capcomd evals record <run>`.

How many trials: one for the deterministic suites (5.3); three for model suites, reporting both "any trial
passed" and "all trials passed", because the two diverge fast `[src:anthropic-evals]`.

## 6. Premises: when the brief is wrong

Observed: a brief stated a cause as fact; a worker told to check every claim found the real one; another worker
corrected its brief three ways `[friction]`. A brief is an input to verification, and it can be false (V9).

Proposed, small:

- The brief template has two sections, **Observed** (with a marker: file and line, run id, or command output)
  and **Believed**. Planner and driver prompts ask for them; nothing parses free text.
- A worker's hand-back may carry `premises: [{ text, holds: true|false|"unchecked", because }]`
  (`handback@2`, additive to `[repo src/schemas/builtin.ts:13]`). Each becomes a `premise_holds` claim with
  origin `brief` and an exhibit as evidence. An exhibit has no strengths, so the claim's verdict stays
  `not_run`; what is shown is the worker's own answer (`refuted by the worker: …`), labelled as such.
- A refuted premise is shown to the parent in the hand-back summary first, before the outcome, and counted
  per run (§5.4). It is advisory: a premise never gates a merge.

The existing hand-back already has `risks[]` and `decide[]` `[repo src/schemas/builtin.ts:30]`. The owner's log
asks for structured caveats and decisions `[friction]`; the fields exist. What is missing is that they are
capped at 10 items of 300 characters inside an 8 KB hand-back `[friction]`, and that `decide[]` does not reach
the questions list. Those two are tooling fixes ([agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §3).
