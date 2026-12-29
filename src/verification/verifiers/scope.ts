// `scope`: claim `scope_respected`, stage 0, reads the diff's paths only. A change may touch what its task owns
// (`contract.owns`, set at spawn: `capcomd spawn --owns 'src/checkout/**'`) and what the project's policy allows
// (`scope.allow`), and never what the policy denies. With neither said there is nothing to hold it to:
// the verification does not plan it (`limited`), and the claim stays not run.
import type { Verifier, VerifierDescriptor } from "../../../packages/plugin/src/verifier";
import { matchAny } from "../globs";

export const SCOPE_VERIFIER = "scope";
const DESCRIPTOR: VerifierDescriptor = {
	name: SCOPE_VERIFIER, version: "1", kind: "static", claimKinds: ["scope_respected"], needs: [], stage: 0,
	hermetic: true, lockClass: null, loadSensitive: false, cost: { typicalMs: 10 }, seesAuthorContext: false, maturity: "experimental",
};
export const OWNS_MAX = 40;
const OWNS_MAX_CHARS = 300;
const MAX_LINES = 40;
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** `owns` as it is kept: globs or paths relative to the repository; a folder (`src/checkout` or `src/checkout/`) owns
 *  what is in it. A list, or one comma-separated string (commas inside `{a,b}` stay). Throws a message for a person. */
export function parseOwns(x: unknown): string[] {
	const list = typeof x === "string" ? x.split(/,(?![^{]*\})/) : x;
	if (!Array.isArray(list) || list.some((p) => typeof p !== "string")) throw new Error("owns takes paths or globs, e.g. src/checkout/**");
	const out = [...new Set(list.map((p: string) => p.trim().replace(/^(\.\/)+/, "")).filter(Boolean))];
	if (!out.length || out.length > OWNS_MAX) throw new Error(`owns takes 1 to ${OWNS_MAX} paths or globs`);
	const bad = out.find((p) => p.length > OWNS_MAX_CHARS || p.startsWith("/") || p.split("/").includes(".."));
	if (bad) throw new Error(`owns takes paths inside the repository, not ${JSON.stringify(cut(bad, 80))}`);
	return out;
}

const covers = (globs: readonly string[], path: string) => matchAny(globs.flatMap((g) => (g.endsWith("/") ? [`${g}**`] : [g, `${g}/**`])), path);

export function outside(paths: readonly string[], of: { owns?: readonly string[]; allow?: readonly string[]; deny?: readonly string[] }): { denied: string[]; stray: string[] } {
	const denied = paths.filter((p) => of.deny?.length && covers(of.deny, p));
	const stray = paths.filter((p) => !denied.includes(p) && ((of.owns?.length && !covers(of.owns, p)) || (of.allow?.length && !covers(of.allow, p))));
	return { denied, stray };
}

/** Whether anything says which files a change may touch. */
export const limited = (owns: readonly string[] | null, scope: { allow?: string[]; deny?: string[] } | undefined) => !!(owns?.length || scope?.allow?.length || scope?.deny?.length);

export function scopeVerifier(owns: readonly string[] | null): Verifier {
	return {
		describe: () => DESCRIPTOR,
		applies: () => true,
		async run(ctx) {
			const { allow, deny } = ctx.policy.scope ?? {};
			const { denied, stray } = outside(ctx.diff.files.map((f) => f.path), { owns: owns ?? [], allow, deny });
			const lines = [...denied.map((p) => `Not allowed: ${p}`), ...stray.map((p) => `Outside its task: ${p}`)];
			const id = await ctx.evidence.record({
				claimIds: ctx.claims.map((c) => c.claimId), recipe: null, outcome: lines.length ? "fail" : "pass",
				reach: { units: ctx.diff.files.length, witness: null }, sensitivity: { kind: "none", detail: "" }, fidelity: null, attempt: 1, attemptsAgree: null,
				summary: cut(!lines.length ? "stayed within its files" : lines.length === 1 ? lines[0]! : `${lines[0]} (+${lines.length - 1} more)`, 240),
				excerpt: lines.length ? [...lines.slice(0, MAX_LINES - 1).map((l) => cut(l, 200)), ...(lines.length >= MAX_LINES ? [`and ${lines.length - MAX_LINES + 1} more`] : [])].join("\n") : null,
				artifacts: [], durationMs: 0, queuedMs: 0, cost: null, fingerprint: null,
			});
			return { evidenceIds: [id] };
		},
	};
}
