import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { scenarios } from "./scenarios";
import { experimental, strategies, type Level } from "./strategies";
import { modelClient } from "./strategies/model";
import { trial, attempts } from "./trial";
import { paired, snapshot, summarize, workload, type Sample } from "./compare";

const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
  level: { type: "string", default: "scripted" }, model: { type: "string", default: "haiku" },
  cases: { type: "string" }, arms: { type: "string" }, seeds: { type: "string" },
  check: { type: "boolean" }, snapshot: { type: "boolean" },
} });
const level = values.level as Level;
assert(["scripted", "planner", "live"].includes(level), "Expected scripted, planner or live");
const offline = level === "scripted";
if (values.check || values.snapshot) {
  assert(offline && !values.cases && !values.arms && !values.seeds, "Baseline requires the complete offline suite");
}
function select<T extends string>(requested: string | undefined, allowed: readonly T[]) {
  if (requested === undefined) return [...allowed];
  const selected = requested.split(",");
  assert(selected.length === new Set(selected).size && selected.every(v => allowed.includes(v as T)),
    "Expected distinct values from " + allowed.join(","));
  return selected as T[];
}
const arms = values.arms === undefined ? [...strategies] : select(values.arms, experimental);
const cases = select(values.cases, scenarios.map(s => s.name));
const seeds = (values.seeds ?? (offline ? "1,2,3,4,5" : "1")).split(",").map(Number);
assert(seeds.every(n => Number.isSafeInteger(n) && n >= 1 && n <= 0xffffffff) &&
  seeds.length === new Set(seeds).size, "Use distinct positive uint32 seeds");
const samples: Sample[] = [];
const provider = offline ? null : execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();
let interrupted = false;
function interrupt() { interrupted = true; }
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
const live = level === "live" ? await (await import("./fixtures/live")).liveVerifier() : null;
try {
  for (const seed of seeds) {
    for (const name of cases) {
      const scenario = scenarios.find(s => s.name === name)!;
      // Rotate arm order across permutations to distribute warm caches.
      for (let i = 0; i < arms.length; i++) {
        if (interrupted) throw new Error("Interrupted");
        const strategy = arms[(i + seed - 1) % arms.length]!;
        const model = offline ? null : modelClient(values.model!);
        const result = await trial(scenario, seed, strategy, model?.ask, live ? model!.ask : undefined, live?.verify);
        if (live) assert.equal(result.receipts, result.accepted);
        samples.push({ ...result, usage: model?.usage ?? null });
        if (model) console.error(name, seed, strategy, result.trace.join(" "));
      }
    }
  }
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
  await live?.close();
}
assert(!interrupted, "Interrupted");

if (values.check || values.snapshot) {
  const current = snapshot(samples, level);
  if (values.snapshot) {
    const { byCase, ...meta } = current;
    console.log(JSON.stringify(meta, null, 2).slice(0, -2) + ',\n  "byCase": [\n' +
      byCase.map(row => "    " + JSON.stringify(row)).join(",\n") + "\n  ]\n}");
  }
  if (values.check) {
    const expected = await Bun.file(new URL("baselines/alpha.3.json", import.meta.url)).json();
    for (const row of current.byCase) {
      const reference = expected.byCase.find((r: { name: string }) => r.name === row.name);
      assert.deepStrictEqual(row, reference, "Workforce baseline drift in " + row.name + ". Inspect --snapshot.");
    }
    assert.deepStrictEqual(current, expected, "Workforce suite or protocol changed. Inspect --snapshot.");
    console.log("Workforce baseline passed", samples.length, "paired workload runs");
  }
} else {
  const totals = Object.fromEntries(arms.map(arm => [arm, summarize(samples.filter(s => s.strategy === arm))]));
  const vsRoster = arms.includes("roster") ? Object.fromEntries(arms.filter(a => a !== "roster").map(a => [a, paired(samples, a)])) : {};
  console.log(JSON.stringify({ version: 1, workload, level, provider, model: offline ? null : values.model,
    attempts, seeds, cases, arms, totals, vsRoster, samples }, null, 2));
}
