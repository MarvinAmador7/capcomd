// The reviewer gate (docs/spec/plugin-api.md §15.3, §6.6.13), a built-in plugin: the run's reviewer profile (`run new
// --reviewer P`, or a verify's --review-profile) reads each change the checks passed and gives a verdict. It is one
// judge of `verify.judging`; the kernel ANDs the checks and every judge, and keeps "both for the same tree" (reviewFits).
// Built in and in process, it uses the kernel's agent primitives directly: the reviewer is spawned under the verify's
// caller (who pays for it), in review mode (exempt from that caller's fan-out limits), keyed by the verification.
//  - verify.judging: once the checks passed, the reviewer is spawned for the tree they tested and awaited; its verdict
//    is the answer, with the review as `review` for the verification's record. Checks that failed, or couldn't run,
//    never get here: no reviewer is spawned for them.
//  - verify.starting: only with CAPCOMD_REVIEW_PARALLEL=1, the reviewer starts alongside the checks, for the agent's
//    pushed commit on the target as it is now (it answers at once; the start goes on in the background), and
//    verify.judging takes it up when it read the tree the checks tested (else a new one for it).
// No reviewer → allow (the checks decide alone). No verdict → deny (fail closed). A reviewer the verify doesn't need in
// the end (started alongside checks that then failed, the work had landed) is stopped by the kernel when the verify finishes.
// The reviewer's machinery failing (the engine or one of its actors didn't answer a call: not a verdict, not a refusal
// such as an unknown profile) is tried again within the call's deadline; still failing, the deny says so, with the
// error's own text, and the review is marked `retryable` (verify again), never as the reviewer's "no".
import { definePlugin } from "../../../packages/plugin/src/context";
import type { HookCall, JudgeResult, ReviewReport } from "../../../packages/plugin/src/hooks";
import type { Principal } from "../../../packages/plugin/src/shapes";
import type { Budget } from "../../primitives/policy";
import { env } from "../../utils/env";
import { RelayError } from "../../core/errors";
import { internalActorError } from "../../utils/actor-errors";
import { inBackground } from "../hooks";
import { reviewBrief } from "./review";

/** The kernel the gate calls: its agent primitives and the verification's record (a test replaces them). */
export const reviewerKernel = {
  ops: () => import("../../primitives/ops"),
  opOf: (runId: string, vfyId: string) => opOf(runId, vfyId),
};
const kernel = () => reviewerKernel.ops();

interface Review { profile: string; agentId: string | null; passed: boolean; reasons: string[]; error?: string; retryable?: boolean }
/** What a reviewer reads: the agent's commit `sha`, merged onto `target` at `targetSha` (the tree the checks test) when
 *  that is known; without a repository (a dry run) the commit alone. */
interface ReviewTarget { runId: string; vfyId: string; profile: string; branch: string; sha: string; target: string; targetSha?: string; agentId: string | null; acceptance?: unknown; parent?: string; key?: string }
type Reviewing = { agentId: string; sha: string; targetSha?: string; spec: Record<string, any> | null; startedAt: number } | { failed: Review };

/** Reviewers started with the checks, by verification: what this process's verify.judging calls take up. */
const early = new Map<string, Promise<Reviewing | null>>();
const EARLY_MAX = 500;

/**
 * Whether the reviewer starts with the checks instead of after them: only when asked for (CAPCOMD_REVIEW_PARALLEL=1).
 * By default it is spawned once the checks passed, so checks that fail (a conflict included) or can't run never cost a
 * reviewer: started with them, it had already cloned and begun when they failed, and was cancelled (a clone and a few
 * seconds of its tokens, in every such verify). Alongside, the reviewer reads what the checks test (the agent's pushed
 * commit merged onto the target as it is when the verify starts, in its own checkout), so a verify takes about
 * max(checks, review) instead of their sum. The gate is the same either way: both must pass, for the same tree (a
 * reviewer that read another commit or another target than the checks tested is replaced by one for the tested tree:
 * reviewFits).
 */
const reviewInParallel = () => env("REVIEW_PARALLEL") === "1";

/** The agent a verify's caller is, when it is one: its reviewer is that agent's child (the operator's: the run's). */
const parentOf = (p: Principal): string | undefined => (p.kind === "agent" ? p.agentId : undefined);

/** The verification's record: its branch and the agent whose work it is (recorded before verify.starting fires). */
async function opOf(runId: string, vfyId: string): Promise<{ branch: string; agentId: string | null; target: string }> {
  const { client } = await import("../../core/relay");
  const op = await client().scope.getOrCreate([runId]).getOp({ opId: vfyId });
  if (!op) throw new Error(`verification ${vfyId} not found in ${runId}`);
  return { branch: String(op.data.branch ?? ""), agentId: (op.data.agentId as string | null) ?? null, target: String(op.data.target ?? "") };
}

/**
 * Whether a call the reviewer gate made failed in capcomd's own machinery (the engine, one of its actors, the
 * connection to them), so that trying again may get past it: not the actor's refusal (a UserError not marked internal)
 * nor the kernel's (a RelayError: an unknown profile, the budget, a conflict), which would only fail again.
 */
export function reviewerInfraFailure(e: unknown): boolean {
  if (e instanceof RelayError) return e.code === "engine_unreachable" || e.code === "engine_recovering";
  if (internalActorError(e)) return true;
  const group = (e as { group?: unknown } | null)?.group;
  if (typeof group === "string") return group !== "user";
  // A plain error: the connection to the engine (reset, refused, closed, timed out), not a bug in the gate itself.
  return !(e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError) && TRANSIENT.test(String((e as Error)?.message ?? e));
}
const TRANSIENT = /internal error|ECONNRESET|ECONNREFUSED|EPIPE|socket|fetch failed|network|timed? ?out|coordinator|connection|closed|unavailable|not reachable/i;

/** An error as the verify's record shows it: its own text, with an actor failure's group and code when it has them. */
export function errorText(e: unknown): string {
  const x = e as { message?: unknown; group?: unknown; code?: unknown } | null;
  const msg = String(x?.message ?? e).trim() || "unknown error";
  const own = internalActorError(e) ?? (typeof x?.group === "string" && typeof x?.code === "string" && x.group !== "user" ? { group: x.group, code: x.code } : null);
  const tag = own && !msg.includes(own.code) ? ` (${own.group}/${own.code})` : "";
  return `${msg}${tag}`.slice(0, 300);
}

const reviewFailed = (o: ReviewTarget, reviewer: string | null, e: unknown): Review => {
  const retryable = reviewerInfraFailure(e);
  return { profile: o.profile, agentId: reviewer, passed: false, reasons: [], error: `${retryable ? "the reviewer couldn't be run" : "review failed"}: ${errorText(e)}`, ...(retryable ? { retryable } : {}) };
};

/** How many times the gate tries a reviewer whose machinery failed, and the pause before each try again. */
const INFRA_TRIES = () => Math.max(1, Number(env("REVIEW_INFRA_TRIES") ?? 4));
const INFRA_BACKOFF_MS = (n: number) => { const base = Math.max(0, Number(env("REVIEW_INFRA_BACKOFF_MS") ?? 1000)); return Math.min(8 * base, base * 2 ** (n - 1)); };

/** Spawn the reviewer for this verification (keyed: a retry reuses it). */
async function startReview(o: ReviewTarget): Promise<Reviewing> {
  try {
    const O = await kernel();
    const spec = O.reviewerSpec(o.profile);
    const childTask = o.agentId ? (await O.getAgentOrThrow(o.runId, o.agentId)).task : null;
    const requested: Budget = {};
    if (spec?.maxTurns) requested.turns = spec.maxTurns;
    if (spec?.timeoutMs) requested.wallSeconds = Math.ceil(spec.timeoutMs / 1000);
    if (spec?.maxBudgetUsd) requested.usd = spec.maxBudgetUsd;
    const r = await O.spawnAgent({
      runId: o.runId, task: reviewBrief({ criteria: o.acceptance, childTask }), profile: o.profile, key: o.key ?? `review-${o.vfyId}`,
      ...(o.parent ? { parent: o.parent } : {}), contract: { review: { sha: o.sha, branch: o.branch, target: o.target, ...(o.targetSha ? { targetSha: o.targetSha } : {}), of: o.agentId ?? o.branch, vfyId: o.vfyId } },
      ...(Object.keys(requested).length ? { budget: requested } : {}), review: true,
    });
    return { agentId: r.agentId, sha: o.sha, ...(o.targetSha ? { targetSha: o.targetSha } : {}), spec, startedAt: Date.now() };
  } catch (e) { return { failed: reviewFailed(o, null, e) }; }
}

/** Await the reviewer, read its verdict, within `waitMs` (the judging call's deadline). Fails closed. */
async function finishReview(o: ReviewTarget, started: Reviewing, waitMs: number): Promise<Review> {
  if ("failed" in started) return started.failed;
  try {
    const O = await kernel();
    const { agentId, spec } = started;
    const [a] = (await O.awaitAgents(o.runId, [agentId], { timeoutMs: Math.min(spec?.timeoutMs ? spec.timeoutMs + 10 * 60_000 : Infinity, waitMs) })).agents as any[];
    const v = a?.status === "done" ? (a.result?.verdict ?? null) : null;
    if (v) return { profile: o.profile, agentId, passed: v.passed === true, reasons: v.reasons ?? [] };
    if (a && (a.status === "running" || a.status === "pending")) {
      dropReview(o.runId, started, "the verify's deadline passed");
      return { profile: o.profile, agentId, passed: false, reasons: [], error: "the reviewer gave no verdict before the verify's deadline" };
    }
    return { profile: o.profile, agentId, passed: false, reasons: [], error: a?.status === "done" ? 'the reviewer gave no verdict (expected a final line {"passed": true|false, "findings": [...]})' : `the reviewer ended ${a?.status ?? "unknown"}${a?.result?.error ? `: ${String(a.result.error).slice(0, 300)}` : ""}` };
  } catch (e) { return reviewFailed(o, started.agentId, e); }
}

/** A reviewer that turned out not to be needed (it read another tree): stop it, best effort. */
function dropReview(runId: string, started: Reviewing | null, why: string) {
  if (started && !("failed" in started)) inBackground(kernel().then((O) => O.cancelAgents(runId, started.agentId, why)));
}

/** The key of a reviewer that replaces one that read another tree: the tested commit, and the target when it moved. */
function replacementKey(vfyId: string, first: Reviewing, tested: { taskSha: string; targetSha?: string }): string {
  const moved = !("failed" in first) && first.sha === tested.taskSha && tested.targetSha;
  return `review-${vfyId}-${tested.taskSha.slice(0, 12)}${moved ? `-${tested.targetSha!.slice(0, 12)}` : ""}`;
}

/**
 * The reviewer that starts with the checks, for the agent's pushed commit merged onto the target as it is now (its tip
 * on the remote, one ls-remote). A verify that runs again (its process went away) keeps the target its first reviewer
 * was given, so that reviewer is the same agent (keyed), not a conflict. The target's tip unknown (the remote didn't
 * answer): no early reviewer; one starts after the checks, for the tree they tested. No repository (a dry run): the
 * commit alone, as there is no target to put it on. No pushed commit: none.
 */
async function startEarlyReview(o: { runId: string; vfyId: string; profile: string; acceptance: unknown; parent?: string }): Promise<Reviewing | null> {
  const O = await kernel();
  const { branch, agentId, target } = await reviewerKernel.opOf(o.runId, o.vfyId);
  const pushed = agentId ? ((await O.getAgentOrThrow(o.runId, agentId)).result?.commit as string | undefined) : undefined;
  if (!pushed) return null;
  const of = (targetSha: string | undefined): ReviewTarget => ({ runId: o.runId, vfyId: o.vfyId, profile: o.profile, branch, sha: pushed, target, ...(targetSha ? { targetSha } : {}), agentId, acceptance: o.acceptance ?? undefined, ...(o.parent ? { parent: o.parent } : {}) });
  const cfg = await (await import("../../merge/run-config")).mergeConfigFor(o.runId).catch(() => null);
  if (!cfg) return startReview(of(undefined));
  const { client } = await import("../../core/relay");
  const { stableId } = await import("../../primitives/policy");
  const prior: any = await client().scope.getOrCreate([o.runId]).getAgent({ agentId: stableId("agt", `${o.runId}\0${o.parent ?? "operator"}`, `review-${o.vfyId}`) }).catch(() => null);
  if (prior?.contract?.review) return startReview(of(typeof prior.contract.review.targetSha === "string" ? prior.contract.review.targetSha : undefined));
  const targetSha = await (await import("../../merge/repo")).remoteBranchSha(cfg, target, 15_000).catch(() => null);
  return targetSha ? startReview(of(targetSha)) : null;
}

/** The judge's answer: the verdict, with the review for the verification's record (§6.6.13). */
function answer(review: Review, read: { sha: string; targetSha?: string }, startedAt: number | null): JudgeResult {
  const report: ReviewReport = {
    profile: review.profile, agentId: review.agentId, passed: review.passed, reasons: review.reasons, ...(review.error ? { error: review.error } : {}), ...(review.retryable ? { retryable: true } : {}),
    sha: read.sha, ...(read.targetSha ? { targetSha: read.targetSha } : {}), ...(startedAt ? { startedAt: new Date(startedAt).toISOString() } : {}),
  };
  if (review.passed) return { decision: "allow", review: report };
  if (review.retryable) return { decision: "deny", reason: `${review.error} (not a verdict: the reviewer's machinery failed; verify again)`, reasons: [], review: report };
  return { decision: "deny", reason: review.error ?? `the reviewer (${review.profile}) failed the change`, reasons: review.reasons, review: report };
}

export const plugin = definePlugin({
  activate(ctx) {
    ctx.hooks.on("verify.starting", (call) => {
      const { verification: v, reviewer, acceptance } = call.payload;
      if (reviewer && reviewInParallel()) {
        const p = startEarlyReview({ runId: v.runId, vfyId: v.vfyId, profile: reviewer, acceptance, parent: parentOf(call.principal) })
          .then(async (r) => {
            // Checks that failed fast can end the verify before this reviewer existed for the kernel to stop: stop it here.
            if (r && !("failed" in r) && (await (await kernel()).finishedVerify(v.runId, v.vfyId))) { dropReview(v.runId, r, "not needed: the verification ended"); early.delete(v.vfyId); }
            return r;
          }).catch(() => null);
        early.set(v.vfyId, p);
        inBackground(p);
        if (early.size > EARLY_MAX) early.delete(early.keys().next().value!);
      }
      return { decision: "allow" };
    });

    ctx.hooks.on("verify.judging", async (call): Promise<JudgeResult> => {
      const { verification: v, reviewer } = call.payload;
      // No reviewer for this verification: this judge has nothing to say. The checks (and the other judges) decide.
      if (!reviewer) return { decision: "allow" };
      // Fails closed with its own answer, never by throwing: three failed calls in a row would suspend this plugin, and a
      // suspended gate denies every verify, with a reviewer or not (§6.5).
      try { return await judge(call); } catch (e) {
        const retryable = reviewerInfraFailure(e);
        return answer({ profile: reviewer, agentId: null, passed: false, reasons: [], error: `${retryable ? "the reviewer couldn't be run" : "review failed"}: ${errorText(e)}`, ...(retryable ? { retryable } : {}) }, { sha: v.tested?.commit || "unknown", ...(v.tested?.targetSha ? { targetSha: v.tested.targetSha } : {}) }, null);
      }
    });
  },
});

/** verify.judging with a reviewer: take up the early reviewer, or start one for the tested tree, and await its verdict. */
async function judge(call: HookCall<"verify.judging">): Promise<JudgeResult> {
  const { verification: v, acceptance } = call.payload;
  const reviewer = call.payload.reviewer!;
  const tested = { taskSha: v.tested.commit, targetSha: v.tested.targetSha };
  const first = (await early.get(v.vfyId)) ?? null;
  early.delete(v.vfyId);
  const { branch, agentId } = await reviewerKernel.opOf(v.runId, v.vfyId);
  const parent = parentOf(call.principal);
  const of = (key?: string): ReviewTarget => ({ runId: v.runId, vfyId: v.vfyId, profile: reviewer, branch, sha: tested.taskSha, target: v.target, targetSha: tested.targetSha, agentId, acceptance: acceptance ?? undefined, ...(parent ? { parent } : {}), ...(key ? { key } : {}) });
  // The reviewer must have read the tree the checks tested; one that read another (the branch or the target moved
  // between the reviewer's start and the checks' integration) is replaced by one for the tested tree.
  const O = await kernel();
  let started = first && !("failed" in first) && !O.reviewFits(first, tested) ? (dropReview(v.runId, first, first.sha !== tested.taskSha ? "replaced: it read another commit than the one the checks tested" : "replaced: the target moved before the checks put the change on it"), null) : first;
  const until = Date.parse(call.deadline) - 5_000;
  for (let n = 1; ; n++) {
    // Keyed: a start tried again finds the reviewer an earlier try made, and a wait tried again awaits the same one.
    started ??= await startReview(of(first ? replacementKey(v.vfyId, first, tested) : undefined));
    const review = await finishReview(of(), started, Math.max(1000, until - Date.now()));
    // A verdict, a refusal, or the reviewer's own end is the answer; the machinery failing is tried again while there's time.
    const pause = INFRA_BACKOFF_MS(n);
    if (!review.retryable || n >= INFRA_TRIES() || Date.now() + pause + 1000 > until) {
      return answer(review, "failed" in started ? { sha: tested.taskSha, targetSha: tested.targetSha } : started, "failed" in started ? null : started.startedAt);
    }
    console.error(`[gate-reviewer] ${v.vfyId}: ${review.error}; trying again in ${pause} ms (${n} of ${INFRA_TRIES()})`);
    await new Promise((r) => setTimeout(r, pause));
    if ("failed" in started) started = null;
  }
}
