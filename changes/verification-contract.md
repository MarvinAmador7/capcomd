Kind: feature

# CHANGELOG

- The contract and the plugin API now describe the verification layer's records (ADR-030): a `Claim` about a tested
  tree (`Subject`), the `Evidence` of one attempt to test it (with its `Recipe` and `ArtifactRef`s), the `ClaimVerdict`
  folded from the evidence, and the `VerificationDecision` a policy makes. A check's outcome is one of `pass`, `fail`,
  `inconclusive` and `not_run`, and the last two always say why (`cause`). Nothing produces these records yet: this is
  the shape later releases fill in.
- A verification record may carry four new optional fields: `outcome` (`passed`, `passed_with_waiver`, `failed` or
  `inconclusive`), `claims`, `decision` and `evidence`. `state` keeps its three values, so a client that ignores the
  new fields sees what it saw before.
- Three event types are declared, `evidence.recorded`, `verification.claim_judged` and `verification.decided`
  (docs/events.md has their payloads). The daemon does not send them yet.
- Plugins: `verify.changed` can tell two more kinds of change, `evidence` and `decided`. A listener that switches on
  `change.kind` should ignore kinds it does not know.

# Spec

With the verification layer's contract (ADR-030): `@capcomd/plugin` exports the shapes `Subject`, `ClaimKind`, `Claim`, `EvidenceOutcome`, `Cause`, `Strength`, `Recipe`, `ArtifactRef`, `Evidence`, `ClaimVerdict` and `VerificationDecision`; `Verification` gains the optional `outcome`, `claims`, `decision` and `evidence`; `VerifyChanged.change` (§6.6.14) gains `evidence{evidenceId, outcome}` and `decided{verdict, mode}`. Additive: no hook's payload version changes, and nothing fires the new kinds yet.
