// GET /v1/feed: one row per thread, and a result that never claims more than its records prove.
import { expect, test } from "bun:test";
import { feed, FEED_RESULT_MS, plainLine, threadRow, type FeedRow } from "../../src/api/feed";

const NOW = 1_800_000_000_000;
const row = (agentId: string, over: Partial<FeedRow> = {}): FeedRow => ({
  agentId, parent: "lead", profile: agentId, avatarSeed: null, status: "done", titleState: null, taskHead: `${agentId} part`, notice: null, waiting: false, asked: false,
  result: null, createdAt: 1, endedAt: NOW - 1000, updatedAt: NOW - 1000, ...over,
});
const lead = (over: Partial<FeedRow> = {}) => row("lead", { parent: null, ...over });
const of = (...rows: FeedRow[]) => threadRow("run-1", rows, NOW);

test("under way: who is doing something, not whoever waits on them, and only real trouble", () => {
  const t = of(lead({ status: "running", waiting: true }), row("alba", { status: "running" }), row("nova", { status: "pending", waiting: true }), row("iris"), row("vega", { status: "failed" }))!;
  expect(t).toMatchObject({ state: "working", trouble: null, result: null, helpers: { total: 4, working: 2, done: 1, failed: 1 } });
  expect(t.on.map((p) => p.agentId)).toEqual(["alba"]);
  expect(t.lead).toMatchObject({ agentId: "lead", title: null });
  // Everyone waits (a check, a job): the lead still shows.
  expect(of(lead({ status: "running", waiting: true }))!.on.map((p) => p.agentId)).toEqual(["lead"]);
  expect(of(lead({ status: "running" }), row("lyra", { status: "running", notice: { kind: "failing" } }))!.trouble).toMatchObject({ agentId: "lyra", text: "keeps hitting the same error" });
});

test("a thread that only waits for an answer, or was stopped, isn't news", () => {
  expect(of(lead({ asked: true }))).toBeNull();
  expect(of(lead({ status: "cancelled" }), row("alba"))).toBeNull();
  expect(of(lead({ endedAt: NOW - FEED_RESULT_MS - 1 }))).toBeNull();
  expect(of()).toBeNull();
  // Others still work while one waits for the user.
  expect(of(lead({ status: "running", waiting: true }), row("milo", { asked: true }), row("alba", { status: "running" }))!.on.map((p) => p.agentId)).toEqual(["alba"]);
});

test("a result says proven only when checks or a review passed", () => {
  const passed = { commit: "abc", verification: { pass: true } };
  expect(of(lead({ result: { summary: "**Done**: it `works`." } }), row("alba", { result: passed }))!.result).toMatchObject({ agentId: "lead", outcome: "proven", text: "Done: it works." });
  expect(of(lead({ result: { summary: "Hi!" } }))!.result).toMatchObject({ outcome: "answered", text: "Hi!" });
  expect(of(lead({ status: "failed", result: { error: "No login" } }))!.result).toMatchObject({ outcome: "failed", text: "No login" });
});

test("a gap is named, in the work of whoever it is about", () => {
  const review = { verdict: { passed: true, reasons: ["Not proven: a refused card", "fine otherwise"] } };
  expect(of(lead(), row("alba", { result: { commit: "abc", verification: { pass: true } } }), row("nova", { result: review }))!.result).toMatchObject({ agentId: "alba", outcome: "unproven", text: "a refused card" });
  expect(of(lead(), row("alba", { result: { commit: "abc", verification: { pass: false } } }))!.result).toMatchObject({ outcome: "unproven", text: "It didn't pass its checks." });
  expect(of(lead({ result: { commit: "abc" } }))!.result).toMatchObject({ agentId: "lead", outcome: "unproven", text: "Nobody checked this work." });
  const typed = (value: unknown, over = {}) => ({ typed: { schema: "handback@1", value }, ...over });
  const notRun = { checked: [{ check: "the tests", result: "not run" }] };
  expect(of(lead({ result: typed(notRun, { commit: "abc" }) }))!.result).toMatchObject({ outcome: "unproven", text: "Not run: the tests" });
  expect(of(lead({ result: typed(notRun) }))!.result!.outcome).toBe("answered");
  // capcomd ran the checks itself, so what the agent couldn't run no longer matters.
  expect(of(lead(), row("alba", { result: typed(notRun, { verification: { pass: true } }) }))!.result!.outcome).toBe("proven");
});

test("one plain line: no markdown, no name it opens with, cut where a sentence ends", () => {
  expect(plainLine("@Selene **It's** [up](https://x.y).\n\n- one\n- two")).toBe("It's up. one two");
  expect(plainLine(`${"A short sentence here. ".repeat(20)}`)!.endsWith("here.")).toBe(true);
  expect(plainLine("  ")).toBeNull();
});

test("the feed: under way first, then ended, newest first; a run that can't be read is left out", async () => {
  const rows: Record<string, FeedRow[]> = { a: [lead({ endedAt: NOW - 9 })], b: [lead({ status: "running", updatedAt: NOW - 99 })], c: [lead({ endedAt: NOW - 1 })] };
  const f = await feed(["a", "b", "gone", "c"], async (id) => { if (!rows[id]) throw new Error("no engine"); return rows[id]!; }, NOW);
  expect(f.threads.map((t) => t.runId)).toEqual(["b", "c", "a"]);
});
