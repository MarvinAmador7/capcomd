// `legacy-judge` (docs/specs/verification-layer/verifier-interface.md §4.7): today's `verify.judging` judges as one
// stage-4 verifier of kind `service`. It asks nobody itself: `judge` is the verify's own call of the hook (src/primitives/
// ops.ts verifyJudging), made once, as and when it always was; this turns the answer into evidence. Each listener is a
// `checks_pass` claim with key `judge:<plugin>` (allow → pass, deny → fail with its reasons, could not be asked →
// inconclusive/verifier_error); the configured reviewer's review, as the kernel counts it, is `accepted_by_judge`, until
// the reviewer is a verifier of its own (WP-16). Nothing about the plugins or their order changes.
import type { Claim } from "../../../packages/plugin/src/shapes";
import type { EvidenceDraft, Verifier, VerifierDescriptor } from "../../../packages/plugin/src/verifier";
import { claimIdOf } from "../pipeline";

export const LEGACY_JUDGE = "legacy-judge";
const DESCRIPTOR: VerifierDescriptor = {
	name: LEGACY_JUDGE, version: "1", kind: "service", claimKinds: ["checks_pass", "accepted_by_judge"], needs: [], stage: 4,
	hermetic: true, lockClass: null, loadSensitive: false, cost: { typicalMs: 120_000 }, seesAuthorContext: true, maturity: "blocking",
};

/** What today's verify.judging answered (src/primitives/ops.ts verifyJudging), with the kernel's review of it. */
export interface LegacyJudges {
	/** The listeners, in the order they are asked. */
	plugins: string[];
	/** The plugin that denied; "capcomd" when the judges could not be asked; null when all allowed. */
	deniedBy: string | null;
	reasons: string[];
	/** The configured reviewer's review as the kernel counts it; null when none is configured or none was reached. */
	review: { profile: string; agentId: string | null; passed: boolean; reasons: string[]; error?: string } | null;
}

export interface LegacyJudgeDeps {
	/** Asks the judges as today's verify does, once. null: today's verify does not ask them (its checks did not pass). */
	judge(): Promise<LegacyJudges | null>;
}

const PREFIX = "judge:";
const cut = (s: string, max = 240) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The claims of the legacy judges: `checks_pass` with key `judge:<plugin>` each, and `accepted_by_judge` with a reviewer. */
export function judgeClaims(o: { runId: string; tree: string; plugins: string[]; reviewer: string | null }): Claim[] {
	const claim = (kind: Claim["kind"], key: string, statement: string, params: Record<string, unknown>): Claim =>
		({ claimId: claimIdOf(o.runId, o.tree, kind, key), kind, key, statement: cut(statement, 200), origin: "policy", madeBy: null, params: { ...params, verifier: LEGACY_JUDGE } });
	return [
		...o.plugins.map((p) => claim("checks_pass", `${PREFIX}${p}`, `the ${p} plugin's judge allows the change`, { plugin: p })),
		...(o.reviewer ? [claim("accepted_by_judge", "", `the reviewer (${o.reviewer}) accepts the change`, { profile: o.reviewer })] : []),
	];
}

export function legacyJudge(deps: LegacyJudgeDeps): Verifier {
	return {
		describe: () => DESCRIPTOR,
		applies: (ctx) => ctx.claims.some((c) => c.params.verifier === LEGACY_JUDGE),
		async run(ctx) {
			const started = Date.now();
			const judges = await deps.judge();
			const durationMs = Date.now() - started;
			const record = (claim: Claim, said: Pick<EvidenceDraft, "outcome" | "cause" | "summary">) => ctx.evidence.record({
				claimIds: [claim.claimId], recipe: null, reach: null, sensitivity: { kind: "none", detail: "" }, fidelity: null, attempt: 1, attemptsAgree: null,
				excerpt: null, artifacts: [], durationMs, queuedMs: 0, cost: null, fingerprint: null, ...said, summary: cut(said.summary),
			});
			const skipped = (why: string) => ({ outcome: "not_run" as const, cause: "upstream_failed" as const, summary: why });
			const evidenceIds: string[] = [];
			const denier = judges?.deniedBy ? judges.plugins.indexOf(judges.deniedBy) : -1;
			for (const claim of ctx.claims) {
				if (claim.params.verifier !== LEGACY_JUDGE) continue;
				if (!judges) { evidenceIds.push(await record(claim, skipped("the judges were not asked: the checks did not pass"))); continue; }
				const why = judges.reasons.join("; ") || "no reason given";
				if (claim.kind === "accepted_by_judge") {
					const r = judges.review;
					evidenceIds.push(await record(claim, !r ? skipped(`the reviewer was not asked: ${judges.deniedBy ?? "a judge"} denied the change first`)
						: r.passed ? { outcome: "pass", summary: `the reviewer (${r.profile}) accepted the change${r.reasons.length ? `: ${r.reasons.join("; ")}` : ""}` }
						: r.error ? { outcome: "inconclusive", cause: "verifier_error", summary: `the reviewer (${r.profile}) gave no verdict: ${r.error}` }
						: { outcome: "fail", summary: `the reviewer (${r.profile}) rejected the change: ${r.reasons.join("; ") || "no reason given"}` }));
					continue;
				}
				const plugin = claim.key.startsWith(PREFIX) ? claim.key.slice(PREFIX.length) : claim.key;
				const at = judges.plugins.indexOf(plugin);
				evidenceIds.push(await record(claim,
					// Denied by nobody on the list (the hook could not be fired, the daemon is stopping): no judge answered.
					judges.deniedBy && denier < 0 ? { outcome: "inconclusive", cause: "verifier_error", summary: `${plugin} could not be asked (${judges.deniedBy}): ${why}` }
					: at < 0 ? { outcome: "inconclusive", cause: "verifier_error", summary: `${plugin} was not among the judges asked` }
					: denier >= 0 && at > denier ? skipped(`${plugin} was not asked: ${judges.deniedBy} denied the change first`)
					: at === denier ? { outcome: "fail", summary: `${plugin} denied the change: ${why}` }
					: { outcome: "pass", summary: `${plugin} allowed the change` }));
			}
			return { evidenceIds };
		},
	};
}
