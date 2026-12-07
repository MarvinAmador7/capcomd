// `capcomd trace` prints each span once. An agent's agent.run span has an id derived from the agent (ADR-017), so an
// agent that ended and ran again (a message continued it) has two records with one id: they are one span.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { loadTrace, renderTrace } from "../../src/cli/commands/trace";
import { agentSpanId, rootSpanIdForRun, traceIdForRun, tracePath } from "../../src/utils/tracing-simple";

const RUN = "run-continued";
const AGENT = "agt-a";
let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "capcomd-trace-render-"));
  const run = agentSpanId(RUN, AGENT);
  const span = (spanId: string, name: string, at: [number, number], parentSpanId: string, attributes: Record<string, unknown> = {}) =>
    ({ traceId: traceIdForRun(RUN), spanId, parentSpanId, name, startTime: at[0], endTime: at[1], attributes: { "relay.run_id": RUN, ...attributes }, events: [], status: { code: 1 } });
  // In the order the daemon writes them: a span is written when it ends.
  const spans = [
    span("clone-1", "git.clone", [3, 5], "cc-1"),
    span("exec-1", "sandbox.exec", [6, 7], "cc-1"),
    span("push-1", "git.push", [37, 38], "cc-1"),
    span("cc-1", "agent.claude_code", [2, 39], run, { "relay.agent_id": AGENT }),
    span(run, "agent.run", [1, 40], rootSpanIdForRun(RUN), { "relay.agent_id": AGENT, "agent.turns": 3 }),
    span("exec-2", "sandbox.exec", [62, 63], "cc-2"),
    span("push-2", "git.push", [96, 97], "cc-2"),
    span("cc-2", "agent.claude_code", [61, 98], run, { "relay.agent_id": AGENT }),
    span(run, "agent.run", [60, 99], rootSpanIdForRun(RUN), { "relay.agent_id": AGENT, "agent.turns": 5 }),
  ];
  writeFileSync(tracePath(RUN, dir), spans.map((s) => JSON.stringify(s)).join("\n") + "\n");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("F5c: capcomd trace prints each span once when an agent's agent.run was recorded twice", () => {
  const tree = loadTrace(RUN, dir)!;
  const rows = renderTrace(tree).split("\n").slice(4).map((l) => l.slice(0, 48).trimEnd());
  expect(rows).toEqual([
    "relay.run",
    "  agent.run",
    "    agent.claude_code",
    "      git.clone",
    "      sandbox.exec",
    "      git.push",
    "    agent.claude_code",
    "      sandbox.exec",
    "      git.push",
  ]);
  // One agent.run, from the first turn's start to the last one's end, with the latest record's attributes.
  const run = tree.spans.filter((s) => s.name === "agent.run");
  expect(run).toHaveLength(1);
  expect([run[0]!.startTime, run[0]!.endTime, run[0]!.attributes["agent.turns"]]).toEqual([1, 99, 5]);
  expect(new Set(tree.spans.map((s) => s.spanId)).size).toBe(tree.spans.length);
  // The header counts spans, not records.
  expect(tree.spanCount).toBe(8);
});
