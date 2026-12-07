// F6: a run on plan logins is billed $0 and has a notional (API-price) cost. `capcomd status` says both; the TUI's
// header said $0.00 whenever its tree had no notionalUsd for an agent whose spans carry one.
import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { InspectState } from "../src/adapters/source";
import { flattenAgents } from "../src/adapters/tree";
import { App } from "../src/app";
import * as format from "../src/format";
import { rollupStats } from "../src/views/Rollups";

const RUN = "run-plan";
const line = (o: Record<string, unknown>) => JSON.stringify({ schema: "relay.v1", ok: true, runId: RUN, ...o });
/** A `capcomd tree --json` node, as `capcomd inspect` sends it: notionalUsd only once the agent's result has one. */
const node = (agentId: string, status: string, notionalUsd?: number, children: unknown[] = []) =>
  ({ agentId, profile: "claude", depth: children.length ? 0 : 1, status, budget: {}, spent: status === "running" ? {} : { usd: 0, turns: 9, wallSeconds: 400 }, ...(notionalUsd ? { notionalUsd, billing: "subscription" } : {}), children });
const running = [node("agt-lead", "running", undefined, [node("agt-a", "running"), node("agt-b", "running")])];
const finished = [node("agt-lead", "done", 1.5, [node("agt-a", "done", 3.24), node("agt-b", "done", 3)])];
/** A span as `capcomd inspect` sends it (loadTrace's shape). */
const span = (spanId: string, name: string, attributes: Record<string, unknown>, at: [number, number], parentSpanId?: string) =>
  ({ traceId: "t", spanId, ...(parentSpanId ? { parentSpanId } : {}), name, startTime: at[0], endTime: at[1], attributes: { "relay.run_id": RUN, ...attributes }, events: [], status: { code: 1 }, depth: 0, offsetMs: at[0], durationMs: at[1] - at[0] });
/** The agent CLI's span of one finished turn on a plan login: billed $0, with what it would cost at API prices. */
const turn = (agentId: string, notional: number, at: [number, number]) =>
  span(`cc-${agentId}-${at[0]}`, "agent.claude_code", { "relay.agent_id": agentId, "agent.billing": "subscription", "agent.cost_usd": 0, "agent.notional_cost_usd": notional, "agent.turns": 9 }, at);
const trace = (spans: unknown[]) => ({ runId: RUN, traceId: "t", durationMs: 679_000, spanCount: spans.length, spans });

function stream(lines: Record<string, unknown>[]) {
  const s = new InspectState(RUN, "live");
  for (const l of lines) s.line(line(l));
  return s.data();
}
async function header(data: ReturnType<typeof stream>): Promise<string> {
  const r = render(<App data={data} initialTab="rollups" width={132} height={38} />);
  await new Promise((res) => setTimeout(res, 30));
  const out = (r.lastFrame() ?? "").split("\n")[0]!;
  r.unmount();
  return out;
}

describe("F6: the notional cost of a run on plan logins", () => {
  test("agents still running whose finished turns have a notional cost: the header shows it, labelled, not $0.00", async () => {
    // The tree knows a notional cost only from an agent's result; these agents ended a turn each and run on.
    const data = stream([
      { type: "inspect.snapshot", seq: 3, tree: running, events: [] },
      { type: "inspect.trace", trace: trace([turn("agt-a", 3.24, [10_000, 460_000]), turn("agt-b", 3, [10_000, 608_000]), turn("agt-lead", 1.5, [0, 620_000])]) },
    ]);
    const top = await header(data);
    expect(top).toContain("~$7.74 notional");
    expect(top).not.toContain("$0.00");
    const { total } = rollupStats(data);
    expect(total.usd).toBe(0);
    expect(total.notionalUsd).toBe(7.74);
    // Per agent too (the Live view's rows and the Rollups chart read it from the node).
    expect(flattenAgents(data.agents).map((a) => [a.agentId, a.notionalUsd])).toEqual([["agt-lead", 1.5], ["agt-a", 3.24], ["agt-b", 3]]);
  });

  test("a later trace with another finished turn adds to the figure (no tree push in between)", async () => {
    const s = new InspectState(RUN, "live");
    s.line(line({ type: "inspect.snapshot", seq: 3, tree: [node("agt-a", "running")], events: [] }));
    s.line(line({ type: "inspect.trace", trace: trace([turn("agt-a", 1, [0, 10_000])]) }));
    expect(rollupStats(s.data()).total.notionalUsd).toBe(1);
    s.line(line({ type: "inspect.trace", trace: trace([turn("agt-a", 1, [0, 10_000]), turn("agt-a", 2, [20_000, 30_000])]) }));
    const data = s.data();
    expect(rollupStats(data).total.notionalUsd).toBe(3);
    expect(await header(data)).toContain("~$3.00 notional");
    // Asking again gives the same: nothing is kept from one reading to the next.
    expect(rollupStats(s.data()).total.notionalUsd).toBe(3);
  });

  test("a tree pushed late (an older one after a newer one) does not take the finished agents' cost away", async () => {
    // `capcomd inspect --follow` reads a tree per agent event, each on its own: they can arrive out of order.
    const data = stream([
      { type: "inspect.snapshot", seq: 3, tree: running, events: [] },
      { type: "inspect.tree", seq: 26, tree: finished },
      { type: "inspect.tree", seq: 23, tree: running },
    ]);
    expect(rollupStats(data).total.notionalUsd).toBe(7.74);
    expect(flattenAgents(data.agents).every((a) => a.status === "done")).toBe(true);
    expect(await header(data)).toContain("~$7.74 notional");
  });

  test("the tree's own figure wins over the spans' (an agent's result is what `capcomd status` adds up)", () => {
    const data = stream([
      { type: "inspect.snapshot", seq: 30, tree: finished, events: [], trace: trace([turn("agt-a", 1, [0, 10]), turn("agt-a", 3.24, [20, 30]), turn("agt-b", 3, [0, 10]), turn("agt-lead", 1.5, [0, 40])]) },
    ]);
    expect(rollupStats(data).total.notionalUsd).toBe(7.74);
  });

  test("a turn billed to an API key is never counted as notional", () => {
    const billed = span("cc-api", "agent.claude_code", { "relay.agent_id": "agt-a", "agent.billing": "api", "agent.cost_usd": 0.4, "agent.notional_cost_usd": 0.4 }, [0, 10]);
    const data = stream([{ type: "inspect.snapshot", seq: 3, tree: [node("agt-a", "running")], events: [], trace: trace([billed]) }]);
    expect(rollupStats(data).total.notionalUsd).toBe(0);
  });

  test("costSummary(): what was billed, and the notional cost named as such", () => {
    expect(format.costSummary(0, 7.74)).toBe("~$7.74 notional");
    expect(format.costSummary(1.2, 7.74)).toBe("$1.20 · ~$7.74 notional");
    expect(format.costSummary(1.2, 0)).toBe("$1.20");
    expect(format.costSummary(0, 0)).toBe("$0.00");
  });
});
