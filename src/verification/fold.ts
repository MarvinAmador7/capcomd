// The verdict fold (docs/specs/verification-layer/model.md §7). Stub: the red commit.
import type { Cause, Claim, ClaimKind, ClaimVerdict, Evidence, Strength } from "../../packages/plugin/src/shapes";

/** What the fold needs beside the claim and its evidence; the caller reads it from the run tree and the policy. */
export interface FoldContext {
	/** The claim's subject tree: a `Claim` does not carry it. Evidence for another tree is ignored. */
	tree: string;
	/** Agent ids of everyone who worked on the change. */
	authors: string[];
	/** Model families of the authors. */
	authorFamilies: string[];
	/** The policy's `sameFamilyOk`: a judge of an author's family may be independent. */
	sameFamilyOk: boolean;
	/** An open waiver names this claim. */
	waived: boolean;
	/** Why nothing ran, from the pipeline, when no record is left; "not_applicable" when absent. */
	notRunCause?: Cause;
}

export function strengthsOf(_evidence: Evidence, _ctx: Pick<FoldContext, "authors" | "authorFamilies" | "sameFamilyOk">, _kind?: ClaimKind): Strength[] {
	throw new Error("not implemented");
}

export function foldClaim(_claim: Claim, _evidence: readonly Evidence[], _ctx: FoldContext): ClaimVerdict {
	throw new Error("not implemented");
}
