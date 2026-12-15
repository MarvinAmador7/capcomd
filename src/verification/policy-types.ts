// The verification policy's shape (docs/specs/verification-layer/policies.md §2, §7) and the inputs of the pure
// decision (`decide.ts`). This file only defines shapes and the built-in default: loading a policy file from a run's
// base commit is `policy.ts`'s (WP-09).
import { z } from "zod";
import { ClaimKind, Strength } from "../api/contract";
import type { ClaimVerdict } from "../../packages/plugin/src/shapes";

const Fidelity = z.enum(["real", "logical", "fixture", "mock"]);

/** One thing a rule asks of a change: a claim kind, optionally one key of it, and what its passing evidence must have. */
export const Requirement = z.strictObject({
	claim: ClaimKind,
	key: z.string().optional().describe("One claim of the kind; absent means every claim of the kind"),
	strengths: z.array(Strength).optional().describe("Every listed strength must be in the claim's verdict"),
	fidelity: z.array(Fidelity).optional().describe("Allowed values of the passing evidence's fidelity"),
	fresh: z.boolean().optional().describe("true: evidence may not be reused by fingerprint"),
	place: z.array(z.string()).optional().describe("Allowed places of the passing evidence"),
});
export type Requirement = z.infer<typeof Requirement>;

/** When a rule applies. Every condition that is present must hold; `{}` always matches. */
export const RuleWhen = z.strictObject({
	kinds: z.array(z.string()).optional().describe("The change has at least one of these kinds"),
	paths: z.array(z.string()).optional().describe("At least one changed path matches one of these globs"),
	minChangedLines: z.number().int().nonnegative().optional().describe("The change has at least this many changed lines"),
	reviewerConfigured: z.boolean().optional().describe("Whether the run has a reviewer profile"),
});
export type RuleWhen = z.infer<typeof RuleWhen>;

export const Rule = z.strictObject({
	id: z.string().min(1),
	when: RuleWhen,
	require: z.array(Requirement).default([]).describe("Claims that gate the change"),
	advise: z.array(Requirement).default([]).describe("Claims that are run and reported, and never block"),
});
export type Rule = z.infer<typeof Rule>;

/** How a change gets one kind (policies.md §3). */
export const KindRule = z.strictObject({
	note: z.string().optional(),
	match: z.string().optional(),
	paths: z.array(z.string()).optional(),
	onlyPaths: z.array(z.string()).optional(),
});
export type KindRule = z.infer<typeof KindRule>;

/** Independent files are the smallest safe restart boundary. The environment revision is the
 * operator's promise that fixtures are reconstructible from the same tree on this host. */
const CasePath = z.string().max(512).regex(/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.(?:test|spec)\.[cm]?[jt]sx?$/);
export const BunRecipe = z.strictObject({
	version: z.literal(1),
	independentFiles: z.literal(true),
	environment: z.string().min(1).max(128),
	files: z.array(z.strictObject({
		path: CasePath,
		cases: z.array(z.array(z.string().min(1).max(1024)).min(1).max(64)).min(1)
			.refine(rows => new Set(rows.map(row => JSON.stringify(row))).size === rows.length, "duplicate case"),
	})).min(1).max(512).refine(rows => new Set(rows.map(row => row.path)).size === rows.length, "duplicate file"),
});
export type BunRecipe = z.infer<typeof BunRecipe>;

/** `.capcomd/verify.json`. Unknown keys are refused, so a misspelled one is an error and not a silently weaker policy. */
export const Policy = z.strictObject({
	version: z.literal(1),
	mode: z.enum(["shadow", "enforce"]).default("shadow").describe("shadow computes and reports; enforce gates"),
	testGlobs: z.array(z.string()).optional(),
	bunCases: z.record(z.string().regex(/^[a-zA-Z0-9_.-]+$/), BunRecipe).optional(),
	protected: z.array(z.string()).optional(),
	kinds: z.record(z.string(), KindRule).optional(),
	rules: z.array(Rule),
	scope: z.strictObject({ allow: z.array(z.string()).optional(), deny: z.array(z.string()).optional() }).optional(),
	narrow: z.record(z.string(), z.string()).optional(),
	inconclusive: z.strictObject({
		retry: z.number().int().nonnegative().default(0),
		then: z.enum(["hold", "deny", "allow_with_note"]).default("hold"),
	}).default({ retry: 0, then: "hold" }).describe("What an open requirement becomes"),
	baseline: z.enum(["blocking", "background", "off"]).optional(),
	baselineRed: z.enum(["ask", "compare", "refuse"]).optional(),
	goalIntegration: z.enum(["required", "advisory", "off"]).optional(),
	kindRequired: z.boolean().optional(),
	sameFamilyOk: z.boolean().optional(),
	enforceProtected: z.boolean().optional(),
	holdOnInvariant: z.array(z.string()).optional(),
	budgets: z.strictObject({ perVerificationUsd: z.number().optional(), perVerificationMinutes: z.number().optional() }).optional(),
}).superRefine((p, ctx) => {
	// policies.md §4 step 6: an open requirement may pass with a note only where nothing is required.
	if (p.inconclusive.then !== "allow_with_note") return;
	p.rules.forEach((r, i) => {
		if (r.require.length > 0) ctx.addIssue({ code: "custom", path: ["rules", i, "require"], message: `inconclusive.then "allow_with_note" is only valid for advised claims: rule ${r.id} has required ones` });
	});
});
export type Policy = z.infer<typeof Policy>;

/** The policy of a project with no `.capcomd/verify.json` (policies.md §7). `Decision.policy` is then "default". */
export const DEFAULT_POLICY: Policy = Policy.parse({
	version: 1,
	mode: "shadow",
	rules: [
		{ id: "always", when: {}, require: [{ claim: "merges_cleanly" }, { claim: "checks_pass", strengths: ["reproduced"] }], advise: [{ claim: "tests_not_weakened" }, { claim: "scope_respected" }] },
		{ id: "review", when: { reviewerConfigured: true }, require: [{ claim: "accepted_by_judge" }] },
	],
});

/**
 * One claim's verdict as `decide` reads it. A `ClaimVerdict` alone names only its `claimId`, so the caller (the
 * pipeline) adds what a requirement is matched on. All verdicts given to one `decide` call are for one subject tree.
 */
export type JudgedClaim = ClaimVerdict & {
	kind: z.infer<typeof ClaimKind>;
	/** The claim's key; "" when the kind has one claim. */
	key: string;
	/** The `fidelity` values of the passing evidence. A requirement that names `fidelity` is open without them. */
	fidelities?: Array<z.infer<typeof Fidelity>>;
	/** The `environment.place` values of the passing evidence. A requirement that names `place` is open without them. */
	places?: string[];
	/** The waiver behind a `not_run/waived` verdict; it goes into `VerificationDecision.waivers`. */
	waiverId?: string;
};

/** What `matchRules` and `decide` know about the change under verification. */
export interface PolicyChange {
	/** The change's kinds: derived from the diff, declared at spawn, implied by its claims (policies.md §3). */
	kinds: string[];
	/** Changed paths, relative to the repository root, with forward slashes. */
	paths: string[];
	/** Lines added plus lines removed. */
	changedLines: number;
	/** Whether the run has a reviewer profile. */
	reviewerConfigured: boolean;
}
