// F5c/F5d in the TUI: spans that share an id (a continued agent's agent.run) are one span, and the time rollups count
// a moment once however many nested or overlapping spans of the family cover it.
import { describe, expect, test } from "bun:test";
import { lanesOf } from "../src/adapters/lanes";
import { assemble } from "../src/adapters/source";
import { parseTrace } from "../src/adapters/trace";
import { rollupStats } from "../src/views/Rollups";

const RUN = "run-nested";
const S = 1000;
const span = (spanId: string, name: string, at: [number, number], parentSpanId?: string, attributes: Record<string, unknown> = {}) =>
  ({ traceId: "t", spanId, ...(parentSpanId ? { parentSpanId } : {}), name, startTime: at[0] * S, endTime: at[1] * S, attributes: { "relay.run_id": RUN, ...attributes }, events: [], status: { code: 1 } });
const ndjson = (spans: unknown[]) => spans.map((s) => JSON.stringify(s)).join("\n");

// A 679 s run: a lead whose CLI runs for 661 s, and its two workers' CLIs (598 s and 450 s) under it; each agent.run
// span holds its agent's CLI span, and a worker's agent.run hangs off the lead's (ADR-017).
const nested = [
  span("root", "relay.run", [0, 679]),
  span("run-lead", "agent.run", [5, 675], "root", { "relay.agent_id": "agt-lead" }),
  span("cc-lead", "agent.claude_code", [9, 670], "run-lead", { "relay.agent_id": "agt-lead" }),
  span("run-a", "agent.run", [30, 640], "run-lead", { "relay.agent_id": "agt-a", "relay.parent_agent_id": "agt-lead" }),
  span("in-a", "agent.install", [32, 40], "run-a", { "relay.agent_id": "agt-a" }),
  span("cc-a", "agent.claude_code", [40, 638], "run-a", { "relay.agent_id": "agt-a" }),
  span("run-b", "agent.run", [30, 490], "run-lead", { "relay.agent_id": "agt-b", "relay.parent_agent_id": "agt-lead" }),
  span("cc-b", "agent.claude_code", [35, 485], "run-b", { "relay.agent_id": "agt-b" }),
  span("x1", "sandbox.exec", [41, 43], "cc-a"),
];

describe("F5d: time rollups do not count nested spans twice", () => {
  test("Rollups: the time in the agent family is at most the run's wall time", () => {
    const data = assemble({ trace: ndjson(nested), events: "", tree: "", source: "test", runId: RUN });
    const { families, total } = rollupStats(data);
    const agent = families.find(([f]) => f === "agent")![1];
    expect(total.wallMs).toBe(679 * S);
    expect(agent).toBeLessThanOrEqual(total.wallMs);
    expect(agent).toBe(670 * S); // 5 s to 675 s, each moment once
    expect(families.find(([f]) => f === "sandbox")![1]).toBe(2 * S);
  });

  test("Timeline: an agent's time is its own span's extent, not its agent.run plus the CLI span inside it", () => {
    const trace = parseTrace(ndjson(nested), RUN)!;
    const lanes = lanesOf(trace);
    const busy = Object.fromEntries(lanes.map((l) => [l.id, l.busyMs]));
    expect(busy["agt-a"]).toBe(610 * S); // agent.run 30..640 holds agent.install and agent.claude_code
    expect(busy["agt-b"]).toBe(460 * S);
    expect(busy["agt-lead"]).toBe(670 * S);
  });
});

describe("F5c: spans that share an id are one span", () => {
  // An agent that ended, was sent a message and ran again: two agent.run records with the id derived from the agent,
  // which each turn's CLI span names as its parent.
  const continued = [
    span("root", "relay.run", [0, 100]),
    span("run-a", "agent.run", [1, 40], "root", { "relay.agent_id": "agt-a", "agent.turns": 3 }),
    span("cc-1", "agent.claude_code", [2, 39], "run-a", { "relay.agent_id": "agt-a" }),
    span("clone-1", "git.clone", [3, 5], "cc-1"),
    span("exec-1", "sandbox.exec", [6, 7], "cc-1"),
    span("push-1", "git.push", [37, 38], "cc-1"),
    span("run-a", "agent.run", [60, 99], "root", { "relay.agent_id": "agt-a", "agent.turns": 5 }),
    span("cc-2", "agent.claude_code", [61, 98], "run-a", { "relay.agent_id": "agt-a" }),
    span("push-2", "git.push", [96, 97], "cc-2"),
  ];

  test("each span is listed once, under one agent.run that spans both turns", () => {
    const trace = parseTrace(ndjson(continued), RUN)!;
    expect(trace.spans.map((s) => `${"  ".repeat(s.depth)}${s.name}`)).toEqual([
      "relay.run",
      "  agent.run",
      "    agent.claude_code",
      "      git.clone",
      "      sandbox.exec",
      "      git.push",
      "    agent.claude_code",
      "      git.push",
    ]);
    const run = trace.spans.find((s) => s.name === "agent.run")!;
    expect([run.start, run.end]).toEqual([1 * S, 99 * S]);
    expect(run.attrs["agent.turns"]).toBe(5); // the latest record's
    expect(new Set(trace.spans.map((s) => s.id)).size).toBe(trace.spans.length);
  });
});
