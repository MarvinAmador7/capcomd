import { RelayError } from "./errors";
import { existingActor } from "./relay";

export const reviewScope = (runId: string) => existingActor("scope", [runId]);

/** The same fresh read backs an immediate CLI handoff and a driver returning later. */
export async function readReview(runId: string, scope: Awaited<ReturnType<typeof reviewScope>>, vfy: string | undefined,
  requireCases: boolean, expected: { ref?: string; target?: string }) {
  const { reviewRun } = await import("./review");
  const op = vfy ? await scope?.reviewRefs({ opId: vfy }) : null;
  let heads: Record<string, string | null> | undefined;
  if (scope && op?.branch && op.target) {
    const { RUN_REPO_KV } = await import("../merge/run-config");
    const config = (await scope.kvGet({ k: RUN_REPO_KV }))?.value;
    if (config && typeof config === "object") {
      const cfg = (await import("../merge/config")).loadMergeConfig(config as Record<string, string>);
      if (cfg) heads = await (await import("../merge/repo")).remoteHeads(cfg, [op.branch, op.target]).catch(() => undefined);
    }
  }
  // Only a fresh verification request needs the private store. Missing keys, invalid seals and
  // inaccessible records cannot be replaced by a passing operation summary.
  const evidence = op ? await (async () => {
    const { openStore } = await import("../verification/store");
    const store = openStore((await import("../utils/home")).stateDir());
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
