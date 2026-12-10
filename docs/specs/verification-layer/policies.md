# Policies: what gates which change

Status: proposed. Read [model.md](model.md) first.

## 1. What exists (observed)

- A project's checks are named commands under `run.checks` in `.capcomd/config.json`
  `[repo src/config/store.ts:18]`; a run records them at start under the kv key `_checks`
  `[repo src/primitives/ops.ts:123]`. Changing the project config does not reach a run in flight `[friction]`.
- The repository's test command is read from `.capcomd.json` **at the target tree**, not from the branch under
  test `[repo src/merge/config.ts:90]`.
- An agent cannot set the checks or choose its reviewer `[repo src/primitives/ops.ts:1928]`.
- A change note carries `Kind: feature | fix | breaking` `[repo changes/README.md:24]`; this is a capcomd
  repository convention, not a product feature.
- The reviewer is the run's `reviewer` profile `[repo src/config/store.ts:18]`; no reviewer means the checks
  decide alone `[repo src/plugins/gate-reviewer/index.ts:198]`.

So the existing design already holds the rule this file generalizes: **what judges a change is set by the
operator and read from the base, never from the change.**

## 2. The policy file

One optional file per project: `.capcomd/verify.json`. It is read **once, at run start, from the run's base
commit**, and pinned for the run in the kv next to the checks (`_policy`, operator-only like `_checks`
`[repo src/primitives/ops.ts:123]`). Not from the target tip at verify time: in a goal run the target is the
goal branch, which the run's own agents land on without an approval `[repo src/primitives/ops.ts:153]`, so a
first worker could loosen the policy for the rest. A change to the file inside a run changes nothing for that
run and is a protected path (§5). Absent file = the built-in default policy (§7).

```jsonc
// proposed; .capcomd/verify.json
{
  "version": 1,
  "mode": "shadow",                       // "shadow" computes and reports; "enforce" gates. Default "shadow".
  "testGlobs": ["tests/**", "**/*.test.ts", "apps/menubar/**/Tests/**", "e2e/**/*.e2e.ts"],
  "protected": [".capcomd/verify.json", "**/__snapshots__/**", "e2e/**/baselines/**", "tests/replays/**"],
  "kinds": {                              // how a change gets its kinds (§3)
    "fix":      { "note": "changes/*.md", "match": "^Kind: fix" },
    "feature":  { "note": "changes/*.md", "match": "^Kind: (feature|breaking)" },
    "ui":       { "paths": ["apps/menubar/**"] },
    "contract": { "paths": ["src/api/contract.ts", "openapi/**", "docs/events.md", "packages/plugin/src/**"] },
    "tests-only": { "onlyPaths": ["tests/**"] }
  },
  "rules": [
    { "id": "always",   "when": {},                    "require": [ { "claim": "checks_pass", "key": "unit", "strengths": ["reproduced"] },
                                                                     { "claim": "tests_not_weakened", "strengths": ["reproduced"] } ] },
    { "id": "fix",      "when": { "kinds": ["fix"] },  "require": [ { "claim": "fails_without_change", "strengths": ["reproduced", "discriminating"] } ] },
    { "id": "contract", "when": { "kinds": ["contract"] }, "require": [ { "claim": "checks_pass", "key": "contract-drift", "strengths": ["reproduced"] } ] },
    { "id": "ui",       "when": { "kinds": ["ui"] },   "require": [ { "claim": "behavior_observed", "strengths": ["reproduced"], "fidelity": ["real", "logical"] } ],
                                                       "advise":  [ { "claim": "accepted_by_person" } ] },
    { "id": "review",   "when": { "minChangedLines": 1 }, "require": [ { "claim": "accepted_by_judge", "strengths": ["independent"] } ] }
    // with one agent login there is no second family: set "sameFamilyOk": true, or drop the strength
  ],
  "scope": { "deny": [".github/**", "LICENSE"] },     // paths no agent change may touch; verifier-interface.md §4.2
  "narrow": { "unit": "^bun test --isolate [\\w./-]+( [\\w./-]+)*$" },   // §3: allowed narrowings of a check
  "inconclusive": { "retry": 1, "then": "hold" },     // §4
  "baseline": "blocking",                            // "blocking" | "background" | "off"; environments.md §4.2
  "baselineRed": "ask",                              // "ask" | "compare" | "refuse"; environments.md §4.2
  "goalIntegration": "advisory",                     // "required" | "advisory" | "off"; §11
  "kindRequired": false,                             // §3: a worker spawn must declare --kind
  "sameFamilyOk": false,                             // independence-and-threats.md §3, rule I3
  "holdOnInvariant": [],                             // trace-invariants.md §7
  "budgets": { "perVerificationUsd": 2, "perVerificationMinutes": 30 }
}
```

A requirement is `{ claim, key?, strengths?, fidelity?, fresh?, place? }`:

- `strengths`: every listed strength must be in the claim's verdict ([model.md](model.md) §5).
- `fidelity`: allowed values of the passing evidence's `fidelity` ([environments.md](environments.md) §5).
- `fresh: true`: evidence may not be reused by fingerprint.
- `place`: allowed places (`["docker", "boxd"]`), for a claim that needs a real boundary between the author and
  the verifier ([independence-and-threats.md](independence-and-threats.md) §2).

`advise` has the same shape. Advisory claims are run and reported; they never block and never stop the pipeline.

## 3. Change kinds

A change has a **set** of kinds. They come from three places, and the set is their union:

1. **Derived from the diff** by the policy's `kinds` table: `paths` (any changed path matches), `onlyPaths`
   (every changed path matches), `note` + `match` (a file added by the diff under `note` has a line matching).
2. **Declared by the planner** at spawn: `capcomd spawn … --kind fix` (repeatable), recorded in the task.
3. **Declared by the task's claims**: a `fails_without_change` claim implies `fix` semantics for that claim only.

Monotone rule: a declaration can add kinds and therefore requirements. Nothing an agent declares removes a kind
the diff derives. An agent that calls a UI change "refactor" still gets the `ui` rule because the paths say so.

A kind derived from a file the author writes (the change note) is the author's word: a worker can call a fix
a feature. The planner's declaration at spawn is made before the work and by another agent, so a project that
cares sets `"kindRequired": true`: a spawn of a worker without `--kind` is refused. The `fix` rule then does
not depend on what the worker writes.

When no rule's `when` matches beyond `always`, the decision line says `kinds: none derived` so a reader sees the
policy had nothing specific to ask. That is a signal to improve the `kinds` table, not a failure.

Narrowed commands: a `fails_without_change` claim names a command. It must be either an operator check verbatim
or match a `narrow` pattern the policy lists for a check, for example
`"narrow": { "unit": "^bun test --isolate [\\w./-]+( [\\w./-]+)*$" }`. This lets a worker prove red-green with
one test file without letting it choose an arbitrary command to be judged by.

## 4. The decision (normative)

Input: the claim verdicts for one subject ([model.md](model.md) §7), the policy, the relying party (`merge` in
v1). Output: `{ verdict, policy, mode, reasons }`.

1. Collect requirements from every rule whose `when` matches the change's kinds, paths and size.
2. For each requirement find the claim verdict with that kind and key. No such claim → the kernel adds the claim
   with origin `policy` before the pipeline runs, so this cannot happen after a full run; if it does, treat as
   `not_run`.
3. A requirement is **met** when the verdict is `pass` and has every required strength, fidelity and place.
4. A requirement is **failed** when the verdict is `fail`. A failed `tests_not_weakened` or `scope_respected`
   is **overridden**, and counts as met with the reason `overridden by <evidenceId>`, when `accepted_by_person`
   passes for the same tree, or (except for the paths in §5 that only a person may approve) an `independent`
   judge verdict lists that claim as holding and cites the verifier's finding. It is **waived** when the verdict is
   `not_run/waived` (§10): it does not block, and its waiver id goes into `Decision.waivers`.
5. Otherwise it is **open** (`inconclusive`, any other `not_run`, or `pass` lacking a strength).
6. Verdict:
   - any failed → `deny`;
   - else any open → after the policy's `inconclusive.retry` attempts, `inconclusive.then`:
     `"hold"` (default: park for a person, with the open requirements and their causes),
     `"deny"`, or `"allow_with_note"` (only valid in the `advise` list; the kernel rejects it under `require`);
   - else `allow`.
7. `reasons`: one line per failed or open requirement: `<rule id>: <claim> <outcome>/<cause> — <summary> (<evidenceId>)`.

`mode: "shadow"`: the decision is computed, recorded and shown, and the verification's `state` is decided as
today (checks AND judges `[repo src/primitives/ops.ts:2133]`). `mode: "enforce"`: `state` is `passed` only for
`allow`. `hold` parks the **verification** with an approval of a new kind, `verification`, modeled on the
merge hold `[repo docs/spec/plugin-api.md:1016]` (that one belongs to a merge and goal merges never park, so
it cannot be reused as it is). A person's approval is recorded as `accepted_by_person` evidence, satisfies
only the listed open requirements for that tree, and turns the verification `passed`.

An open requirement never becomes `allow` by itself. This is the rule beta.1 broke: reports listed items as
unverified and the PRs were merged `[memory verification-loop-failure-beta1]`.

## 5. Protected paths

A diff that changes a file matching `protected` gets one extra requirement, whatever its kinds:
`accepted_by_person`, or `accepted_by_judge` with `independent` whose reason for that claim names the file.
For the policy file itself and `.capcomd.json` there is no judge alternative: only a person, through an
approval that needs the `approve` scope. In shadow mode the requirement is reported, not enforced; a project
that lets agents land on a goal branch should enforce at least this rule (`"enforceProtected": true`, honored
even in shadow). The
`test-integrity` verifier reports the paths ([verifier-interface.md](verifier-interface.md) §4.5).

Default protected set when the policy names none: `.capcomd/verify.json`, `.capcomd.json`, and files matching
`**/__snapshots__/**`. `[believed]` GitHub applies the same idea to branch rules and code owners: the rules that
gate a change are not taken from the change `[src:github-protected]`.

## 6. Verifier maturity and the reliability record

A new verifier, or a flaky one, must not block merges on its first day. Each verifier has a maturity:

| Maturity | Effect on a requirement it serves |
|---|---|
| `experimental` | its claims are forced to advisory, whatever the policy says |
| `soak` | advisory, and its disagreement with the final human-accepted result is counted |
| `blocking` | may satisfy `require` |

Promotion from `soak` to `blocking` needs, per project: at least 30 recorded runs, an inconclusive rate under
5%, and no `flaky` verdict in the last 20. A person promotes it (`capcomd verifier promote <name>`); the daemon
only reports eligibility. Orca keeps a gate at "soak" until 100 runs and 14 days `[src:orca]`; the idea is
copied, the numbers are smaller because one project has fewer runs ([open-questions.md](open-questions.md) Q5).

The **reliability record** is derived from evidence, per project and verifier (and per test id where a verifier
reports them): last 50 outcomes, `flakeRate` (verifications whose attempts disagreed, over those 50),
inconclusive causes, median duration, and the verifier's effective maturity. Stored at
`<state>/evidence/reliability/<project>.json`, rebuilt from `records.ndjson` when missing.

**Quarantine**: `capcomd verifier quarantine <name>[:<test id>] --owner <who> --expires <date> --reason <text>`.
A quarantined test is run and reported and does not fail `checks_pass`/`no_regression`. A quarantine with no
owner or no expiry is refused; an expired one is ignored and reported in the decision reasons. Muted tests hide
real races, so a quarantine is never open-ended `[src:flaky-github]` `[friction]`.

## 7. Built-in default policy

With no `.capcomd/verify.json`:

```jsonc
{ "version": 1, "mode": "shadow",
  "rules": [
    { "id": "always", "when": {}, "require": [ { "claim": "merges_cleanly" }, { "claim": "checks_pass", "strengths": ["reproduced"] } ],
                                  "advise":  [ { "claim": "tests_not_weakened" }, { "claim": "scope_respected" } ] },
    { "id": "review", "when": { "reviewerConfigured": true }, "require": [ { "claim": "accepted_by_judge" } ] } ] }
```

`checks_pass` without a key means every check the verification would run today. `merges_cleanly` is today's integrate step under a name. In shadow mode this reproduces
today's behavior exactly and adds evidence and advisory verdicts. A project opts in to more by adding the file.
Obligations are opt-in, and only a person makes one blocking; this follows the owner's draft `[friction]`.

## 8. Operator commands

```
capcomd policy show [--project <dir>]          # the effective policy and where each part came from
capcomd policy explain <run> <vfyId>           # the decision: rules matched, requirements, verdicts (same as verify --explain)
capcomd policy check <file>                    # validate a policy file; exit 1 with the first error and its JSON pointer
capcomd run checks <run> <name>=<cmd>          # the documented operator command to change a run's checks; prints old and new
capcomd verifier list | promote <name> | quarantine … | unquarantine …
```

`capcomd run checks` replaces the undocumented `capcomd kv put <run> _checks … --operator` `[friction]`.

## 9. Budgets

`budgets.perVerificationUsd` and `perVerificationMinutes` cap one verification. Verifiers are ordered by stage,
then by declared cost. When the next verifier's declared cost would pass the cap, its claims get
`not_run/budget` and the decision treats them as open. A budget never turns into a pass.

Reported cost of heavy verification is real: the owner's notes cite a task taking about twice as long with an
all-in verification skill set `[friction]`. The default policy therefore requires only what is cheap, and the
expensive claims (`behavior_observed`, a second judge) appear only where a rule names them.

## 10. Waivers and verification debt

Observed: in run 5 the operator narrowed the run's check to `bun run setup && bun run typecheck` because the
host checks environment could not run `test:fast`, then ran the full suites by hand on the combined branch
`[friction]`. Nothing recorded that a gate had been reduced or that a check was owed. A narrowed gate must
never read as a passed gate (class V12).

A **waiver** is a person's recorded decision to let a run proceed without a required claim.

```ts
// proposed
interface Waiver {
  waiverId: string;                 // "wvr-…"
  runId: string;
  by: string;                       // the person (client id of the operator token); never an agent
  at: string;
  claims: Array<{ kind: ClaimKind; key: string }>;   // what is dropped
  why: string;                      // at most 300 characters
  owed: { what: string; recipe: Recipe | null; by: "before_ready" | "before_pr" | "before_release" };
  paidBy: string | null;            // evidenceId of the compensating run; null while open
}
```

Rules:

1. Only a person creates a waiver, with a token that has the `approve` scope: `capcomd verify waive <run> --claim <kind>[:<key>] --why <text>
   --owed <text> [--recipe <command>] [--by before_ready|before_pr|before_release]`. An agent's token is refused. On a
   Full-access host an agent can reach the owner's token like everything else of the owner's
   ([independence-and-threats.md](independence-and-threats.md) §2, R1); the waiver is still recorded with who
   and why, which is what makes a forged one visible.
2. `capcomd run checks <run> <name>=<cmd>` (§8) compares the new command with the project's configured check.
   If it differs, the command refuses without `--waive`, and with it creates a waiver for `checks_pass:<name>`
   whose `owed.recipe` is the original command. Narrowing is a waiver by construction.
3. A waived claim's verdict is `not_run/waived`. The decision may be `allow`, and then carries
   `waivers: [waiverId]`; every place that prints the decision prints `allow (1 waiver: unit; owed before
   ready)`. `Verification.outcome` gains the value `"passed_with_waiver"` (additive); `state` stays `passed`.
4. **Debt.** A run's open waivers are its verification debt. While any waiver with `owed.by: "before_ready"`
   is open, the goal cannot be completed: the goal branch state is `stopped` with reason `verification_debt`,
   and the text lists what is owed. `before_pr` blocks `capcomd pr open` the same way and is written into the
   PR body under "Verification debt" when a person overrides. `before_release` is listed by the release check.
5. **Paying.** `capcomd verify pay <run> <waiverId>` runs `owed.recipe` on the goal branch tip through the
   `command` verifier (under the lock) and, on `pass`, sets `paidBy`. Without a recipe, a person pays with
   `--attest <text>`, recorded as `accepted_by_person` evidence.
6. Waivers appear in `capcomd status`, `peek`, the decision reasons, `evidence list` (as records of verifier
   `waiver`), and the events `verification.waived` and `verification.debt_paid`.

Monitor L13 ([trace-invariants.md](trace-invariants.md) §3) fires if a goal completes with open debt.

## 11. Integration: sibling merges and the whole goal branch

Observed: three branches cut before the first merge conflicted once the others landed; W4's first verify failed
on a merge conflict. Only setup + typecheck gated each merge in run 5; `test:fast` and the scenarios were run by
hand on the combined tree `[friction]`. The checks already run on the branch put on the target as it is now
`[repo src/merge/verify.ts:198]`, and a conflict is its own merge outcome `[repo src/merge/types.ts:73]`, but
it ends the verification as failed.

Two additions:

**`merges_cleanly`**. capcomd, not the worker, does the merge-up: it is the integrate step every verification
already starts with ([verifier-interface.md](verifier-interface.md) §5), recorded as evidence under the name
`merge-up`. Clean → `pass`, and
the later stages test that merged tree (as today). Conflict → `inconclusive/conflict` with the conflicting
files; the pipeline stops; the verification's `outcome` is `inconclusive`, not `failed`; and the kernel opens
one board task for the agent's parent: `merge-up needed: <branch> conflicts with <target> in <files>`. The
strike counter (§4 of [independence-and-threats.md](independence-and-threats.md)) is not advanced. Required in
the default policy.

**Goal integration.** Before a goal is "ready", one verification runs on the **goal branch tip** itself
(`capcomd verify <run> --ref <goal branch>`, started by the kernel when the planner finishes): every
`checks_pass` the policy requires, plus every check a waiver still owes `before_ready`. Its claims have key
`goal:<check>`. A policy sets `"goalIntegration": "required" | "advisory" | "off"` (default `advisory` in
shadow, `required` in enforce). With `required`, a goal whose integration verification is not `allow` is
`stopped` with reason `integration_failed` or `verification_debt`. Monitor L14 guards it.

This is the pass-on-the-combined-tree guarantee a merge queue gives `[src:github-protected]`, taken once at the
end instead of per merge, which is enough while one planner sequences merges onto one goal branch.
