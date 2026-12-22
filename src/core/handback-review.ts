import type { ReviewSnapshot } from "./review";
import type { Handback } from "../primitives/collaboration";
import type { Evidence } from "../verification/store";
import { hostGit, isHostRepo } from "../merge/host-git";

export type HandbackIssue = {
  output: string;
  blocker: "invalid_handback_evidence" | "handback_not_integrated" | "handback_history_unavailable";
};

// Local approvals attest to immutable commits. Their original target and
// branch may have moved. Only the integrating check needs live heads.
// Run outside the scope transaction. The writer fences on both the parent
// submission and review cursor, including any intervening child revision.
export async function checkHandbacks(
  runId: string,
  dir: string | undefined,
  snap: ReviewSnapshot,
  sealed: Evidence[],
  integration: { commit: string; targetSha: string },
  handbacks: Handback[],
): Promise<HandbackIssue[]> {
  const records = new Map(sealed.map((r) => [r.evidenceId, r]));
  const operations = new Map(snap.operations.map((op) => [op.id, op]));
  const failures = new Set(
    snap.operations
      .filter((op) => op.kind === "verify" && (op.check === "fail" || op.hasFailure))
      .map((op) => op.combinedTree),
  );
  const git = dir && isHostRepo(dir) ? hostGit(dir, { GIT_NO_REPLACE_OBJECTS: "1" }) : null;
  const issues: HandbackIssue[] = [];
  const included = new Set([integration.commit, integration.targetSha]);
  for (const h of handbacks) {
    const op = operations.get(h.vfy);
    const record = records.get(h.evidence);
    if (
      !op ||
      op.kind !== "verify" ||
      op.state !== "passed" ||
      op.namedCheck !== h.check ||
      op.evidence !== h.evidence ||
      op.commit !== h.commit ||
      op.combinedTree !== h.tree ||
      op.targetSha !== h.targetSha ||
      failures.has(h.tree) ||
      !record ||
      record.runId !== runId ||
      record.vfyId !== h.vfy ||
      record.origin !== "runner" ||
      record.outcome !== "pass" ||
      record.verifier.name !== "command" ||
      record.subject.commit !== h.commit ||
      record.subject.tree !== h.tree ||
      record.subject.targetSha !== h.targetSha
    ) {
      issues.push({ output: h.output, blocker: "invalid_handback_evidence" });
      continue;
    }
    if (included.has(h.commit)) continue;
    // Both sides of the verified merge count. A matching file, branch name
    // or patch title does not establish ancestry. Never fetch or run checks here.
    let blocker: HandbackIssue["blocker"] = "handback_history_unavailable";
    if (git) {
      for (const tip of [integration.commit, integration.targetSha]) {
        const result = await git.run(["merge-base", "--is-ancestor", h.commit, tip]);
        if (!result.code) {
          included.add(h.commit);
          break;
        }
        if (result.code !== 1) break;
        if (tip === integration.targetSha) blocker = "handback_not_integrated";
      }
    }
    if (!included.has(h.commit)) issues.push({ output: h.output, blocker });
  }
  return issues;
}
