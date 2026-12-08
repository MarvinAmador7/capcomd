// `legacy-judge` (docs/specs/verification-layer/verifier-interface.md §4.7): today's `verify.judging` judges as a
// stage-4 verifier. Stub: WP-10's red commit.
import type { Claim } from "../../../packages/plugin/src/shapes";
import type { Verifier } from "../../../packages/plugin/src/verifier";

export const LEGACY_JUDGE = "legacy-judge";

/** What today's verify.judging answered (src/primitives/ops.ts verifyJudging), with the kernel's review of it. */
export interface LegacyJudges {
	/** The listeners, in the order they are asked. */
	plugins: string[];
	/** The plugin that denied; "capcomd" when the judges could not be asked; null when all allowed. */
	deniedBy: string | null;
	reasons: string[];
	/** The configured reviewer's review as the kernel counts it; null when none is configured or none was reached. */
	review: { profile: string; agentId: string | null; passed: boolean; reasons: string[]; error?: string } | null;
}

export interface LegacyJudgeDeps {
	/** Asks the judges as today's verify does, once. null: today's verify does not ask them (its checks did not pass). */
	judge(): Promise<LegacyJudges | null>;
}

/** The claims of the legacy judges: `checks_pass` with key `judge:<plugin>` each, and `accepted_by_judge` with a reviewer. */
export function judgeClaims(_o: { runId: string; tree: string; plugins: string[]; reviewer: string | null }): Claim[] {
	throw new Error("not implemented");
}

export function legacyJudge(_deps: LegacyJudgeDeps): Verifier {
	throw new Error("not implemented");
}
