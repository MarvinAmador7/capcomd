// A planner that ended its turn with work going, and one that ended with work not on the goal branch: how the goal reads.
import { describe, expect, test } from "bun:test";
import { UNSETTLED, goalStateOf, goalSummary, stoppedReason } from "../../src/primitives/goal";

const g = (extra: Record<string, unknown> = {}) => ({ branch: "capcomd/add-x", base: "main", ready: null, decision: null, planner: "agt-p", ...extra }) as any;
const agent = (status: string, extra: Record<string, unknown> = {}) => ({ agentId: "agt-p", parent: null, contract: null, status, ...extra }) as any;

describe("the goal of a planner that ended", () => {
	test("a held planner (done, its wake armed) is still working; a done one with no wake is stopped, and says how", () => {
		expect(goalStateOf(g(), [agent("done", { held: true })], false)).toBe("working");
		expect(goalStateOf(g(), [agent("done", { held: false })], false)).toBe("stopped");
		expect(goalSummary(g(), [agent("failed")], false)).toMatchObject({ state: "stopped", reason: "Stopped: the planner failed" });
		expect(goalSummary(g(), [agent("cancelled")], false)).toMatchObject({ state: "stopped", reason: "Stopped: the planner was cancelled" });
		expect(goalSummary(g({ stopped: { at: 1, plannerId: "agt-p", reason: "Stopped: the planner ended while 2 agents were still working, so they were stopped" } }), [agent("failed")], false))
			.toMatchObject({ reason: "Stopped: the planner ended while 2 agents were still working, so they were stopped" });
		// Any other state carries no reason.
		expect(goalSummary(g({ ready: { at: 1, plannerId: "agt-p" } }), [agent("done")], false)).toMatchObject({ state: "ready", reason: null });
		expect(goalSummary(g(), [agent("running")], false)).toMatchObject({ state: "working", reason: null });
	});
	test("only work that could still land (or waits on a person) is open: a failed check or agent is the planner's choice", () => {
		for (const r of ["still_working", "verifying", "awaiting_approval", "not_verified", "not_merged"]) expect(UNSETTLED.has(r as any)).toBe(true);
		for (const r of ["checks_failed", "review_failed", "merge_failed", "denied", "failed", "cancelled"]) expect(UNSETTLED.has(r as any)).toBe(false);
		expect(stoppedReason([{ agentId: "agt-a", reason: "not_verified" }, { agentId: "agt-b", reason: "not_merged" }]))
			.toBe("Stopped: the planner ended with the work of 2 agents not on the goal branch (agt-a: never verified; agt-b: verified but never merged)");
	});
});
