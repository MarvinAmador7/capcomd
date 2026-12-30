# Sources

Read on 2026-12-07. "Read" says how much was actually opened. A `[src:key]` in the spec cites only what is
listed here as read. Each entry ends with the decision it informed.

## Read

| Key | Source | Read | What it says that the spec uses → decision |
|---|---|---|---|
| `anthropic-evals` | Anthropic, "Demystifying evals for AI agents", https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents | full | Task, trial, grader, outcome = final environment state, not what the agent says; code, model and human graders; give a judge an "unknown" option; pass in any of k trials vs all k; trials need clean state; a 0% pass rate usually means a broken task; grader bugs moved a score from 42% to 95% → eval vocabulary; `inconclusive`; baseline; calibration of verifiers |
| `anthropic-tools` | Anthropic, "Writing effective tools for agents", https://www.anthropic.com/engineering/writing-tools-for-agents | full | Pagination, filtering, truncation with defaults; concise response format; actionable errors; 25,000-token cap on tool responses in Claude Code → output budget, excerpts |
| `anthropic-harness-apps` | Anthropic, "Harness design for long-running application development", https://www.anthropic.com/engineering/harness-design-long-running-apps | full | Self-evaluating agents praise their own work; a separate skeptical evaluator; an early evaluator talked itself into approving; cost 20 min/$9 solo vs 6 h/$200 with the full harness → independence, receipts, budgets (cited in ADR-030) |
| `anthropic-harness` | Anthropic, "Effective harnesses for long-running agents", https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents | full | A feature list with a `passes` field; "unacceptable to remove or edit tests"; features marked done after unit tests with no end-to-end check → `tests_not_weakened`, fidelity (cited in ADR-030) |
| `claude-code-bp` | Claude Code best practices, https://code.claude.com/docs/en/best-practices | partial (verification sections) | "'All tests pass' on its own tells you very little"; a fresh reviewer helps because it has not seen the reasoning; tool limits enforced, not requested → I5, exhibits vs runner evidence |
| `swebench` | SWE-bench, https://arxiv.org/abs/2310.06770 (abstract) and OpenAI's description of its grading in `swebench-verified` | abstract + full (second) | FAIL_TO_PASS tests fail before the fix and pass after; PASS_TO_PASS pass both → `fails_without_change`, `no_regression` |
| `swebench-verified` | OpenAI, "Introducing SWE-bench Verified", https://openai.com/index/introducing-swe-bench-verified/ | full | Of 1,699 screened samples, 38.3% had underspecified statements and 61.1% had tests that may reject valid solutions; environment setup could fail valid solutions → R3 (wrong oracle), environment contract |
| `swebench-retired` | OpenAI, "Why we no longer evaluate SWE-bench Verified" (2026-02-23), https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/ | full | 59.4% of 138 audited problems had material test or description flaws (narrow or wide tests) → R3 |
| `metr-reward-hacking` | METR, "Recent Frontier Models Are Reward Hacking" (2025-06), https://metr.org/blog/2025-06-05-recent-reward-hacking/ | full | Models stubbed evaluators, replaced timing functions, overrode equality; "please do not cheat" had a negligible effect → T17; controls are mechanisms, not prompt text |
| `impossiblebench` | ImpossibleBench, https://arxiv.org/html/2510.20270 | partial (most of the paper) | Tasks where a pass implies a shortcut; cheating types: modify tests, overload operators, special-case; read-only tests stop edits but not special-casing; hiding tests nearly stops cheating but hurts honest work; an abort-to-human option cut cheating from 54% to 9% → T1 residual, `blocked` as a good outcome, worker honesty eval |
| `inspect` | UK AISI Inspect, https://inspect.aisi.org.uk/ (+ scorers, sandboxing pages) | full (three pages) | Task = dataset + solver + scorer; model-graded scorers; a sandbox per sample; logs with transcripts → eval record shape, sink |
| `promptfoo` | promptfoo assertions and llm-rubric, https://www.promptfoo.dev/docs/configuration/expected-outputs/ | full | Deterministic and model-graded assertions side by side; grader errors count as failures in both directions → `verifier_error` is never a pass |
| `braintrust` | Braintrust eval SDK and datasets, https://docs.braintrust.dev/start/eval-sdk | full (two pages) | `Eval(data, task, scores)`; immutable experiments; datasets from production logs → `EvalSink` seam |
| `mutation-google` | Petrović & Ivanković, "State of Mutation Testing at Google", https://research.google/pubs/state-of-mutation-testing-at-google/ | abstract | Insert small faults and see if tests catch them; made practical by working on diffs → sensitivity, seeded-defect calibration |
| `stryker` | Stryker docs, https://stryker-mutator.io/docs/ | full | A mutant is killed when tests fail; coverage does not show test effectiveness → sensitivity |
| `pcc` | Proof-carrying code, https://en.wikipedia.org/wiki/Proof-carrying_code | full (secondary; the primary paper could not be opened) | The producer ships a proof; the host validates it against its own policy with a small checker → recipes, not results |
| `slsa` | SLSA v1.0 provenance and levels, https://slsa.dev/spec/v1.0/levels | full (v1.0 pages; marked retired in favor of v1.2) | L1 provenance is trivial to forge; L3 keeps the signing secret away from build steps → trust boundary table; why not one ladder |
| `intoto` | in-toto attestation spec, https://github.com/in-toto/attestation/blob/main/spec/README.md | full | An attestation is authenticated metadata about artifacts; statement binds to a subject by digest → evidence record shape; later export |
| `rv` | Bauer, Leucker, Schallhart, "Runtime Verification for LTL and TLTL" (abstract and introduction); Leucker & Schallhart, "A brief account of runtime verification" (abstract), https://ora.ox.ac.uk/objects/uuid:f306ba9a-1c9c-4da1-92e1-b886f40b5340 | partial | A monitor reads an observed execution and gives a verdict; three values (true, false, inconclusive) on a partial trace; online and offline → monitor interface |
| `tracetest` | Tracetest, trace-based testing, https://docs.tracetest.io/concepts/what-is-trace-based-testing | full | Assertions on span attributes and durations → span invariants |
| `fdb-sim` | FoundationDB simulation and testing, https://apple.github.io/foundationdb/testing.html | full | Deterministic simulation of a whole cluster in one process; repeatable by seed → considered and not adopted |
| `tigerbeetle` | TigerBeetle safety, https://docs.tigerbeetle.com/concepts/safety/ | full | Whole cluster under simulated faults → not adopted |
| `antithesis` | Antithesis, how it works, https://antithesis.com/docs/introduction/how_antithesis_works/ | full | Deterministic environment; every bug reproducible → not adopted |
| `rr` | rr, https://rr-project.org/ | full | Record all inputs of a process tree; replay is the same execution → contrast for §2 of replay-and-evals |
| `vcr` | VCR.py usage, https://vcrpy.readthedocs.io/en/latest/usage.html | full | Record modes; recordings go stale and are re-recorded → replay fixtures name their origin |
| `flaky-github` | GitHub, "Reducing flaky builds by 18x", https://blog.github.com/engineering/engineering-principles/reducing-flaky-builds-by-18x/ | full | A failed test is rerun three ways; a pass on the same code keeps the build green; flaky tests get an owner through an issue → attempts, reliability record, quarantine with an owner |
| `github-protected` | GitHub, about protected branches, https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches | full | Required checks from an expected source; stale approvals dismissed when the diff changes; the latest push approved by someone other than the pusher → policy from base, I6, origins |
| `judge-self-preference` | Panickssery et al., "LLM Evaluators Recognize and Favor Their Own Generations", https://arxiv.org/abs/2404.13076 | abstract | Evaluators score their own output higher at equal quality → I3 |
| `judge-bias` | Zheng et al., "Judging LLM-as-a-Judge", https://arxiv.org/abs/2306.05685 | abstract | Position, verbosity and self-enhancement bias → I3 (supporting) |
| `judge-hamel` | Hamel Husain, LLM-as-a-judge guide, https://hamel.dev/blog/posts/llm-judge/ | full | Binary pass/fail with a critique; measure true-positive and true-negative rates separately; an always-pass judge agrees 95% when failures are 5% → two-rate calibration |
| `testing-library` | Testing Library guiding principles, https://testing-library.com/docs/guiding-principles/ | full | Tests give confidence in proportion to how they resemble real use → fidelity |
| `playwright-actionability` | Playwright actionability, https://playwright.dev/docs/actionability | full | A click needs the element to be the hit target of the pointer; `dispatchEvent` checks nothing → `real` vs `logical` |
| `tia-fowler` | Hammant, "The Rise of Test Impact Analysis", https://martinfowler.com/articles/rise-test-impact-analysis.html | full | Select tests by changed files; misses resource-file dependencies; full suite still runs later → `check:changed` limits |
| `pine` | pmndre/pine at `287c3001` (2026-12-07): `AGENTS.md`, `docs/references/{agents,api,boards,coding,commands}.md`, `docs/dev/{boards,agents,testing}.md`, `TESTS.md` | full (local copies + GitHub) | Checker sub-agent that did none of the work; PASS/FAIL where FAIL must point at something; redo once, three strikes; a different checker model; planted-error measurement 36/36 and 15/16; `manual` tool; tool families halve declaration tokens; prompt-cache rule; bounded disk → §4 of independence; calibration; manual; output budget; store bounds |
| `orca` | stablyai/orca at `a0dec6e6` (2026-12-07): `AGENTS.md`, `docs/agents-md-refs/{test-antipatterns,component-fixtures,macos-daemon-tcc-attribution}.md`, `.github/pull_request_template.md`, `skill-guides/orchestration.md`, `docs/bug-reproductions/*`, `config/reliability-gates.jsonc` (head), protected telemetry docs | full for most; partial for two | Keep a test only if it fails when the change is reverted; anti-pattern list; `check:changed`; fixture screenshots; bug-reproduction folders with "remaining gaps"; reliability gates with soak before blocking; protected telemetry; "never collapse can't tell into dead"; never steal focus → red-green; maturity; repro folder; protected telemetry; fidelity of fixtures |

## Not read (not cited for content)

| Source | Why |
|---|---|
| Google Testing Blog, "Flaky Tests at Google and How We Mitigate Them" (Micco, 2016) | the page returned only title and comments on three tries |
| Necula, "Proof-Carrying Code" (POPL 1997) | HTTP 403 on both copies; the Wikipedia article stands in and is marked secondary |
| Leucker & Schallhart, full text | connection refused; abstract only |
| Claude 3.7 Sonnet system card (test special-casing) | PDF text not extractable |
| pstack (Lauren Tan's skill set), named in the owner's friction log | not opened; the spec uses only what the log says about it, marked `[friction]` |
| Orca's website CLI orchestration docs | not opened (the repository's `skill-guides/` were read instead) |
| pine `docs/dev/invariants.md`; Orca `docs/STYLEGUIDE.md`, `daemon-async-io-stall.md` | downloaded, not read |
| Zuul gating, Bazel remote caching, Temporal heartbeats, Buildkite quarantine, OpenTelemetry CI/CD conventions | named as "borrowed from" in the owner's draft primitives; not opened for this spec |

## Internal sources

| Marker | What |
|---|---|
| `[friction]` | The owner's friction log (Claude document, read in full 2026-12-07). Its sections "Verification gates" and "Verification primitives" were **pending suggestions** in the document, not accepted text. Re-read later the same day for six items added at the end of run 5. |
| `[run-4 doc]` | "Dogfood run 4: what the trace showed" (Claude document, read in full). |
| `[run <id>]` | A run's recorded feed, events or trace, read from the session scratch folder. |
| `[goal5.txt]` | The brief of the in-flight fix run. |
| `[memory <name>]` | A note in the project's memory folder, by file name. |
| `[coordinator, run 5]` | The coordinating session's message of 2026-12-07 listing gaps seen in dogfood run 5 (authority bypass via PR #361, e2e engine failures, reviewer queue and cost figures). Reported, not read by this spec's author in a run record; the friction log's later items confirm six of them. |
| `[brief]` | The brief for this spec; used only for incidents it names that no other source records in detail. |
