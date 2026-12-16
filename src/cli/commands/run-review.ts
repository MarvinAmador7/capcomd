import { redactShapes } from "../../agents/redact";
import { RelayError, EXIT } from "../../core/errors";
import { existingActor } from "../../core/relay";
import { type Cmd, usage, out } from "../groups/common";

const reviewScope = (runId: string) => existingActor("scope", [runId]);

/** The same fresh read backs an immediate CLI handoff and a driver returning later. */
async function readReview(runId: string, scope: Awaited<ReturnType<typeof reviewScope>>, vfy: string | undefined,
  requireCases: boolean, expected: { ref?: string; target?: string }) {
  const { reviewRun } = await import("../../core/review");
  const op = vfy ? await scope?.reviewRefs({ opId: vfy }) : null;
  let heads: Record<string, string | null> | undefined;
  if (scope && op?.branch && op.target) {
    const { RUN_REPO_KV } = await import("../../merge/run-config");
    const config = (await scope.kvGet({ k: RUN_REPO_KV }))?.value;
    if (config && typeof config === "object") {
      const cfg = (await import("../../merge/config")).loadMergeConfig(config as Record<string, string>);
      if (cfg) heads = await (await import("../../merge/repo")).remoteHeads(cfg, [op.branch, op.target]).catch(() => undefined);
    }
  }
  // Only a fresh verification request needs the private store. Missing keys, invalid seals and
  // inaccessible records cannot be replaced by a passing operation summary.
  const evidence = op ? await (async () => {
    const { openStore } = await import("../../verification/store");
    const store = openStore((await import("../../utils/home")).stateDir());
    return { sealed: store.listRecords(runId, { vfyId: op.id }).filter(e => store.verifySeal(e)), read: store.readBlob };
  })() : undefined;
  const snap = await scope?.reviewSnapshot({ verification: vfy });
  if (!snap) throw new RelayError("not_found", `Run ${runId} not found`, "Use capcomd run list.");
  const review = reviewRun(runId, snap, vfy, heads, evidence?.sealed, { required: requireCases, read: evidence?.read ?? (() => null) }, expected);
  return { review, snap };
}

export async function handoffReceipt(runId: string, id: string, ref: string, target: string, requireCases: boolean) {
  const { review } = await readReview(runId, await reviewScope(runId), id, requireCases, { ref, target });
  return review.verification;
}

/** These reads must never fall through to goal creation. */
export async function readRuns({ positionals, values, json }: Cmd): Promise<number> {
  const requested = values["require-verified"] || values["require-cases"];
  const options = requested || values["inspect-only"] || values.ref !== undefined || values.target !== undefined;
  if (positionals[1] === "review") {
    if (values.limit !== undefined || values.cursor !== undefined) usage("Use --since-seq to resume a review.");
    const runId = positionals[2];
    const vfy = values.vfy as string | undefined;
    if (!runId || positionals.length !== 3 || (options && !vfy) || vfy === "" || values.ref === "" || values.target === "" ||
        (requested && values["inspect-only"]))
      usage("capcomd run review <runId> [--vfy <id> [--ref AGENT|BRANCH] [--target T] [--require-verified | --require-cases | --inspect-only]] [--json]");
    const { briefReview, countStatuses } = await import("../../core/review");
    const scope = await reviewScope(runId);
    const since = values["since-seq"] === undefined ? null : Number(values["since-seq"]);
    const wait = Number(values["timeout-ms"] ?? 0);
    if (since !== null && (!Number.isSafeInteger(since) || since < 0 || vfy) ||
        !Number.isSafeInteger(wait) || wait < 0 || (wait && since === null))
      usage("Use --since-seq N [--timeout-ms N] for updates. Omit the cursor for a fresh --vfy ref check.");
    if (scope && since !== null && await (await import("../../primitives/ops")).waitReview(runId, scope, since, wait) === since) {
      if (json) out({ review: { runId, revision: since, changed: false } });
      else console.log(runId, "unchanged", since);
      return EXIT.ok;
    }
    if (values.brief && !vfy) {
      const progress = (await scope?.reviewSummary({ brief: true }))?.progress;
      if (!progress) throw new RelayError("not_found", `Run ${runId} not found`, "Use capcomd run list.");
      out({ review: { ...briefReview(runId, progress), changed: true } });
      return EXIT.ok;
    }
    const { review, snap } = await readReview(runId, scope, vfy, !!values["require-cases"], { ref: values.ref, target: values.target });
    const ok = !vfy || !!values["inspect-only"] || review.verification?.verified === true;
    if (values.brief) {
      const brief = briefReview(runId, {
        revision: review.revision, state: review.state, agentsByStatus: countStatuses(review.agents.map(a => a.status)),
        runningOps: review.running.length, pendingQuestions: review.questions.length, pendingApprovals: review.approvals.length,
        latestVerification: snap.operations.findLast(o => o.kind === "verify")?.id ?? null,
      }, review);
      out({ ok, review: { ...brief, changed: true } });
    } else if (json) out({ ok, review: { ...review, changed: true } });
    else {
      console.log(`${runId}  ${review.state}  revision ${review.revision}  ${review.agents.length} agents`);
      for (const q of review.questions) console.log("  Pending", q.kind, q.id, "from", q.agent);
      for (const o of review.operations) console.log(" ", o.id, o.outcome ?? o.state, o.branch ?? "", o.landed ?? o.commit ?? "", o.cause ?? "", o.evidence ?? "");
      if (review.verification) console.log(review.verification.verified ? "Recorded checks and claims verified" : "Unverified", ...review.verification.blockers);
      for (const args of review.next) console.log(" ", JSON.stringify(args));
    }
    return ok ? EXIT.ok : EXIT.run_failed;
  }
  if (values["since-seq"] !== undefined || values["timeout-ms"] !== undefined) usage("Use --cursor to continue a list or inbox page.");
  if (positionals.length !== 2 || values.vfy !== undefined || options)
    usage("Use capcomd run list or capcomd run inbox [--limit N] [--cursor RUN].");
  const limit = Number(values.limit ?? 20);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) usage("--limit must be an integer from 1 to 100.");
  const { runsIndexPath } = await import("../../primitives/ops");
  // Anchor by run ID so new runs cannot shift items across pages. An expired cursor must never look like EOF.
  const { runPage } = await import("../../primitives/run-index");
  const { rows: page, found, nextCursor } = runPage(runsIndexPath(), limit, values.cursor);
  if (!found) usage("Unknown run cursor. Restart from the first page.");
  const summaries = await Promise.all(page.map(async row => {
    const scope = await existingActor("scope", [row.runId]);
    const summary = await scope?.reviewSummary({});
    const label = typeof row.label === "string" ? redactShapes(row.label).split(/\r?\n/, 1)[0]!.slice(0, 120) : null;
    return { id: row.runId, label, createdAt: Number.isFinite(row.createdAt) ? new Date(row.createdAt).toJSON() : null,
      state: summary?.state ?? "unknown", archived: !!summary?.archived,
      questions: summary?.questions ?? [], merges: summary?.merges ?? [] };
  }));
  if (positionals[1] === "list") {
    const runs = summaries.map(({ questions, merges, ...r }) => ({ ...r, pending: questions.length + merges.length }));
    if (json) out({ runs, nextCursor });
    else for (const r of runs) console.log(r.id, r.state, r.label ?? "");
  } else {
    const inbox = summaries.filter(r => r.questions.length || r.merges.length)
      .map(({ id: runId, questions, merges }) => ({ runId, questions, merges, next: ["capcomd", "status", runId, "--json"] }));
    const unknown = summaries.filter(r => r.state === "unknown").map(r => r.id);
    if (json) out({ inbox, unknown, nextCursor });
    else {
      for (const r of inbox) console.log(r.runId, ...r.questions.map(q => q.questionId), ...r.merges);
      if (unknown.length) console.log("Unavailable runs", ...unknown);
      if (!inbox.length) console.log("No pending decisions in the available runs on this page.");
    }
  }
  if (!json && nextCursor) console.log("Continue with --cursor", nextCursor);
  return EXIT.ok;
}
