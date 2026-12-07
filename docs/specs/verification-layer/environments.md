# Environment contract

Status: proposed. Read [model.md](model.md) §3 (classes V4 and V6) first.

## 1. What exists (observed)

Read on the goal branch `fix/run-lifecycle-and-trace-findings` at `d9930a3c` (2026-12-07), which holds the
fixes of dogfood run 4. `main` (`672b776d`) is older where the two differ; the differences are named.

- **Host checks** run in a real `git worktree` of the run's clone, created for the check and removed after
  `[branch src/merge/verify.ts:234]`, with the user's `HOME` and `PATH`. On `main` they ran in a `git archive`
  copy with capcomd's agent home, where the owner saw no bun and then 10 tests failing only in that copy
  `[friction]`.
- **VM and container checks** still run on a `git archive` of the tree, with no `.git`
  `[repo src/merge/verify.ts:144]`.
- **A check whose first program is missing** is caught before it runs (`firstProgram`
  `[branch src/merge/verify.ts:124]`, `missingCheckPrograms` `[branch src/merge/verify.ts:161]`); the
  verification's record gets `checks.kind = "environment"` and a `fix` line
  `[branch src/primitives/ops.ts:2149]`. The verification still ends `failed`. A failed dependency install
  (`deps`) gets no kind.
- **At run start**, `capcomd run` on This Mac refuses when a check's program is not on the checks' PATH
  `[branch src/cli/groups/run.ts:112]`. CLI only; not the app, not MCP, not Docker or boxd.
- Preflight checks credentials only `[repo src/core/preflight.ts:29]`.
- A provider declares `isolation: "vm" | "container" | "host"` and other caps
  `[repo packages/plugin/src/seams.ts:21]`. Nothing declares a display, Accessibility or Screen Recording.
- Local places admit a bounded number of agents by memory `[repo src/providers/capacity.ts:30]`. An agent that
  waits stays `pending` and the reason is a log line `[repo src/actors/agent-workflow.ts:137]`.
- The desktop e2e harness has its own pid lock and refuses above a load average of 10
  `[repo e2e/desktop/harness/lock.ts:6]`. A verify's checks take no lock: in run 5 a verify and a worker's
  tests overlapped and the load reached 24 to 40 `[friction]`.
- **The check was never run on the untouched base in the place the verifier uses.** Run 5's first task found
  that the repository's own isolation guard refuses any file under the real `~/.capcomd`, so every host-mode
  agent checkout (`~/.capcomd/host/work/<agent>/repo`) failed `test:fast` with 276 failures; and the project's
  check failed on a clean checkout for want of `bun run setup` `[friction]`. Both were visible before any agent
  had written a line.

This spec adds what that leaves open: one contract for every place and front door, a baseline, an outcome that
is not `failed`, capabilities, a lock on capcomd's own check runs, and fidelity.

## 2. The rule

**Checks run where agents run, in the kind of checkout agents have, with the tools agents have.**

For each place:

| Place | Checkout for verifiers | PATH / HOME | Boundary to the author |
|---|---|---|---|
| This Mac (`host`) | git worktree of the run's clone at the subject tree | the user's | none under Full access ([independence-and-threats.md](independence-and-threats.md) §2) |
| Docker | clone inside a fresh container from the env image | the image's agent home | container |
| boxd | clone inside a fresh VM from the env snapshot | the snapshot's agent home | VM |
| remote machine (future) | as This Mac, on that machine | that user's | none |

`[believed]` Docker and boxd checks use an archive today because a clone needs the repository inside the
machine; the agents' machines already receive the repository through capcomd's mirror
`[repo docs/adr-028-host-mode.md:207]`. Moving VM checks from archive to clone is work package WP-14 and is
flagged as a risk there; until it lands `Evidence.environment.checkout` says `archive` and tests that need
`.git` are a known displaced case.

## 3. The environment record and capabilities

```ts
// proposed
type Capability = "git" | "exec" | "network" | "display" | "accessibility" | "screen_recording" | "docker";

interface EnvironmentRecord {
  envId: string;              // sha256 of the fields below marked *, first 16 hex
  place: string;              // * provider name
  isolation: "vm" | "container" | "host"; // * from the provider's caps
  image: string | null;       // * env snapshot or image id; null on host
  tools: Record<string, string>; // * first program of each check → resolved path + `--version` first line (max 80 chars)
  os: string;                 // * e.g. "darwin 27.0 arm64"
  checkout: "worktree" | "clone" | "archive";
  capabilities: Capability[]; // what the probe found
  load: number | null;        // 1-minute load average at probe time; host only
  probedAt: string;
}
```

`envId` is part of every fingerprint ([evidence-store.md](evidence-store.md) §6): a pass in a VM is not a pass on
This Mac.

A verifier's `needs` ([verifier-interface.md](verifier-interface.md) §2) is checked against `capabilities`
**before** it is planned. A missing capability gives `not_run/unsupported_environment` with the text
`<verifier> needs <capability>; <place> does not provide it`, at no cost. Nothing starts a machine to discover it
cannot work.

Capability probes (each at most 2 s, all read-only):

| Capability | Probe |
|---|---|
| `git`, `exec` | `git --version` in the checkout |
| `network` | the provider's egress allowlist is not empty, or host |
| `docker` | `docker info` answers |
| `display` | host only: a window server session exists (`[assumption]` `launchctl managername` = `Aqua`) |
| `accessibility`, `screen_recording` | host only: the e2e harness's own preflight answers yes `[assumption: the harness exposes such a check; if not, WP-21 adds it]` |

## 4. Probe and baseline

Two steps, at different costs. Both produce evidence records with `claimIds: []` and verifier `probe` or
`baseline`, so they are stored, addressable and replayable like any other.

### 4.1 Probe (always; seconds)

When: at run start, before the first agent is spawned, in the daemon (so the CLI, the app and MCP get it alike),
for every place the run will use.

What: build the `EnvironmentRecord`; for each named check, resolve its first program (the branch's
`firstProgram` logic). On a host place this runs on the host. For Docker and boxd no machine is started for
the probe: `tools` come from what the environment image recorded when it was built `[assumption: the env
build records tool versions; if not, tools is empty and the baseline is what finds a missing tool]`, and
capabilities come from the provider's caps. Emit `env.probed { runId, envId, place, capabilities, missing: string[] }`.

Outcome: any missing program → the run does not start. The error names the program, the check and the fix
command. This generalizes the branch's This-Mac-only CLI refusal to every place and every front door.

### 4.2 Baseline (cached; the cost of one check run)

What: run every check the policy requires on the **untouched base tree**, through the same `command` verifier,
`Workspace`, checkout kind, `HOME`, `PATH` and lock that a verification of this run will use. Not a look-alike:
the same code path with the base tree as the subject. Record per check: outcome, failing test ids when the
runner's output is parsed, duration.

Cache: keyed by fingerprint (`baseTree`, command, `envId`). A project whose base has not moved pays once per
place.

When: **before the first agent is spawned.** With a cached result the wait is zero. Without one, the run shows
`checking that <check> can pass on <base> in <place>…` and agents start when it ends. A policy may set
`"baseline": "blocking" | "background" | "off"`; default `blocking`. `background` starts agents at once and
makes the first verification wait instead ([open-questions.md](open-questions.md) Q3).

A check that cannot pass there is reported before any agent starts.

Result, per check:

| Baseline | Meaning | Effect |
|---|---|---|
| `pass` | the check can pass here | none |
| `inconclusive/environment` | it cannot start here | no agent is spawned; the run waits on one question to the owner, asked by capcomd itself: `baseline: unit cannot run on This Mac: bun: not found` with three answers: fixed (run it again), waive ([policies.md](policies.md) §10; every `checks_pass:unit` verdict is then `not_run/waived`), stop |
| `fail` | the base is red here | per policy `baselineRed`: `"ask"` (default: before any agent starts, a question to the owner with the failing ids and three options: fix first, compare against baseline, stop), `"compare"`, `"refuse"` |

`compare` means `no_regression` semantics for that check: only tests that pass on base and fail on the subject
fail the claim ([verifier-interface.md](verifier-interface.md) §4.4).

Cost: one full check run (about 65 to 80 s for `test:fast` here `[memory workflow-speed]` `[friction]`) the
first time a base tree is seen in a place. The alternative cost is on record: run 5 lost about 25 minutes and
two worker starts to checks that could not have passed `[friction]`.

Evidence from incidents: three of three verify failures in run 5 were visible on the base in under 8 s
`[friction]`; dogfood run 1 and the telemetry run both lost worker cycles to a check that never passed on a clean
checkout `[memory dogfood-mac-mini]` `[memory trace-review-telemetry-run]`. An eval suite with a 0% pass rate
usually means a broken task, not a weak agent `[src:anthropic-evals]`; a red baseline is the same signal for a run.

## 5. Fidelity

How close a verifier's interaction is to the real thing. Set by the verifier on each evidence record.

| Fidelity | Meaning | Example here |
|---|---|---|
| `real` | the built artifact, driven by the same input path a user uses | a HID-level click on the built app; the published CLI in a fresh HOME |
| `logical` | the built artifact, driven through an automation interface | the e2e harness driving the test copy of the app through the accessibility tree with logical input `[repo .claude/skills/verifying-changes/SKILL.md:59]` |
| `fixture` | a part of the product rendered or run in isolation | a single SwiftUI view rendered to a PNG; a unit test |
| `mock` | the product against a stand-in for its dependency | the app against the mock daemon |

A policy requirement lists the fidelities it accepts ([policies.md](policies.md) §2). Defaults proposed for the
capcomd project: `behavior_observed` for `ui` accepts `real` and `logical`; a release walkthrough accepts `real`
only.

Why it is a field and not a verifier name: the incidents are fidelity mismatches, not tool failures. The mock
passed while the real flow failed; an accessibility press succeeded where a click would not `[brief]`
`[memory verification-loop-failure-beta1]`. Tests give confidence in proportion to how much they resemble real
use `[src:testing-library]`; a real click additionally requires the element to be the hit target of the pointer,
which a dispatched event does not check `[src:playwright-actionability]`.

Consequences:

- **Fixture screenshots** (Orca's `fixtures:shot` `[src:orca]`, proposed for SwiftUI in the owner's log) are
  worth building for the worker's inner loop: about a second, no window, no permission. Their fidelity is
  `fixture`. They never satisfy `behavior_observed`. PerfLoop was removed for exactly this gap: in-process
  fixtures with no real app `[memory e2e-replaces-perfloop]`.
- **The `desktop-e2e` verifier** wraps `bun run e2e:desktop run <tags>`: fidelity `logical`; reach units = tests
  run; witness = the accessibility identifiers each test asserted (from the harness's result files
  `[repo e2e/README.md:86]`); artifacts = failure screenshots and `screen-at-failure.txt`. `known-red` tests are
  reported and do not fail the claim; a `NOW GREEN` is reported as a note `[repo e2e/README.md:83]`. It needs
  `display` and `accessibility`, lock class `desktop-e2e`, and is `loadSensitive` (§6).
- **Infrastructure is not the product.** In run 5 the harness returned `ENGINE_FAILURE "window cannot be read
  through accessibility: 0 windows"` for 8 to 10 tests in a row, the same on re-runs, while other tests in the
  same run passed; the load gate refused runs with exit 3; and the Mac mini could not run it at all because the
  remote shell has no Accessibility or Screen Recording grant `[coordinator, run 5]` `[memory dogfood-mac-mini]`.
  The verifier maps them apart:

  | Harness result | Outcome / cause | Carries |
  |---|---|---|
  | a test's assertion failed on a screen it reached | `fail` | the failure screenshot, the tree at failure |
  | `ENGINE_FAILURE`, zero windows, the app did not launch | `inconclusive/infrastructure` | the harness's error line and the test ids it hit |
  | load gate refusal (exit 3) | `inconclusive/environment` | the load |
  | the place has no `display` or no `accessibility` | `not_run/unsupported_environment`, decided at plan time | the missing capability |
  | zero tests selected, or a test "passed" without its witness on screen | `inconclusive/vacuous` | what was expected |

  A run where some tests hit `infrastructure` and the rest passed is `inconclusive/infrastructure` for the
  claim, with both lists in the excerpt: a UI claim is not verified by a harness that did not reach the screen.
  `infrastructure` is retried once after 30 s. The same test ids failing the same way on the retry are recorded
  as deterministic infrastructure failures in the reliability record; three verifications in a row with that
  result demote the verifier to `soak` automatically (demotion is automatic, promotion is a person's,
  [policies.md](policies.md) §6) and open one task for the owner naming the tests.
- **Colors** are not in the accessibility tree; the accent check samples pixels and needs the window in front
  `[repo e2e/README.md:116]`. That check's evidence is `real` only when run that way; otherwise `not_run`.

## 6. Locks, load and slots

- **Lock classes.** A verifier with `lockClass` runs under the daemon's named lock
  ([agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §6), shared with agents' own heavy commands. One
  holder per class per machine. Waiting is visible (`capcomd ps`, the verification's heartbeat).
- **Load.** A verifier that measures time or drives a window declares `loadSensitive: true` in its descriptor
  ([verifier-interface.md](verifier-interface.md) §2). On host, when the 1-minute load is above the place's limit
  (default 10, the harness's number), it waits up to 2 minutes with back-off, then returns
  `inconclusive/environment` with `load 24 > 10`. A screenshot-only action is not load sensitive.
- **Slots.** A verification's machine takes a check slot today `[repo src/actors/verifier.ts:23]`. Proposed:
  an agent that is parked waiting (on children, on a person, on a timer) does not hold an agent slot, and a
  pending agent carries a reason. Both are tooling work packages, specified in
  [agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §5 because they are not verification.

## 7. What every new place must provide

A checklist for a provider author (host, Docker, boxd, a future remote machine, a project that is not a git
repository):

1. A checkout of a given tree that has `.git` when the project is a git repository.
2. The same tool resolution for checks as for agents.
3. An `EnvironmentRecord` from the probe.
4. An answer for each capability, including "no".
5. A way to fetch a file out of the machine (for artifacts): `exec` stdout is enough for text; binary needs
   the provider's download `[assumption: SandboxProvider has upload; download to be confirmed in WP-13]`.

A project that is not a git repository has no tree hash. Out of scope for v1; the subject would need a content
hash of the working folder ([open-questions.md](open-questions.md) Q12).
