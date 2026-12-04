// An agent that ended its turn with work still going isn't a finished run (lifecycle feed), and agents stopped because their
// parent ended aren't a completed one. See tests/subagents/planner-end.test.ts for the daemon's side.
import { describe, expect, test } from "bun:test";
import { EventData } from "../../src/api/contract";
import { lifecycleEvents } from "../../src/api/lifecycle";
import type { RawEvent } from "../../src/api/source";

const at = 1792900500000;
const ev = (seq: number, type: string, agentId: string | null, data: Record<string, unknown> = {}): RawEvent => ({ seq, at: at + seq * 1000, type, agentId, data });
const spawn = (seq: number, id: string, parent: string | null) => ev(seq, "AGENT_SPAWNED", id, { parent, depth: parent ? 1 : 0, profile: parent ? "worker" : "planner", task: "t", key: null, operator: true, budget: {}, limits: {}, agent: null });
const runTypes = (l: ReturnType<typeof lifecycleEvents>) => l.filter((e) => e.type.startsWith("run.") && e.type !== "run.created").map((e) => `${e.type}:${e.data.cause}`);

describe("an agent that ended its turn with work still going isn't a finished run", () => {
	test("a planner done with a wake kept armed keeps the run going when its last agent ends, until the wake fires and it works again", () => {
		const l = lifecycleEvents("run-1", [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), spawn(3, "w", "p"), ev(4, "AGENT_STARTED", "w"),
			// the planner's wake first, then its end (finish): the wake outlives the attempt
			ev(5, "AGENT_WAKE_ARMED", "p", { wakeId: "wk-1", kind: "agents", agents: ["w"], mode: "any", at: 1, note: null }),
			ev(6, "AGENT_DONE", "p", { result: { summary: "waiting" }, spent: {}, budget: {} }),
			// its worker ends: the wake fires in that transaction, and the planner continues
			ev(7, "AGENT_DONE", "w", { result: { summary: "w done" }, spent: {}, budget: {} }),
			ev(8, "AGENT_WOKEN", "p", { wakeId: "wk-1", kind: "agents", by: "event", text: "w ended: done", causeSeq: 7, messageSeq: 1, armedAt: 1 }),
			ev(9, "AGENT_CONTINUED", "p", { epoch: 2, from: "done", by: "wake-wk-1", messageSeq: 1 }),
			ev(10, "AGENT_DONE", "p", { result: { summary: "all merged" }, spent: {}, budget: {} }),
		]);
		// No run.completed between the worker's end and the planner's next attempt: only at the very end.
		expect(runTypes(l)).toEqual(["run.started:started", "run.completed:all_agents_done"]);
		expect(l.filter((e) => e.type === "run.completed").map((e) => e.agentId)).toEqual(["p"]);
	});

	test("an op it waits on holds it as well: nothing else works, the run still isn't over", () => {
		const l = lifecycleEvents("run-1", [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"),
			ev(3, "AGENT_WAKE_ARMED", "p", { wakeId: "wk-op", kind: "op", op: "vfy-1", opKind: "verify", at: 1, note: null }),
			ev(4, "AGENT_DONE", "p", { result: {}, spent: {}, budget: {} }),
		]);
		expect(runTypes(l)).toEqual(["run.started:started"]);
		// Its wake is cancelled (the run was stopped): then it is over.
		const stopped = lifecycleEvents("run-1", [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"),
			ev(3, "AGENT_WAKE_ARMED", "p", { wakeId: "wk-op", kind: "op", op: "vfy-1", opKind: "verify", at: 1, note: null }),
			ev(4, "AGENT_DONE", "p", { result: {}, spent: {}, budget: {} }),
			ev(5, "AGENT_WAKE_CANCELLED", "p", { wakeId: "wk-op", reason: "ended" }),
			ev(6, "AGENT_CANCELLED", "p", { reason: null, by: "run" }),
		]);
		expect(runTypes(stopped).at(-1)).toBe("run.cancelled:cancelled");
	});

	test("without a kept wake the same events end the run at the worker's end", () => {
		const l = lifecycleEvents("run-1", [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), spawn(3, "w", "p"), ev(4, "AGENT_STARTED", "w"),
			ev(5, "AGENT_DONE", "p", { result: {}, spent: {}, budget: {} }),
			ev(6, "AGENT_DONE", "w", { result: {}, spent: {}, budget: {} }),
		]);
		expect(runTypes(l)).toEqual(["run.started:started", "run.completed:all_agents_done"]);
	});

	test("a check-in (timer) wake doesn't hold the run: an idle agent with one is done", () => {
		const l = lifecycleEvents("run-1", [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"),
			ev(3, "AGENT_WAKE_ARMED", "p", { wakeId: "wk-t", kind: "timer", at: 1, note: null }),
			ev(4, "AGENT_DONE", "p", { result: {}, spent: {}, budget: {} }),
		]);
		expect(runTypes(l)).toEqual(["run.started:started", "run.completed:all_agents_done"]);
	});
});

describe("agents stopped because their parent ended", () => {
	test("while they worked: the run was cut short (cancelled, with the reason), not completed", () => {
		const l = lifecycleEvents("run-1", [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), spawn(3, "w1", "p"), ev(4, "AGENT_STARTED", "w1"), spawn(5, "w2", "p"), ev(6, "AGENT_STARTED", "w2"),
			ev(7, "AGENT_DONE", "p", { result: {}, spent: {}, budget: {} }),
			ev(8, "AGENT_REAPED", "w1", { orphanOf: "p", parentStatus: "done" }),
			ev(9, "AGENT_REAPED", "w2", { orphanOf: "p", parentStatus: "done" }),
		]);
		expect(runTypes(l)).toEqual(["run.started:started", "run.cancelled:parent_ended"]);
		const end = l.find((e) => e.type === "run.cancelled")!;
		expect(end.data.reason).toBe("Stopped: 2 agents were still working when their parent ended");
		expect(EventData["run.cancelled"].safeParse(end.data).success).toBe(true);
	});

	test("a parent that failed with live agents is still run.failed", () => {
		const l = lifecycleEvents("run-1", [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), spawn(3, "w", "p"), ev(4, "AGENT_STARTED", "w"),
			ev(5, "AGENT_FAILED", "p", { result: { error: "x" }, spent: {}, budget: {} }),
			ev(6, "AGENT_REAPED", "w", { orphanOf: "p", parentStatus: "failed" }),
		]);
		expect(runTypes(l)).toEqual(["run.started:started", "run.failed:agent_failed"]);
	});
});
