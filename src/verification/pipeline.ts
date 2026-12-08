// The verification pipeline (docs/specs/verification-layer/verifier-interface.md §5): the integrate step, the claims
// the policy asks for, the verifiers by stage, the fold and the decision. Stub: WP-10's red commit.
import type { Claim, ClaimKind, Evidence, Subject, Untrusted, Verification, VerificationDecision } from "../../packages/plugin/src/shapes";
import type { EvidenceDraft, Verifier, VerifierContext, Workspace } from "../../packages/plugin/src/verifier";
import type { Integration } from "../merge/types";
import type { JudgedClaim, Policy } from "./policy-types";
import type { EvidenceStore } from "./store";

export type Diff = VerifierContext["diff"];
/** A claim's verdict with what a requirement is matched on, and whether the policy requires it. */
export type PipelineVerdict = JudgedClaim & { required: boolean };

export interface PipelineContext {
	runId: string; vfyId: string;
	store: EvidenceStore;
	policy: Policy;
	/** The policy file's blob hash; "default" for the built-in one. */
	policyId?: string;
	/** The integrate step (WP-46's action). An `ok` answer's worktree is released by the pipeline, whatever happens. */
	integrate(): Promise<Integration>;
	release(worktree: string): Promise<void>;
	/** The tree of a commit; null when it can't be read. */
	treeOf?(sha: string): Promise<string | null>;
	/** The change: the integrated tree against its target. Default: an empty diff. */
	diff?(i: Extract<Integration, { ok: true }>): Promise<Diff>;
	/** The names of the checks this verification runs: one `checks_pass` claim each. */
	checks: string[];
	/** Claims beside the policy's (a task's, the legacy judges'), for the subject once it is known. */
	claims?(subject: Subject): Claim[];
	/** The verifiers to plan from. Default: the registry's (`verifiersFor`). */
	verifiers?: Verifier[];
	/** A `checks_pass` claim no verifier takes: today's checks result as one record of the `command` verifier. */
	fallback?(claim: Claim): Promise<EvidenceDraft | null>;
	/** The workspace a verifier of a kind that has one gets. Default: none. */
	workspace?(i: Extract<Integration, { ok: true }>, subject: Subject): Workspace | null;
	/** Shadow mode: start a stage the rule would not start (the legacy flow asks its judges as it always did). */
	startAnyway?(stage: number): boolean;
	reviewerConfigured?: boolean;
	/** The agents who worked on the change. */
	authors?: string[];
	/** The change's kinds (policies.md §3). */
	kinds?: string[];
	task?: Untrusted | null;
	acceptance?: unknown;
	/** Each record, once written. */
	onEvidence?(e: Evidence): void | Promise<void>;
	/** Runs `fn` under a lock class. Default: at once (named locks are WP-19's). */
	lock?<T>(lockClass: string, fn: () => Promise<T>): Promise<T>;
	sleep?(ms: number): Promise<void>;
	signal?: AbortSignal;
	now?(): number;
}

export interface PipelineResult {
	integration: Integration;
	/** null: nothing to verify (no repository, already on the target, the branch is missing). */
	subject: Subject | null;
	claims: Claim[];
	verdicts: PipelineVerdict[];
	decision: VerificationDecision | null;
	evidence: { count: number; bytes: number };
	/** The verifiers that ran in this call, in order. */
	ran: string[];
}

/** "clm-" + the first 16 hex of sha256(runId, subject.tree, kind, key). */
export function claimIdOf(_runId: string, _tree: string, _kind: ClaimKind, _key: string): string {
	throw new Error("not implemented");
}

/** A verification's `outcome` in shadow mode, from its `state` as today decides it and its required verdicts. */
export function verificationOutcome(_passed: boolean, _verdicts: readonly PipelineVerdict[]): NonNullable<Verification["outcome"]> {
	throw new Error("not implemented");
}

export async function runPipeline(_ctx: PipelineContext): Promise<PipelineResult> {
	throw new Error("not implemented");
}
