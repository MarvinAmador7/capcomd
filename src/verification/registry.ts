// The verifier registry (ADR-030; docs/specs/verification-layer/verifier-interface.md §2).
import type { ClaimKind } from "../../packages/plugin/src/shapes";
import type { Disposable } from "../../packages/plugin/src/context";
import type { PluginHost } from "../../packages/plugin/src/host/host";
import type { Verifier, VerifierContext } from "../../packages/plugin/src/verifier";

type Hosted = Pick<PluginHost, "contributions">;

export function useVerifierHost(_h: Hosted | null): void { throw new Error("not implemented"); }
export function registerVerifier(_impl: Verifier): Disposable { throw new Error("not implemented"); }
export function verifierNamed(_name: string): Verifier | undefined { throw new Error("not implemented"); }
export function verifiersFor(_claimKinds: readonly ClaimKind[]): Verifier[] { throw new Error("not implemented"); }
export async function runVerifierSafely(_verifier: Verifier, _ctx: VerifierContext): Promise<{ evidenceIds: string[] }> { throw new Error("not implemented"); }
