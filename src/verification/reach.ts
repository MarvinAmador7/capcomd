// How much work a check's output says it did (docs/specs/verification-layer/model.md §6): bun test's summary.

/** `units`: tests executed (passed and failed). `failedNames`: the failing tests, as the runner names them. */
export interface Units { units: number; passed: number; failed: number; failedNames: string[]; runner: "bun" }

export function parseUnits(_output: string): Units | null {
	throw new Error("not implemented");
}
