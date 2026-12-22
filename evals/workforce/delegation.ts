// Compare policies against the same pair of attempts. Do not reroll a worker
// for one policy or discard cases the planner could not route.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const cost = z.object({ ms: z.number().nonnegative(), usd: z.number().nonnegative() });
const id = z.string().trim().min(1);
const attempt = z.object({
  profile: id, usage: cost, boardMs: z.number().nonnegative(),
  verified: z.boolean(), vfy: id, receipt: id.nullable(), commit: id,
}).refine(a => a.verified === (a.receipt !== null), "Acceptance must agree with the recorded receipt");
const pair = z.object({
  key: id, run: id, failed: id,
  choice: z.enum(["retry", "reassign", "input", "escalate", "invalid"]),
  planner: cost, retry: attempt, reassign: attempt,
}).refine(p => new Set([p.failed, p.retry.vfy, p.reassign.vfy]).size === 3, "Each attempt needs a fresh check");

export function scoreDelegation(records: unknown[]) {
  const rows = z.array(pair).min(1).parse(records);
  if (new Set(rows.map(r => r.key)).size !== rows.length) throw new Error("Duplicate failure key");
  const decisions = { retry: 0, reassign: 0, input: 0, escalate: 0, invalid: 0 };
  for (const r of rows) decisions[r.choice]++;
  function score(policy: "retry" | "reassign" | "adaptive") {
    const times: number[] = [];
    let usd = 0, transfers = 0, avoidable = 0, winsVsRetry = 0, lossesVsRetry = 0;
    for (const r of rows) {
      const action = policy === "adaptive" ? r.choice : policy;
      const plan = policy === "adaptive" ? r.planner : { ms: 0, usd: 0 };
      const worker = action === "retry" || action === "reassign" ? r[action] : null;
      usd += plan.usd + (worker?.usage.usd ?? 0);
      if (action === "reassign") {
        transfers++;
        if (r.retry.verified) avoidable++;
      }
      if (worker?.verified) {
        times.push(plan.ms + worker.usage.ms + worker.boardMs);
        if (!r.retry.verified) winsVsRetry++;
      } else if (r.retry.verified) lossesVsRetry++;
    }
    times.sort((a, b) => a - b);
    const accepted = times.length, mid = Math.floor(accepted / 2);
    return {
      accepted, unresolved: rows.length - accepted, transfers, avoidable, winsVsRetry, lossesVsRetry,
      usd, usdPerAccepted: accepted ? usd / accepted : null,
      medianAcceptedMs: accepted ? (times[mid]! + times[Math.floor((accepted - 1) / 2)]!) / 2 : null,
    };
  }
  return { cases: rows.length, decisions, retry: score("retry"), reassign: score("reassign"), adaptive: score("adaptive") };
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) throw new Error("Usage: bun evals/workforce/delegation.ts ROW_DIRECTORY");
  const files = readdirSync(dir).filter(f => f.endsWith(".json")).sort();
  console.log(JSON.stringify(scoreDelegation(files.map(f => JSON.parse(readFileSync(join(dir, f), "utf8")))), null, 2));
}
