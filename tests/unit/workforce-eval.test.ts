import { expect, test } from "bun:test";
import { Board, Refused } from "../../evals/workforce/fixtures/board";
import { fixture, scenarios } from "../../evals/workforce/scenarios";
import { trial, attempts } from "../../evals/workforce/trial";
import { compare, paired, snapshot, summarize, workload, type Report, type Sample } from "../../evals/workforce/compare";

const get = (name: string) => scenarios.find(s => s.name === name)!;
const sample = async (name: string, strategy: Sample["strategy"], seed = 1): Promise<Sample> =>
  ({ ...await trial(get(name), seed, strategy), usage: null });

test("the roster follows pages and never passes private or expired facts to the planner", async () => {
  const big = await sample("fan-out", "roster");
  expect(big.trace).toEqual(["agt-087:accepted"]);
  expect(big.calls).toBeGreaterThan(105);
  const compact = await sample("fan-out", "match");
  expect(compact.boardBytes).toBe(big.boardBytes);
  expect(compact.promptBytes).toBeLessThan(big.promptBytes / 10);
  const board = new Board();
  try {
    const { people } = fixture(get("private"), 1);
    await board.populate(people, true);
    const hidden = [...people].find(([, p]) => p.hidden)![0];
    expect((await board.roster()).map(w => w.agentId)).not.toContain(hidden);
    expect((await board.call("roster", { agent: hidden })).workers).toEqual([]);
  } finally { board.close(); }
  const expired = new Board();
  try {
    await expired.populate(fixture(get("expired"), 2).people, true);
    expect((await expired.roster()).find(r => r.state === "expired")?.report).toBeNull();
  } finally { expired.close(); }
});

test("lost workers, false claims and claim races count actual retries and only one acceptance", async () => {
  for (const name of ["lost", "false-report"]) {
    expect(await sample(name, "roster")).toMatchObject({ failedStarts: 1, reassignments: 1, first: 0, accepted: 1 });
  }
  expect(await sample("race", "match")).toMatchObject({ lostRaces: 1, accepted: 1 });
  expect(await sample("queue", "match")).toMatchObject({ starved: 0, accepted: 6 });
  const invalid = await trial(get("explicit"), 1, "roster", () => "agt-001");
  expect(invalid).toMatchObject({ invalid: 1, accepted: 0 });
  const board = new Board();
  try {
    await board.call("plan", { version: 2, tasks: [{ task: "wrk-job", title: "test",
      workers: ["agt-worker"], outcomes: [{ id: "result", expect: "ok" }] }] });
    await expect(board.call("claim", { task: "wrk-job" }, "agt-forbidden")).rejects.toBeInstanceOf(Refused);
  } finally { board.close(); }
});

test("a targeted response has a cost, and refusal and blocked dependencies remain in the denominator", async () => {
  const ask = await sample("unconfirmed", "ask", 2);
  expect(ask.questions).toBe(1);
  expect(ask.failedStarts).toBe(0);
  expect((await sample("unconfirmed", "match", 2)).failedStarts).toBe(1);
  const blocked = await trial(get("password-reset"), 1, "match", () => "NONE");
  expect(blocked.trace).toEqual(["abstain", "blocked", "blocked"]);
  expect(blocked.unresolved).toBe(3);
  expect(summarize([{ ...blocked, usage: null }]).perAccepted.calls).toBeNull();
  expect(await sample("password-reset", "roster")).toMatchObject({ accepted: 3 });
});

test("no delivery on bad artifacts, false verifier decisions or unknown worker IDs", async () => {
  const s = get("obvious");
  expect(await trial(s, 1, "match", undefined, () => "wrong", async () => false))
    .toMatchObject({ rejected: 1, accepted: 0, receipts: 0 });
  await expect(trial(s, 1, "match", undefined, () => "wrong", async () => true)).rejects.toThrow("oracle");
  expect(await trial(s, 1, "match", () => "agt-invented")).toMatchObject({ invalid: 1, accepted: 0 });
});

test("the same seeded workload replays exactly, excludes clocks and rejects missing or mixed evidence", async () => {
  const rows = [await sample("obvious", "roster"), await sample("obvious", "match")];
  const baseline = snapshot(rows, "scripted");
  rows[0]!.timing.elapsedMs += 1_000;
  expect(snapshot(rows, "scripted")).toEqual(baseline);
  expect(() => paired(rows.slice(1), "match")).toThrow("Incomplete");
  expect(() => paired([...rows, ...rows], "match")).toThrow("duplicate");
  const report: Report = { version: 1, workload, level: "scripted", model: null, provider: null,
    attempts, cases: ["obvious"], seeds: [1], arms: ["roster", "match"], samples: rows };
  expect(compare(report, report, "match").decision).toBe("hold");
  expect(() => compare(report, { ...report, model: "different" }, "match")).toThrow("Mismatched");
  expect(() => compare(report, { ...report, samples: [] }, "match")).toThrow();
  const altered = structuredClone(report);
  altered.samples[1]!.accepted++;
  expect(() => compare(report, altered, "match")).toThrow();
});

test("only repeated live gains with complete coverage and intact proof reach review", async () => {
  // Synthetic accounting only. No provider calls or evidence files.
  const rows: Sample[] = [];
  const seeds = [1, 2, 3];
  for (const seed of seeds) for (const scenario of scenarios) {
    const row = await sample(scenario.name, "roster", seed);
    for (const strategy of ["roster", "match"] as const) {
      const input = strategy === "roster" ? 100 : scenario.control ? 105 : 85;
      rows.push({ ...row, strategy, receipts: row.accepted,
        usage: { invocations: row.decisions, input, output: 0, cacheRead: 0, cacheWrite: 0, usd: 1 } });
    }
  }
  const report: Report = { version: 1, workload, attempts, level: "live", provider: "test", model: "test",
    seeds, cases: scenarios.map(s => s.name), arms: ["roster", "match"], samples: rows };
  const assess = () => compare(report, report, "match");
  expect(assess().decision).toBe("review");
  const control = rows[1]!;
  control.usage!.input++;
  expect(assess().decision).toBe("hold");
  control.usage!.input--;
  const last = rows.at(-1)!;
  last.usage!.input += 5;
  expect(assess().decision).toBe("hold");
  last.usage!.input -= 5;
  last.starved++;
  expect(assess().decision).toBe("hold");
  last.receipts--;
  expect(assess).toThrow();
});

test("the facts experiment changes only the visible fit flag on the same shortlist", async () => {
  const prompts: string[] = [];
  for (const arm of ["match", "facts"] as const) {
    const result = await trial(get("busy"), 1, arm, prompt => {
      prompts.push(prompt);
      return "agt-000";
    });
    expect(result.accepted).toBe(1);
  }
  expect(prompts[0]).toContain('"fit":false');
  expect(prompts[0]!.replace(',"fit":false', "")).toBe(prompts[1]!);
  expect(prompts[1]).toContain('"capability":"reported"');
});
