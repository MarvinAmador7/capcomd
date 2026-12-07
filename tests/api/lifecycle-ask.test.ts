// An agent that asked a question and stopped (ADR-026 §4) is waiting for its answer: its run isn't over (lifecycle feed).
// Found in a live run: run.completed (all_agents_done) came 12 s after the planner asked its owner, and again after the
// answer. See tests/subagents/ask.test.ts for the daemon's side of asking.
import { describe, expect, test } from "bun:test";
import { lifecycleEvents, runPhase } from "../../src/api/lifecycle";
import type { RawEvent } from "../../src/api/source";

const at = 1792900500000;
const ev = (seq: number, type: string, agentId: string | null, data: Record<string, unknown> = {}): RawEvent => ({ seq, at: at + seq * 1000, type, agentId, data });
const spawn = (seq: number, id: string, parent: string | null) => ev(seq, "AGENT_SPAWNED", id, { parent, depth: parent ? 1 : 0, profile: parent ? "worker" : "planner", task: "t", key: null, operator: true, budget: {}, limits: {}, agent: null });
const done = (seq: number, id: string, result: Record<string, unknown> = {}) => ev(seq, "AGENT_DONE", id, { result, spent: {}, budget: {} });
const asked = (seq: number, id: string, questionId: string, extra: Record<string, unknown> = {}) => ev(seq, "AGENT_ASKED", id, { questionId, question: "Ship it at 100 or 500?", recommend: "100", options: ["100", "500"], to: null, why: null, holds: null, ...extra });
const answered = (seq: number, id: string, questionId: string, extra: Record<string, unknown> = {}) => ev(seq, "AGENT_ANSWERED", id, { questionId, by: "operator", answer: "500", recommended: false, note: null, messageSeq: 1, replaces: null, ...extra });
const continued = (seq: number, id: string) => ev(seq, "AGENT_CONTINUED", id, { epoch: 2, from: "done", by: "operator", messageSeq: 1 });
const runTypes = (l: ReturnType<typeof lifecycleEvents>) => l.filter((e) => e.type.startsWith("run.") && e.type !== "run.created").map((e) => `${e.type}:${e.data.cause}`);
const ENDS = ["run.completed", "run.failed", "run.cancelled"];
const ends = (evs: RawEvent[]) => lifecycleEvents("run-1", evs).filter((e) => ENDS.includes(e.type));

describe("a run whose agent asked a question and waits for the answer isn't over", () => {
	// The planner asks its owner and its attempt ends (done, its question open).
	const waiting = [spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), asked(3, "p", "qst-1"), done(4, "p", { summary: "asked", asked: "qst-1" })];

	test("no run.completed while the question is open: the run still runs, with the question as a pending approval", () => {
		const l = lifecycleEvents("run-1", waiting);
		expect(runTypes(l)).toEqual(["run.started:started"]);
		expect(ends(waiting)).toEqual([]);
		expect(runPhase("run-1", waiting)).toBe("running");
		// What the owner is needed for is in the feed: the question, asked and not decided.
		expect(l.filter((e) => e.type.startsWith("approval.")).map((e) => `${e.type}:${e.data.kind}`)).toEqual(["approval.requested:question"]);
	});

	test("after the answer and the real end there is exactly one run.completed, at the end", () => {
		const whole = [...waiting, answered(5, "p", "qst-1"), continued(6, "p"), done(7, "p", { summary: "shipped at 500" })];
		// At every point of the log: nothing ended before the planner's last attempt did.
		for (let n = waiting.length; n < whole.length; n++) expect(ends(whole.slice(0, n))).toEqual([]);
		const l = lifecycleEvents("run-1", whole);
		expect(runTypes(l)).toEqual(["run.started:started", "run.completed:all_agents_done"]);
		expect(l.filter((e) => e.type === "run.completed").map((e) => e.seq)).toEqual([7]);
		expect(runPhase("run-1", whole)).toBe("ended");
	});

	test("a worker's open question holds the run too, whoever it is asked of, also once it is passed up", () => {
		const evs = [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), spawn(3, "w", "p"), ev(4, "AGENT_STARTED", "w"),
			asked(5, "w", "qst-2", { to: "p" }), done(6, "w", { asked: "qst-2" }),
			ev(7, "AGENT_QUESTION_PASSED", "w", { questionId: "qst-2", from: "p", to: null }),
			done(8, "p", { summary: "passed it up" }),
		];
		expect(ends(evs)).toEqual([]);
		expect(runPhase("run-1", evs)).toBe("running");
		const whole = [...evs, answered(9, "w", "qst-2"), continued(10, "w"), done(11, "w")];
		expect(runTypes(lifecycleEvents("run-1", whole))).toEqual(["run.started:started", "run.completed:all_agents_done"]);
	});

	test("a profile proposal is an open question as well", () => {
		const evs = [spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), asked(3, "p", "prp-1", { kind: "profile", proposal: { name: "tester" } }), done(4, "p", { asked: "prp-1" })];
		expect(ends(evs)).toEqual([]);
		const whole = [...evs, answered(5, "p", "prp-1", { kind: "profile", answer: "declined" }), continued(6, "p"), done(7, "p")];
		expect(ends(whole).map((e) => `${e.type}@${e.seq}`)).toEqual(["run.completed@7"]);
	});

	test("an agent that failed with its question open doesn't fail the run until the question is closed", () => {
		const evs = [spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), asked(3, "p", "qst-3"), ev(4, "AGENT_FAILED", "p", { result: { error: "its machine went away" }, spent: {}, budget: {} })];
		expect(ends(evs)).toEqual([]);
		expect(runPhase("run-1", evs)).toBe("running");
	});

	test("Stop on a run that waits for an answer: the question is withdrawn (the idle asker stays done), and the run is cancelled, once", () => {
		const evs = [...waiting, ev(5, "AGENT_QUESTION_WITHDRAWN", "p", { questionId: "qst-1", reason: "cancelled" })];
		expect(runTypes(lifecycleEvents("run-1", evs))).toEqual(["run.started:started", "run.cancelled:cancelled"]);
		expect(ends(evs).map((e) => e.seq)).toEqual([5]);
		expect(runPhase("run-1", evs)).toBe("ended");
	});

	test("a working asker that is cancelled ends the run at its cancel, as before (its question is withdrawn after it)", () => {
		const evs = [
			spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), asked(3, "p", "qst-1"),
			ev(4, "AGENT_CANCELLED", "p", { reason: null, by: "run" }),
			ev(5, "AGENT_QUESTION_WITHDRAWN", "p", { questionId: "qst-1", reason: "cancelled" }),
		];
		expect(ends(evs).map((e) => `${e.type}:${e.data.cause}@${e.seq}`)).toEqual(["run.cancelled:all_agents_cancelled@4"]);
	});

	test("an answered question no longer holds the run: an asker still at work when it is answered ends the run as any agent", () => {
		const evs = [spawn(1, "p", null), ev(2, "AGENT_STARTED", "p"), asked(3, "p", "qst-1"), answered(4, "p", "qst-1"), done(5, "p")];
		expect(ends(evs).map((e) => `${e.type}@${e.seq}`)).toEqual(["run.completed@5"]);
	});
});
