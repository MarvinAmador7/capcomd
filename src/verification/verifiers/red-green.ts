// The `red-green` verifier (docs/specs/verification-layer/verifier-interface.md §4.3): kind `contrast`, claim
// `fails_without_change`, stage 2. It shows that the change's tests test the change: the claim's command is run on the
// subject tree (green), then on the base with only the change's test files put on it (red: the new tests on the old
// code). Green must pass and red must fail; a test that passes without the change fails the claim. Both outputs are
// artifacts of one record. It runs nothing itself: the runs are the workspace's (the pipeline's, in the verification's
// own place), and the command is one of the operator's checks or a narrowing the run's policy allows, never anything else.
import type { ArtifactRef, Claim, Recipe } from "../../../packages/plugin/src/shapes";
import type { EvidenceDraft, Verifier, VerifierContext, VerifierDescriptor, Workspace } from "../../../packages/plugin/src/verifier";
import { matchAny } from "../globs";
import { outcomeOf } from "../outcome";
import { narrowAllowed } from "../policy";
import { parseUnits, type Units } from "../reach";
import { excerptOf } from "../store";

export const RED_GREEN_VERIFIER = "red-green";

export interface RedGreenDeps {
	/** The operator's checks, by name, with their commands. */
	checks(ctx: Pick<VerifierContext, "runId" | "vfyId">): Promise<Record<string, string>> | Record<string, string>;
	/** The text of an output the workspace stored; null when it is not there. */
	output(ref: ArtifactRef): string | null;
	/** What a run's recipe says of the place's runs: the names of the variables they get, and their limit (0: none). */
	envKeys?: string[];
	timeoutMs?: number;
}

const DESCRIPTOR: VerifierDescriptor = {
	name: RED_GREEN_VERIFIER, version: "1", kind: "contrast", claimKinds: ["fails_without_change"], needs: ["git", "exec"], stage: 2,
	hermetic: true, lockClass: "heavy", loadSensitive: false, cost: { typicalMs: 120_000 }, seesAuthorContext: false, maturity: "experimental",
};

/** The test files of a project whose policy names none (`testGlobs`). */
export const DEFAULT_TEST_GLOBS = ["**/*.test.*", "**/*.spec.*", "**/*_test.*", "**/test_*.py", "**/__tests__/**", "test/**", "tests/**"];
const SUMMARY_MAX = 240;
const NAMES_MAX = 3;
const cut = (s: string, max = SUMMARY_MAX) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim() ?? "";
const said = (e: unknown) => firstLine(e instanceof Error ? e.message : String(e));
const NONE = { kind: "none" as const, detail: "" };
/** What a record of this verifier always says the same. */
const BASE = { fidelity: null, attempt: 1, attemptsAgree: null, cost: null, fingerprint: null, queuedMs: 0 };

/**
 * The check `command` is, or narrows (policies.md §3): the name of the operator's check whose command it is verbatim,
 * else of the first check whose `narrow` pattern in the policy matches the whole command. null: neither, and it is
 * never run. A pattern for a check the run does not have allows nothing.
 */
export function allowedCheck(policy: { narrow?: Record<string, string> }, checks: Record<string, string>, command: string): string | null {
	if (!command.trim()) return null;
	const names = Object.keys(checks);
	const same = names.find((n) => checks[n]!.trim() !== "" && checks[n] === command);
	if (same !== undefined) return same;
	const narrow = { narrow: policy.narrow } as Parameters<typeof narrowAllowed>[0];
	return names.find((n) => narrowAllowed(narrow, n, command)) ?? null;
}

/** A path inside the checkout: relative, no `..`, nothing git reads as an option. */
const inside = (p: unknown): p is string => typeof p === "string" && p !== "" && !p.startsWith("/") && !p.startsWith("-") && !p.split("/").includes("..") && !p.includes("\0");

/** The claim's `testPaths`, else the test files the diff adds or modifies. null: `testPaths` is not a list of paths. */
function testPathsOf(claim: Claim, ctx: Pick<VerifierContext, "diff" | "policy">): string[] | null {
	const given = claim.params.testPaths;
	if (given !== undefined) return Array.isArray(given) && given.length > 0 && given.every(inside) ? [...new Set(given as string[])].sort() : null;
	const globs = ctx.policy.testGlobs.length ? ctx.policy.testGlobs : DEFAULT_TEST_GLOBS;
	return ctx.diff.files.filter((f) => (f.status === "A" || f.status === "M") && matchAny(globs, f.path)).map((f) => f.path).sort();
}

interface Run { end: ReturnType<typeof outcomeOf>; code: number; stage?: "setup" | "deps"; text: string; units: Units | null; durationMs: number }

export function redGreenVerifier(deps: RedGreenDeps): Verifier {
	async function exec(ctx: VerifierContext, ws: Workspace, recipe: Recipe): Promise<Run> {
		const r = await ws.exec(recipe);
		const text = deps.output(r.output) ?? "";
		// The workspace answers -1 for a run that gave no exit code.
		const end = outcomeOf({ code: r.code === -1 ? null : r.code, ...(r.stage ? { stage: r.stage } : {}), timedOut: r.timedOut, aborted: ctx.signal.aborted });
		return { end, code: r.code, ...(r.stage ? { stage: r.stage } : {}), text, units: end.outcome === "pass" || end.outcome === "fail" ? parseUnits(text) : null, durationMs: r.durationMs };
	}
	/** Why a run could not tell, in a few words. */
	const couldNot = (r: Run) =>
		r.end.cause === "timeout" ? "stopped at its time limit"
		: r.end.cause === "cancelled" ? "cancelled"
		: r.end.cause === "environment" ? (r.stage ? `could not run (${r.stage}): ${firstLine(r.text)}` : `exit ${r.code}: a program the command runs was not found`)
		: "the run gave no exit code";

	async function one(ctx: VerifierContext, claim: Claim): Promise<string> {
		const started = Date.now();
		const record = (d: Pick<EvidenceDraft, "outcome" | "summary"> & Partial<EvidenceDraft>) => ctx.evidence.record({
			...BASE, claimIds: [claim.claimId], recipe: null, reach: null, sensitivity: NONE, excerpt: null, artifacts: [], durationMs: Date.now() - started, ...d, summary: cut(d.summary),
		});
		const command = typeof claim.params.command === "string" ? claim.params.command.trim() : "";
		if (!command) return record({ outcome: "not_run", cause: "not_applicable", summary: "the claim names no command to run (params.command)" });
		// Before anything runs: only an operator's check, or a narrowing of one the run's policy allows.
		let check: string | null;
		try { check = allowedCheck(ctx.policy, await deps.checks(ctx), command); }
		catch (e) { return record({ outcome: "inconclusive", cause: "infrastructure", summary: `the run's checks could not be read: ${said(e)}` }); }
		if (check === null) return record({ outcome: "not_run", cause: "skipped_by_policy", summary: `\`${cut(command, 80)}\` is not one of the run's checks or an allowed narrowing of one (the policy's \`narrow\`): not run` });
		const ws = ctx.workspace;
		if (!ws) return record({ outcome: "not_run", cause: "unsupported_environment", summary: "there is no checkout to run the tests in" });
		const baseTree = ctx.subject.baseTree;
		if (!baseTree) return record({ outcome: "inconclusive", cause: "infrastructure", summary: "the base's tree is not known, so there is nothing to run the tests without the change on" });
		const paths = testPathsOf(claim, ctx);
		if (paths === null) return record({ outcome: "not_run", cause: "not_applicable", summary: "the claim's testPaths must be paths inside the repository" });
		if (!paths.length) return record({ outcome: "inconclusive", cause: "vacuous", summary: "the change adds or modifies no test file (the policy's testGlobs), so there is no test to run without it" });

		const shape = { command, cwd: ".", envKeys: deps.envKeys ?? [], timeoutMs: deps.timeoutMs ?? 0 };
		const greenRecipe: Recipe = { ...shape, tree: ctx.subject.tree };
		const redRecipe: Recipe = { ...shape, tree: baseTree, overlay: { fromTree: ctx.subject.tree, paths } };
		const artifacts: ArtifactRef[] = [];
		let unstored = "";
		const keep = async (name: string, text: string) => {
			// A store at its bound refuses the artifact: the outcome is still recorded, and says the output is not there.
			try { artifacts.push(await ctx.evidence.artifact(name, text, "text/plain")); } catch (e) { unstored = ` (output not stored: ${said(e)})`; }
		};
		const broken = (where: string, e: unknown, recipe: Recipe) => record({ outcome: "inconclusive", cause: ctx.signal.aborted ? "cancelled" : "infrastructure", recipe, artifacts, summary: `the run ${where} could not be made: ${said(e)}` });
		const counts = (u: Units | null) => (u ? ` (${u.passed} pass, ${u.failed} fail)` : "");

		// 1. Green: the command on the subject tree.
		ctx.heartbeat("red-green: the tests on the change");
		let green: Run;
		try { green = await exec(ctx, ws, greenRecipe); } catch (e) { return broken("on the change", e, greenRecipe); }
		await keep("green.txt", green.text);
		const greenDone = { recipe: greenRecipe, artifacts, excerpt: green.text.trim() ? excerptOf(green.text) : null };
		if (green.end.outcome === "inconclusive") return record({ ...greenDone, outcome: "inconclusive", cause: green.end.cause!, summary: `on the change: ${couldNot(green)}${unstored}` });
		if (green.end.outcome === "fail") return record({ ...greenDone, outcome: "fail", summary: `not green on the change: exit ${green.code}${counts(green.units)}${green.units?.failedNames.length ? `: ${green.units.failedNames.join("; ")}` : ""}${unstored}` });
		if (green.units?.units === 0) return record({ ...greenDone, outcome: "inconclusive", cause: "vacuous", summary: `on the change: exit 0, but 0 tests ran${unstored}` });

		// 2. Red: the base with the change's test files on it.
		ctx.heartbeat("red-green: the change's tests on the base");
		let red: Run;
		try { red = await exec(ctx, ws, redRecipe); } catch (e) { return broken("on the base with the change's tests", e, redRecipe); }
		await keep("red.txt", red.text);
		const done = { recipe: redRecipe, artifacts, excerpt: red.text.trim() ? excerptOf(red.text) : greenDone.excerpt, durationMs: Date.now() - started };
		if (red.end.outcome === "inconclusive") return record({ ...done, outcome: "inconclusive", cause: red.end.cause!, summary: `on the base with the change's tests: ${couldNot(red)}${unstored}` });
		if (red.end.outcome === "pass") return record({ ...done, outcome: "fail", summary: `passes without the change: the test does not test it${counts(red.units)}${unstored}` });

		// 3. Which tests were red: those that failed without the change and do not fail with it.
		const greenSaid = `green on the change${counts(green.units)}`;
		const failed = red.units?.failedNames ?? [];
		if (!failed.length) return record({ ...done, outcome: "pass", sensitivity: { kind: "none", detail: "red by exit code only" }, summary: `red on the base with the change's tests (exit ${red.code}), ${greenSaid}; red by exit code only${unstored}` });
		const still = new Set(green.units?.failedNames ?? []);
		const redSet = [...new Set(failed)].filter((name) => !still.has(name));
		if (!redSet.length) return record({ ...done, outcome: "fail", summary: `red for a reason the change does not fix: ${failed.slice(0, NAMES_MAX).join("; ")} fail${failed.length === 1 ? "s" : ""} with the change too${unstored}` });
		const names = `${redSet.slice(0, NAMES_MAX).join("; ")}${redSet.length > NAMES_MAX ? `; and ${redSet.length - NAMES_MAX} more` : ""}`;
		const detail = `${redSet.length} red on base+tests, green on the change: ${names}`;
		return record({ ...done, outcome: "pass", sensitivity: { kind: "red_green", detail: cut(detail, 400) }, reach: { units: redSet.length, witness: cut(`bun test: ${names}`, 200) }, summary: `${detail}${unstored}` });
	}
	return {
		describe: () => DESCRIPTOR,
		applies: (ctx) => ctx.claims.some((c) => c.kind === "fails_without_change"),
		// One record per claim, one at a time: the runs share the verification's checkout.
		async run(ctx) {
			const evidenceIds: string[] = [];
			for (const claim of ctx.claims) if (claim.kind === "fails_without_change") evidenceIds.push(await one(ctx, claim));
			return { evidenceIds };
		},
	};
}
