import { expect, test } from "bun:test";
import { scoreDelegation } from "../../evals/workforce/delegation";

function row(key: string, choice: string, retry: boolean, reassign: boolean) {
  const attempt = (profile: string, verified: boolean) => ({
    profile, verified, usage: { ms: 80, usd: 2 }, boardMs: 15, commit: key + profile,
    vfy: "vfy-" + key + profile, receipt: verified ? "act-" + key + profile : null,
  });
  return { key, choice, run: "run", failed: "base", planner: { ms: 5, usd: 1 },
    retry: attempt("a", retry), reassign: attempt("b", reassign) };
}

test("paired scoring charges only selected attempts and keeps all non-decisions in the denominator", () => {
  const rows = [
    row("1", "retry", true, false), row("2", "reassign", true, true),
    row("3", "reassign", false, true), row("4", "input", true, false),
    row("5", "escalate", false, false), row("6", "invalid", false, true),
  ];
  rows[2]!.reassign.boardMs += 50;
  const scores = scoreDelegation(rows);
  expect(scores.retry).toMatchObject({ accepted: 3, usd: 12, medianAcceptedMs: 95 });
  expect(scores.adaptive).toEqual({ accepted: 3, unresolved: 3, transfers: 2, avoidable: 1,
    winsVsRetry: 1, lossesVsRetry: 1, usd: 12, usdPerAccepted: 4, medianAcceptedMs: 100 });
  expect(scoreDelegation(rows.slice(3)).adaptive).toMatchObject({ usd: 3, usdPerAccepted: null, medianAcceptedMs: null });
  expect(scoreDelegation(rows.slice(1, 3)).adaptive.medianAcceptedMs).toBe(125);
});

test("empty, duplicated or inconsistent evidence fails the experiment", () => {
  const r = row("1", "retry", true, false);
  expect(() => scoreDelegation([])).toThrow();
  expect(() => scoreDelegation([r, r])).toThrow("Duplicate");
  expect(() => scoreDelegation([{ ...r, failed: r.retry.vfy }])).toThrow("fresh check");
  expect(() => scoreDelegation([{ ...r, retry: { ...r.retry, receipt: null } }])).toThrow("receipt");
});
