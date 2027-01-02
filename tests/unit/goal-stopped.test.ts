// A planner that ended its turn with work going, and one that ended with work not on the goal branch: how the goal reads.
import { describe, expect, test } from "bun:test";
import { UNSETTLED, goalStateOf, goalSummary, landedOnGoal, nothingLanded, onlyTalked, stoppedReason } from "../../src/primitives/goal";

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
	test("a goal is ready only with work landed: a merge into the goal branch that merged; with none, it is stopped and says nothing landed", () => {
		const op = (kind: string, state: string, target: string) => ({ kind, state, data: { target } }) as any;
		expect(landedOnGoal("feat/x", [])).toBe(false);
		// A verification that passed, a merge that failed or waits, and a merge into another branch aren't work on the goal branch.
		expect(landedOnGoal("feat/x", [op("verify", "passed", "feat/x"), op("merge", "failed", "feat/x"), op("merge", "awaiting_approval", "feat/x"), op("merge", "merged", "main")])).toBe(false);
		expect(landedOnGoal("feat/x", [op("merge", "failed", "feat/x"), op("merge", "merged", "feat/x")])).toBe(true);
		const reason = nothingLanded("feat/x");
		expect(reason).toBe("Stopped: nothing landed on feat/x (no agent's work was merged onto it), so there is nothing to open a pull request for");
		// The planner finished (done, not held) with nothing landed: stopped, with that reason, and never an invitation to open one.
		expect(goalSummary(g({ stopped: { at: 1, plannerId: "agt-p", reason } }), [agent("done")], false)).toMatchObject({ state: "stopped", readyAt: null, reason });
		expect(reason).not.toMatch(/open a pull request into/);
	});
	test("a planner that only talked with the user stopped nothing: its goal is open until the run ends", () => {
		expect(onlyTalked("agt-p", [agent("done")], [])).toBe(true);
		expect(onlyTalked("agt-p", [agent("done"), agent("done", { agentId: "agt-w" })], [])).toBe(false);
		expect(onlyTalked("agt-p", [agent("done")], [{}])).toBe(false);
		// Someone the user wrote to by name answered: still a conversation, until they change something.
		const nova = (result: object) => agent("done", { agentId: "agt-n", contract: { direct: true }, result });
		expect(onlyTalked("agt-p", [agent("done"), nova({ summary: "Yes, here." })], [])).toBe(true);
		expect(onlyTalked("agt-p", [agent("done"), nova({ commit: "abc" })], [])).toBe(false);
		const talked = g({ stopped: { at: 1, plannerId: "agt-p", reason: "", talked: true } });
		expect(goalSummary(talked, [agent("done")], false)).toMatchObject({ state: "working", reason: null });
		expect(goalStateOf(talked, [agent("done")], true)).toBe("stopped");
	});
	test("a driver's run marked done with nothing landed is stopped, until an agent of it works again", () => {
		const reason = nothingLanded("feat/y");
		const driven = g({ planner: null, stopped: { at: 1, plannerId: null, reason } });
		const worker = (status: string) => agent(status, { agentId: "agt-w" });
		expect(goalSummary(driven, [worker("done")], false)).toMatchObject({ state: "stopped", reason });
		expect(goalSummary(driven, [worker("done"), agent("running", { agentId: "agt-w2" })], false)).toMatchObject({ state: "working", reason: null });
		// Without that record a driver's run is at work until it is marked done or ends, as before.
		expect(goalStateOf(g({ planner: null }), [worker("done")], false)).toBe("working");
	});
});
