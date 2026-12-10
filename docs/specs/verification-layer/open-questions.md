# Open questions

Status: proposed. §1 are decisions for the owner. §2 are assumptions a named package must confirm before
building on them.

## 1. Decisions for the owner

**Q1. Is the claim the unit, or the gate?**
The owner's draft uses obligation → verifier → verdict. This spec adds the claim (a statement about a tree that
an agent, a task or a policy wants relied on) and makes strengths explicit.
- A. Claims with strengths (this spec).
- B. Obligations only: a policy lists required verifiers; no agent-made claims.
- Recommendation: A. The incidents are about what agents asserted ("verified", "ready", a cause stated as
  fact). B cannot represent an assertion that nothing backs.

**Q2. When does enforce mode become the default for capcomd's own project?**
- A. After the pilot and one week of shadow decisions with no decision the owner calls wrong.
- B. At once for kind `fix` only (red-green required), shadow for the rest.
- C. Stay in shadow; a person reads the decision line.
- Recommendation: B. Red-green is the cheapest rule with the clearest incident history, and the dogfood briefs
  already demand it by hand.

**Q3. Baseline: before any agent starts, or beside the first agent?**
The friction log asks for the project's check on the untouched base before any agent starts.
- A. Blocking: no agent until the baseline finishes (65 to 80 s for `test:fast` here, once per base tree and
  place) (this spec's default, `"baseline": "blocking"`).
- B. Beside the first agent, cached by fingerprint; the probe (seconds) still blocks (`"background"`).
- Recommendation: A. The first draft of this spec chose B for start latency. Run 5 decided it: every one of
  its verify failures and the 276-test isolation-guard failure were visible on the untouched base, and they
  cost about 25 minutes and two worker starts. B stays available per project.

**Q4. What happens to an open requirement: hold, or deny?**
- A. `hold` for a person (this spec's default).
- B. `deny`: the planner must resolve it.
- C. `hold` only on This Mac; `deny` in VMs where retries are cheap.
- Recommendation: A, with the three-strikes limit. On a loaded laptop inconclusive results are common
  `[friction]`; a deny loop would burn workers on something only the owner can fix.

**Q5. Verifier promotion thresholds.**
Proposed: 30 runs, under 5% inconclusive, no flaky verdict in the last 20, promoted by a person. Orca uses 100
runs and 14 days for its gates `[src:orca]`.
- Recommendation: start with the proposed numbers; revisit after a month of data. Never automatic.

**Q6. Evidence store bounds.**
Proposed: 8 MiB per artifact, 64 MiB per verification, 256 MiB per run, 2 GiB total, 14 days after a run ends.
- Recommendation: accept; the mini has little free disk `[memory dogfood-mac-mini]`, so set 1 GiB there.

**Q7. Must the judge be a different model family?**
- A. Required for `independent` (this spec; `sameFamilyOk` relaxes it per project).
- B. Preferred, never required.
- C. Required, and a minimum measured catch rate from the calibration eval as well.
- Recommendation: A now, C once WP-34 has produced numbers for the project's profiles.

**Q8. Held-out checks.**
Tests the author cannot see stop special-casing almost completely but hurt honest work
`[src:impossiblebench]`.
- A. Not in v1 (this spec).
- B. An operator-owned folder outside the agents' checkout, overlaid at verify time for `checks_pass`.
- C. A second agent writes acceptance tests from the task without seeing the diff, for changes marked high-risk.
- Recommendation: A for v1; B is a small extension of the overlay in WP-11 and is the next step if the worker
  honesty eval (WP-34's sibling suite) shows special-casing.

**Q9. A shared query grammar (`--where`, `--group-by`, `--sum`) on every list?**
The friction log proposes one. This spec does not adopt it.
- A. Adopt the grammar.
- B. `--fields`, `--limit`, `--cursor`, `--since`, NDJSON, plus a few named views (`--failed`, `--slow`), and
  summaries (`trace --summary`, `peek`) (this spec).
- Recommendation: B. A query language is a product surface to design, document, test and keep stable across
  CLI, API and MCP. The questions in the log ("which commands failed", "why did run 5 fail") are answered by
  two summaries and one filter. Agents have `jq` for the rest. Revisit if three different scripts get written
  against the NDJSON.

**Q10. Do invariant violations ever block a merge?**
- A. Never; they are findings about capcomd (this spec's default).
- B. Opt-in per invariant in the policy (`holdOnInvariant`), offered by this spec.
- Recommendation: A by default, B available. L6 (a merge without a passing verification) is the one worth
  holding on.

**Q11. Sign evidence for use outside the daemon?**
- A. HMAC seal only (this spec).
- B. in-toto statements signed with a project key, attached to the PR.
- Recommendation: A. B matters when someone other than the owner must trust a run; that is the cloud product's
  question (ADR-027), not the local one.

**Q12. Projects that are not git repositories.** Out of scope in v1 (no tree hash). Confirm that is acceptable,
or name the first non-git case to design for.

**Q13. Items from the log left out of this spec.** Goal-branch naming by the planner; who commits and when in
a worker's checkout; the hand-back's 8 KB limit; the e2e harness's `open` and `watch --front`; pushing an empty
goal branch at run start. Each is a small product decision with no verification design in it.
- Recommendation: file them as separate tasks; do not grow this spec.

**Q14. Fixture screenshots: build them?**
- Recommendation: yes, as an inner-loop tool with fidelity `fixture` (WP-36), and write into the policy that
  they never satisfy `behavior_observed`. PerfLoop's history is the reason for the second half.

**Q15. A scoped GitHub credential for agents on a Full-access host.**
An agent running as the owner can push, merge and delete with the owner's login; one did in run 5.
- A. Branch protection on the target (required checks and a review by another account) and nothing else.
- B. A plus a fine-grained token for agents (contents and pull-request write on one repository, no merge of
  protected branches), set in place of the owner's login in agent environments.
- C. B plus monitor X1 holding the run on a violation.
- Recommendation: C. A alone needs a second reviewer account, which a one-person project lacks; say which
  account reviews. Until then X1 is the only signal.

**Q16. May a waiver be owed later than "before ready"?**
- A. Only `before_ready` (strict: debt always blocks the goal).
- B. `before_ready`, `before_pr`, `before_release` (this spec).
- Recommendation: B, default `before_ready`. Some checks can only run elsewhere (the e2e harness on a Mac with
  the grants), and blocking the goal on them would push people to skip the waiver instead of recording it.

**Q17. Optional agents and the run's state.** WP-44 makes a failed consolidator or reporter not fail the run.
Confirm which agent kinds are optional (proposed: consolidators and reporters; never workers, leads, planners).

## 2. Assumptions to confirm (and who confirms)

| # | Assumption | Where used | Confirm in |
|---|---|---|---|
| A1 | bun test's summary lines (`N pass`, `N fail`) and failing test names can be parsed reliably | reach, baseline, regression | WP-06, WP-15 |
| A2 | A lifecycle event's data should stay small, so the excerpt is not in `evidence.recorded` | evidence store | WP-01 |
| A3 | A reviewer's file reads and commands are observable from its thread | receipts | WP-16 (fallback: evidence reads only) |
| A4 | Profile → model family can be derived from provider and model id by a small table | I3 | WP-16 |
| A5 | The checks machine in a VM can receive the repository as agents' machines do, without wider egress or credentials | clone checkout | WP-14 (first step; may close the package) |
| A6 | `display` can be probed by the window-server session; the e2e harness can report Accessibility and Screen Recording | capabilities | WP-13, WP-21 |
| A7 | A sandbox provider can return a binary file from a machine | artifacts from VMs | WP-13 |
| A8 | A daemon timer feeding `tick` to monitors is acceptable and is not written to the event log | L8, L9 online | WP-23 |
| A9 | A parked agent's process uses little memory, so freeing its slot is safe | slots | WP-30 (measure; do not change admission in that package) |
| A10 | `capcomd events` prints the lifecycle feed on `main` (help text) rather than raw actor events (owner's observation) | follow | WP-27 (first step) |
| A11 | A SwiftUI view renders off screen with correct control styling | fixture screenshots | WP-36 (first step) |
| A12 | The agent CLI's own sandbox on This Mac is a meaningful boundary | trust table | not confirmed by any package; treat as none until audited |
| A13 | Docker and boxd checks use an archive because a clone needs the repository in the machine | environments §2 | WP-14 |
| A14 | The goal branch merges to `main` with the names read at `d9930a3c` | rollout §1 | every package, at start |
| A15 | An agent's own shell command appears in its thread as a tool item, and only capcomd-started commands are `sandbox.exec` spans | monitor X1 | WP-39 (first step) |
| A16 | The agent CLIs use `GH_TOKEN` from their environment in preference to the keychain login | P5 | not confirmed by any package; Q15 |
| A17 | Run 5's check outputs, e2e results and feed can still be collected | WP-45 | WP-45 (first step) |
