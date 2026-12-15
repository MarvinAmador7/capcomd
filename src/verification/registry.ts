// The verifier registry (ADR-030; docs/specs/verification-layer/verifier-interface.md §2): every verifier this process
// knows, by name. The kernel's own register here under a bare name (`registerVerifier`); a plugin's are the `verifier`
// registrations of the plugin host named with `useVerifierHost`, under `<plugin>/<name>` (spec §4.7.6), so the two
// never share a name. Nothing runs a verifier from here yet: the pipeline does (WP-10).
import { PluginError } from "../../packages/plugin/src/errors";
import type { Disposable } from "../../packages/plugin/src/context";
import type { PluginHost } from "../../packages/plugin/src/host/host";
import type { ClaimKind } from "../../packages/plugin/src/shapes";
import type { Verifier, VerifierContext } from "../../packages/plugin/src/verifier";

type Hosted = Pick<PluginHost, "contributions">;
let host: Hosted | null = null;
const builtins = new Map<string, Verifier>();

/** The plugin host whose verifiers the registry lists, or null for the kernel's own only (tests set and clear it). */
export function useVerifierHost(h: Hosted | null): void { host = h; }

/** Register one of the kernel's own verifiers under its bare `describe().name`. A second one of that name is `conflict`. */
export function registerVerifier(impl: Verifier): Disposable {
  const name = impl.describe().name;
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) throw new PluginError("invalid", `a built-in verifier's name is bare (lowercase letters, digits, - and _), not ${JSON.stringify(name)}: <plugin>/<name> is a plugin's, registered with ctx.verifiers.register`);
  if (builtins.has(name)) throw new PluginError("conflict", `verifier ${name} is already registered`);
  builtins.set(name, impl);
  return { dispose: () => { if (builtins.get(name) === impl) builtins.delete(name); } };
}

const all = (): Verifier[] => [...builtins.values(), ...(host?.contributions.list("verifier").map((e) => e.value.impl) ?? [])];

export function verifierNamed(name: string): Verifier | undefined {
  return builtins.get(name) ?? host?.contributions.get("verifier", name)?.value.impl;
}

/** The verifiers that declare at least one of `claimKinds`, in the order they would run: by stage, then by declared
 *  cost (`cost.typicalMs`), then by name. */
export function verifiersFor(claimKinds: readonly ClaimKind[]): Verifier[] {
  return all().map((v) => ({ v, d: v.describe() }))
    .filter(({ d }) => d.claimKinds.some((k) => claimKinds.includes(k)))
    .sort((a, b) => a.d.stage - b.d.stage || a.d.cost.typicalMs - b.d.cost.typicalMs || (a.d.name < b.d.name ? -1 : a.d.name > b.d.name ? 1 : 0))
    .map(({ v }) => v);
}

/**
 * Run a verifier so that a broken one costs a record, never an exception: when `run` throws, or returns having recorded
 * nothing for a claim it was given, one synthetic record `inconclusive/verifier_error` is written for those claims. It is
 * never a `fail` (a broken verifier says nothing about the change) and never a `pass`.
 */
export async function runVerifierSafely(verifier: Verifier, ctx: VerifierContext): Promise<{ evidenceIds: string[] }> {
  const started = Date.now();
  const evidenceIds: string[] = [];
  const covered = new Set<string>();
  const evidence: VerifierContext["evidence"] = {
    artifact: (name, data, mediaType) => ctx.evidence.artifact(name, data, mediaType),
    async record(e) {
      const id = await ctx.evidence.record(e);
      evidenceIds.push(id);
      for (const c of e.claimIds) covered.add(c);
      return id;
    },
  };
  let name = "a verifier", why: string;
  try {
    name = verifier.describe().name;
    await verifier.run({ ...ctx, evidence });
    why = "returned no evidence for";
  } catch (e) {
    why = `threw (${(e instanceof Error ? e.message : String(e)).split("\n")[0]}) before recording evidence for`;
  }
  const left = ctx.claims.map((c) => c.claimId).filter((c) => !covered.has(c));
  if (left.length) {
    const n = `${left.length} claim${left.length === 1 ? "" : "s"}`;
    const summary = `${name} ${why} ${n}`;
    await evidence.record({
      claimIds: left, recipe: null, outcome: "inconclusive", cause: "verifier_error", reach: null, sensitivity: { kind: "none", detail: "" },
      fidelity: null, attempt: 1, attemptsAgree: null, summary: summary.length > 240 ? `${summary.slice(0, 239)}…` : summary, excerpt: null, artifacts: [],
      durationMs: Date.now() - started, queuedMs: 0, cost: null, fingerprint: null,
    });
  }
  return { evidenceIds };
}
