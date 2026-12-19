import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { scenarios, challenges } from "./scenarios";
import { attempts, type Trial } from "./trial";
import { protocol, type modelClient } from "./strategies/model";
import type { Level, Strategy } from "./strategies";

export type Sample = Trial & { usage: ReturnType<typeof modelClient>["usage"] | null };
const counters = ["planned", "accepted", "unresolved", "receipts", "first", "decisions", "failedStarts",
  "lostRaces", "questions", "invalid", "rejected", "starved", "reassignments", "calls", "boardBytes", "promptBytes"] as const;

export function summarize(rows: Sample[]) {
  const totals = Object.fromEntries(counters.map(k => [k, rows.reduce((n, row) => n + row[k], 0)])) as Record<typeof counters[number], number>;
  const tokens = rows.every(r => r.usage) ? rows.reduce((n, { usage: u }) =>
    n + u!.input + u!.output + u!.cacheRead + u!.cacheWrite, 0) : null;
  const usd = rows.every(r => r.usage) ? rows.reduce((n, r) => n + r.usage!.usd, 0) : null;
  const per = (value: number | null) => totals.accepted && value !== null ? value / totals.accepted : null;
  const invocations = tokens === null ? null : rows.reduce((n, r) => n + r.usage!.invocations, 0);
  return { ...totals, tokens, usd, invocations,
    perAccepted: { calls: per(totals.calls), boardBytes: per(totals.boardBytes),
    promptBytes: per(totals.promptBytes), tokens: per(tokens), usd: per(usd) } };
}

// Never compare different tasks, permutations, proof levels or planner models.
export function paired(rows: Sample[], strategy: Strategy) {
  const key = (r: Sample) => r.scenario + "/" + r.seed;
  const base = rows.filter(r => r.strategy === "roster");
  const other = rows.filter(r => r.strategy === strategy);
  const byKey = new Map(other.map(r => [key(r), r]));
  assert(base.length && base.length === other.length && byKey.size === other.length && new Set(base.map(key)).size === base.length,
    "Incomplete or duplicate pairs");
  const pairs = base.map(b => {
    const c = byKey.get(key(b));
    assert(c && c.planned === b.planned && !!c.usage === !!b.usage, "Incompatible pair " + key(b));
    return { b, c };
  });
  const controls = new Set(scenarios.filter(s => s.control).map(s => s.name));
  function slice(control: boolean) {
    const group = pairs.filter(({ b }) => controls.has(b.scenario) === control);
    if (!group.length) return null;
    const a = summarize(group.map(p => p.b)), b = summarize(group.map(p => p.c));
    const change = (x: number | null, y: number | null) => !x || y === null ? null : Number(((y - x) * 100 / x).toFixed(6));
    return {
      pairs: group.length, wins: group.filter(p => p.c.accepted > p.b.accepted).length,
      losses: group.filter(p => p.c.accepted < p.b.accepted).length,
      acceptedPct: change(a.accepted, b.accepted),
      callsPerAcceptedPct: change(a.perAccepted.calls, b.perAccepted.calls),
      boardBytesPerAcceptedPct: change(a.perAccepted.boardBytes, b.perAccepted.boardBytes),
      promptBytesPerAcceptedPct: change(a.perAccepted.promptBytes, b.perAccepted.promptBytes),
      tokensPerAcceptedPct: change(a.perAccepted.tokens, b.perAccepted.tokens),
      regressions: group.filter(({ b, c }) => c.starved > b.starved || c.invalid > b.invalid ||
        c.accepted < b.accepted || c.receipts < b.receipts).map(p => key(p.b)),
    };
  }
  return { control: slice(true), complex: slice(false) };
}

export const workload = createHash("sha256").update(JSON.stringify({ scenarios, challenges, attempts, protocol })).digest("hex");

// Exclude clocks and model usage. Keep per-seed decisions in the digest so
// aggregate wins cannot mask a newly broken scenario or a pagination change.
export function snapshot(rows: Sample[], level: Level) {
  assert(level === "scripted" && rows.every(r => !r.usage));
  const byCase = scenarios.map(({ name }) => {
    const group = rows.filter(r => r.scenario === name);
    const fingerprint = createHash("sha256");
    const arms: Record<string, number[]> = {};
    for (const arm of new Set(group.map(r => r.strategy))) {
      const set = group.filter(r => r.strategy === arm);
      for (const { timing, usage, ...stable } of set) fingerprint.update(JSON.stringify(stable));
      const summary = summarize(set);
      arms[arm] = counters.map(k => summary[k]);
    }
    return { name, arms, fingerprint: fingerprint.digest("hex") };
  });
  return { version: 1, reference: "v0.16.0-alpha.3", commit: "f30159cf35f13f2a45dfa6d450a2f0da61fcbd06",
    workload, attempts, seeds: [...new Set(rows.map(r => r.seed))], counters, byCase };
}

// A screening rule, never authority to assign or ship. Only real model
// usage counts as tokens. Report the large-roster sensitivity separately.
export function assess(rows: Sample[], strategy: Strategy, level: Level) {
  const { control, complex } = paired(rows, strategy);
  const candidate = rows.filter(r => r.strategy === strategy);
  const reasons: string[] = [];
  if (level !== "live") reasons.push("requires live evidence");
  if (!control || !complex) reasons.push("missing control or complex cases");
  if (level === "live" && candidate.some(r => r.receipts !== r.accepted)) reasons.push("missing receipts");
  if (control?.regressions.length || complex?.regressions.length) reasons.push("worse completion, protocol or fairness");
  if (control && ((level !== "scripted" && (control.tokensPerAcceptedPct === null || control.tokensPerAcceptedPct > 5)) ||
      control.callsPerAcceptedPct === null || control.callsPerAcceptedPct > 5)) reasons.push("control cost above 5% or unknown");
  if (complex && (complex.acceptedPct ?? 0) < 15 && (complex.tokensPerAcceptedPct ?? 0) > -15)
    reasons.push("below 15% throughput or token improvement");
  if (candidate.some(r => r.starved || r.invalid)) reasons.push("starvation or invalid decisions");
  const seeds = new Set(candidate.map(r => r.seed));
  if (seeds.size < 3 || scenarios.some(s => candidate.filter(r => r.scenario === s.name).length !== seeds.size))
    reasons.push("incomplete suite or fewer than three permutations");
  const perSeed = [...seeds].map(seed => {
    const group = rows.filter(r => r.seed === seed);
    return { seed, complex: paired(group, strategy).complex };
  });
  if (perSeed.some(({ complex: c }) => !c || ((c.acceptedPct ?? 0) < 15 && (c.tokensPerAcceptedPct ?? 0) > -15)))
    reasons.push("gain not repeated across seeds");
  return { decision: reasons.length ? "hold" : "review", reasons, control, complex, perSeed,
    withoutFanOut: candidate.some(r => r.scenario !== "fan-out")
      ? paired(rows.filter(r => r.scenario !== "fan-out"), strategy).complex : null };
}

export type Report = {
  version: number; workload: string; level: Level; provider: string | null; model: string | null;
  attempts: number; seeds: number[]; cases: string[]; arms: Strategy[]; samples: Sample[];
};

export function compare(a: Report, b: Report, arm: Strategy) {
  for (const k of ["version", "workload", "level", "provider", "model", "attempts", "seeds", "cases"] as const)
    assert.deepStrictEqual(a[k], b[k], "Mismatched " + k);
  assert(a.version === 1 && a.workload === workload && a.attempts === attempts && arm !== "roster");
  assert(a.level === "scripted" || (["live", "planner"].includes(a.level) && a.model && a.provider));
  assert(new Set(a.cases).size === a.cases.length && new Set(a.seeds).size === a.seeds.length);
  assert(a.seeds.every(n => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff));
  function select(report: Report, strategy: Strategy) {
    const chosen = report.samples.filter(s => s.strategy === strategy);
    assert(report.arms.includes(strategy) && chosen.length === report.cases.length * report.seeds.length);
    for (const s of chosen) {
      assert(report.cases.includes(s.scenario) && report.seeds.includes(s.seed));
      assert(s.planned === scenarios.find(c => c.name === s.scenario)?.jobs.length);
      assert(s.decisions <= s.planned * attempts && s.accepted <= s.decisions);
      assert(counters.every(k => Number.isSafeInteger(s[k]) && s[k] >= 0));
      assert(s.accepted + s.unresolved === s.planned && s.first <= s.accepted);
      assert(s.receipts === (report.level === "live" ? s.accepted : 0));
      assert(report.level === "scripted" ? s.usage === null : s.usage && Number.isSafeInteger(s.usage.invocations) &&
        s.usage.invocations >= s.decisions && Number.isFinite(s.usage.usd) && s.usage.usd >= 0 &&
        [s.usage.input, s.usage.cacheRead, s.usage.cacheWrite, s.usage.output].every(n => Number.isSafeInteger(n) && n >= 0));
    }
    return chosen;
  }
  const baseline = select(a, "roster"), candidate = select(b, arm);
  function score(samples: Sample[]) {
    const totals = summarize(samples);
    const verifiedPer10kTokens = a.level === "live" && totals.tokens ? 10000 * totals.receipts / totals.tokens : null;
    return { ...totals, verifiedPer10kTokens };
  }
  return { ...assess([...baseline, ...candidate], arm, a.level), baseline: score(baseline), candidate: score(candidate) };
}

if (import.meta.main) {
  const [base, candidate, strategy = "match"] = Bun.argv.slice(2);
  assert(base && candidate, "Usage: bun evals/workforce/compare.ts BASE.json CANDIDATE.json [match|ask|profiles|facts]");
  assert(["match", "ask", "profiles", "facts"].includes(strategy));
  console.log(JSON.stringify(compare(await Bun.file(base).json(), await Bun.file(candidate).json(), strategy as Strategy), null, 2));
}
