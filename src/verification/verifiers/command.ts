// The `command` verifier (docs/specs/verification-layer/verifier-interface.md §4.1): kind `command`, claim
// `checks_pass`. A check run becomes an evidence record with the whole output as an artifact, an excerpt, units of work,
// its failing tests as a second artifact (failures.json), and `inconclusive` when it could not run or its failing tests
// all ran out of time (outcome.ts). Then, when the runner can, each file whose tests timed out is run again alone, once
// (rerun.ts), and recorded as attempt 2. It runs nothing itself: the check run is WP-46's `runCheck`,
// handed in by whoever builds the verifier (the pipeline, over the integrated worktree), since a claim names a check
// and the command is the run's own.
import { readFileSync, rmSync } from "fs";
import type { Claim } from "../../../packages/plugin/src/shapes";
import type { EvidenceDraft, Verifier, VerifierContext, VerifierDescriptor } from "../../../packages/plugin/src/verifier";
import type { ChecksResult } from "../../merge/verify";
import { outcomeOf } from "../outcome";
import { failureReport, parseUnits, type FailureReport } from "../reach";
import { rerunSaid, type Rerun, type RerunRun } from "../rerun";
import { excerptOf } from "../store";

/** One run of a named operator check on the subject tree. `command`: what the run's recorded checks name for it ("" when
 *  none is configured). `result`: WP-46's `runCheck` answer; its `outputFile`, when there is one, is read and deleted
 *  here. `timeoutMs`: the limit it ran with (0: none). `envKeys`: the names of the variables it was given. */
export interface CheckRun {
	command: string; result: ChecksResult; timeoutMs?: number; envKeys?: string[]; queuedMs?: number;
	/** The re-run of each file whose tests timed out, alone (rerun.ts): asked only when every failing test ran out of
	 *  time and the run was not stopped or cancelled; its `run` is called after this run is recorded. */
	rerun?: (report: FailureReport) => Promise<Rerun>;
}

export interface CommandVerifierDeps {
	/** Runs the check named `check` (the command comes from the run's recorded checks, never from the claim). A throw is
	 *  the run's machinery failing, not the check: `inconclusive/infrastructure`. */
	runCheck(check: string, ctx: Pick<VerifierContext, "runId" | "subject" | "signal">): Promise<CheckRun>;
}

export const COMMAND_VERIFIER = "command";
const DESCRIPTOR: VerifierDescriptor = {
	name: COMMAND_VERIFIER, version: "1", kind: "command", claimKinds: ["checks_pass"], needs: ["git", "exec"], stage: 1,
	hermetic: true, lockClass: "heavy", loadSensitive: false, cost: { typicalMs: 60_000 }, seesAuthorContext: false, maturity: "blocking",
};

const SUMMARY_MAX = 240;
const cut = (s: string) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s);
const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim() ?? "";
/** What a record of this verifier always says the same. */
const BASE = { sensitivity: { kind: "none" as const, detail: "" }, fidelity: null, attempt: 1, attemptsAgree: null, cost: null, fingerprint: null };

/** The check a `checks_pass` claim names: `params.check`, else the claim's key (which is the check's name). */
const checkOf = (c: Claim) => (typeof c.params.check === "string" && c.params.check ? c.params.check : c.key);

export function commandVerifier(deps: CommandVerifierDeps): Verifier {
	async function one(ctx: VerifierContext, claim: Claim): Promise<string[]> {
		const check = checkOf(claim);
		const started = Date.now();
		let run: CheckRun;
		try { run = await deps.runCheck(check, ctx); }
		catch (e) {
			const said = firstLine(e instanceof Error ? e.message : String(e));
			return [await ctx.evidence.record({
				...BASE, claimIds: [claim.claimId], recipe: null, outcome: "inconclusive", cause: ctx.signal.aborted ? "cancelled" : "infrastructure", reach: null,
				summary: cut(`${check}: the check could not be run: ${said}`), excerpt: null, artifacts: [], durationMs: Date.now() - started, queuedMs: 0,
			})];
		}
		const { command, result } = run;
		const queuedMs = run.queuedMs ?? 0;
		const durationMs = Math.max(0, Date.now() - started - queuedMs);
		// The whole output, where the run kept it: the file is ours to delete, whatever comes next.
		let whole = result.output;
		if (result.outputFile) {
			try { whole = readFileSync(result.outputFile, "utf8"); } catch { /* gone: the output's end is what there is */ }
			rmSync(result.outputFile, { force: true });
		}
		// No command configured: nothing was tested (model.md §6), which is not a pass.
		if (!command.trim()) {
			return [await ctx.evidence.record({
				...BASE, claimIds: [claim.claimId], recipe: null, outcome: "not_run", cause: "not_applicable", reach: null,
				summary: cut(`${check}: no command is configured for this check`), excerpt: null, artifacts: [], durationMs, queuedMs,
			})];
		}
		const end = { code: result.code, stage: result.stage, timedOut: result.timedOut, aborted: ctx.signal.aborted };
		const ran = outcomeOf(end).outcome;
		// Only a command that ran to its end has a count worth reading, and only a failed one its failing tests: when all
		// of them ran out of time, it could not finish (inconclusive/timeout), which is not the change failing them.
		const units = ran === "pass" || ran === "fail" ? parseUnits(whole) : null;
		const report = ran === "fail" ? failureReport(whole) : null;
		let { outcome, cause } = outcomeOf({ ...end, testTimeoutsOnly: report?.cause === "timeout" });
		if (outcome === "pass" && units?.units === 0) { outcome = "inconclusive"; cause = "vacuous"; }
		const counts = units ? `${units.passed} pass, ${units.failed} fail` : "";
		const late = report?.failures.filter((f) => f.timedOut) ?? [];
		// The real failures first, the first with its first line; then how many only ran out of time.
		const real = report?.failures.filter((f) => !f.timedOut) ?? [];
		const failed = report
			? `${counts ? ` (${counts}${late.length ? `; ${late.length} timed out` : ""})` : ""}${real.length ? `: ${real.map((f, i) => (i === 0 && f.firstLine ? `${f.name}: ${f.firstLine}` : f.name)).join("; ")}` : late.length ? `: ${late.map((f) => f.name).join("; ")}` : ""}`
			: `${counts ? ` (${counts})` : ""}${units?.failedNames.length ? `: ${units.failedNames.join("; ")}` : ""}`;
		// Only test timeouts, in a run that ended by itself: the files they are in are run again, alone, after this record.
		let again: Rerun | null = null;
		if (outcome === "inconclusive" && cause === "timeout" && !result.timedOut && !ctx.signal.aborted && report && run.rerun) {
			try { again = await run.rerun(report); }
			catch (e) { again = { refused: `the re-run could not be made: ${firstLine(e instanceof Error ? e.message : String(e))}` }; }
		}
		const said =
			outcome === "pass" ? `passed${counts ? ` (${counts})` : ""}${result.where === "reused" ? "; this tree passed it before, not run again" : ""}`
			: outcome === "fail" ? `failed, exit ${result.code}${failed}`
			: cause === "vacuous" ? "exit 0, but 0 tests ran"
			: cause === "timeout" && !result.timedOut ? `could not finish: ${late.length} of ${report!.failed} failing tests timed out, exit ${result.code} (${counts})${again ? ("refused" in again ? `; not re-run: ${again.refused}` : "; their files are re-run alone (attempt 2)") : ""}: ${late.map((f) => f.name).join("; ")}`
			: cause === "timeout" ? `stopped at its time limit${run.timeoutMs ? ` (${run.timeoutMs} ms)` : ""}`
			: cause === "cancelled" ? "cancelled"
			: cause === "environment" ? (result.stage ? `could not run (${result.stage}): ${firstLine(result.output)}` : `exit ${result.code}: a program the check runs was not found`)
			: "the check run gave no exit code";
		const draft: EvidenceDraft = {
			...BASE, claimIds: [claim.claimId],
			recipe: { command, cwd: ".", tree: ctx.subject.tree, envKeys: run.envKeys ?? [], timeoutMs: run.timeoutMs ?? 0 },
			outcome, ...(cause ? { cause } : {}),
			reach: units ? { units: units.units, witness: `bun test: ${counts}` } : null,
			summary: cut(`${check}: ${said}`), excerpt: whole.trim() ? excerptOf(whole) : null, artifacts: [], durationMs, queuedMs,
		};
		if (whole) {
			// A store at its bound refuses the artifact: the outcome is still recorded, and says the output is not there.
			try { draft.artifacts = [await ctx.evidence.artifact("output.txt", whole, "text/plain")]; }
			catch (e) { draft.summary = cut(`${draft.summary} (output not stored: ${firstLine(e instanceof Error ? e.message : String(e))})`); }
		}
		// Every failing test, named, with its first line and whether it ran out of time: the summary has room for a few.
		if (report) {
			try { draft.artifacts.push(await ctx.evidence.artifact("failures.json", JSON.stringify(report, null, 2), "application/json")); }
			catch (e) { draft.summary = cut(`${draft.summary} (failing tests not stored: ${firstLine(e instanceof Error ? e.message : String(e))})`); }
		}
		const first = await ctx.evidence.record(draft);
		// Not re-run (the runner could not read the check's test step, say): the first attempt's answer stands, and says why.
		if (!again || "refused" in again) return [first];
		let runs: RerunRun;
		// Each file's run answers for itself (a run that could not be made is that file's inconclusive): a throw here is
		// the runner's own failure, and the first attempt's answer stands.
		try { runs = await again.run(); } catch { return [first]; }
		return [first, await second(ctx, claim, check, run, runs)];
	}

	/** Attempt 2: the re-run files' outputs, one after the other, and rerun.json (each file's command and answer, each
	 *  test's answer in both attempts, the disagreements); `attemptsAgree` false when a test passed once and failed once. */
	async function second(ctx: VerifierContext, claim: Claim, check: string, run: CheckRun, { verdict: v, runs }: RerunRun): Promise<string> {
		const whole = runs.map((r) => `### ${r.file} (attempt 2, alone): ${r.command}\n${r.error ? `(the check could not be run: ${r.error})\n` : r.whole}`).join("\n");
		const units = runs.map((r) => parseUnits(r.whole)).filter((u) => u !== null);
		const passed = units.reduce((n, u) => n + u.passed, 0), failed = units.reduce((n, u) => n + u.failed, 0);
		const draft: EvidenceDraft = {
			...BASE, attempt: 2, attemptsAgree: v.agree, claimIds: [claim.claimId],
			recipe: { command: v.files.map((f) => f.command).join("\n"), cwd: ".", tree: ctx.subject.tree, envKeys: run.envKeys ?? [], timeoutMs: run.timeoutMs ?? 0 },
			outcome: v.outcome, ...(v.cause ? { cause: v.cause } : {}),
			reach: units.length ? { units: passed + failed, witness: `bun test: ${passed} pass, ${failed} fail` } : null,
			summary: cut(`${check}: ${rerunSaid(v)}`), excerpt: whole.trim() ? excerptOf(whole) : null, artifacts: [],
			durationMs: runs.reduce((n, r) => n + r.ms, 0), queuedMs: 0,
		};
		for (const [name, data, type] of [["output.txt", whole, "text/plain"], ["rerun.json", JSON.stringify(v, null, 2), "application/json"]] as const) {
			try { draft.artifacts.push(await ctx.evidence.artifact(name, data, type)); }
			catch (e) { draft.summary = cut(`${draft.summary} (${name} not stored: ${firstLine(e instanceof Error ? e.message : String(e))})`); }
		}
		return ctx.evidence.record(draft);
	}
	return {
		describe: () => DESCRIPTOR,
		applies: (ctx) => ctx.claims.some((c) => c.kind === "checks_pass"),
		// One record per claim, one check at a time (they are heavy).
		async run(ctx) {
			const evidenceIds: string[] = [];
			for (const claim of ctx.claims) if (claim.kind === "checks_pass") evidenceIds.push(...(await one(ctx, claim)));
			return { evidenceIds };
		},
	};
}
