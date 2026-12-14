// The outcome table of every command-running verifier (docs/specs/verification-layer/verifier-interface.md §3): how a
// command run ended, as an evidence outcome. `fail` is only ever the product's doing; a run that could not start, was
// stopped or was cancelled says nothing about the change and is `inconclusive` with its cause.
import type { Cause, EvidenceOutcome } from "../../packages/plugin/src/shapes";

/** How a command run ended: `code` null when it never started; `stage` when what failed came before the command (the
 *  place could not be set up, the dependencies did not install); `timedOut`: it was stopped at its limit; `aborted`:
 *  the verification's signal fired; `testTimeoutsOnly`: its output says every failing test failed by its own time limit
 *  and nothing else failed (reach.ts `failureReport`). */
export interface CommandEnd { code: number | null; stage?: "setup" | "deps"; timedOut?: boolean; aborted?: boolean; testTimeoutsOnly?: boolean }

/**
 * In this order: aborted → `inconclusive/cancelled`; the limit → `inconclusive/timeout`; a stage, or exit 127 (the
 * shell's "command not found": a program the command names is not in the place) → `inconclusive/environment`; no exit
 * code without a stage (the run's own machinery gave no answer) → `inconclusive/infrastructure`; exit 0 → `pass`
 * (subject to reach: the caller turns 0 units into `inconclusive/vacuous`); any other exit whose failing tests all ran
 * out of time → `inconclusive/timeout` (they could not finish: no test showed the change wrong); any other exit → `fail`.
 */
export function outcomeOf(end: CommandEnd): { outcome: EvidenceOutcome; cause?: Cause } {
	if (end.aborted) return { outcome: "inconclusive", cause: "cancelled" };
	if (end.timedOut) return { outcome: "inconclusive", cause: "timeout" };
	if (end.stage || end.code === 127) return { outcome: "inconclusive", cause: "environment" };
	if (end.code === null) return { outcome: "inconclusive", cause: "infrastructure" };
	if (end.code === 0) return { outcome: "pass" };
	return end.testTimeoutsOnly ? { outcome: "inconclusive", cause: "timeout" } : { outcome: "fail" };
}
