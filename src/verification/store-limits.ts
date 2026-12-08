// The evidence store's bounds (docs/specs/verification-layer/evidence-store.md §3): the spec's defaults, and the
// `evidence.*` settings of the user config over them.
import { readConfig, userConfigPath } from "../config/store";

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
/** The bounds a user may set (open-questions.md Q6); the others are fixed. */
const SETTABLE = ["artifactBytes", "verificationBytes", "runBytes", "storeBytes", "retentionDays"] as const;

/** The limits a user config gives (its `evidence` object); with no argument, the user's config file. A value that is
 *  not a positive number is ignored. */
export function storeLimits(config: { evidence?: Record<string, unknown> } = readConfig(userConfigPath()) as { evidence?: Record<string, unknown> }): StoreLimits {
	const set = config.evidence && typeof config.evidence === "object" ? config.evidence : {};
	const limits = { ...DEFAULT_LIMITS };
	for (const k of SETTABLE) { const v = set[k]; if (typeof v === "number" && Number.isFinite(v) && v > 0) limits[k] = v; }
	return limits;
}
