# Wave 0: contract first

Read [../work-packages.md](../work-packages.md) §1-2 before your package. Three packages. WP-01 lands alone;
WP-02 and WP-03 then run together.

---

## WP-01 Contract: shapes, events, OpenAPI

**Goal.** The shared types exist, are exported, validated and documented, and nothing uses them yet.

**Read.** [../model.md](../model.md) §4-5; [../verifier-interface.md](../verifier-interface.md) §3 (`Recipe`,
`ArtifactRef` only) and §6.

**Touch.**
- `packages/plugin/src/shapes.ts`: add `Subject`, `ClaimKind`, `Claim`, `Outcome`, `Cause`, `Strength`,
  `Recipe`, `ArtifactRef`, `Evidence`, `ClaimVerdict`, `Decision`; add the four optional fields to `Verification`.
- `packages/plugin/src/hooks.ts`: add the two `VerifyChange` kinds.
- `src/api/contract.ts`: zod schemas for the same; the three event payloads (`evidence.recorded`,
  `verification.claim_judged`, `verification.decided`).
- Generated: `openapi/capcomd.json`, `docs/events.md`, `docs/harness-contract.md`, the Swift client's OpenAPI copy.
- `package.json`: add `tests/verification` to the `test:fast` path list (nothing else in that file).
- `tests/verification/contract.test.ts`; `changes/verification-contract.md` (`Kind: feature`, with a `# Spec` row).

**Implements.** The types exactly as written in the spec files. Field names are normative.

**Deps.** None.

**Red-first acceptance test.** `tests/verification/contract.test.ts`:
1. imports `Evidence`, `ClaimVerdict` zod schemas from `src/api/contract.ts`: on base the import fails
   (`SyntaxError: Export named … not found`). That is the stated red reason for this package only.
2. parses a valid `Evidence` fixture (written out in the test); rejects one with `outcome: "inconclusive"` and
   no `cause`; rejects an unknown `ClaimKind`; rejects a record over 4 KB not counting `excerpt`, and an `excerpt` over 8 KB.
3. parses a `Verification` with none of the new fields (old shape still valid).
4. asserts the three event type names appear in the contract's event list.

**Reviewer checks.** `bun scripts/gen-harness-contract.ts --check` exits 0; `git diff --stat` shows no file
under `src/` other than `src/api/contract.ts`; the Swift OpenAPI copy changed in the same commit.

**Size / risk.** M / medium: every later package depends on these names. A rename after merge costs a wave.

**Do not touch.** `src/primitives/ops.ts`, `src/merge/**`, any plugin under `src/plugins/**`.

---

## WP-02 Verifier interface, registry, test kit

**Goal.** A plugin (or a built-in) can register a verifier; the kernel can list and look one up; a test can
register a fake.

**Read.** [../verifier-interface.md](../verifier-interface.md) §2-3, §7.

**Touch.**
- `packages/plugin/src/verifier.ts` (new): `VerifierKind`, `Capability`, `VerifierDescriptor`,
  `VerifierContext` (with `policy`), `Verifier`, `Workspace`, `EvidenceWriter` (`Recipe` and `ArtifactRef` come
  from WP-01).
- `packages/plugin/src/manifest.ts`: `contributes.verifiers: [{ name, kind }]`.
- `packages/plugin/src/context.ts`: `ctx.verifiers.register(impl)`.
- `src/verification/registry.ts` (new): `registerVerifier`, `verifierNamed`, `verifiersFor(claimKinds)`,
  duplicate name → `conflict`.
- `packages/plugin/src/testkit` (or where the plugin test kit lives; find it): `fakeVerifier({ name, outcomes })`.
- `docs/spec/plugin-api.md`: a new subsection under §4.7 and §8 (text only; the §18 row goes in the change note).
- `tests/verification/registry.test.ts`; `changes/verifier-interface.md` (`Kind: feature`).

**Implements.** `Verifier` and its registration; consumes WP-01 types.

**Deps.** WP-01.

**Red-first acceptance test.** `tests/verification/registry.test.ts`, against stubs that throw `not implemented`:
1. a plugin whose manifest declares a verifier and registers it is listed by `verifierNamed`;
2. a plugin that registers a verifier it did not declare fails activation with `conflict`
   (the existing rule for undeclared contributions);
3. two verifiers with one name: the second registration throws `conflict`;
4. `verifiersFor(["checks_pass"])` returns only verifiers declaring that claim kind, ordered by stage then cost;
5. a verifier whose `run` throws yields one synthetic record `inconclusive/verifier_error` through the helper
   `runVerifierSafely` (exported from the registry), never an exception.

**Reviewer checks.** The existing plugin conformance tests still pass (`bun test --isolate tests/plugins`);
no existing plugin manifest changed.

**Size / risk.** M / medium: touches the published plugin package's surface.

**Do not touch.** `src/primitives/ops.ts`; `src/plugins/gate-reviewer/**`.

---

## WP-03 Verdict fold and decision (pure functions)

**Goal.** `foldClaim` and `decide` exist as pure functions with table-driven tests. No I/O, no daemon.

**Read.** [../model.md](../model.md) §5-7; [../policies.md](../policies.md) §2, §4.

**Touch.**
- `src/verification/fold.ts` (new): `foldClaim(claim, evidence[], ctx): ClaimVerdict` with
  `ctx = { authors, authorFamilies, sameFamilyOk, waived }`; `strengthsOf(evidence, ctx)`.
- `src/verification/globs.ts` (new): one glob matcher for the policy, WP-07 and WP-08 (reuse an existing one
  in the repository if there is one).
- `src/verification/decide.ts` (new): `decide(verdicts, policy, change): Decision`, `matchRules(policy, change)`.
- `src/verification/policy-types.ts` (new): the policy file's TypeScript type and zod schema
  (WP-09 loads files; this package only defines the shape and the built-in default).
- `tests/verification/fold.test.ts`, `tests/verification/decide.test.ts`.

**Implements.** Model §7 steps 1-7 and policies §4 steps 1-7, literally. Each numbered step is one or more
test rows named after the step (`fold step 4c: fail then pass is inconclusive/flaky for fails_without_change`).

**Deps.** WP-01.

**Red-first acceptance test.** Table tests, red against stubs. Required rows (each is one `test()`):
- evidence for another tree is ignored (step 1);
- an `origin: "agent"` pass alone gives `not_run`, with its id kept in `evidenceIds` (steps 2-3);
- fail then pass on `checks_pass` → `pass` with `attemptsAgree: false`; on `fails_without_change` →
  `inconclusive/flaky` (step 4);
- one verifier passes, another fails → `fail` (step 5);
- strengths: runner + red_green → `["reproduced","discriminating"]`; a record whose `judge.family` is in
  `ctx.authorFamilies` → no `independent` unless `ctx.sameFamilyOk`; `judge.agentId` in `ctx.authors` → never
  (step 6, independence I2-I3);
- `ctx.waived` and no runner record → `not_run/waived` (step 3); a failed `tests_not_weakened` with a passing
  `accepted_by_person` on the same tree → `decide` counts it met, reason `overridden by …` (policies §4 step 4);
- decide: a failed requirement → `deny`; an open one → `hold` by default; `allow_with_note` under `require`
  is rejected by the policy schema; all met → `allow`;
- decide in the default policy with only a passing `checks_pass` → `allow` (today's behavior);
- reasons: at most 5 lines, each at most 200 characters.

**Reviewer checks.** `grep -n "Date.now\|process.env\|import .*fs" src/verification/fold.ts src/verification/decide.ts`
prints nothing (purity). Mutate one comparison in `fold.ts` by hand (`===` to `!==` in step 5) and confirm a
test fails, then revert: the reviewer's own sensitivity check.

**Size / risk.** M / low.

**Do not touch.** Anything outside `src/verification/` and `tests/verification/`.
