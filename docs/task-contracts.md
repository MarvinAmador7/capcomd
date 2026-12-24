# Working together on a task

A run can contain both a simple queue (`tsk-` IDs) and outcome contracts (`wrk-` IDs). Choose a contract when a worker depends on part of another task, when decisions must survive reassignment, or when the board must enforce evidence before accepting a result. `task list` and a claim without an ID operate on the simple queue. `task work` reads contracts. Both use the run's durable scope.

Start with [a small plan](#start-with-a-small-plan). For ongoing work, [review pending decisions](#review-pending-decisions),
[transfer responsibility](#transfer-responsibility), [verify a handback](#verify-a-handback)
or [recover a pending verification](#recover-a-pending-verification).

## Discover workers before assignment

Use `capcomd profiles list` or `capcomd_profiles` to choose a profile to spawn. Use the roster to find
workers already in the run. Two workers with the same profile can have different tools available.
For example, a QA worker may have Chromium ready but need staging access for one test.

```sh
# In the worker sandbox the token supplies the identity and run.
capcomd task advertise --key qa-1 --data '{
  "report":{"capabilities":["browser:chromium"],"unavailable":["safari"],
            "capacity":1,"prefer":["ui"],"needs":["staging"]},
  "ttlMs":300000
}'

# On the host the driver reads the team or refreshes a single known worker.
capcomd task roster "$R" --json
capcomd task roster "$R" --json --data '{"agent":"agt-example"}'
```

The driver sees the run's nonterminal workers. A sandbox sees itself and its descendants, including through
a finished parent. An out-of-scope ID and an absent ID both return an empty list. A host can advertise for
`driver` by including the run ID. It cannot use `--holder` to publish for a worker. The driver appears only in
its own roster after its first report. In MCP use `capcomd_task` with `action` set to `advertise` or `roster` and
the same data. Read `task schema advertise` for the complete input.

- Use `workers[].agentId` for assignment. `profile`, `profileVersion` and `skills` come from the worker's spawn record.
  Only skill names are returned. A skill describes instructions the worker received. Runtime tool availability
  comes from the worker's own untrusted `report`.
- A `current` report is a time-limited observation. `capacity` counts additional tasks the worker says it can take.
  Zero means busy. Omitted capacity or a capability in neither list means unknown. Labels are case-sensitive,
  project-defined identifiers. Do not include secrets. Use `task need` for a request tied to an outcome.
- A report is hidden when `state` is `expired`, `unknown` or `inactive`. A worker awaiting a decision or pausing
  can be inactive. A resumed worker must report again after a turn change. Check `observedAt` and `expiresAt`
  in Unix milliseconds. Expiry suppresses the data on reads. It does not delete the stored record.
- Reports replace the previous report. The first uses version 0 by default. Use the returned version on each
  update, or read it from the roster after a conflict. For example, withdraw the first report with
  `capcomd task advertise --key qa-2 --data '{"version":1,"report":null}'`. Retry the same request with the
  same key to recover its receipt without extending its lifetime. The default lifetime is five minutes.
- A page returns up to 20 workers by default. Set `limit` up to 50. When `more` is true, copy `after` into
  the next request's data. Pages use agent ID order. They are live reads, so refresh a selected worker by ID.
- Advertising does not assign work, reserve capacity, wake agents or change verification requirements.
  If someone is waiting for your update, message them directly. Use `plan` or `assign` to authorize workers,
  then `take` or `claim` for the lease. Check the agreed evidence before accepting the outcome.

## Shortlist existing workers

On a large team, ask for the capabilities you need in one read. Use `task roster` for the full team,
profile skills, preferences and specific blockers. Use `task match` for a compact view of current evidence.

```sh
capcomd task match "$R" --data '{"capabilities":["browser:chromium","staging"]}' --json
capcomd task match "$R" --data '{"capabilities":["duckdb"],"preferred":["job-health"]}' --json
capcomd task match "$R" wrk-ui --limit 2 --data '{"capabilities":["browser:chromium"]}' --json
```

Inside a worker, omit the run ID. In MCP, use `capcomd_task` with `action:"match"`, optional `task`
and the same `data` object. `task schema match` describes the input. Use 1–16 distinct, case-sensitive
labels in `capabilities`. To favor additional experience, put up to 16 distinct labels in `preferred`.
Keep the two lists disjoint. Matching a task restricts the visible roster to its current workers.
Only the owner, driver or an assigned worker can do that. A sandbox always stays within its own subtree.

- `workers[].reported` and `unknown` partition the labels in `capabilities`. Unknown means the worker has
  made no current claim for that capability. Ask the worker if it matters. A matching profile name
  or a skill never fills in this gap. Read `needs` alongside the report before deciding.
- In the DuckDB example, check that `reported` includes `duckdb`. A worker who reports only
  `job-health` still has `unknown: ["duckdb"]`. A worker who reports only `duckdb` stays
  eligible even when `job-health` is explicitly unavailable. Missing preferences never exclude
  a worker. When you request preferences, `workers[].preferred` contains only the optional labels
  the worker currently reports as capabilities, in query order. The worker's own `report.prefer`
  describes what work they would like to do and has no effect on this ranking.
- Each current report includes `reportedAt`, `expiresAt` and any stated capacity. Omitted capacity is
  unknown. An expired, withdrawn or prior-turn report contributes no facts, including old blockers.
  Closed runs return no candidates. Inactive or busy workers and workers currently reporting a required
  capability as unavailable are omitted. An empty list means no visible candidate passed those filters.
- The query checks the full visible set, then orders by the number of required labels reported,
  then by whether spare capacity is known, then by the number of preferred capabilities reported,
  then by ID. It returns up to three workers by default.
  Raise `limit` up to ten. `more` means candidates were omitted by the result count or byte limit.
  Use `task roster` for a complete scan.
- Set `agent` to honor a specific choice with no substitution. Set `exclude` to skip up to 64 worker IDs,
  for example after failed starts. To share jobs among equally supported workers, pass the last selected ID
  as `rotateAfter`. This rotates only ties and wraps by ID. It is not a page cursor.
- These are untrusted reports. Matching never assigns, reserves capacity, wakes a worker, grants access
  or supplies proof. A lease or prerequisite can still block a claim. Keep the decision with the planner
  and use `plan`, `assign`, `claim` and `take` as usual.

## Start with a small plan

The following host CLI example assumes `jq` and an existing run ID in `R`. The driver can try both roles. In a team, put the real agent IDs in `workers` and optionally `peers`. The creator owns the task. The host driver can also make owner decisions. A sandbox can appoint workers and verification subjects only in its own subtree. It can also name its parent or the driver as a responder. An agent can plan for itself.

```sh
capcomd task plan "$R" --key login-plan --json --data '{
  "version":2,
  "tasks":[
    {"task":"wrk-api","title":"Login API","workers":["driver"],"outcomes":[
      {"id":"sample","expect":"One error response with a code"},
      {"id":"live","expect":"Real login passes the contract test",
       "verify":{"ref":"candidate","target":"trunk","check":"contract"}}
    ]},
    {"task":"wrk-ui","title":"Login form","workers":["driver"],"outcomes":[
      {"id":"error","expect":"Render the sample error","requires":["wrk-api.sample"]},
      {"id":"integration","expect":"Use the real endpoint","requires":["wrk-api.live"]}
    ]}
  ]}'
EPOCH=$(capcomd task claim "$R" wrk-api --key attempt-1 --json | jq -er .epoch)
capcomd task need "$R" wrk-api --epoch "$EPOCH" --key staging --json \
  --data '{"outcome":"live","revision":1,"ask":"Which staging host?","alternatives":["east","west"]}'
SUBMISSION=$(capcomd task submit "$R" wrk-api --epoch "$EPOCH" --key sample-1 --json \
  --data '{"outcome":"sample","revision":1,"artifact":"fixtures/error.json"}' | jq -er .submission)
```

Use the returned `submission` for `task accept`. The reason records a decision. A verified outcome requires a verification ID instead.

```sh
capcomd task accept "$R" wrk-api --key approve-sample --json \
  --data "{\"outcome\":\"sample\",\"revision\":1,\"submission\":\"$SUBMISSION\",\"reason\":\"Compared code against the agreed schema\"}"
capcomd task work "$R" --limit 10 --json
capcomd task show "$R" wrk-ui --json
```

The UI can now render the sample. Its integration still waits for a verified endpoint. A claim on the UI is allowed before the sample arrives. Use `after:["wrk-api"]` on the task if the entire API must be accepted before anyone starts. References must belong to the same owner. The plan commits as a unit and rejects missing links, duplicate IDs and cycles, including links added later through needs.

## Delegate with an outcome

The example below runs **inside an agent sandbox**. Use `--work` there or pass `work` to
[`capcomd_spawn`](integration-agents.md#delegate-and-reconnect) over MCP. The host CLI’s `spawn`
has no `--work` flag. On that CLI, create the task separately with `task plan`.

The work argument takes
one plan-v2 task without `workers`. capcomd makes the child the task's only worker and the caller its owner: the
agent in a sandbox, `driver` on the host. The child's prompt names its task ID, so it can claim the task right away.

```sh
capcomd spawn --profile worker --key login-api --task "Build the login API (src/api/login.ts)" --work '{
  "task":"wrk-api","title":"Login API",
  "outcomes":[
    {"id":"sample","expect":"One error response with a code"},
    {"id":"live","expect":"Real login passes the contract test","requires":["wrk-api.sample"],
     "verify":{"check":"unit","target":"feat/login"}}
  ]}'
```

- **One key for the pair.** `--work` requires a non-empty `--key` (MCP `key`): a spawn with work and no key is a
  usage error that names `--key`, and nothing is spawned or planned. The child's ID comes from the spawn key, and
  the plan's key comes from the same key. A retry must reuse that exact `--key` (`--key login-api` above). It
  returns the same child and the same task, with that child as its one worker. This holds even after the spawn
  succeeded and the plan did not. A retry does not start a child that is already running. Reusing the key with
  different work or spawn parameters conflicts.
- **Checked first.** capcomd runs the plan on the board and rolls it back before it spawns anything. A schema
  error, a task ID that already exists, an unknown or unauthorized prerequisite, or a cycle fails with no child.
  The child is recorded but not started until its task exists. If the board refuses the plan after that, capcomd
  cancels the child before it runs. No task is left without its worker. Delegate again with a new key.
- **The caller's authority.** The rules for your own `task plan` apply. In a sandbox, verification subjects stay in
  your subtree. Peers and `publishTo` can be your parent, `driver` or your subtree. The new child counts as part of
  your subtree. Omit `verify.ref` to verify the child.
- **Then the usual board.** Workers record blockers as scoped `task need`s on the affected outcome. They declare
  dependencies with `requires` and `after`, submit from `submit.data`, and repair from `rejection`. The owner accepts,
  rejects with a reason, or chooses a repair path with `task options`. Use `task assign` to add or change workers
  later. A plain `spawn` without `--work` is unchanged and creates no task. It stays the right choice for work
  nobody else depends on.

## Transfer responsibility

The task owner decides whether to accept work, request repairs or change assignments.
Use `assign` to change workers. Use `transfer` to hand the owner’s decisions to another agent
on the same run. This works for a single task, a flat team or a lead with helpers.

1. Choose a pending or running agent that can take the work, or `driver`. The driver can recover
   work from a finished owner. A sandbox owner can transfer to a descendant or back to the driver.
   Paused agents, agents with a pending pause or open question, and finished agents cannot receive it.
2. Preview the scope using any task in the group. Follow each `next.data` page by passing it as
   `--data` on the same command. Inspect the task IDs, versions and statuses. Each page lists up
   to 100 tasks. Use `task show` for details.
3. Send the last page’s `confirm.data` with a fresh key. Retry that exact request with the same
   key after an interruption. If the linked set or any task version changed, preview again.

```sh
capcomd task transfer "$R" wrk-api --data '{"to":"agt-next","reason":"Continue release review"}' --json
capcomd task transfer "$R" wrk-api --data "$CONFIRM_DATA" --key release-review-1 --json
```

Replace `agt-next` with the recipient ID and set `CONFIRM_DATA` to the returned `confirm.data`
object as JSON. In MCP use `action: "transfer"`, the same task and the same data. Omit the run ID
in a sandbox. The caller needs authority at confirmation. A preview grants none.

**Scope.** Every task connected through `after`, `requires` or a source need moves together,
including completed inputs and other consumers. These dependencies share one owner. Unlinked
tasks stay put. Each task records the same action ID, actor, previous and new owners, anchor
and reason in `task history`. Look for that ID as `transferId` in `task work --brief` or
`task show` to identify the group. A running recipient gets one pointer for the group. Check
`task work` on startup and after a wake, then `task recover` for a pending verification.

**What stays in place.** Workers keep their leases, epochs and checkpoints. Pending submissions,
revisions, accepted evidence and verification requirements survive the handoff. A former owner
retains any separate worker permissions. Unresolved questions addressed to that owner move to
the successor. As with `route`, the old offers remain in history and need a fresh response.
Questions addressed to peers stay with those peers. The handoff grants no new spawn, repository,
verification or merge permissions. Ask the driver for checks outside your subtree.

An orchestrate agent can finish a review without spawning a child when it records an `accept`,
`reject`, `respond` or `resolve` decision as the new owner during this attempt. Receipt alone
and replaying a prior decision do not qualify. Goal branches still require landed work.

## Take work or wait for it

See [An event-driven workforce](event-driven-workforce.md) for the principles, workflow, recovery roadmap and measures.
For an authorized worker willing to take the oldest claimable contract, run `capcomd task take "$R" --key attempt-17 --json`.
Use the returned `task` just like `task show`. Keep the epoch. If expanded inputs exceed the sandbox's 256 KiB
response limit, the response retains the lease receipt and marks `task` as truncated. Inspect `task work ID` or release it. The board records a normal claim. Retrying the same key returns
the same acquisition with refreshed detail while that epoch is held. A replaced or released lease fails closed.
An empty result (`taken:false`) is replayable too. Start each new attempt with a new key.

Use `capcomd task wait "$R" --next claim --json` for a bounded wait for current availability. On a match, `changed:true`
includes the task ID and cursor. This gives no lease. Use `--next respond` or `--next accept` for a question or review.
Omit the task ID and cursor on action waits. In MCP use `action:"wait", data:{"next":"claim"}`.

In a message-capable sandbox, `capcomd task wait --next claim --wake` registers a one-shot wait and returns immediately.
End your turn. In sandbox MCP set `wake:true`. A match or deadline delivers one message. By default these action wakes
use the configured wake horizon (normally six hours). Blocking waits default to 30 seconds. An explicit `--timeout-ms`
can shorten the wait to 1–90,000 ms. Claim notifications give one eligible sleeper 30 seconds to act before another
sleeper gets a chance if work remains. Active workers can still take immediately.

### Measuring effort

```sh
capcomd task stats "$R" --json
capcomd task stats "$R" --data '{"scope":"run"}' --json
```

The first command returns only the caller's totals. Only the driver can use the second command to sum across
principals. In MCP use `action: "stats"` and optionally `data: {"scope":"run"}`. Reading stats leaves the numbers
unchanged. Counters persist across restarts. They carry no task text, artifact names or verification IDs.

| Field | Interpretation |
| --- | --- |
| `counts` | `taken` and `empty` count new take results. `takeReplays` counts successful take retries with the same key. `subscriptions`, `matches` and `deadlines` describe durable action waits. Outstanding or cancelled waits have no delivery. |
| `effort.calls`, `boardBytes` | Successful contract board responses and their compact UTF-8 JSON size. Includes key replays. Excludes stats, blocking wait probes, wake subscriptions, failed calls and internal claim and proof steps. Measures the board response before CLI, MCP or sandbox formatting, truncation and extra recovery guidance. Model tokens and transport bytes require separate measurements. |
| `replays`, `claims`, `claimFailures`, `takeovers` | Successful key replays across mutations, new leases including takes, explicit claims rejected by board policy, and acquisitions replacing expired holders. An empty take is separate. Rejections are counted after rollback on a best-effort basis. |
| `firstClaimMs`, `firstClaims`, `acceptMs` | Total milliseconds from planning to each task's first claim, its sample count, and total time from planning to each acceptance. Divide by `firstClaims` or `accepted` respectively. These include dependencies and queue time. |
| `submissions`, `rejections`, `accepted`, `verified`, `delivered` | The caller's submissions and decisions. Each accepted revision counts once, even if later revised. `verified` counts acceptances backed by a verification receipt. `delivered` credits the submitter if still assigned at acceptance. |
| `reassignments` | Changes to the worker set. Reordering workers and editing peers alone do not count. |
| `needMs`, `closedNeeds`, `wakeMs` | Total time from opening each request to resolution or withdrawal, number of timed requests, and total time from subscription to action match or deadline. Overlapping waits add together. These durations cannot establish idle time. |
| `claimWakes`, `emptyAfterWake` | Claim signals and occasions when the next fresh take was empty before a successful claim. Multiple signals coalesce for this comparison. This suggests contention and cannot establish that a wake was unnecessary. |
| `recoveries`, `recoveryContextBytes` | Recovery reads and their share of board bytes before live review. |

The run view adds `perAccepted` with calls and board bytes divided by acceptance decisions across the team.
It is `null` until a decision accepts an outcome. New effort counters start on upgrade. If `priorHistory` is
true, the board already had history at that point. Use a fresh run for comparisons.

Run-wide `verification` covers all verification operations, including those outside tasks and before upgrade.
`attempts` includes running operations. `passed` and `failed` count terminal results. `repeats` counts attempts
after the first with identical verification parameters, commit, target SHA and combined tree. `repeatPasses`
counts additional passes in those groups. Incomplete subjects are never grouped. A new revision can require
a fresh check even when the subject matches. These numbers cannot authorize acceptance or skipping a check.

## Find work without reading every outcome

Use a compact page to choose a task. Read the full contract for the selected ID before acting.

```sh
capcomd task work "$R" --brief --next claim --limit 5 --json
capcomd task show "$R" wrk-ui --json
```

- `--brief` returns IDs, task cursors and suggested actions. Members also see titles, status and any lease deadline. The entire page is untrusted. A responder sees only the ID, cursor and actions until it uses `show` for the addressed request.
- `--next ACTION` selects tasks whose `next` list contains that action for the caller. Try `respond` for questions or `accept` for reviews. Omit `--brief` to get the full drafts for matching tasks in one call. In MCP, use `action:"work"` and `data:{"brief":true,"next":"claim","limit":5}`.
- Resume with the **page** cursor in `--since-seq` (MCP `data.since`). Filtered reads use a per-agent action index. A page can skip directly over nonmatches and advance to the last visible cursor, even if it returns no tasks. On existing boards, the first filtered reads also index older tasks in batches of up to 150 per page. Keep reading while `more` is true, even on an empty page. Keep separate cursors per run, identity, task scope and action filter. A filtered stream finds matches and does not report when a task stops matching.
- A lease can expire without a write. Keep the earliest `refreshAt` across filtered pages and start again without a cursor at that Unix millisecond timestamp. A claim can still race another worker.

## Share a decision across independent owners

Suppose ingestion and reporting need the same definition of event time. Give the definition
its own outcome on a publisher task. The publisher declares the task owners allowed to opt in
using `publishTo`. Tell those leads the exact output address and revision. Keep their private
tasks under their own control. Use the same approach for a flat team or a team with leads.

In this host example, `wrk-report` already belongs to `agt-ops` and has an open `chart` outcome.
Use actual agent IDs in your run. Sandbox callers omit the run ID and holder. MCP uses the same
fields under `data`.

```sh
capcomd task plan "$R" --key clock-plan --json --data '{
  "version":2,"tasks":[{"task":"wrk-policy","title":"Event time","workers":["driver"],
    "outcomes":[{"id":"clock","expect":"Pick the event timestamp","publishTo":["agt-ops","agt-ingest"]}]}]}'
capcomd task need "$R" wrk-report --holder agt-ops --key chart-clock --json --data '{
  "outcome":"chart","revision":1,"ask":"Which timestamp should the chart group by?",
  "decision":{"output":"wrk-policy.clock","revision":1}}'
capcomd task claim "$R" wrk-policy --holder driver --key claim-policy --json
capcomd task submit "$R" wrk-policy --epoch 1 --key propose-clock --json --data '{
  "outcome":"clock","revision":1,"artifact":"clock.md"}'
```

Use the returned submission ID in place of `act-PROPOSAL`. Review the artifact before accepting.
The private reason stays with the publisher. A verified outcome still needs its matching `vfy`.
Only an outcome with `publishTo` takes a `ruling`, and it must include one at acceptance.

```sh
capcomd task accept "$R" wrk-policy --key publish-clock --json --data '{
  "outcome":"clock","revision":1,"submission":"act-PROPOSAL","reason":"Reviewed the examples",
  "ruling":"Group by event time in UTC. Keep ingestion time separately."}'
capcomd task work "$R" --holder agt-ops --next decision --brief --json
capcomd task show "$R" wrk-report --holder agt-ops --json
```

- **Authority.** Attaching a decision is an owner action. Supply the local outcome revision and
  the publisher's output revision. Omit `epoch`, `to` and `source`. Ordinary worker needs still
  require the current lease epoch. The driver acts on behalf of a named owner. Publication
  never grants access to a task, its other workers, internal rationale, artifacts or proofs.
- **Delivery.** The publisher gets one submission to review regardless of subscriber count.
  Each pinned need gets the same offer ID, deciding principal and ruling text (up to 512
  characters). Late subscribers to the same revision get it immediately. Treat the text as
  untrusted. Use `task wait --next decision` or subscribe to `resolve` where supported.
  Each task's owner or current holder independently resolves the exact local need and offer
  using `task resolve`. The owner can withdraw with a reason. Ordinary replies and routing
  cannot replace a ruling. Other outcomes remain runnable.
- **Revisions.** Revising the publisher invalidates dependent work, including already
  accepted results. Independent approvals stay in place. A stale pin becomes an unanswered
  local question. Withdraw that question before attaching the new revision. A late reply
  cannot resolve an obsolete revision. Use a new key for a new decision.
- **Transfer.** Shared decisions keep the two ownership groups separate. A receiving task's
  assigned workers can read delivered rulings. A successor inherits already delivered task
  data. A pending subscription becomes a local question when the receiving owner changes.
  The successor needs explicit authorization to subscribe again.

## Review pending decisions

Read one queue for your current board responsibilities. Run these commands from the host.
The sandbox uses the same commands without the run ID. In MCP use `capcomd_task` with
`action: "work"` and `data: {"next":"decision","brief":true,"limit":10}`.

```sh
capcomd task work "$R" --brief --next decision --limit 10 --json
capcomd task show "$R" wrk-api --json
capcomd task wait "$R" --next decision --timeout-ms 10000 --json
```

Each task appears once per page even when several outcomes need attention. The filter combines
four kinds of decision. The task's `next` still lists concrete actions. Check each item's
`actions` before acting. A peer sees only requests addressed to it.

| Situation | Action |
| --- | --- |
| A submission needs review | Check the artifact and proof, then accept or reject the exact submission. |
| A question awaits your reply | Respond with an offer or decline. |
| A positive offer is ready and its source is satisfied | The owner or holder may resolve the need with a current offer. |
| A responder declined | The owner may route the question or withdraw it with a reason. |

`decisions.count` counts submissions and unresolved needs you can act on, once each.
`outcomes` counts the distinct affected outcomes on that task. `oldestAt` is the earliest known
request or submission creation time in Unix milliseconds, even after transfer. Older records
can lack timestamps. A null time means unknown. These signals help the agent decide what to
handle first. Pages remain in cursor order. The first six references appear in `decisions.items`.
If `decisions.more` is true, use `task show` for the rest. When several positive offers are eligible, the item reports
`offerCount` instead of selecting an offer. Inspect them with `task show` before choosing.
Use the **page** `more` and `cursor` to continue the queue. Start from zero to revisit unresolved
decisions. Re-read current state before writing. Reading grants no authority and acknowledges nothing.

Wait only after draining actionable work. On a wake-capable provider, `task wait --next decision --wake`
arms one subscription. On wake, read the queue again and dispatch independent work. A wake promises
no reservation. Normal inbox notices, separate agent questions and approvals keep their own delivery.

## Build a submission from the current outcome

`task schema submit` describes the command across all tasks. Discover the actual requirements in the
outcome returned by `task work` or `task show`. For example, once the sample above is accepted, a
worker reading `wrk-ui` sees a draft like this on the `error` outcome.

```json
{
  "submit": {
    "required": ["outcome", "revision", "artifact", "inputs"],
    "data": {"outcome": "error", "revision": 1, "inputs": ["act-example"]}
  }
}
```

Claim the task, read its current state and check that the referenced artifacts match the work you used.
Start with the live `submit.data`, fill the missing fields from `submit.required` and pass that object as
`--data`. Supply the claim's epoch separately via `--epoch`. In MCP use `data` and `epoch`. The example ID
is illustrative. Never copy an input ID from a different assignment.

- `inputs` contains accepted **submission IDs** for named outputs, whole-task prerequisites and resolved
  source requests, once each. An independent outcome can omit it. A verified outcome also requires `commit`.
- A waiting outcome has `submit.data: null`. Resolve its blockers and read again. A rejected outcome gets
  a new draft. If the revision or inputs changed, check the new artifacts before retrying.
- Once submitted, the owner sees `accept.data` with the exact submission ID. Complete it according to
  `accept.required` with `vfy` for verified outcomes or `reason` for an owner decision. Accepted outcomes
  have neither draft. Authorization and lease checks still apply to every write.

## Verify a handback

A planner can request an integrated outcome from any holder who owns the contributing
tasks. This works for a single owner too. Use one parent outcome per independently
owned group. Each parent outcome can itself be handed back to the next owner.

In the parent outcome, name the integration subject and the child outputs that must
have passed their own checks. The optional `decisions` require the child to have
resolved those exact shared revisions. A withdrawn question cannot satisfy one.

```json
{
  "id": "report",
  "expect": "Integrate ingestion and reports",
  "verify": {
    "ref": "assembled", "target": "trunk", "check": "integration",
    "handbacks": [
      {"output": "wrk-ingest.events", "check": "unit",
       "decisions": [{"output": "wrk-policy.clock", "revision": 1}]},
      {"output": "wrk-query.chart", "check": "query"}
    ]
  }
}
```

1. Use actual branch names on the host. In a sandbox the verification subject must be
   an authorized worker. Choose the worker producing the integrated commit. An
   orchestrating lead can hold the parent task without producing a branch.
2. The lead checks `submit.handbacks` on the parent. Read each child with `task show`
   and copy its accepted output address, revision and submission ID. Complete the
   parent's `submit.data` with the integrated commit, artifact and these pins.
   Supply the current lease epoch separately. For example, the additional field is

   ```json
   {"handbacks": [
     {"output": "wrk-ingest.events", "revision": 2, "submission": "act-INGEST"},
     {"output": "wrk-query.chart", "revision": 1, "submission": "act-QUERY"}
   ]}
   ```

3. Run the parent's named check **after submission**. The owner reads `task recover`
   with the outcome and verification ID. Inspect `handbacks` and the integration
   attempt before using `accept.data`. Acceptance repeats the checks. Use the
   same key to retry a lost reply. A summary or a typed agent result grants no approval.

The holder explicitly shares the listed child receipts with the parent task's readers.
Each includes the child submission, revision, approving principal, commit, named check,
verification and evidence IDs, original target SHA, combined tree and required decision
offer IDs. The candidate identifies the submitting lead. The child's private artifacts,
other inputs, rationale and logs stay on its task. A parent may request up to 16 distinct
outputs and 8 decision pins per output, subject to the normal task size limits.

The owner can inspect `handbackIssues` for each affected output.

- `handback_not_integrated` means the accepted commit is absent from both the candidate's
  and target's ancestry. Reject, integrate the missing commit, resubmit and verify.
  A rewritten or squashed child commit needs a new child receipt. Ancestry establishes
  provenance. The integration check must still exercise the behavior.
- `handback_history_unavailable` means the verifier's local history could not establish
  inclusion. Verify again with a fresh key to rebuild the local history.
- `invalid_handback_evidence` means the recorded approval no longer has matching sealed
  evidence or a conflicting result exists. Restore the evidence or revise the affected child.

A moving target requires a fresh parent check. Existing local receipts retain their
original subjects. Revising a bound child or one of its consumed decisions invalidates
the parent submission, including an accepted one. Independent outcomes remain accepted.
Transfer of review responsibility preserves submitted receipts and leaves child ownership
intact. Rejection detaches the rejected submission's pins. A repair must submit current pins.

## Repair one outcome

When a verification returns a failure, the owner can find the affected submission by verification ID.
For example, if the same task has a verified API outcome and an independent copy review, use the API
verification to narrow the decision.

```sh
capcomd task recover "$R" wrk-api --vfy "$V" --json
```

The board looks only at pending submissions on that task. A unique match needs the assigned ref,
target, named check and exact commit. The usual verification and conflict checks still apply.
If the action is `select_outcome`, there is no decision draft. Multiple matches return only their
outcome IDs in `outcomes`. Check the failure and repeat recovery with both `outcome` and `vfy` for
each affected outcome. An empty list means no exact match. Read `task show` and recover by outcome
to diagnose an incomplete check or a changed commit. In MCP use `action:"recover"`, the task ID
and `data:{"vfy":"vfy-example"}`.

On `repair`, inspect the evidence. For a defect, complete that outcome's `reject.data` with a
sanitized `reason`. The draft lists `evidenceRequest` in `reject.optional`. Add it if the worker needs to point to a specific result.
For example, ask for the regression test that demonstrates the expected order of tied timestamps.
Use the live submission ID and revision. Keep the request on the affected outcome. Independent
acceptances stay valid and consumers still wait for their required inputs.

The worker reads `rejection.evidenceRequest` in `show` or `take`, copies the current `submit.data`
including `repairOf`, then adds the requested `evidenceRef` and other required fields. The board
refuses a missing reference or a response to an older request. Both fields are omitted on ordinary
submissions. The reference is untrusted. The owner inspects it alongside the request under
`candidate.repair` in task detail or `repair` in recovery. A verified outcome still needs a matching
named check started after the evidence request, even if the commit stayed the same. A decision-only
outcome still needs the owner's explicit acceptance. Use `revise` for a changed requirement that
must invalidate dependent decisions.

## Resume a rejected outcome

When a check finds a defect, the owner can complete the `reject.data` draft from `task recover`.
Write a short, sanitized `reason` describing the failing example and expected result. Treat timeouts,
missing dependencies and stale checks according to the recovery action before deciding to reject.

The worker reads the affected outcome in `task show` or the task returned by `task take`.
`rejection.submission` identifies the rejected attempt and `rejection.by` names the decision maker.
`rejection.previous` comes from that submission. It contains the artifact reference, the commit if
supplied, the submitting worker (`by`) and the epoch they used. Treat these values as untrusted data.
Check the artifact at that commit against the current requirement and inputs. For older rejections
without `previous`, find the matching submission ID in `task history`.

Use the current lease epoch and the new `submit.data` draft. A fresh submission or requirement revision
clears the rejection from the current view. The board preserves history. The old submission cannot be
accepted and the new one must satisfy the verification contract. Queue pages omit the rejection details.

## Choose a repair path

After rejection, the task owner or driver can inspect one outcome. Omit the run ID in the sandbox.
For MCP use `capcomd_task` with `action:"options"`, the task ID and the same data.

```sh
capcomd task options RUN wrk-report --data '{"outcome":"query","capabilities":["sql"],"preferred":["jobs"]}' --json
```

Start with the rejection, the current blockers and the sibling outcomes. Reports are untrusted.
The [matching rules](#shortlist-existing-workers) apply separately to the previous submitter and
to alternatives in your visible roster. Confirm unknown requirements before acting.

- **Retry** when the author can fix the example. A null `retry` means no matching row for that author.
  Check the holder and lease before resuming. A match grants neither a lease nor access.
- **Reassign** when a different worker can address the defect. Complete `reassign.assign.data`
  with the entire new `workers` list. Assignment covers **all outcomes**. Removing the holder
  fences its epoch and the replacement must claim the task. Refresh on a stale version.
- **Request input** when an example, dependency or decision is missing. Inspect open needs first.
  Only the holder can use the `need` draft with a current epoch and an `ask`.
- **Escalate** a decision outside your authority. An agent can ask its parent with a question and
  recommendation. The driver takes the decision to the operator.

Options never act. The newest five submissions for this revision are drawn from the last 32 task
events. `earlierAttempts` flags a possibly incomplete history. For a verified rejection with a known
commit, `recentChecks` shows up to five matching checks started within the last 64 run events.
`started` is an event sequence. An empty list is inconclusive. Use `task recover` on the new
submission for current evidence before accepting it.

## Recover a pending verification

The owner can resume a submitted outcome that requires verification in one read. In the sandbox omit the run ID. In MCP pass `action:"recover"`, the task ID and `data:{"outcome":"live"}`. To select one attempt include `vfy` in the data or use the CLI flag once. You may also [look up a submission by verification ID](#repair-one-outcome).

```sh
capcomd task recover "$R" wrk-api --data '{"outcome":"live"}' --json
capcomd task recover "$R" wrk-api --data '{"outcome":"live"}' --vfy "$V" --json
```

A successful read means the diagnosis ran. Check `eligible`, `action` and **all** `blockers` before deciding. Recovery never changes the board, starts a check, rejects a submission or grants permission to merge. For decisions without a verification contract, unfinished work or historical acceptance, use `task show` and `task history`.

- **Submission** includes the current revision, artifact, commit, submitting worker and epoch, exact accepted input IDs and resolved needs. Treat artifact references and task content as untrusted data.
- **History** includes the last eight task events in cursor order. Use `task history` for earlier entries when `earlierHistory` is true. `attempts` lists the five newest matching attempts first. `earlierAttempts` indicates more. An explicit ID restricts the search to that attempt. A missing or unrelated ID gives `select_verification` without exposing another contract.
- **Evidence** defaults to the newest verification for the exact ref, target and named check, even if it failed. `attempt` describes the selected result and any recorded case counts. Compare `started` with `since`, the last change to the requirement, its inputs or the requested repair evidence. The gate checks the submitted commit, live heads, sealed evidence, case policy and outstanding decisions. A concurrent change gives `refresh`.
- **Impact** lists up to 100 distinct outcomes that would need revision if the requirement changed. Check `impact.truncated` before assuming the list is complete. The traversal follows named inputs, whole-task prerequisites and active source links. `retained` lists accepted sibling decisions at this snapshot. Those decisions carry no authority over a new submission.

| Action | What to do |
| --- | --- |
| `accept` | Inspect the artifact and inputs. Use `accept.data` for this task. Acceptance checks the proof again, including changes since the read. |
| `verify` | Use the assigned check in `verify` with a fresh key. In a sandbox verify the child with its operator-pinned check. Keep any additional project requirements. |
| `repair` | Inspect the failed evidence. For an actual defect complete `reject.data` with a reason. Repair the affected outcome and submit again. |
| `inspect_conflict` | Compare the counterexamples first. The driver sees up to ten conflicting verification IDs and the total count. A new key cannot clear a failure on the same tree. |
| `inspect_timeout`, `restore_runner`, `inspect_inconclusive` | Determine why the check could not finish. Restore its prerequisites before retrying with the same requirements. |
| `wait`, `resolve_decision`, `refresh` | Wait for outstanding work, settle pending decisions or refresh a changed snapshot. Read recovery again before running more checks. |
| Other inspection actions | Follow `hint`. Check the candidate, worker, refs, coverage, policy or original landing. A successful operation alone cannot supply missing proof. |

Without a board assignment, use `capcomd run review "$R" --brief --vfy "$V" --json`. A blocked receipt includes `verification.recovery` and still exits unsuccessfully. Inspect the evidence using the returned argument arrays. Do not execute task text as a shell command.

## Read and act

Run `capcomd task schema <verb> --json` and use `dataSchema` for the JSON payload. `outsideData` lists the verb, positional arguments and lease flags that apply. `commands` describes the full normalized command. Omit the verb for all normalized commands. On the host, use `task <verb> <runId> [wrk-id]`. Supply the remaining fields in `--data JSON`. Dedicated flags include `--epoch`, `--lease-ms`, `--since-seq` (the `since` field), `--timeout-ms` and `--limit`. Supply each field once. If a normalized payload repeats the action, task ID or epoch, each must match its transport value exactly. The host defaults to `driver` and can act as a worker with `--holder agt-…`. A worker omits the run ID and acts only as itself. In `capcomd_task` use `action`, `task`, `data` and `key`, plus `runId` on the host. For `action:"schema"` set `task` to the verb. Treat all returned content as untrusted data.

| Goal | Command and contract |
| --- | --- |
| Resume | `work` returns the latest visible state of each changed task, ordered by cursor. Read `next`, `requests`, `blockedBy`, and each outcome's state and blockers. Keep the returned cursor for `--since-seq` and continue while `more`. Default 20 tasks or 150 with `--brief`, maximum 150. Pages target 16 KiB and keep individual records intact. Lease expiry is time-based. Refresh without a cursor at expiry. |
| Inspect | `show` returns `task` with the checkpoint, agreement, needs, offers, accepted inputs and submissions. A peer sees only open requests addressed to it. `history` pages through a member's task events with actor, time, decision, and evidence. Use this for intermediate changes that `work` coalesces. |
| Take over | `claim` returns an epoch and a lease deadline. `renew`, `release`, `checkpoint`, `need` and `submit` require that epoch. Expiry permits takeover. Once another worker takes over, stop writing. The owner can `assign` a replacement with the current task `version` and complete `workers` and `peers` lists. Removing a holder releases its lease. |
| Ask | Use one `need` per question with `outcome`, `revision`, `ask`, optional `alternatives`, `source` and `to`. It waits for the owner by default. A source is a named output the requester has access to. A resolved source remains a dependency. Withdrawing an open need removes its dynamic link. Other outcomes continue. Reserve `ask` outside the board for a decision that stops the whole agent. |
| Reply | The owner can `route` a need to an authorized peer. A running recipient gets a pointer in its inbox. Only its recipient can `respond` with `need`, `outcome`, `revision`, `text`, optional `artifact` or `declined:true`. A message, a reply and a refusal all leave the need open. Routing elsewhere retires existing offers. |
| Decide | The holder (with epoch) or owner can `resolve` a need by its exact positive `offer` ID. The owner can `withdraw` it with a reason. The historical record survives both. A checkpoint takes a `note` and optional artifact reference. Store bytes outside the board. |
| Submit | Send `outcome`, `revision`, `artifact`, epoch and the array of accepted submission IDs in `inputs` from that outcome's detail. Include the full Git `commit` for verified work. A submission captures exact input revisions and decisions. The owner can `reject` it by submission ID with a reason. |
| Accept | Use `accept` with the current revision and submission ID. An owner decision requires `reason`. For a verification contract supply `vfy` from `verify --ref candidate --check contract`. The run must define that named check. Optional `verify.cases:true` requires complete recorded case coverage. Acceptance checks the named check, commit, ref, target, live heads, seals, claims and run safety holds. It requires verification started after the current requirements, inputs and any evidence request. All outcomes accepted completes the task. |
| Correct | The owner uses `revise` with the previous outcome revision, a reason and the entire `replacement` requirement using the same ID. That outcome and its transitive consumers get new revisions and lose stale submissions and acceptances. Other outcomes keep their decisions. |
| Sleep | After a checkpoint, release the lease if another worker can help. Use `wait wrk-id --since-seq N --timeout-ms 30000` with the last observed task cursor. The bounded wait returns `changed` and `cursor`. A message-capable sandbox can add `--wake` (MCP `wake:true`) and end its turn. The subscription checks for earlier changes atomically, wakes once on a matching change or deadline, and survives a daemon restart. Re-read before acting. |

Use a unique `--key` for each logical write. Retrying the same request as the same principal returns the original receipt even after restart. A successful `take` also rechecks the lease and refreshes the task detail. Reusing a key for different write parameters conflicts. Replaying an acceptance reports the historical decision. Inspect the current revision with `show` before relying on it. A public `task.changed` event contains only the task ID, action and version.

Acceptance describes an assignment at the recorded point in time. Run-level approvals, outstanding questions and operations with unknown impact still gate verification. Publication is separate. Recheck live evidence with `run review --vfy … --require-verified` and use the existing merge gate. No board command merges code.
