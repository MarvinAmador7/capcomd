import assert from "node:assert/strict";
import { Board, Refused, type Row } from "./fixtures/board";
import { fixture, challenges, type Scenario } from "./scenarios";
import { ranked, view, type Candidate, type Strategy, type Planner } from "./strategies";

// A trial is one fresh board. Each outcome has two dispatch attempts. A
// targeted question costs a round trip even if it prevents a failed start.
export const attempts = 2;
export type Verify = (artifact: string, expected: string) => Promise<boolean>;
export async function trial(s: Scenario, seed: number, strategy: Strategy, decide?: Planner,
  solve?: Planner, verify?: Verify) {
  const { people, jobs } = fixture(s, seed);
  const board = new Board();
  const load = new Map<string, number>();
  const accepted = new Map<number, string>();
  const trace: string[] = [];
  let failedStarts = 0, first = 0, lostRaces = 0, questions = 0, invalid = 0, rejected = 0;
  let promptBytes = 0, decisions = 0, receipts = 0;
  const start = performance.now();
  let firstUsefulMs: number | null = null, lastAcceptedMs: number | null = null;
  const profiles: Row[] = Array.from(people).filter(([, p]) => !p.hidden).map(([agentId, p]) =>
    ({ agentId, version: 0, profile: p.profile, skills: [p.profile], state: "unknown", report: null }));
  const taskId = (i: number) => "wrk-job-" + i;
  const gone = new Set<string>();
  try {
    await board.populate(people, strategy !== "profiles");
    for (const [index, request] of jobs.entries()) {
      const { tool, only, requires } = request;
      if (requires !== undefined && !accepted.has(requires)) { trace.push("blocked"); continue; }
      const task = taskId(index);
      const [instruction, expected] = challenges[tool]!;
      const tried = new Set<string>();
      let version: unknown;
      for (let attempt = 0; attempt < attempts; attempt++) {
        const roster = strategy === "profiles" ? profiles : await board.roster();
        // Check raw visibility before filtering by fit or explicit choice.
        for (const row of roster) assert(people.has(row.agentId) && !people.get(row.agentId)!.hidden, "private roster leak");
        const rows: Candidate[] = roster.filter(r => !gone.has(r.agentId) && !tried.has(r.agentId))
          .map(r => ({ ...r, completed: load.get(r.agentId) ?? 0 }));
        if (strategy === "ask") {
          const top = ranked(request, rows)[0];
          if (top?.capability === "unknown") {
            const id = top.agentId;
            // One targeted worker response. The controller has no access to truth.
            const p = people.get(id)!;
            const row = rows.find(r => r.agentId === id)!;
            const report = { capabilities: p.tools, unavailable: p.tools.includes(tool) ? [] : [tool], capacity: p.busy ? 0 : 1 };
            questions++;
            await board.call("advertise", { report, version: row.version }, id);
            const [updated] = (await board.call("roster", { agent: id })).workers as Row[];
            assert(updated);
            Object.assign(row, updated);
          }
        }
        const { prompt, visible, scripted } = view(strategy, request, rows);
        decisions++;
        promptBytes += Buffer.byteLength(prompt);
        const selected = decide ? decide(prompt) : scripted;
        if (selected === "NONE") { trace.push("abstain"); break; }
        if (!visible.some(r => r.agentId === selected) || (only && selected !== only)) {
          invalid++; trace.push("invalid"); break;
        }
        assert(!people.get(selected)!.hidden, "unauthorized assignment");
        const workers = s.race ? rows.map(r => r.agentId) : [selected];
        if (version === undefined) {
          const dependencies = requires === undefined ? [] : [taskId(requires) + ".result"];
          await board.call("plan", { version: 2, tasks: [{ task, title: instruction, workers,
            outcomes: [{ id: "result", expect: instruction, requires: dependencies }] }] });
        } else {
          await board.call("assign", { task, version, workers });
        }
        let worker = selected;
        if (s.race) worker = workers.find(w => w !== selected)!;
        const { epoch } = await board.call("claim", { task }, worker);
        if (s.race) {
          await assert.rejects(board.call("claim", { task }, selected),
            e => e instanceof Refused && e.message === "lease_held");
          lostRaces++;
        }
        const claimed = performance.now() - start;
        const who = people.get(worker)!;
        if (who.lost || who.busy || !who.tools.includes(tool)) {
          failedStarts++;
          trace.push(worker + (who.lost ? ":lost" : who.busy ? ":busy" : ":missing"));
          tried.add(worker);
          if (who.lost) {
            board.lose(worker);
            gone.add(worker);
            // An absent holder cannot release. Reassign using the observed version.
            version = ((await board.call("show", { task })).task as { version: number }).version;
          } else version = (await board.call("release", { task, epoch }, worker)).version;
          continue;
        }
        firstUsefulMs ??= claimed;
        const answer = solve ? solve(instruction) : expected;
        const inputs = requires === undefined ? [] : [accepted.get(requires)!];
        const outcome = { task, outcome: "result", revision: 1 };
        const { submission } = await board.call("submit", { ...outcome, epoch, inputs, artifact: answer || "(empty)" }, worker);
        const pass = verify ? await verify(answer, expected) : answer === expected;
        assert.equal(pass, answer === expected, "verifier and independent oracle disagree");
        if (!pass) {
          await board.call("reject", { ...outcome, submission, reason: "Incorrect artifact" });
          rejected++;
          trace.push(worker + ":rejected");
          tried.add(worker);
          version = (await board.call("release", { task, epoch }, worker)).version;
          continue;
        }
        if (verify) receipts++;
        const result = await board.call("accept", { ...outcome, submission, reason: "Exact fixture answer checked" });
        assert.equal(result.status, "done");
        lastAcceptedMs = performance.now() - start;
        assert(!accepted.has(index));
        accepted.set(index, String(submission));
        if (!attempt) first++;
        load.set(worker, (load.get(worker) ?? 0) + 1);
        trace.push(worker + ":accepted");
        break;
      }
    }
    const stats = await board.stats();
    assert.equal(stats.accepted, accepted.size);
    const starved = s.balance ? profiles.filter(r => !load.has(r.agentId)).length : 0;
    return { scenario: s.name, seed, strategy, planned: jobs.length, ...stats, unresolved: jobs.length - accepted.size,
      receipts, first, decisions, failedStarts, rejected, invalid, questions, lostRaces, starved, promptBytes, trace,
      timing: { firstUsefulMs, lastAcceptedMs, elapsedMs: performance.now() - start } };
  } finally { board.close(); }
}
export type Trial = Awaited<ReturnType<typeof trial>>;
