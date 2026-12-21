// A shortlist can change a decision before the planner ever sees it. Hold the
// team fixed and measure whether the roster's best eligible tier survives LIMIT.
// This measures discovery only. No assignment, model call or proof is simulated.
import assert from "node:assert/strict";
import { Board } from "./fixtures/board";
import { fixture, type Person } from "./scenarios";

const required = "duckdb";
const optional = "job-health";
function worker(...capabilities: string[]): Person {
  return { profile: "worker", tools: capabilities, report: { capabilities, capacity: 1 } };
}
const tool = worker(required);
const domain = worker(optional);
const both = worker(required, optional);
const busy = { ...both, report: { ...both.report, capacity: 0 } };
const expired = { ...both, expired: true };
const hidden = { ...both, hidden: true };
const fallback = { ...tool, report: { ...tool.report, unavailable: [optional] } };
const teams: Record<string, Person[]> = {
  crowded: [tool, ...Array(5).fill(domain)],
  specialist: [both, ...Array(5).fill(tool)],
  unavailablePreference: [fallback, ...Array(5).fill(domain)],
  unavailableWorker: [tool, busy, expired, hidden, domain, domain],
  noEligibleWorker: [busy, expired, hidden, domain, worker(), worker()],
};
const queries = {
  flat: { capabilities: [required, optional] },
  requiredOnly: { capabilities: [required] },
  preferred: { capabilities: [required], preferred: [optional] },
};
type Candidate = { agentId: string; capacity?: number; reported: string[]; preferred?: string[] };
const seeds = 30;
const summary = [];
for (const [name, team] of Object.entries(teams)) {
  const hits = { flat: 0, requiredOnly: 0, preferred: 0 };
  for (let seed = 1; seed <= seeds; seed++) {
    const board = new Board();
    try {
      const { people } = fixture({ name, team, jobs: [] }, seed);
      await board.populate(people, true);
      const rows = await board.roster();
      const eligible = rows.filter(r => (r.report?.capacity ?? 0) > 0 && r.report?.capabilities?.includes(required));
      const experts = eligible.filter(r => r.report?.capabilities?.includes(optional));
      const best = new Set((experts.length ? experts : eligible).map(r => r.agentId));
      assert.equal(best.size, name === "noEligibleWorker" ? 0 : 1);
      for (const key of Object.keys(queries) as (keyof typeof queries)[]) {
        const { workers } = await board.call("match", queries[key]);
        const candidates = workers as Candidate[];
        const qualified = candidates.filter(c => (c.capacity ?? 0) > 0 && c.reported.includes(required));
        if (best.size ? qualified.some(c => best.has(c.agentId)) : !qualified.length) hits[key]++;
        if (key === "preferred" && best.size) {
          assert(best.has(candidates[0]!.agentId), name + " seed " + seed);
          assert.deepEqual(candidates[0]!.preferred, experts.length ? [optional] : []);
        }
      }
    } finally {
      board.close();
    }
  }
  assert.equal(hits.preferred, seeds, name);
  summary.push({ name, seeds, ...hits });
}
console.log(JSON.stringify(summary, null, 2));
