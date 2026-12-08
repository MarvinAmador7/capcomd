// The evidence store's bounds (docs/specs/verification-layer/evidence-store.md §3): the spec's defaults, and the
// `evidence.*` settings of the user config over them.
const MiB = 1024 * 1024;

export interface StoreLimits {
	/** One artifact. A text artifact over it is cut to its head and tail; a binary one is refused. */
	artifactBytes: number;
	/** What is kept of a text artifact over the bound: its first bytes, and its last. */
	textHeadBytes: number;
	textTailBytes: number;
	artifactsPerRecord: number;
	/** The artifacts of one verification, and of one run: over it artifacts are refused, records still written. */
	verificationBytes: number;
	runBytes: number;
	/** The store's blobs: over it, a sweep removes blobs of runs that ended more than `retentionDays` ago. */
	storeBytes: number;
	retentionDays: number;
	/** The most lines one read of an artifact returns. */
	readMaxLines: number;
}

export const DEFAULT_LIMITS: StoreLimits = {
	artifactBytes: 8 * MiB, textHeadBytes: 1 * MiB, textTailBytes: 3 * MiB, artifactsPerRecord: 16,
	verificationBytes: 64 * MiB, runBytes: 256 * MiB, storeBytes: 2048 * MiB, retentionDays: 14, readMaxLines: 400,
};

/** The limits a user config gives (its `evidence` object); with no argument, the user's config file. */
export function storeLimits(_config?: { evidence?: Record<string, unknown> }): StoreLimits {
	throw new Error("not implemented");
}
