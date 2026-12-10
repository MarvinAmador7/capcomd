# Agent tooling and token budgets

Status: proposed. This file covers the owner's friction log items that are not verification itself. Each item
is mapped to a work package or to another file of this spec in §8.

## 1. What exists (observed), and where the friction log is out of date

Check before building. Several things the log asks for exist in part:

| Log item | In the repository today |
|---|---|
| "No live follow command" | `capcomd events <run> --follow [--until TYPE] [--timeout-ms N] [--from-start \| --since-seq N]` `[repo src/cli/help.ts:129]`; `capcomd inspect <run> --follow` `[repo src/cli/help.ts:128]`. What is missing is a compact rendering (offsets, titles, batching), not the stream. |
| "`capcomd events` is not the lifecycle feed" | The help says it lists lifecycle events `[repo src/cli/help.ts:19]`. The owner observed raw scoped actor events from it in run 4 `[friction]`. Both are recorded here; WP-27 starts by reproducing which is true on `main`. |
| "No peek" | `capcomd inspect <run> <agt> [--tail N]` and `capcomd logs <run> <agt> [--tail N] [--follow]` `[repo src/cli/help.ts:114]`. Missing: a one-screen summary with the last tool calls and a `--since` cursor. |
| "Where is the agent's checkout?" | `capcomd worktree` commands exist `[repo src/cli/help.ts:123]`. Missing: the path, branch, head and clean state in `inspect <run> <agt>`. |
| "Answering has no command" | Questions are approvals of kind `question` `[repo src/api/lifecycle.ts:143]`; `capcomd approve <run> <id>` decides approvals `[repo src/cli/help.ts:22]`; `capcomd send` delivers text `[repo src/cli/help.ts:115]`. Missing: `questions` across runs and `answer` that names the question. |
| "Hand-back open decisions are prose" | The hand-back schema has `decide[]` and `risks[]` `[repo src/schemas/builtin.ts:30]`. Missing: surfacing `decide[]` as questions; room for more than 10 items. |
| `ps`, `lock`, `trace --summary`, `--fields`, `--goal-file`, `manual`, `check:changed` | Not found. |
| Pending reason | A log line only `[repo src/actors/agent-workflow.ts:137]`. No structured field. |

## 2. The output budget (the rule every command obeys)

An agent pays tokens for every line a command prints. Observed sizes: `capcomd trace` 3,087 lines; one
`AGENT_DONE` event up to 3 KB; a 19 KB goal repeated by `status`, `events` and the TUI `[friction]`.

**Rule.** Every CLI command and MCP tool that an agent may call has a default output limit and says how to get
more.

| Rule | Value (proposed) |
|---|---|
| Default limit for any command | 200 lines or 16 KB, whichever comes first |
| Default limit for a summary command (`status`, `peek`, `trace --summary`, `evidence show`) | 60 lines or 6 KB |
| When cut | one last line: `<shown> of <total>. Narrow with <flags>. All: --limit 0` (`--limit 0` exists only on the CLI; MCP tools take `cursor`) |
| Free text inside a record (goal, task, reason, say) | cut to 120 characters in line output, with `…`; full text behind `--full` or `get` |
| Machine output | `--json` prints NDJSON, one record per line, never pretty-printed; `--fields a,b,c` selects keys |
| Paging | `--limit N` and `--cursor <c>`; the footer prints the next cursor |
| Change since last look | `--since <cursor>`; with nothing new the output is one line: `nothing new since <cursor>` |
| Errors | one line saying what failed and the command that fixes it; no stack trace without `--debug` |

Sources: Anthropic's guidance for tools that agents call recommends pagination, filtering, truncation with
sensible defaults, a concise response format, and errors that say what to do next; it cites a 25,000-token cap on
tool responses in Claude Code `[src:anthropic-tools]`. pine truncates each tool result in a transcript unless
`?full=1` is passed `[src:pine]`. Orca keeps payloads bounded and pages reads with a cursor `[src:orca]`.

**Enforcement.** A test (`tests/cli/output-budget.test.ts`) runs every command in a table against the run-4
replay fixture and fails when the default output exceeds its limit or lacks the footer when cut. A new command
must add a row; a command with no row fails the test.

**Prompt-cache rule** (copied from pine `[src:pine]`): nothing that changes per turn (clocks, counters, lists
of agents) goes into a system prompt, a skill file or an MCP tool description. It goes into the message.

## 3. Commands for following and steering a run

Each is a thin view over existing API routes unless it says otherwise. Flags not listed follow §2.

```
capcomd follow <run> [--since now|<seq>] [--until asked|done|failed|ended] [--all] [--json]
```
One line per event: `+12.3s  worker "accounts row"  agent.done  merged nothing, verify inconclusive (env)`.
Agent titles, not ids. Events within 2 s are printed as one group. Default set: asked, answered, done, failed,
cancelled, goal outcome, verification decided, invariant violated (error), cost over budget. `--all` adds the
rest. Timer wakes and activity are never printed without `--all`. Exit code with `--until`: 0 reached, 2 the run
ended first, 3 timeout. Built on the existing stream `[repo src/cli/help.ts:129]`.

```
capcomd peek <run> [agent] [--since <cursor>] [--tools N]
```
Per agent: status, title, pending or waiting reason (§5), last activity time and age, the last N (default 5)
tool calls with their command or path cut to 100 characters, the last `say` cut to 200, evidence ids of its
latest verification. With `--since`, only what is new.

```
capcomd inspect <run> <agent>
```
Adds to the existing output: `checkout: <path>`, `branch`, `head`, `clean: yes|no (<n> files)`, `place`.

```
capcomd questions [--run <run>] [--json]
capcomd answer <run> [<questionId>] <text | --option N>
```
`questions` lists open questions across runs: run title, agent title, age, the question cut to 200, options, the
recommendation, and `answerWith` when the asker gave one. It also lists `decide[]` items of finished hand-backs
that nobody acknowledged. `answer` with no id answers the only open question of the run, and refuses when there
are several.

```
capcomd ps [--run <run>]
```
One line per live agent process: agent title, run, pid, cwd, CPU%, RSS, the command it is running, lock held or
waited for. Then a line per named lock (§6) and the machine's load. On This Mac it reads the provider's process
tracking `[repo docs/adr-028-host-mode.md:211]`; elsewhere `[assumption]` it asks the provider's `exec` for `ps`.

```
capcomd run --goal-file <path>        capcomd spawn … --task-file <path>
capcomd status <run>                  # goal as one line; --full-goal for all of it
```

## 4. `trace --summary`

```
capcomd trace <run> --summary [--json]
```
About 40 lines, computed from the span file and the event log:

1. Header: wall time, agents, cost (billed and notional, labelled), verifications by outcome.
2. Wall time by phase: planner thinking, workers, verify (checks, review), waiting on a person, waiting on a
   slot or lock, other. Phases are computed from event intervals, not by summing nested spans (which is how
   `agent.claude_code` came to 3x the wall time `[run-4 doc, finding 5]`).
3. Critical path: the chain of spans that determined the end time, at most 8 lines.
4. Five slowest spans, each with agent title and, for an exec, its command.
5. Per agent: tool calls, tool errors, tokens. A worker with 40 failed commands is a finding nobody has to read
   a thread for `[friction]`.
6. Anomalies: span invariant violations ([trace-invariants.md](trace-invariants.md) §4) and lifecycle
   violations, one line each.
7. Run metrics ([replay-and-evals.md](replay-and-evals.md) §5.4).

Plain `capcomd trace <run>` keeps the waterfall and obeys the 200-line limit with the footer.

## 5. Slots, pending and stalled

- **Pending reason.** An agent in `pending` carries
  `pendingReason: { kind: "slot" | "lock" | "budget" | "approval" | "starting"; text: string; since: string }`,
  for a slot: `waiting for a local slot: 4 of 4 in use by A, B, C, D`. Shown by `status`, `peek`, the TUI and
  the app; sent to the parent once, in its wake message, when a spawn is queued. Source: the admission code
  already computes used, total and ahead `[repo src/actors/agent-workflow.ts:137]`.
- **Parked agents free their slot.** An agent waiting on children, a person or a timer does not count against a
  local place's agent slots `[repo src/providers/capacity.ts:30]`. `[assumption]` its process is idle and its
  memory is small; WP-30 measures RSS before changing admission. If it does not hold, the fallback is to show
  the reason and leave admission alone.
- **Stalled.** `running` with no activity for 10 minutes is marked `stalled` in `status`, `peek` and `follow`,
  with the last action; the parent gets one wake. Same condition as invariant L9.
- **What I am waiting on.** A waiting agent's activity line names each thing and its state:
  `waiting on 3: W1 pending (slot), W2 running (silent 12 min), W3 waiting (check-in 13:40)`.

## 6. Named locks

```
capcomd lock <name> [--timeout 30m] [--wait 60m] -- <command…>
capcomd lock list
```
A machine-wide, daemon-held lock per name. One holder; waiters queue in order. The holder is the calling agent
(from its token) or the operator. The lock is released when the command exits, when the holder's agent ends,
or at `--timeout`. `lock list` and `capcomd ps` show holder, queue and age. Verifiers take their `lockClass`
through the same service ([environments.md](environments.md) §6).

Conventional names for the capcomd project: `heavy` (test suites, Swift builds), `desktop-e2e`. The lock file
lives under the daemon's state directory, never `/tmp`: a `/tmp` lock was unwritable in the agent's sandbox
`[memory dogfood-host-mode-sandbox]`.

Replaces the owner's `heavy.sh` script `[friction]` and gives the e2e harness's private lock
`[repo e2e/desktop/harness/lock.ts:6]` a shared home.

## 7. Less to read at the start of a run

- **`capcomd manual <words>` / `capcomd manual --read <id>`**: BM25 search over the project's agent-facing
  docs, split by heading; returns at most 6 hits of id, title and two lines; `--read` returns one section, paged.
  Copied from pine, whose agent gets a short prompt and searches the manual `[src:pine]`. Index = files listed
  in `.capcomd/manual.json` (`include` globs); contributor-only docs stay out.
- **Digest.** A generated file of about 2 KB per project (`.capcomd/digest.md`): commands to run, hard rules,
  known traps, where the long docs are. Workers get the digest and the manual command instead of being told to
  read every guide `[friction]`. Generated by `capcomd manual digest`, reviewed by a person, checked in.
- **`bun run check:changed`** (capcomd repository script): typecheck, then the test files that the changed
  files map to (a path map like the one the e2e harness uses for `run --changed`
  `[repo e2e/README.md:95]`), then `e2e:desktop run --changed` when `apps/menubar` changed. Run once when
  done; the full suites are CI's. Copied from Orca `[src:orca]`. Limits are the known ones of selecting tests
  by changed files: a test that depends on a resource file or a dynamic import can be missed, so CI still runs
  everything `[src:tia-fowler]`.
- **Costs written down.** One page (`docs/costs.md`): what a planner, a worker, a reviewer and each MCP tool
  declaration cost to start, measured by the tool-output eval. pine publishes such numbers `[src:pine]`.

## 8. Map: friction log item → where it is specified

| Item | Specified in | Package |
|---|---|---|
| follow, timer wakes hidden, `--since` | §3 | WP-27 |
| peek, inspect with checkout | §3 | WP-28 |
| questions, answer, `answerWith`, `decide[]` surfaced | §3 | WP-29 |
| ps, pending reason, stalled, slots | §3, §5 | WP-30 |
| lock | §6 | WP-19 |
| trace --summary, tool-error counter, one cost line | §4 | WP-26 |
| span names, exec command, duplicates | in-flight run; guarded by [trace-invariants.md](trace-invariants.md) §4-5 | WP-24 |
| output guard, `--fields`, one-line goal, NDJSON | §2 | WP-31 |
| shared query grammar (`--where`, `--group-by`) | not adopted; see [open-questions.md](open-questions.md) Q9 | none |
| manual, digest, costs page | §7 | WP-32 |
| check:changed | §7 | WP-33 |
| `--goal-file`, `--task-file`, brief travels once | §3 | WP-35 |
| start-of-run probe, "cannot run" outcome | [environments.md](environments.md) §4 | WP-13, WP-15 |
| `verify --red`, evidence add, `verify --replay` (the log's `--shell`) | [verifier-interface.md](verifier-interface.md) §6, [evidence-store.md](evidence-store.md) §7 | WP-11, WP-05, WP-18 |
| `run checks` operator command | [policies.md](policies.md) §8 | WP-09 |
| bug-reproduction folder | [replay-and-evals.md](replay-and-evals.md) §3 | WP-25 |
| protected telemetry | [trace-invariants.md](trace-invariants.md) §5 | WP-24 |
| fixture screenshots | [environments.md](environments.md) §5 | WP-36 |
| designs in the repository, Spotlight markers, no focus stealing | §9 | WP-37 |
| observed vs believed in briefs, brief corrections counted | [replay-and-evals.md](replay-and-evals.md) §6 | WP-35 |
| e2e harness: slow window back-off, `shot` ignores the load gate, `open`/`watch --front` | [environments.md](environments.md) §6 (load); the rest is harness work outside this spec | WP-21 (load only) |
| waivers when a gate is narrowed; merge-up; goal integration | [policies.md](policies.md) §10-11 | WP-38, WP-43 |
| who may push and merge; scoped credentials | [independence-and-threats.md](independence-and-threats.md) §7 | WP-39 |
| reviewer allow-list; evidence restated after a rejection | [independence-and-threats.md](independence-and-threats.md) §8 | WP-40, WP-41 |
| verify a cancelled agent's branch; cancel is final; optional agents | [trace-invariants.md](trace-invariants.md) §3 | WP-42, WP-44 |
| the lock applies to capcomd's own check runs | [verifier-interface.md](verifier-interface.md) §4.1 | WP-06, WP-19 |
| goal branch named by the planner; who commits and when; hand-back size | not in this spec | none; listed in [open-questions.md](open-questions.md) Q13 |

## 9. Small conventions (documentation packages)

- **Designs in the repository.** An approved design that agents build from is exported to
  `apps/menubar/design/<name>/` (the HTML or its text, plus a `README.md` with the approval date and the
  canvas link) in the PR that approves it. A brief cites the path. Agents cannot read the canvas `[friction]`.
- **Spotlight.** capcomd writes `.metadata_never_index` into build and dependency folders of worktrees it
  creates; `capcomd doctor` reports `mdworker` load `[friction]`.
- **No focus stealing.** One documented switch for every agent-launched app; the e2e harness's backdrop mode is
  the current instance `[repo e2e/README.md:67]`. Orca states the same rule `[src:orca]`.
