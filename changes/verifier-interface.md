Kind: feature

# CHANGELOG

- Plugins can contribute verifiers: declare `contributes.verifiers: [{ name, kind }]` in `plugin.json` and call `ctx.verifiers.register(impl)` in `activate`. A verifier tests claims about a change and returns evidence; it is listed as `<plugin>/<name>`. Nothing runs a registered verifier yet.
- `@capcomd/plugin` exports the verifier interface (`Verifier`, `VerifierDescriptor`, `VerifierContext`, `Workspace`, `EvidenceWriter`), and its test kit has `fakeVerifier({ name, outcomes })` for tests that need one.

# Spec

With the verifier interface (ADR-030): a `verifiers` contribution (§4.7 and the new §4.7.6: `contributes.verifiers: [{name, kind}]`, registered with `ctx.verifiers.register(impl)` under `<plugin>/<name>`; a name the manifest does not declare is `conflict`, a kind other than the declared one `invalid`; in process only, so a process plugin's manifest that declares one is refused); `PluginContext` gains the `verifiers` service (§8.1: 24 services, 79 primitives; §8.4); a verifier that throws or leaves a claim without evidence yields one `inconclusive/verifier_error` record; the test kit gains `fakeVerifier` (§14.5). Additive: no hook's payload version changes, and nothing runs a verifier yet.
