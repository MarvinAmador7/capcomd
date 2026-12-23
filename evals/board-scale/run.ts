import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { startDaemon } from "./daemon";
import { invariants, recoveryInvariants } from "./invariants";
import { recovery, type RecoveryReport } from "./recovery";
import { scenario, type Report, type Shape } from "./scenario";

// Board scale benchmark: scripted board calls by named principals on a private
// daemon, no models. See README.md for what it measures and what it cannot.
const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
  check: { type: "boolean" }, consumers: { type: "string" }, leads: { type: "string" },
  shapes: { type: "string", default: "flat,delegated" }, cases: { type: "string", default: "bench,recovery" },
  out: { type: "string" }, graceful: { type: "boolean" },
} });
const consumers = Number(values.consumers ?? (values.check ? 4 : 20));
const leads = Number(values.leads ?? (values.check ? 2 : 4));
const shapes = values.shapes!.split(",") as Shape[];
assert(shapes.length && shapes.every(s => s === "flat" || s === "delegated"), "Expected --shapes flat,delegated");
const cases = values.cases!.split(",");
assert(cases.length && cases.every(c => c === "bench" || c === "recovery"), "Expected --cases bench,recovery");

const started = performance.now();
const daemon = await startDaemon();
const results: Report[] = [];
let recovered: RecoveryReport | null = null;
try {
  if (cases.includes("bench")) for (const shape of shapes) results.push(await scenario(daemon, { shape, consumers, leads }));
  // Last: it restarts the daemon.
  if (cases.includes("recovery")) recovered = await recovery(daemon, { perLead: values.check ? 2 : 3, crash: !values.graceful });
} finally { await daemon.stop(); }
const report = {
  version: 1,
  kind: "board-load: scripted board calls by named principals on a private daemon, no models (not live-team evidence)",
  mode: values.check ? "check" : "full",
  at: new Date().toISOString(), bun: Bun.version, platform: process.platform + "-" + process.arch,
  timings: "observational: elapsed times on a shared, loaded machine; compare calls, bytes and events, not milliseconds",
  params: { consumers, leads, submissionsPerConsumer: 5, shapes, cases },
  totalMs: Math.round(performance.now() - started),
  results,
  recovery: recovered,
};
const text = JSON.stringify(report, null, 2) + "\n";
if (values.out) writeFileSync(values.out, text);
console.log(text);
for (const r of results) invariants(r);
if (recovered) recoveryInvariants(recovered, { restarted: true });
