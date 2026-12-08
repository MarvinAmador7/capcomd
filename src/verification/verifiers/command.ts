// The `command` verifier (docs/specs/verification-layer/verifier-interface.md §4.1): kind `command`, claim
// `checks_pass`. A check run becomes an evidence record with the whole output, an excerpt, units of work, and
// `inconclusive` when it could not run.
import type { Verifier, VerifierContext } from "../../../packages/plugin/src/verifier";
import type { ChecksResult } from "../../merge/verify";

/** One run of a named operator check on the subject tree. `command`: what the run's recorded checks name for it ("" when
 *  none is configured). `result`: WP-46's `runCheck` answer; its `outputFile`, when there is one, is read and deleted. */
export interface CheckRun { command: string; result: ChecksResult; timeoutMs?: number; envKeys?: string[]; queuedMs?: number }

export interface CommandVerifierDeps {
	/** Runs the check named `check` (the command comes from the run's recorded checks, never from the claim). */
	runCheck(check: string, ctx: Pick<VerifierContext, "runId" | "subject" | "signal">): Promise<CheckRun>;
}

export const COMMAND_VERIFIER = "command";

export function commandVerifier(_deps: CommandVerifierDeps): Verifier {
	throw new Error("not implemented");
}
