# Workforce benchmarks

Does a planner using a recommendation deliver more verified work than a planner reading the same roster? The reference is **the full alpha.3 roster**. Comparing only to profiles would credit the matcher for information already available through discovery.

## Run

From a checkout with `bun run setup` complete, the default run uses no credentials, model, VM or network.

```sh
bun evals/workforce/run.ts --check
bun evals/workforce/run.ts > /tmp/workforce.json
bun evals/workforce/compare.ts /tmp/workforce.json /tmp/workforce.json match
bun evals/workforce/compare.ts /tmp/workforce.json /tmp/workforce.json ask
```

The first file supplies the roster results. The second supplies the selected alternative. Pass the same report twice for a paired experiment. Separate files must have the same workload, budgets, ordered cases, seeds, level, model and provider CLI version. An incompatible or incomplete pair fails comparison. A valid comparison prints a JSON assessment, including `hold` when evidence is insufficient.

The two opt-in levels below use the local Claude Code login and consume model usage. Start with a subset. Pin the model, keep the same cases and seeds across arms, and record failures. Each request has a fresh directory, no tools, no session persistence and an empty strict MCP configuration. A CLI, login or transport failure aborts the study. A malformed choice or incorrect artifact counts against the arm.

```sh
# Real planner, scripted workers
bun evals/workforce/run.ts --level planner --model claude-haiku-4-5-20251001 \
  --cases obvious,busy,fan-out --arms roster,match --seeds 1,2 > /tmp/planner.json

# Real planner and worker calls, local git, private daemon and named checks
bun evals/workforce/run.ts --level live --model claude-haiku-4-5-20251001 \
  --cases obvious,same-profile,busy,unconfirmed,fan-out,password-reset,translation \
  --arms roster,match --seeds 1,2 > /tmp/live.json
bun evals/workforce/compare.ts /tmp/live.json /tmp/live.json match
```

Omit `--cases` for all 15 cases, `--arms` for all four strategies and `--seeds` for five scripted permutations or one model-backed permutation. Live calls are serial within a run. A trial has at most two dispatch attempts per requested outcome, one planner call per attempt, at most one worker call per attempt and one optional clarification per attempt. This fixes dispatch opportunities. Actual tokens, cost and elapsed time can vary.

## What differs

| Arm | Planner input |
| --- | --- |
| `profiles` | Visible IDs and static profile hints. The fixture supplies this directory for free. |
| `roster` | All visible workers, pinned skills, fresh reports and prior completions. Follow every board page. |
| `match` | Up to three candidates from that same roster. Honor an explicit choice, filter busy and unavailable workers, prefer a reported capability, then balance completions and use preference and profile hints. |
| `ask` | Same shortlist, with one targeted refresh if the leading worker's capability is unknown. The fixture models the answer as an honest new advertisement and a targeted read. |

A recommendation grants no access. The scripted roster reader and shortlist use the same ranking policy. This deliberately isolates the effect of compressing the view. Only a real planner can tell us whether the compression changes its decisions. The `fit` field is a profile heuristic. The planner may abstain even if a worker reports being ready.

## Evidence levels

1. **Scripted** uses the production board transaction and command parser on fresh in-memory SQLite. Worker capabilities and execution are simulated. The controller sees the roster returned for a planner in the tree. Hidden fixture truth determines which workers actually start. A successful scripted worker supplies the known answer. Owner decisions here are simulation results.
2. **Planner** replaces just the choice with a model response, one worker ID or `NONE`. The same fixed scenarios and scripted execution isolate decision quality.
3. **Live** also asks a fresh worker model for a small data artifact. It commits the answer as text to a local branch and runs a named exact comparison against the agreed answer through capcomd. A separate driver contract on the private daemon must recover and accept the matching verification receipt before the simulation can count delivery. The independent grader must agree. Generated text is never executed. The roster, capacity, tool availability and failure schedule remain fixtures. This measures real model decisions and checked answers. Full software development, actual browser access and VM startup are outside this study.

The harness creates a fresh board for every arm, seed and case. It permutes identities before assigning sorted worker IDs and rotates arm order across seeds. The planner sees no expected answer or hidden worker state. Cases cover one obvious worker, two workers with the same profile, a busy specialist, missing and expired capabilities, a private worker, worker loss, unknown and false reports, explicit user choice, a lost claim race, a six-item fairness queue, 100 workers, a dependent API/UI/browser chain and Spanish translation. In the chain each accepted submission is bound to the next task. A failed prerequisite leaves its dependents unresolved.

## Read the result

- `planned` counts all requested outcomes. `accepted` counts each once. `receipts` counts only live acceptance with fresh proof. Check unresolved work, invalid choices, rejected answers, failed starts and lost races before efficiency. A correct abstention still leaves the request unresolved. The private and missing cases are intentionally unsolvable.
- `first` counts first-dispatch completions. `starved` counts equally eligible workers receiving zero deliveries in the fairness queue. The ordered trace records attempts and abstentions. No workers are spawned on demand, so the fixture cannot establish spawn savings.
- `calls` includes rejected dispatch calls plus the board's run counters. `boardBytes` measures successful board responses. Both include advertisements and roster pagination. Neither includes transport framing or the separate verification daemon. `promptBytes` measures the planner payload, excluding the common system instruction. A smaller prompt can still cost more tokens.
- Model usage includes uncached input, cache creation, cache reads and output, with provider-reported USD. The live total includes workers. `firstUsefulMs` and `lastAcceptedMs` are elapsed from the trial start. Missing timings and undefined ratios are null. The first useful claim is the first one that reaches execution. Keep wall time out of exact CI comparisons.
- The comparisons use pooled totals per accepted outcome, show matched wins and losses, break out the obvious control and report sensitivity without the 100-worker case. Review individual traces as well. A faster result that quietly drops an outcome cannot pass the screen.

## Decision rule

The proposed screen requires at least 15% more accepted work or 15% fewer model tokens per acceptance across complex cases, repeated across seeds. The simple control allows at most 5% more calls and tokens per acceptance. Require the complete live suite with at least three permutations, no per-pair completion or proof losses, no invalid candidate decisions or starvation. A visibility leak, double lease or verifier mismatch fails execution. A passing screen requests human review. It grants no assignment rights and never changes production behavior. Repeat across independent runs and representative development tasks before using the results to justify a rollout.

## Frozen reference

[alpha.3.json](baselines/alpha.3.json) identifies the released board and records counters and a per-case digest of the stable trial fields, including decisions. It excludes clocks. The `compare.ts` scorecard reports verified outcomes per 10,000 tokens on live runs. The workload hash covers the scenarios, challenges, model protocol and attempt budget. The runner was introduced after the release, so reproduce with this runner against the pinned board source. CI compares the complete offline suite. For a proposed change, redirect `--snapshot` to a new file and inspect its diff. Keep the historical file intact.

| Five permutations, 110 requested per arm | Accepted | First dispatch | Failed starts | Calls | Board bytes | Planner bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Profiles | 95 | 74 | 46 | 523 | 89,831 | 209,517 |
| Roster | 100 | 86 | 19 | 1,221 | 379,332 | 269,389 |
| Match | 100 | 86 | 19 | 1,221 | 379,332 | 87,447 |
| Ask | 100 | 90 | 10 | 1,245 | 382,755 | 82,461 |

The shortlist reduces planner bytes per accepted outcome by 68.2% on complex cases and 34.1% when the 100-worker case is removed. It saves no board calls. Thirty targeted refreshes avoid nine failed starts with 24 more board calls overall. These figures describe the scripted workload only.

## Follow-up experiment

The optional `facts` arm removes exactly one field from `match`'s planner input, the profile heuristic `fit`. Ranking, eligibility, worker IDs and proof stay fixed. It was motivated by a planner declining a generalist with a current browser report and `fit: false`. It is outside the frozen four-arm reference. Repeat the experiment on held-out workloads before drawing a general conclusion.

```sh
bun evals/workforce/run.ts --level planner --model claude-haiku-4-5-20251001 \
  --arms roster,match,facts --cases busy --seeds 1,2,3,4 > /tmp/fit.json
bun evals/workforce/compare.ts /tmp/fit.json /tmp/fit.json facts
```

## Required and preferred capabilities

Run `bun evals/workforce/preferences.ts` for a separate discovery check. It queries the production board
with the same team and three-slot limit for each strategy. The full roster identifies workers reporting
the required tool and spare capacity. If any of them also report the optional specialty, that group is
the target. A hit means the shortlist contains someone from the target group, or shows no confirmed
eligible worker when none exists. The preferred query must also rank a member of the target group first.

The five cases vary the worker IDs across 30 seeds. They test crowded shortlists, a rare specialist,
a fallback that explicitly lacks the preferred capability, unavailable workers and a team without any
qualified worker. These counts measure access to the right candidates. They do not measure model
choices or verified outcomes and do not alter the frozen reference.

## Compare repair decisions on paired attempts

Run `bun evals/workforce/delegation.ts ROW_DIRECTORY` on one JSON file per frozen rejection.
Choose the action from the rejection and the owner's options before seeing either result.
Use the same starting artifact, diagnostic, worker budget and independent check for each arm.
Complete both arms on isolated tasks even when the planner defers. Randomize execution order.
Keep raw prompts, project data and receipts outside the repository.

Each row contains a unique failure `key`, the `run`, initial failed verification ID `failed`,
`choice` (retry, reassign, input, escalate or invalid), `planner` usage and two attempts named
`retry` and `reassign`. Each attempt supplies `profile`, `commit`, a fresh `vfy`, `verified`,
an acceptance `receipt` ID or null, `boardMs` and worker `usage`. Usage contains `ms` and `usd`.
The scorer checks row consistency. Validate proofs and receipts against the daemon when collecting data.

Fixed policies pay for one worker. The adaptive policy pays for the planner and the selected
worker, if any. Input, escalation and malformed answers stay unresolved for this one-step metric.
Report these separately before drawing conclusions about decisions that require another turn.
Median recovery time sums selected model and board times for accepted cases only. Costs include
failed attempts and exclude shared setup and the initial failure. A transfer counts as avoidable
if the original worker also had a passing retry available. Compare wins and losses against retry
on the same cases. These are estimates for a fixed set of attempts, not live scheduling latency.
