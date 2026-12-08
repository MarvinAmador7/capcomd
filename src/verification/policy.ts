// The run's verification policy (docs/specs/verification-layer/policies.md §2-3): `.capcomd/verify.json` read from the
// run's base commit, pinned for the run in kv `_policy` (reserved: an agent can't write it), and what it allows.
import type { Git } from "../merge/git";
import type { MergeConfig } from "../merge/config";
import type { Policy } from "./policy-types";

export const POLICY_FILE = ".capcomd/verify.json";
export const POLICY_KV = "_policy";

/** A policy file that doesn't parse: `pointer` (RFC 6901, "" for the whole file) names its first problem. */
export class PolicyError extends Error {
	constructor(readonly pointer: string, readonly problem: string) {
		super(`${POLICY_FILE}: ${pointer || "(the file)"}: ${problem}`);
		this.name = "PolicyError";
	}
}

/** What a run keeps in kv `_policy`. */
export interface PinnedPolicy {
	policy: Policy;
	/** The policy file's blob hash, or "default" (`VerificationDecision.policy`). */
	source: string;
	/** The commit the file was read from; null when none was read. */
	base: { branch: string; sha: string } | null;
	/** Why the default was pinned without reading the base (no repository, a remote that didn't answer). */
	note?: string;
}

const todo = (): never => { throw new Error("not implemented"); };

export async function loadPolicy(_git: Git, _baseSha: string): Promise<Policy> { return todo(); }
export async function basePolicy(_cfg: MergeConfig | null, _branch: string | undefined, _o: { timeoutMs?: number } = {}): Promise<PinnedPolicy> { return todo(); }
export async function pinPolicy(_runId: string, _policy: Policy, _from: Omit<PinnedPolicy, "policy"> = { source: "default", base: null }): Promise<PinnedPolicy> { return todo(); }
export async function runPolicy(_runId: string): Promise<Policy> { return todo(); }
export async function pinRunPolicy(_runId: string, _baseBranch: string | undefined): Promise<void> { return todo(); }
export function narrowAllowed(_policy: Policy, _check: string, _command: string): boolean { return todo(); }
