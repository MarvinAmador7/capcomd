// The `red-green` verifier (docs/specs/verification-layer/verifier-interface.md §4.3): kind `contrast`, claim
// `fails_without_change`, stage 2. Stub: WP-11 implements it.
import type { ArtifactRef } from "../../../packages/plugin/src/shapes";
import type { Verifier, VerifierContext } from "../../../packages/plugin/src/verifier";

export const RED_GREEN_VERIFIER = "red-green";

export interface RedGreenDeps {
	/** The operator's checks, by name, with their commands. */
	checks(ctx: Pick<VerifierContext, "runId" | "vfyId">): Promise<Record<string, string>> | Record<string, string>;
	/** The text of an output the workspace stored; null when it is not there. */
	output(ref: ArtifactRef): string | null;
}

export function allowedCheck(_policy: { narrow?: Record<string, string> }, _checks: Record<string, string>, _command: string): string | null {
	throw new Error("not implemented");
}

export function redGreenVerifier(_deps: RedGreenDeps): Verifier {
	throw new Error("not implemented");
}
