# ADR-026: Durable agents and threads

**Status:** accepted; phases 1–4 built (2026-11-19 to 2026-11-21), see [Status of the build](#status-of-the-build). The
owner's decisions were made on 2026-11-19 and are marked **☑ Owner**. Builds on ADR-016 (primitives), ADR-017 (in-VM capcomd, the spool pump), ADR-019 (liveness, usage-limit pauses),
ADR-021 (sandbox provider surface) and ADR-022 (an agent's lifecycle as a Rivet workflow). Research: four spikes run on
2026-11-19 (durable CLI sessions, boxd/Docker hibernation, event-driven waits with a working prototype on
`spike/event-wake`, Vercel Board's source), and the products below.

## Context

The owner, after a finished planner refused a message ("agt-… is done: nothing will read this message"):

> From a first principles perspective, a cloud/always-on agent or project — the user should not perceive any issue at
> all resuming a conversation later on. The whole purpose of durable orchestration is to have durable threads too. VMs
> are just infra: the state should be durable and the orchestrator should just spawn a new VM if the original is not
> available. Also the planner VM should be hibernated, not deleted.

What capcomd does today (`main` 623dfd02):

| Today | Where |
|---|---|
| An agent's machine is destroyed at every end: done, failed, cancelled, **and paused** | `ops.ts` `settlePushed` → `drainWorker` (:1128), :1142-1153, :978, :1473; `worker.ts:208-285` |
| A finished agent refuses messages and new work | `ops.ts:1681`, `:79`; `server.ts:596`; terminal states `policy.ts:7` |
| A resumed agent gets a new machine and a **new conversation**: the branch plus one line, "you were stopped earlier" | `agent-workflow.ts:87` (machine key includes the epoch); `runner.ts:372` |
| The agent CLI's own session is never kept: Claude Code writes one in the VM that is never copied out; Codex runs `--ephemeral`; no session id is recorded | `runner.ts:450`, `agent-claude.ts:87-102`, `agent-codex.ts:89` |
| Thread items are durable but lossy (64 KB an item, a tool's last 16 KB); `capcomd logs` are one-line summaries | `scope.ts:411`, `:408`; `packages/agent-thread` |
| Long waits happen **inside a tool call**: `verify`/`check` loop in the VM CLI (2 s) against a 90 s host hold, `await` asks every 1 s; Claude Code's Bash tool cuts a call at its own limit (capcomd never sets `BASH_DEFAULT_TIMEOUT_MS`) and the model calls again | `vm-cli.mjs` `verifyLoop`/`awaitLoop`, `rpc.ts` `VERIFY_HOLD_MS` |
| Suspend exists in the provider seam but is boxd `pause` (memory kept, billed like running) and nothing calls it; boxd machines are kept awake by an `exec true` every 30 min | `seam.ts:112-113`, `boxd.ts:363-370`, `:127`, `:233-247` |

The incident that started this (run-1795099418840-hkl5xs0): the planner sat in `capcomd verify` for 30 minutes while a
check that could never finish re-ran in a new VM every 20 (fixed in `src/merge/verify.ts`), then gave up; the work was
reviewed and passed but never landed, and the user could no longer talk to the planner.

### What others do

| Product | After the agent finishes | When its machine is gone |
|---|---|---|
| Devin | Sessions sleep instead of ending; a message wakes them (resume window ~14 days) | Snapshots restore the machine, not the conversation |
| Codex cloud | Follow-ups reuse a container cached up to 12 h, branch re-checked-out | Rebuilds container + branch |
| Cursor cloud agents | Follow-ups wake the agent, chat history kept | Recreates VM + branch |
| Claude Code on the web | Continue, or teleport session + branch to the terminal | Environment reclaimed; an expired session starts fresh |
| Conductor (local) | Workspace = worktree + branch; the CLI's own session resumes (`claude --resume`, deleted after 30 days); archive/restore keeps chats; a checkpoint per turn as a private git ref | n/a |
| Conductor Cloud | Sandbox sleeps after 4 h idle, files and chat survive, processes don't; a sandbox lives ≤ ~24 h | Replaced routinely; chat restored onto a new sandbox |
| Vercel Board | A task is a thread with board-kept state; "matching events wake your deployment, so no process needs to stay running between events"; "the lead never polls"; "a question doesn't hold a worker" | Not its concern: it records that a PR exists; no verification or merge gate |

Everyone treats the machine as a cache with a lifetime; continuity breaks when it expires (Devin loses the
conversation, Claude Code on the web starts fresh). Nobody gates what lands. capcomd can do both.

### What the spikes proved

- **A Claude Code session resumes on a fresh machine** (real CLI 2.1.303, Docker): the session `.jsonl` plus a git
  bundle moved to a new container at a different path, and `claude -p --resume <id>` (also with
  `--input-format stream-json`, as capcomd runs it) continued the same conversation. `--session-id <uuid>` lets capcomd
  pick the id; 2.1.303 ↔ 2.1.311 both ways worked; a redacted file still resumes; an unknown id fails detectably (exit 1,
  "No conversation found"). The system prompt is frozen at the first run, so new context must arrive as a user turn. A
  different checkout path costs the agent one tool call to notice. Real session sizes: p50 6.8 MB, p90 91 MB, max 301 MB,
  plus an `<id>/` folder for long sessions.
- **Codex** resumes the same way against a mock model (`codex exec resume <id>`, the rollout file must keep its
  `rollout-<ts>-<id>.jsonl` name); a real backend (encrypted reasoning replay) is unverified.
- **Hibernation:** boxd `hibernate` writes memory to disk and bills disk only (typical €0.0016/h; ~€0.01–0.04/day for a
  parked agent machine), waking in ~0.1–0.2 s per boxd's docs; `pause` keeps memory and costs ~20×. Docker stop/start
  took 0.23–0.38 s on OrbStack; files (and a session file) survive, processes don't. capcomd's `ensure` already wakes a
  hibernated boxd machine or a stopped container it finds.
- **Event-driven waits:** a prototype (`spike/event-wake`, `src/actors/wakes.ts`) lets an agent arm a wake, return in
  about a second, end its turn, and receive the event as a new turn exactly once — for an op, a set of agents, events
  after a cursor, or a time — including across an engine restart. 5 scenario tests; `test:fast` green.
- **Vercel Board** (source: `vercel/board` SPEC.md, `@vercel/board@0.52.0`): capcomd already has its core — an ordered
  log with cursors, leases with an epoch fence and takeover, dependencies, idempotent writes, credential-free VMs — mostly
  in a stronger form. What capcomd lacks is how agents wait and get woken (watchers with a durable queue, schedules,
  filtered cursor waits), "ask and stop", typed payloads, and a richer task state machine.

## Decision

### 1. The thread is the record; an agent is never "done"

An agent is a durable thread: its items, its CLI session, its branch or checkpoint, its memory. Machines and processes
serve it and come and go. "Done", "failed", "cancelled" describe how a **turn or an attempt** ended, not the agent.

Agent states the user sees:

| State | Means | Machine |
|---|---|---|
| working | a turn is running | running |
| waiting | its turn ended with a wake armed (§3): a verify, children, a time | warm, or parked |
| asked | it asked a question and stopped (§4) | parked |
| idle | its turn ended; it is waiting for nothing | parked (§5) or none |
| archived | the run was archived: read-only until restored | none |

A message to any of them except archived is always accepted and starts a turn. The app never says "nothing will read
this message"; the composer of an idle agent reads "planner is idle. Send to continue." Cancel stays final for what it
cancels (the turn and its children); the thread can still be continued.

**☑ Owner (2026-11-19):** a finished run keeps accepting messages until it is archived; an archived run restores on
demand.

### 2. The CLI session is durable state

- capcomd picks and records the session id at the first turn (`claude --session-id <uuid>`; Codex without
  `--ephemeral`, reading `thread.started.thread_id`), stored with each attempt.
- The runner tails the session file by byte offset in its existing poll loop and flushes at the end of every turn (and
  the `<id>/` folder at the end), into host state: `stateDir()/sessions/<run>/<agent>/…`, compressed, mode 0600 —
  never in actor SQLite (size) and never in git or checkpoint refs (it would push transcripts to the remote).
- Strings pass through the runner's existing `Redactor` before they are stored. Residual risk, stated: a session holds
  everything the agent read, including a secret it read from a file.
- An agent keeps one checkout path across machines (`${workdir}/<agentId>/repo`, not `${taskId}-e${epoch}`).

**☑ Owner (2026-11-19):** sessions are kept as long as the run and deleted with it. Beyond the host they go through a
**session store seam** with providers as plugins (put, get, list, delete): **iCloud first**; then **one S3-compatible
provider** that covers AWS S3, Cloudflare R2, the S3 buckets Vercel's Marketplace provisions in the user's own AWS
account, and MinIO; then **Vercel Blob** (its own token API) for capcomd cloud's team layer. iCloud is reached as
**iCloud Drive files** (`~/Library/Mobile Documents/com~apple~CloudDocs/capcomd/sessions/…`), which any process can
write without entitlements — CloudKit needs the paid Apple Developer Program (Developer ID), which capcomd doesn't have
yet (an ad hoc build with iCloud entitlements is killed). Files are encrypted client-side before they leave the host
(iCloud Drive's standard protection lets Apple hold the keys unless Advanced Data Protection is on), and a read of an
evicted file waits for its download. The host copy stays the source of truth; the store is a replica for other machines
and for recovery.

### 3. Waits happen between turns, never inside a tool call

- **`wake.arm`** (from the prototype): an agent records "wake me when" — an op ends (`verify`, `check`, `merge`),
  agents end (any/all), event types after a cursor, or a time — with a deadline (default and max 6 h). The match runs in
  the same transaction that appends the event, arming checks the current state in the same transaction (no lost
  wakeups), and firing puts exactly one message in the agent's mailbox (idempotency key `wake-<id>`), in event-log
  order. In the VM: `capcomd verify|check|await|wait-any … --wake`, `capcomd wake …`; MCP: a `wake` flag and
  `capcomd_wake`.
- **Schedules:** the timer form: an agent books its own check-in (`capcomd wake --in 5m --note "check CI"`), or a
  recurring one (`capcomd wake --every 30m [--times N]`). Board's rules apply: a send id derived from `(schedule, n)`,
  missed slots skipped, cancelled when the target is cancelled or its run archived. A check-in that comes while the
  agent is idle starts its next turn.
- **A durable delivery cursor per agent:** the last message seq the CLI took, so a new attempt never re-delivers.
- **Push delivery:** the scope broadcasts "messages changed" to the runner instead of a 5 s poll.
- **A filtered, cursor-resumable wait** on the API (`GET /v1/events/wait?scope=&after=&wait=&type=&agent=`), with Board's
  before-or-after rule for state filters, for drivers and the app. *(Built 2026-11-21, capability `events.wait`: at most 45 s; the
  answer's `reached` is the before-or-after rule. Since 2026-11-25 a wait looks again when the scope broadcasts
  "events changed" after each append it commits (the daemon's own events likewise), with a 5 s poll as the fallback.)*
- The in-VM CLI's waits stop being loops the model sees: `--wake` is what the skills and prompts teach, and capcomd sets
  `BASH_DEFAULT_TIMEOUT_MS` for the few blocking waits left.

### 4. Ask and stop

An agent that needs a decision runs `capcomd ask "<question>" --recommend "<answer>" [--why "<reason>"] [--holds "<what waits on it>"]`: its work is checkpointed and
pushed, it becomes **asked**, its slot frees, and the question goes to its parent (or the user at the root) as an
approval of a new `question` kind. The answer is appended to the thread and wakes the same conversation (§5). A parent's
`await` returns on asked, as it does on notices.

An ask is one short question and is never cut short: the question may be 1,500 characters, an option or the
recommended answer 300, `--why` 1,200, `--holds` 400, with at most 5 options besides the recommended one (`ASK_LIMITS`,
one constant). An ask over a limit is refused, telling the agent which part, how long it is and what to do (put a plan or
details in its own reply first, where the thread renders markdown, then ask briefly), so a question a person is asked to
approve is always whole. Whitespace is folded to single spaces (a thread item says it in one line).

The card (canvas board DurableAsked-v3): numbered options with keys, "Recommended" on the advised one, and the optional
reason as one muted line under that option only (about 120 characters, two lines then "more"); no reason sent, no
empty slot. "Waiting on this" names what the asker can't do until it's answered. Once answered the card becomes one
line ("Answered · 100 req/min · 11:42"), saying when the answer wasn't the recommendation and keeping the answerer's
note.

### 5. Waking: fastest path first, never a dead end

1. **Warm:** the CLI process is still alive with its input open (as jobs already do) → the message is its next turn.
2. **Parked machine:** wake it (boxd `wake`, `docker start`; `ensure` with the same machine key already does this) →
   restore nothing; start the CLI with `--resume <session>`.
3. **Fresh machine:** a new VM from the project's warm template + the agent's branch or checkpoint at its stable path +
   the saved session placed under the new path's slug → `--resume <session>`.
4. **Fresh session:** the session can't resume ("No conversation found", a CLI too far apart, a corrupt file) → a new
   session whose prompt is built from the thread items, and one quiet line in the thread saying so.

The wake message carries what changed (the user's text, "verify vfy-… passed", "agt-… answered"), because the system
prompt is frozen. The app shows "Waking planner…" with the real phase (the getting-ready states, `agents.setup`).

### 6. Hibernation is a latency optimization, never a requirement

- When a **planner or lead** (an orchestrate profile, or any agent the user can reply to in a thread) finishes its turn
  idle or asked: stop the keepalive, `hibernate` on boxd (never `pause`) or `docker stop -t 5` on Docker, and set the
  delete deadline to the retention (boxd `setDeleteAfter`, enforced while hibernated; Docker's ledger + sweep).
- **Workers** are destroyed when their work is merged, as today; their branch and session are enough to wake them on
  a fresh machine if anyone ever does.
- The machine key is recorded on the agent and carried across attempts (not derived from the epoch).
- Delete when: retention passes, the run ends or is archived, the agent is cancelled, the user deletes it, or the parked
  count passes a cap per place (oldest first) so parked machines never block a spawn against the org limit.
- Seam: `SandboxCaps.hibernate: "memory" | "disk" | "none"`, optional `hibernate(id)`/`wake(id)`; Docker `ensure` also
  unpauses. Machines list shows parked machines; "Delete idle machines" includes them.

**☑ Owner (2026-11-19):** retention 24 h by default (choices 4 h / 24 h / 7 days, per place, recorded per run like the
idle lifetime); at most 10 parked machines per place; planners and leads hibernate, workers don't.

### 7. Typed hand-backs, internal vs shared items

- A schema registry (`name@version`, immutable, a bounded JSON-Schema subset, checked on write — Board's model):
  `handback@1` (outcome, changed, checked, risks, decide) and `review-verdict@1` (passed, findings) first; the app renders
  them and keeps prose as the fallback.
- Bookkeeping (wake arms, polls, check-ins, CLI system events) is recorded but marked internal and hidden by default;
  only progress the user should read is shown. The agent's ••• menu has Show Bookkeeping, and a conversation rebuilt
  from the thread leaves it out.
- Registered schemas are listed at `GET /v1/schemas`; a typed hand-back that doesn't fit is refused with each field to
  fix, and nothing is recorded.

### 8. Planner and lead guidance (from Board's swarm guide)

Write each brief for a stranger. Say which files it owns, what is out of scope and how to prove it is done.
Give concurrent tasks separate files and state their dependencies. Report milestones and use a wake to wait.

The [current guidance](event-driven-workforce.md#always-available-idle-between-decisions) supersedes the original
deliverable count rule. Choose a single worker, a flat swarm, leads or a mix according to the goal, capacity and
cost of coordinating decisions. Keep work together when it shares a check. Split it where independent progress helps.

### 9. Decided while drawing the states (owner, 2026-11-19)

1. **A worker's question** goes to its parent first; a parent that can't decide passes it up (to the user at the root).
   The user can always answer from the thread, and the user's answer wins.
2. **Outcomes stay visible.** Child rows keep landed / stopped / passed; the sidebar section stays "Finished". Idle
   describes the agent, not the run.
3. **Machines are infrastructure.** Parked machines are hidden in the pane and the sidebar, and listed only in
   Settings › Machines, for cost control.
4. **A message to a waiting agent** starts a turn and leaves its wake armed. **A plain message to an asked agent** is its
   answer.
5. **Archived** is the one state that doesn't take messages: the composer gives way to Restore, one click.
6. **"Waking…" shows only after 1 s**, so the parked path (~0.2 s) never flashes. "Restoring the conversation" is a new
   setup phase the daemon reports (`agents.setup`).

## Phases

| Phase | What | Effort (spikes' estimates) | Fixes | Status |
|---|---|---|---|---|
| 1 | §3 warm wake (production of the prototype: event types `agent.wake_armed`/`agent.woken`, a startup sweep for ops a wake waits on, visibility checks, push delivery, skills/prompts, `BASH_DEFAULT_TIMEOUT_MS`) + §8 guidance | 1–1.5 weeks | the polling loops (today's verify incident) | built (the filtered event wait on 2026-11-21) |
| 2 | §2 durable sessions + §1 idle-not-done + §5 waking without parking (paths 1, 3, 4) + the app's composer/states | 2–3 weeks | "nothing will read this message"; lost conversations | built |
| 3 | §6 hibernation (path 2) | 3–5 days + a live boxd e2e | wake latency, cost | built; live boxd e2e not run yet |
| 4 | §4 ask and stop, §7 typed hand-backs, schedules | 1–2 weeks | workers holding VMs while they wait for an answer | built |
| later | Board's task board v2 (states, labels, `claim --ready --label --wait`, batch plans, a `task run` wrapper), path-scoped secrets and a Docker egress proxy (own ADR), a harness.v1 conformance suite | — | — | not started |

All decisions are made; phase 2 adds the session store seam with its iCloud Drive provider (R2/S3 later).

## Status of the build

Built from 2026-11-19 to 2026-11-21 and merged into local `main` (not yet pushed). What users see is in the change notes:
[`wake-between-turns`](../changes/wake-between-turns.md) and [`events-wait`](../changes/events-wait.md) (phase 1),
[`durable-sessions`](../changes/durable-sessions.md) and [`idle-not-done`](../changes/idle-not-done.md) (phase 2),
[`parked-planners`](../changes/parked-planners.md) and [`slow-machine-cleanup`](../changes/slow-machine-cleanup.md)
(phase 3), [`ask-and-stop`](../changes/ask-and-stop.md) and [`typed-handbacks`](../changes/typed-handbacks.md)
(phase 4).

Capabilities: `agents.wake`, `agents.idle`, `agents.messages.model`, `runs.archive`, `agents.park`, `agents.ask`,
`agents.thread_internal`, `agents.handback_typed`, `events.wait`.

**Beyond this ADR's text, decided while building:**

- The filtered wait is its own route, `GET /v1/events/wait`, which always answers `{events, cursor, reached,
  timedOut}`; `GET /v1/events` stays the plain list (one shape per route, nothing breaks).

- `capcomd send --model --effort` changes what an agent's next turns run with (phase 2).
- `capcomd run archive|restore`; a run can't be archived while an agent in it still works.
- A question can be passed up with `capcomd answer <qst> --up`; a cancelled agent's question is withdrawn.
- A question is a thread item (kind `question`, §1): the asker's thread keeps it from the ask to its answer or
  withdrawal, and an answering agent's thread keeps its copy, so the answered line survives a reconnect or restart and
  a conversation rebuilt from the thread keeps the decision.
- One question, one state, one full card where the decision is owed (owner, 2026-11-25; replaces the parent's full
  card on DurableAsked-v3). Asked of an agent: the card in the asker's thread, and one compact line in the thread of
  the agent it is asked of (after a pass-up, the new addressee's too) where it reached it, "request limiter asked: … ·
  waiting on api lead" with Answer (the same card, in a popover; the user's answer wins, §9.1); one row where it fits,
  two in a narrow column. Asked of the user (passed up from below the root): the card in the root's thread (and Needs
  you, the menu bar), the line "asked you" in the asker's. Decided: "api lead answered 500 req/min — not the
  recommendation", "passed up to you", or the quiet "Withdrawn · … · 11:42" (why on hover). Each of those threads has
  its own item (`itm-<agent>-asked-<qst>`, the same `question` at the same state), so every place reads one state and
  survives a reconnect; the messages capcomd writes to deliver a question or word an answer are bookkeeping
  (`internal`, §7).
- A worker whose machine took more than 90 s to get ready the first time is still deleted (or parked) when it ends;
  before the fix it was left `failed` and its machine ran until its idle lifetime.

- A planner or lead is never done while its work is (2026-12-04, from a live run where a planner ended `done` 5 s after its
  last message, with a verification running and two agents working, one sent back for rework: the run read as finished and
  those agents were reaped). Two causes, both fixed. The supervisor closed the CLI's input when a turn's result came with a
  message still unread in the pipe (a wake-up that fired mid-turn): the turn answering it armed a wake, and the CLI exited at
  the end of that turn, `done`, with the wake cancelled "ended". It now keeps the input open until every message has its
  result (or the CLI has been silent for 6 s). And whatever ends such an agent's CLI, `finish` holds an orchestrate agent
  whose agents or ops still run: `done` as an attempt, its wakes kept (capcomd arms one on its agents and ops when it armed
  none), no reaping, hand-back or goal-ready, counted live by the run; the wake that fires continues it (§5). A planner's end
  is a ready goal only when no finished work is unverified, unmerged or waiting for approval; else the goal is `stopped`
  with a `reason`. Plugin API §16.1 item 3.

**Not built:**

- Session replicas beyond iCloud Drive (§2): the S3-compatible store (S3, R2, MinIO) and Vercel Blob, and plugins
  registering their own store.
- The "later" row above.

**Not proven live:**

- §6 on real boxd machines (parked, no keepalive while parked, a message wakes the same machine, archive deletes the
  machine and keeps the session, a hand-deleted machine falls back to a fresh one). Built and covered by the fake
  provider's scenarios; the live run waits for a working agent login.
- Waking a Codex agent with a message against a real backend (see Consequences).

**Open questions:**

- The event wait polls; a push from the scope ("events appended") would make it immediate. The CLI and the in-VM
  `capcomd await` don't use it yet.
- A recurring schedule without `--times` has no end until its agent is cancelled or its run archived. Proposed: a
  default of 24 check-ins.

## Consequences

- The user can always talk to an agent; the only visible cost of a long pause is a few seconds of "Waking…".
- Planners stop burning turns and wall time inside tool calls; a lead's turn ends and the event wakes it.
- Host state grows by the session files (bounded by run retention); a parked boxd machine costs ~€0.01–0.04 a day.
- A parent's `await` must treat waiting/asked/idle children correctly, and budgets must not count wall time while an
  agent sleeps (**☑ Owner (2026-11-19):** a sleeping agent's wall-time budget pauses; turns and spend still count).
- Codex can only be woken cold (it reads nothing after its prompt) until verified against a real backend.

## Not doing

Two-way Slack/GitHub/Linear mirroring (capcomd is distraction-free; trigger replies stay one-way), Board's per-channel
grants and "X via Y" identities (until capcomd cloud has teams), memory-preserving local checkpoints (CRIU fails on
OrbStack).

## References

Spike notes (session scratch, 2026-11-19): durable sessions, hibernation, event-driven waits (`spike/event-wake`
b9263d1b, `tests/subagents/wake-cli.test.ts`), Board internals (`vercel/board` 84b24636 SPEC.md). Products: Devin
(cognition.ai/blog/sept-24-product-update, docs.devin.ai/onboard-devin/snapshots), Codex cloud
(developers.openai.com/codex/cloud/environments), Cursor (cursor.com/docs/cloud-agents), Claude Code on the web
(code.claude.com/docs/en/claude-code-on-the-web), Conductor (conductor.build/docs, /docs/cloud,
blog.conductor.build/checkpointing), Vercel Board (vercel.com/blog/introducing-vercel-board, vercel.com/docs/board,
vercel.com/docs/board/guides/agent-swarm, github.com/vercel/board).
