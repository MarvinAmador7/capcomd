# Verification layer: specs

Status: proposed (ADR: [../../adr-030-verification-layer.md](../../adr-030-verification-layer.md)). Nothing
here is built. Written 2026-12-07 against `main` at `672b776d`.

One picture of the whole thing: [overview.html](overview.html) (open in a browser).

## In five sentences

A change is verified when someone who did not make it can rely on a specific statement about it, because
evidence exists that would have looked different if the statement were false. Agents state **claims** and hand
over **recipes**; capcomd runs the recipes itself and stores **evidence**. Evidence has three separate
strengths: reproduced, discriminating, independent. A **policy**, pinned at run start from the base commit and written by a
person, turns per-claim **verdicts** into allow, deny or hold. "Could not tell" is its own outcome and never
becomes a pass or a code failure.

## Files and reading order

| File | What it holds | Read it when |
|---|---|---|
| [model.md](model.md) | the question, relying parties, failure classes V1-V13, claim / evidence / verdict types, strengths, the fold | always first |
| [verifier-interface.md](verifier-interface.md) | the `Verifier` interface, recipes, built-in verifiers, the staged pipeline, contract additions | building a verifier or the pipeline |
| [evidence-store.md](evidence-store.md) | layout, bounds, excerpts, seal, fingerprints, routes and commands | storing or reading evidence |
| [policies.md](policies.md) | the policy file, change kinds, the decision, protected paths, maturity, quarantine, waivers and debt, integration | deciding what gates what |
| [independence-and-threats.md](independence-and-threats.md) | trust boundary per place, who may verify what, judge receipts, threats T1-T21, authority (who may push and merge), residual risks | touching the reviewer; assessing a gap |
| [environments.md](environments.md) | where checks run, environment record, probe, baseline, fidelity, locks and load | anything about places, probes, UI checks |
| [trace-invariants.md](trace-invariants.md) | monitors over events and spans, invariants L1-L17, X1 and S1-S6, protected telemetry | verifying the run itself |
| [replay-and-evals.md](replay-and-evals.md) | replay fixtures, bug-reproduction folders, simulation, evals of agents, brief premises | tests from recorded runs; measuring agents |
| [agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) | output budget, follow / peek / questions / ps / lock / trace summary / manual / check:changed; friction-log map | building a command an agent reads |
| [rollout.md](rollout.md) | overlap with the in-flight branch, phases, pilot, the five-package cut, compatibility, measures | planning, or before starting any package |
| [work-packages.md](work-packages.md) | rules, reviewer protocol, index of 50 packages, order | before any package |
| [work-packages/wave-0.md](work-packages/wave-0.md), [wave-1.md](work-packages/wave-1.md), [wave-2.md](work-packages/wave-2.md), [wave-3.md](work-packages/wave-3.md), [wave-4.md](work-packages/wave-4.md) | each package in full | your package only |
| [open-questions.md](open-questions.md) | decisions for the owner; assumptions and who confirms them | owner; anyone relying on an `[assumption]` |
| [sources.md](sources.md) | every external source: what was read, what it informed; what was not read | checking a `[src:…]` |

## How a worker uses these files

1. Read [work-packages.md](work-packages.md) §1-2 and your package in its wave file.
2. Read only the spec sections your package lists under **Read**, plus [model.md](model.md) §4 if you touch a
   type.
3. Check every `[repo file:line]` you rely on still says what the spec says; line numbers move. Check every
   `[assumption]` you rely on ([open-questions.md](open-questions.md) §2). If one is false, stop and report it.
4. Types and field names in the spec are normative. Prose around them explains; where prose and a type
   disagree, the type wins and you report the disagreement.
5. Do the red-first acceptance test before anything else.

## Markers

| Marker | Meaning |
|---|---|
| `[repo path:line]` | read in the repository at `672b776d`; the identifier named nearby is on that line |
| `[branch path:line]` | read on `fix/run-lifecycle-and-trace-findings` at `d9930a3c`, not on `main` when written |
| `[coordinator, run 5]` | reported by the coordinating session about dogfood run 5 on 2026-12-07; not read in a run record by the author of this spec |
| `[run <id>]`, `[run-4 doc]`, `[friction]`, `[goal5.txt]`, `[memory <name>]`, `[brief]` | observed in a run or written in the owner's documents; see [sources.md](sources.md) |
| `[src:key]` | an external source that was opened; see [sources.md](sources.md) |
| `[assumption]`, `[believed]` | not checked; do not build on it without confirming |
| "proposed" | everything else: a design decision of this spec |

## Glossary

| Term | Meaning |
|---|---|
| Subject | the tree a claim is about: the agent's commit put on the target |
| Claim | one statement about a subject that someone wants relied on |
| Recipe | a command, directory and tree: enough for capcomd to run a check itself |
| Evidence | an immutable record of one attempt to test claims, with its output |
| Exhibit | evidence an agent attached; stored and shown, never enough for a required claim |
| Origin | who produced a record: runner, agent, judge, person, service |
| Outcome | `pass`, `fail`, `inconclusive`, `not_run` |
| Cause | why an outcome is `inconclusive` or `not_run` |
| Strength | `reproduced`, `discriminating`, `independent` |
| Reach | how much work a check did, and a witness that it reached the state it names |
| Fidelity | how close a check's interaction is to real use: `real`, `logical`, `fixture`, `mock` |
| Verdict | the fold of all evidence for one claim |
| Decision | what a policy concludes: `allow`, `deny`, `hold` |
| Verifier | a named adapter that tests claims and writes evidence |
| Stage | the cost order verifiers run in, 0 to 5 |
| Policy | the project's rules: which claims a kind of change requires |
| Kind | a label of a change (`fix`, `ui`, `contract`), derived from the diff and never removable by an agent |
| Protected path | a file a change may not alter without a person or an independent judge |
| Probe | the seconds-long check at run start that a place can start the checks |
| Baseline | the checks' results on the untouched base tree, per place, cached |
| Monitor | a pure function over a run's events or spans that reports invariant violations |
| Replay | feeding a recorded event list to the same pure functions the daemon uses |
| Place | where agents and checks run: This Mac, Docker, boxd, a remote machine |
| Waiver | a person's recorded decision to let a run proceed without a required claim; creates debt |
| Verification debt | what open waivers still owe; blocks "ready" until paid |
| Shadow / enforce | a policy mode: report only, or gate |

## Scope

In: verifying an agent's change before it lands on a goal branch; verifying that a run behaved; the commands an
agent needs to read both cheaply; evals built from the same parts.

Out: release gates beyond what the existing skill describes
`[repo .claude/skills/verifying-changes/SKILL.md:37]`; the desktop app's views for evidence (the app reads the
additive contract fields; its design is separate); cloud storage of evidence; projects without git.
