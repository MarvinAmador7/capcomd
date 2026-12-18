// WP-02 (docs/specs/verification-layer/work-packages/wave-0.md): a plugin (or the kernel) can register a verifier, the
// kernel can list and look one up, and a test can register a fake (verifier-interface.md §2-3).
import { afterEach, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Disposable, PluginContext, PluginModule } from "../../packages/plugin/src/context";
import { PluginError } from "../../packages/plugin/src/errors";
import { PluginHost, type Candidate } from "../../packages/plugin/src/host/host";
import { MANIFEST_VERIFIER_KINDS, parseManifest } from "../../packages/plugin/src/manifest";
import type { Claim, ClaimKind, Evidence } from "../../packages/plugin/src/shapes";
import { fakeVerifier, testkit } from "../../packages/plugin/src/testkit";
import { VERIFIER_KINDS, type EvidenceDraft, type Verifier, type VerifierContext, type VerifierKind } from "../../packages/plugin/src/verifier";
import { registerVerifier, runVerifierSafely, useVerifierHost, verifierNamed, verifiersFor } from "../../src/verification/registry";

const manifest = (name: string, verifiers: Array<{ name: string; kind: string }>) => ({
  schema: "capcomd.plugin/v1", name, version: "1.0.0", description: `The ${name} test plugin.`, apiVersion: 1, engines: { capcomd: ">=0.0.0" },
  entry: { runtime: "in-process", module: "./index.ts" }, contributes: { verifiers },
});
const plugin = (name: string, verifiers: Array<{ name: string; kind: string }>, activate: (ctx: PluginContext) => void): Candidate => ({
  source: "builtin", manifest: manifest(name, verifiers), module: { activate } as PluginModule<never>,
});

// Each test's own host and registrations; all removed afterwards, also when an assertion fails.
const hosts: PluginHost[] = [];
const registered: Disposable[] = [];
let events: Array<{ type: string; data?: unknown }> = [];
async function hostWith(...c: Candidate[]): Promise<PluginHost> {
  const host = new PluginHost({ capcomd: "0.9.0", kernel: [], emit: (e) => { events.push(e); }, dataDir: (n) => join(tmpdir(), "capcomd-verifier-registry-test", n) });
  hosts.push(host);
  await host.start(c);
  useVerifierHost(host);
  return host;
}
const builtin = (v: Verifier) => { const d = registerVerifier(v); registered.push(d); return d; };
afterEach(async () => {
  events = [];
  for (const d of registered.splice(0)) d.dispose();
  try { useVerifierHost(null); } finally { for (const h of hosts.splice(0)) await h.stop(); }
});

const claim = (kind: ClaimKind, key = "unit"): Claim => ({ claimId: `clm-${kind}-${key}`, kind, key, statement: `${kind} ${key}`, origin: "policy", madeBy: null, params: {} });
/** A verifier's context over an in-memory evidence writer. */
function context(claims: Claim[]) {
  const records: Array<EvidenceDraft & { evidenceId: string }> = [];
  const ctx: VerifierContext = {
    runId: "run-1", vfyId: "vfy-1",
    subject: { tree: "a".repeat(40), commit: "b".repeat(40), baseTree: "c".repeat(40), targetSha: "d".repeat(40) },
    claims, task: null, acceptance: null,
    diff: { files: [], read: async () => null },
    policy: { testGlobs: ["tests/**"], protected: [] },
    workspace: null,
    evidence: {
      artifact: async (name, data, mediaType) => ({ name, digest: `sha256:${"e".repeat(64)}`, bytes: data.length, mediaType, kept: "full" }),
      record: async (e) => { const evidenceId = `evd-${records.length + 1}`; records.push({ ...e, evidenceId }); return evidenceId; },
    },
    prior: [] as Evidence[],
    signal: new AbortController().signal, deadline: "2026-12-08T11:00:00.000Z",
    heartbeat: () => {},
  };
  return { ctx, records };
}

describe("a plugin's verifier (verifier-interface.md §2; spec §4.7.6)", () => {
  test("1. declared in the manifest and registered in activate: verifierNamed lists it", async () => {
    const v = fakeVerifier({ name: "lint/style", outcomes: { checks_pass: "pass" }, descriptor: { kind: "command", stage: 1 } });
    expect(parseManifest(manifest("lint", [{ name: "style", kind: "command" }])).ok).toBe(true);
    expect([...MANIFEST_VERIFIER_KINDS]).toEqual([...VERIFIER_KINDS]);
    expect(parseManifest(manifest("lint", [{ name: "style", kind: "command" }, { name: "style", kind: "static" }])).ok).toBe(false);
    expect(parseManifest(manifest("lint", [{ name: "style", kind: "oracle" }])).ok).toBe(false);
    const host = await hostWith(plugin("lint", [{ name: "style", kind: "command" }], (ctx) => { ctx.verifiers.register(v); }));
    expect(host.get("lint")).toMatchObject({ state: "active", cause: null });
    expect(verifierNamed("lint/style")?.describe()).toMatchObject({ name: "lint/style", kind: "command", claimKinds: ["checks_pass"] });
    expect(verifiersFor(["checks_pass"]).map((x) => x.describe().name)).toEqual(["lint/style"]);
    expect(verifierNamed("style")).toBeUndefined();
    // Unloading the plugin takes its verifier out of the registry.
    await host.disable("lint");
    expect(verifierNamed("lint/style")).toBeUndefined();
  });

  test("2. a verifier the manifest did not declare fails activation with conflict", async () => {
    const declared = fakeVerifier({ name: "lint/style", outcomes: { checks_pass: "pass" } });
    const other = fakeVerifier({ name: "lint/other", outcomes: { checks_pass: "pass" } });
    const host = await hostWith(plugin("lint", [{ name: "style", kind: "static" }], (ctx) => {
      ctx.verifiers.register(declared);
      try { ctx.verifiers.register(other); } catch { /* swallowing the throw doesn't save the activation */ }
    }));
    expect(host.get("lint")).toMatchObject({ state: "failed", cause: "conflict" });
    expect(JSON.stringify(events.filter((e) => e.type === "plugin.failed"))).toContain("verifier lint/other");
    expect(verifierNamed("lint/other")).toBeUndefined();
    expect(verifierNamed("lint/style")).toBeUndefined();

    // The same rule in the test kit's context: the registration itself throws `conflict`, and `load` fails.
    const m = parseManifest(manifest("lint", [{ name: "style", kind: "static" }]));
    if (!m.ok) throw new Error(`manifest: ${JSON.stringify(m.issues)}`);
    const fake = testkit.fakeContext(m.manifest);
    let thrown: unknown;
    try { fake.ctx.verifiers.register(other); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(PluginError);
    expect((thrown as PluginError).code).toBe("conflict");
    expect((thrown as PluginError).message).toContain("verifier lint/other is not declared in lint's manifest");
    // A declared name of another kind than the manifest's is not the declared verifier.
    expect(() => fake.ctx.verifiers.register(fakeVerifier({ name: "lint/style", outcomes: {}, descriptor: { kind: "judge" } }))).toThrow(/declared as static/);
    fake.ctx.verifiers.register(declared);
    expect(fake.registrations()).toContainEqual({ kind: "verifier", name: "lint/style" });
    expect(fake.verifier("lint/style")).toBeDefined();
    expect(await fake.dispose()).toEqual([]);
    expect(fake.verifier("lint/style")).toBeUndefined();
  });
});

describe("the registry (verifier-interface.md §2)", () => {
  test("3. two verifiers with one name: the second registration throws conflict", async () => {
    const code = (f: () => unknown) => { try { f(); } catch (e) { return e instanceof PluginError ? e.code : `not a PluginError: ${String(e)}`; } return "did not throw"; };
    const first = fakeVerifier({ name: "scope", outcomes: { scope_respected: "pass" } });
    const d = builtin(first);
    expect(code(() => builtin(fakeVerifier({ name: "scope", outcomes: { scope_respected: "fail" } })))).toBe("conflict");
    expect(verifierNamed("scope")).toBe(first);
    // Disposing the registration frees the name.
    d.dispose();
    expect(verifierNamed("scope")).toBeUndefined();
    builtin(fakeVerifier({ name: "scope", outcomes: { scope_respected: "pass" } }));

    // Two plugins, one name: only a plugin's own names are its to register, and one plugin's second registration is conflict.
    const m = parseManifest(manifest("lint", [{ name: "style", kind: "static" }]));
    if (!m.ok) throw new Error(`manifest: ${JSON.stringify(m.issues)}`);
    const fake = testkit.fakeContext(m.manifest);
    fake.ctx.verifiers.register(fakeVerifier({ name: "lint/style", outcomes: { checks_pass: "pass" } }));
    expect(code(() => fake.ctx.verifiers.register(fakeVerifier({ name: "lint/style", outcomes: { checks_pass: "pass" } })))).toBe("conflict");
    await fake.dispose();
  });

  test("4. verifiersFor returns only verifiers declaring the claim kind, ordered by stage then cost", async () => {
    const v = (name: string, kinds: ClaimKind[], stage: 0 | 1 | 2 | 3 | 4 | 5, typicalMs: number, kind: VerifierKind = "static") =>
      fakeVerifier({ name, outcomes: Object.fromEntries(kinds.map((k) => [k, "pass" as const])), descriptor: { kind, stage, cost: { typicalMs } } });
    builtin(v("judge", ["checks_pass", "accepted_by_judge"], 4, 10));
    builtin(v("slow", ["checks_pass"], 1, 9_000));
    builtin(v("scope", ["scope_respected"], 0, 1));
    builtin(v("fast", ["checks_pass"], 1, 50));
    await hostWith(plugin("ci", [{ name: "status", kind: "service" }], (ctx) => {
      ctx.verifiers.register(v("ci/status", ["checks_pass"], 1, 700, "service"));
    }));
    expect(hosts[0]!.get("ci")).toMatchObject({ state: "active", cause: null });
    expect(verifiersFor(["checks_pass"]).map((x) => x.describe().name)).toEqual(["fast", "ci/status", "slow", "judge"]);
    expect(verifiersFor(["scope_respected", "accepted_by_judge"]).map((x) => x.describe().name)).toEqual(["scope", "judge"]);
    expect(verifiersFor(["merges_cleanly"])).toEqual([]);
    expect(verifiersFor([])).toEqual([]);
  });

  test("5. a verifier whose run throws yields one synthetic inconclusive/verifier_error record, never an exception", async () => {
    const broken = fakeVerifier({ name: "broken", outcomes: { checks_pass: "pass" }, throws: new Error("boom: the runner fell over") });
    const claims = [claim("checks_pass", "unit"), claim("checks_pass", "lint")];
    const { ctx, records } = context(claims);
    const out = await runVerifierSafely(broken, ctx);
    expect(records).toHaveLength(1);
    expect(out).toEqual({ evidenceIds: [records[0]!.evidenceId] });
    expect(records[0]).toMatchObject({ outcome: "inconclusive", cause: "verifier_error", claimIds: claims.map((c) => c.claimId), recipe: null, reach: null, attemptsAgree: null, artifacts: [] });
    expect(records[0]!.summary).toContain("broken");
    expect(records[0]!.summary).toContain("boom");
    expect(records[0]!.summary.length).toBeLessThanOrEqual(240);

    // A verifier that works is not touched: one record per claim, as the fake was told, and its ids.
    const ok = context(claims);
    const fine = await runVerifierSafely(fakeVerifier({ name: "fine", outcomes: { checks_pass: { outcome: "inconclusive", cause: "environment" } } }), ok.ctx);
    expect(ok.records.map((r) => [r.outcome, r.cause, r.claimIds])).toEqual(claims.map((c) => ["inconclusive", "environment", [c.claimId]]));
    expect(fine.evidenceIds).toEqual(ok.records.map((r) => r.evidenceId));

    // One that returns without evidence for a claim it was given: one synthetic record for the claims left out.
    const partial: Verifier = { ...fine_, run: async (c) => ({ evidenceIds: [await c.evidence.record(draft([claims[0]!.claimId]))] }) };
    const p = context(claims);
    const got = await runVerifierSafely(partial, p.ctx);
    expect(p.records.map((r) => [r.outcome, r.cause ?? null, r.claimIds])).toEqual([["pass", null, [claims[0]!.claimId]], ["inconclusive", "verifier_error", [claims[1]!.claimId]]]);
    expect(got.evidenceIds).toEqual(p.records.map((r) => r.evidenceId));
  });
});

const fine_: Verifier = { describe: () => ({ name: "partial", version: "1.0.0", kind: "static", claimKinds: ["checks_pass"], needs: [], stage: 0, hermetic: true, lockClass: null, loadSensitive: false, cost: { typicalMs: 1 }, seesAuthorContext: false, maturity: "experimental" }), applies: () => true, run: async () => ({ evidenceIds: [] }) };
const draft = (claimIds: string[]): EvidenceDraft => ({ claimIds, recipe: null, outcome: "pass", reach: null, sensitivity: { kind: "none", detail: "" }, fidelity: null, attempt: 1, attemptsAgree: null, summary: "ok", excerpt: null, artifacts: [], durationMs: 0, queuedMs: 0, cost: null, fingerprint: null });
