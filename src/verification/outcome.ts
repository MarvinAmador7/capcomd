// The outcome table of every command-running verifier (docs/specs/verification-layer/verifier-interface.md §3).
import type { Cause, EvidenceOutcome } from "../../packages/plugin/src/shapes";

/** How a command run ended: `code` null when it never started; `stage` when what failed came before the command. */
export interface CommandEnd { code: number | null; stage?: "setup" | "deps"; timedOut?: boolean; aborted?: boolean }

export function outcomeOf(_end: CommandEnd): { outcome: EvidenceOutcome; cause?: Cause } {
	throw new Error("not implemented");
}
