// The verification pipeline (docs/specs/verification-layer/verifier-interface.md §5): the integrate step, recorded as
// `merges_cleanly` evidence; the claims the run's policy asks for; the verifiers by stage, each writing evidence
// through the kernel's writer; the fold (model.md §7) and the decision (policies.md §4). It decides nothing about the
// verification's `state`: in shadow mode that is the caller's, as before (src/primitives/ops.ts runVerify).
// Keyed by the verification id: a second call for one reuses the records the first wrote and runs what is missing.
import { createHash } from "crypto";
import type { Cause, Claim, ClaimKind, Evidence, Recipe, Subject, Untrusted, Verification, VerificationDecision } from "../../packages/plugin/src/shapes";
import type { EvidenceDraft, Verifier, VerifierContext, VerifierDescriptor, Workspace } from "../../packages/plugin/src/verifier";
import type { Integration } from "../merge/types";
import { decide, matchRules } from "./decide";
import { foldClaim } from "./fold";
import { withOverlay, type OverlayGit } from "./overlay";
import type { JudgedClaim, Policy, PolicyChange } from "./policy-types";
import { runVerifierSafely, verifiersFor } from "./registry";
import type { EvidenceStore } from "./store";
import { evidenceWriter, type VerifierKind } from "./writer";

export type Diff = VerifierContext["diff"];
type Integrated = Extract<Integration, { ok: true }>;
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
	diff?(i: Integrated): Promise<Diff>;
	/** The names of the checks this verification runs: one `checks_pass` claim each. */
	checks: string[];
	/** Claims beside the policy's (a task's, the legacy judges'), for the subject once it is known. A claim whose
	 *  `params.verifier` names a verifier goes to that one alone. */
	claims?(subject: Subject): Claim[];
	/** The verifiers to plan from. Default: the registry's (`verifiersFor`). */
	verifiers?: Verifier[];
	/** Verifiers of this verification alone (they close over its worktree and its judges), beside those; one of a name
	 *  the others have replaces it. */
	also?: Verifier[];
	/** A `checks_pass` claim no verifier takes: today's checks result as one record of the `command` verifier. */
	fallback?(claim: Claim): Promise<EvidenceDraft | null>;
	/** The workspace a verifier of a kind that has one gets. Default: none. */
	workspace?(i: Integrated, subject: Subject): Workspace | null;
	/** Shadow mode: start a stage the rule would not start (the legacy flow asks its judges as it always did). */
	startAnyway?(stage: number): boolean;
	/** Where the checks run. `envId` is "unprobed" until the probe exists (WP-13). */
	environment?: Evidence["environment"];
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

/** The name on the integrate step's record: not a registered verifier (verifier-interface.md §4.8). */
export const MERGE_UP = "merge-up";
const COMMAND = "command";
const UNPROBED: Evidence["environment"] = { envId: "unprobed", place: "host", checkout: "worktree" };
const EMPTY_DIFF: Diff = { files: [], read: async () => null };
/** A verifier's whole run (a check may wait for a machine slot for 20 minutes, then run). */
const VERIFIER_DEADLINE_MS = 60 * 60_000;
/** What is tried again (§5), and after how long. */
const RETRIED: readonly Cause[] = ["environment", "timeout", "infrastructure"];
const retryAfterMs = (cause: Cause) => (cause === "infrastructure" ? 30_000 : 10_000);
/** The verifier's machinery failed, which says nothing yet: a resumed verification asks it again. */
const BROKEN: readonly Cause[] = ["infrastructure", "cancelled", "verifier_error"];
const STATEMENTS: Partial<Record<ClaimKind, string>> = {
	merges_cleanly: "the branch merges onto the target as it is now", tests_not_weakened: "the change does not weaken existing tests",
	scope_respected: "the change stays within the paths it may touch", accepted_by_judge: "the reviewer accepts the change",
};
const BASE = { recipe: null, reach: null, sensitivity: { kind: "none" as const, detail: "" }, fidelity: null, attempt: 1, attemptsAgree: null, excerpt: null, artifacts: [], queuedMs: 0, cost: null, fingerprint: null };
const cut = (s: string, max = 240) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** "clm-" + the first 16 hex of sha256(runId, subject.tree, kind, key). */
export function claimIdOf(runId: string, tree: string, kind: ClaimKind, key: string): string {
	return `clm-${createHash("sha256").update(JSON.stringify([runId, tree, kind, key])).digest("hex").slice(0, 16)}`;
}

/**
 * A verification's `outcome` in shadow mode, from its `state` as today decides it and its required verdicts: passed
 * when it passed; else failed when a required claim failed, inconclusive when none failed and one could not tell
 * (or was not reached because one could not), and failed when the claims have nothing against it (a plugin refused it).
 */
export function verificationOutcome(passed: boolean, verdicts: readonly PipelineVerdict[]): NonNullable<Verification["outcome"]> {
	if (passed) return "passed";
	const required = verdicts.filter((v) => v.required);
	if (required.some((v) => v.outcome === "fail")) return "failed";
	return required.some((v) => v.outcome === "inconclusive") ? "inconclusive" : "failed";
}

/** The claims the policy's matching rules name (required and advised), one per check for an unkeyed `checks_pass`. */
function policyClaims(ctx: PipelineContext, tree: string, change: PolicyChange): Claim[] {
	const out = new Map<string, Claim>();
	const add = (kind: ClaimKind, key: string) => {
		const claimId = claimIdOf(ctx.runId, tree, kind, key);
		if (!out.has(claimId)) out.set(claimId, { claimId, kind, key, statement: cut(kind === "checks_pass" ? `the ${key} check passes` : STATEMENTS[kind] ?? kind.replaceAll("_", " "), 200), origin: "policy", madeBy: null, params: kind === "checks_pass" ? { check: key } : {} });
	};
	for (const rule of matchRules(ctx.policy, change)) {
		for (const req of [...rule.require, ...rule.advise]) {
			if (req.key !== undefined) add(req.claim, req.key);
			else if (req.claim === "checks_pass") for (const check of ctx.checks) add("checks_pass", check);
			else add(req.claim, "");
		}
	}
	return [...out.values()];
}

/** Whether the policy requires `claim`: a matching rule's `require` names its kind, and its key or none. */
const requiredBy = (policy: Policy, change: PolicyChange, claim: Claim) =>
	matchRules(policy, change).some((r) => r.require.some((q) => q.claim === claim.kind && (q.key === undefined || q.key === claim.key)));

export async function runPipeline(ctx: PipelineContext): Promise<PipelineResult> {
	const now = ctx.now ?? Date.now;
	const t0 = now();
	const integration = await ctx.integrate();
	const empty: PipelineResult = { integration, subject: null, claims: [], verdicts: [], decision: null, evidence: { count: 0, bytes: 0 }, ran: [] };
	// The subject: the tree the integrate step made; for a conflict, the agent's commit as it is (there is no merged tree).
	const sides = integration.ok ? integration : integration.outcome.status === "conflict" && integration.taskSha && integration.targetSha ? { taskSha: integration.taskSha, targetSha: integration.targetSha } : null;
	if (!sides) return empty;
	try {
		const tree = integration.ok ? integration.tree : (await ctx.treeOf?.(sides.taskSha).catch(() => null)) ?? sides.taskSha;
		const subject: Subject = { tree, commit: sides.taskSha, baseTree: (await ctx.treeOf?.(sides.targetSha).catch(() => null)) ?? null, targetSha: sides.targetSha };
		const diff = integration.ok && ctx.diff ? await ctx.diff(integration).catch(() => EMPTY_DIFF) : EMPTY_DIFF;
		const change: PolicyChange = { kinds: ctx.kinds ?? [], paths: diff.files.map((f) => f.path), changedLines: diff.files.reduce((n, f) => n + f.added + f.removed, 0), reviewerConfigured: !!ctx.reviewerConfigured };
		const claims = [...new Map([...policyClaims(ctx, tree, change), ...(ctx.claims?.(subject) ?? [])].map((c) => [c.claimId, c])).values()];
		const environment = ctx.environment ?? UNPROBED;
		const records = () => ctx.store.listRecords(ctx.runId, { vfyId: ctx.vfyId }).filter((e) => e.subject.tree === tree);
		const writerFor = (verifier: { name: string; version: string; kind: VerifierKind }, attempt = 1): VerifierContext["evidence"] => {
			const w = evidenceWriter(ctx.store, { runId: ctx.runId, vfyId: ctx.vfyId, verifier, subject, environment, ...(ctx.now ? { now: ctx.now } : {}) });
			return {
				artifact: (name, data, mediaType) => w.artifact(name, data, mediaType),
				async record(e) {
					const id = await w.record(attempt > 1 ? { ...e, attempt } : e);
					const stored = ctx.store.getRecord(ctx.runId, id);
					if (stored) await ctx.onEvidence?.(stored);
					return id;
				},
			};
		};
		const recordedBy = (name: string, claimId: string) => records().filter((e) => e.verifier.name === name && e.claimIds.includes(claimId));
		/** A record stands (a resume does not ask again) unless the verifier's own machinery failed: then the resume is the retry. */
		const stands = (e: Evidence) => !(e.outcome === "inconclusive" && e.cause !== undefined && BROKEN.includes(e.cause));
		const notRun = new Map<string, Cause>();
		const verdictOf = (c: Claim) => foldClaim(c, records(), { tree, authors: ctx.authors ?? [], authorFamilies: [], sameFamilyOk: ctx.policy.sameFamilyOk ?? false, waived: false, ...(notRun.has(c.claimId) ? { notRunCause: notRun.get(c.claimId)! } : {}) });
		const ran: string[] = [];

		// The integrate step's result, as evidence (once: a resumed verification has it).
		const merges = claims.filter((c) => c.kind === "merges_cleanly");
		const unrecorded = merges.filter((c) => !recordedBy(MERGE_UP, c.claimId).length);
		if (unrecorded.length) {
			const files = integration.ok ? [] : integration.conflictFiles ?? [];
			await writerFor({ name: MERGE_UP, version: "1", kind: "command" }).record({
				...BASE, claimIds: unrecorded.map((c) => c.claimId), durationMs: Math.max(0, now() - t0),
				...(integration.ok ? { outcome: "pass" as const, summary: `merges onto ${sides.targetSha.slice(0, 12)} (${integration.how})` }
					: { outcome: "inconclusive" as const, cause: "conflict" as const, summary: cut(`conflicts with ${sides.targetSha.slice(0, 12)} in ${files.join(", ") || "some files"}`) }),
			});
		}

		// The plan: each verifier with the claims it takes: of a kind it declares, that it has something to say about
		// (`applies`, asked claim by claim), and, for a claim that names a verifier, only that one.
		const own = new Set((ctx.also ?? []).map((v) => v.describe().name));
		const all = [...(ctx.verifiers ?? verifiersFor([...new Set(claims.map((c) => c.kind))])).filter((v) => !own.has(v.describe().name)), ...(ctx.also ?? [])];
		const takes = (v: Verifier, d: VerifierDescriptor, c: Claim) => c.kind !== "merges_cleanly" && d.claimKinds.includes(c.kind)
			&& (typeof c.params.verifier !== "string" || c.params.verifier === d.name) && v.applies({ claims: [c], diff, task: ctx.task ?? null });
		const plan = all.map((v) => ({ v, d: v.describe() }))
			.map(({ v, d }) => ({ v, d, claims: claims.filter((c) => takes(v, d, c)) }))
			.filter((p) => p.claims.length)
			.sort((a, b) => a.d.stage - b.d.stage || a.d.cost.typicalMs - b.d.cost.typicalMs || (a.d.name < b.d.name ? -1 : 1));
		// The fallback is the command verifier's stand-in: stage 1, for the checks no verifier takes.
		const orphans = ctx.fallback ? claims.filter((c) => c.kind === "checks_pass" && typeof c.params.verifier !== "string" && !plan.some((p) => p.claims.includes(c))) : [];
		const stageOf = (c: Claim) => [...plan.filter((p) => p.claims.includes(c)).map((p) => p.d.stage), ...(orphans.includes(c) ? [1] : [])];
		const blockedAt = (stage: number) => claims.some((c) => requiredBy(ctx.policy, change, c) && (c.kind === "merges_cleanly" || stageOf(c).some((s) => s < stage)) && verdictOf(c).outcome !== "pass");

		const workspace = integration.ok ? ctx.workspace?.(integration, subject) ?? null : null;
		async function runOne(d: VerifierDescriptor, v: Verifier, mine: Claim[]) {
			// A record this verifier already wrote for a claim (a resumed verification) stands: only the rest is asked.
			let left = mine.filter((c) => !recordedBy(d.name, c.claimId).some(stands));
			const before = Math.max(0, ...left.map((c) => recordedBy(d.name, c.claimId).length));
			for (let attempt = 1; left.length; attempt++) {
				ran.push(d.name);
				const vctx: VerifierContext = {
					runId: ctx.runId, vfyId: ctx.vfyId, subject, claims: left, task: ctx.task ?? null, acceptance: ctx.acceptance ?? null, diff, policy: { testGlobs: ctx.policy.testGlobs ?? [], protected: ctx.policy.protected ?? [], ...(ctx.policy.scope ? { scope: ctx.policy.scope } : {}), ...(ctx.policy.narrow ? { narrow: ctx.policy.narrow } : {}) },
					workspace: ["command", "contrast", "artifact"].includes(d.kind) ? workspace : null, evidence: writerFor(d, before + attempt), prior: records(),
					signal: ctx.signal ?? new AbortController().signal, deadline: new Date(now() + VERIFIER_DEADLINE_MS).toISOString(), heartbeat: () => {},
				};
				await runVerifierSafely(v, vctx);
				// §5: only a non-hermetic verifier's inconclusive of these causes is tried again, `inconclusive.retry` times.
				const again = d.hermetic || attempt > ctx.policy.inconclusive.retry ? [] : left.map((c) => ({ c, last: recordedBy(d.name, c.claimId).at(-1) })).filter((x) => x.last?.outcome === "inconclusive" && x.last.cause && RETRIED.includes(x.last.cause));
				if (!again.length) break;
				await (ctx.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(Math.max(...again.map((x) => retryAfterMs(x.last!.cause!))));
				left = again.map((x) => x.c);
			}
		}
		const locked = <T>(lockClass: string | null, fn: () => Promise<T>) => (lockClass && ctx.lock ? ctx.lock(lockClass, fn) : fn());
		for (const stage of [0, 1, 2, 3, 4, 5]) {
			const here = plan.filter((p) => p.d.stage === stage);
			const fallbacks = stage === 1 ? orphans : [];
			if (!here.length && !fallbacks.length) continue;
			// Without a merged tree there is nothing to test, whoever asks.
			if (!integration.ok || (blockedAt(stage) && !ctx.startAnyway?.(stage))) {
				// Not started: its claims are listed as such, never dropped.
				for (const c of [...here.flatMap((p) => p.claims), ...fallbacks]) if (!notRun.has(c.claimId)) notRun.set(c.claimId, "upstream_failed");
				continue;
			}
			// Verifiers of one lock class run one at a time; the others together.
			const lanes = new Map<string, typeof here>();
			for (const p of here) { const k = p.d.lockClass ?? `\0${p.d.name}`; lanes.set(k, [...(lanes.get(k) ?? []), p]); }
			await Promise.all([...lanes.values()].map(async (lane) => { for (const p of lane) await locked(p.d.lockClass, () => runOne(p.d, p.v, p.claims)); }));
			for (const c of fallbacks) {
				if (recordedBy(COMMAND, c.claimId).length) continue;
				const draft = await ctx.fallback!(c);
				if (draft) await writerFor({ name: COMMAND, version: "legacy", kind: "command" }).record(draft);
			}
		}
		// A claim after a merge that did not go through was never reached either.
		if (!integration.ok) for (const c of claims) if (c.kind !== "merges_cleanly") notRun.set(c.claimId, "upstream_failed");

		// The fold, then the decision.
		const written = records();
		const verdicts: PipelineVerdict[] = claims.map((c) => {
			const v = verdictOf(c);
			const passing = written.filter((e) => v.outcome === "pass" && e.outcome === "pass" && v.evidenceIds.includes(e.evidenceId));
			const fidelities = [...new Set(passing.map((e) => e.fidelity).filter((f): f is NonNullable<Evidence["fidelity"]> => f !== null))];
			return { ...v, kind: c.kind, key: c.key, required: requiredBy(ctx.policy, change, c), ...(fidelities.length ? { fidelities } : {}), ...(passing.length ? { places: [...new Set(passing.map((e) => e.environment.place))] } : {}) };
		});
		const decision = decide(verdicts, ctx.policy, change, ctx.policyId ?? "default");
		const bytes = written.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)) + e.artifacts.reduce((m, a) => m + ctx.store.blobBytes(a.digest), 0), 0);
		return { integration, subject, claims, verdicts, decision, evidence: { count: written.length, bytes }, ran };
	} finally {
		if (integration.ok) await ctx.release(integration.worktree).catch(() => {});
	}
}

/** What a diff and a tree read need of git (src/merge/git.ts Git). */
interface GitRead { ok(args: string[]): Promise<string>; run(args: string[]): Promise<{ code: number; stdout: string }> }

/** The change between two commits, as a verifier reads it: the files with their line counts, and either side's text. */
export async function gitDiff(git: GitRead, base: string, head: string): Promise<Diff> {
	const status = new Map((await git.ok(["diff", "--name-status", "--no-renames", base, head])).split("\n").filter(Boolean).map((l) => { const [s, path] = l.split("\t"); return [path!, s![0]!] as const; }));
	const files = (await git.ok(["diff", "--numstat", "--no-renames", base, head])).split("\n").filter(Boolean).map((l) => {
		const [added, removed, path] = l.split("\t");
		const s = status.get(path!);
		return { path: path!, status: (s === "A" || s === "D" ? s : "M") as "A" | "M" | "D", added: Number(added) || 0, removed: Number(removed) || 0 };
	});
	return { files, async read(path, side) { const r = await git.run(["show", `${side === "base" ? base : head}:${path}`]); return r.code === 0 ? r.stdout : null; } };
}

/**
 * The `Workspace` of a verification, over the worktree its integrate step made: `exec` runs a recipe's command there
 * through `run` (WP-46's `runCheck`: the place's check environment, a VM or the host), and stores the output. With `git`
 * (over that worktree) a recipe may name another tree with an overlay (red-green's base with the change's tests): the
 * worktree is switched to it for the run and put back whatever happens (overlay.ts), one run at a time. Without `git`,
 * only the verification's own tree, as it is.
 */
export function worktreeWorkspace(i: Integrated, subject: Subject, store: Pick<EvidenceStore, "putArtifact">, run: (command: string) => Promise<{ code: number | null; stage?: "setup" | "deps"; timedOut: boolean; output: string; whole?: string }>, git?: OverlayGit): Workspace {
	const own = (tree: string, overlay: unknown) => tree === subject.tree && !overlay;
	const only = (tree: string, overlay: Recipe["overlay"]) => { if (!own(tree, overlay) && !(git && overlay)) throw new Error(git ? "this workspace has the verification's own tree, or another tree with an overlay: no other is supported yet" : "this workspace has the verification's own tree only: another tree or an overlay is not supported yet"); };
	// The runs share one checkout: each waits for the one before it.
	let last: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(fn: () => Promise<T>): Promise<T> => { const p = last.then(fn, fn); last = p.catch(() => {}); return p; };
	return {
		async checkout(tree, o) { if (!own(tree, o?.overlay)) throw new Error("this workspace checks out the verification's own tree only: another tree is switched to for a run (exec)"); return { path: i.worktree, dispose: async () => {} }; },
		async exec(recipe) {
			only(recipe.tree, recipe.overlay);
			if (recipe.cwd !== "." && recipe.cwd !== "") throw new Error(`this workspace runs at the checkout's root, not in ${recipe.cwd}`);
			const once = async () => {
				const t0 = Date.now();
				const r = await run(recipe.command);
				// No exit code (it never started, or the run gave none) is -1: `stage` says which when it is known.
				return { code: r.code ?? -1, ...(r.stage ? { stage: r.stage } : {}), timedOut: r.timedOut, output: store.putArtifact("output.txt", r.whole ?? r.output, "text/plain"), durationMs: Date.now() - t0 };
			};
			return inTurn(() => (own(recipe.tree, recipe.overlay) ? once() : withOverlay(git!, { base: recipe.tree, overlay: recipe.overlay!, back: i.sha }, once)));
		},
	};
}
