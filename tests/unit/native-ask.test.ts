// What Codex and fx ask with their own tools, as they really write it (recorded from codex-cli 0.180.0 and fx 0.0.21):
// read into one shape, shown once in the thread, and kept as a question that recommends nothing.
import { expect, test } from "bun:test";
import { threadBuilder } from "../../packages/agent-thread/src/index";
import { codexQuestions, mayAsk } from "../../packages/agent-thread/src/ask";
import { codex } from "../../src/plugins/agent-codex";
import { fx, fxOrchestrateRules } from "../../src/plugins/agent-fx";
import { answerMessage, isRecommended, parseOwn, questionItem, questionMessage, type QuestionRow } from "../../src/actors/questions";
import { ASK_LIMITS } from "../../packages/agent-thread/src/index";

const THREE = "Which fig variety should the page use as its example?\n- Brown Turkey — A mild, sweet fig with bronze-brown skin.\n- Black Mission — A richly sweet fig with dark purple skin.\n\nWhich formats should we publish? Choose one combination or type all that apply.\n- PDF, web, and print\n- PDF only\n\nWhat should the page title be?";
const CODEX = [
  { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "I’ll ask all three questions together and run no commands.", phase: "commentary" } },
  { type: "item.completed", item: { id: "item_1", type: "agent_message", text: THREE, phase: "final_answer" } },
  { type: "item.completed", item: { id: "item_2", type: "tool_call", tool: "request_user_input_async" } },
  { type: "item.completed", item: { id: "item_3", type: "agent_message", text: "All three questions were sent in one call. No commands were run.", phase: "final_answer" } },
  { type: "turn.completed", usage: {} },
];
const state = () => ({ events: 0, turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, done: false });
const row = (o: ReturnType<typeof parseOwn>): QuestionRow => ({ questionId: "qst-1", agentId: "agt-1", epoch: 1, to: null, state: "open", askedAt: 1, answer: null, answeredBy: null, note: null,
  answeredAt: null, messageSeq: null, passed: [], kind: "question", proposal: null, ...o, files: undefined } as QuestionRow);

test("codex: its questions, their answers and where each leads", () => {
  expect(codexQuestions(THREE)).toEqual([
    { question: "Which fig variety should the page use as its example?", options: [{ label: "Brown Turkey", leads: "A mild, sweet fig with bronze-brown skin." }, { label: "Black Mission", leads: "A richly sweet fig with dark purple skin." }] },
    { question: "Which formats should we publish? Choose one combination or type all that apply.", options: [{ label: "PDF, web, and print" }, { label: "PDF only" }] },
    { question: "What should the page title be?", options: [] },
  ]);
  expect(mayAsk("Done. Both tests pass.")).toBe(false);
  const st = state(), evs = CODEX.map((l) => codex.parse(JSON.stringify(l), (s) => s, st as never, {} as never)!);
  expect(evs.map((e) => e.ask?.questions.length ?? 0)).toEqual([0, 0, 3, 0, 0]);
  expect(evs[2]!.ask!.id).toBe("item_2");
});

test("codex: the thread keeps what it said, not its questions again or its word about having asked", () => {
  const b = threadBuilder({ cli: "codex", idPrefix: "t" } as never);
  const shown = [...CODEX.flatMap((l) => b.event(l)), ...b.finish()];
  expect(shown.map((i) => [i.kind, i.text])).toEqual([["say", "I’ll ask all three questions together and run no commands."]]);
  // A list that only looks like a question is shown when it turns out not to be one, and so is a last message.
  const c = threadBuilder({ cli: "codex", idPrefix: "t" } as never);
  const say = (text: string) => c.event({ type: "item.completed", item: { id: "x", type: "agent_message", text } });
  expect(say("Next steps\n- Test it\n- Ship it")).toEqual([]);
  expect(c.event({ type: "turn.completed", usage: {} }).map((i) => i.text)).toEqual(["Next steps\n- Test it\n- Ship it"]);
  say("Two ways\n- A\n- B");
  expect(c.finish().length).toBe(1);
});

test("fx: the bridge's ask line is the question; its tool call isn't a step in the thread", () => {
  const input = { questions: [{ question: "Which example fig variety should we use?", options: [{ label: "Brown Turkey", description: "Hardy." }, { label: "Black Mission" }] }] };
  const ev = fx.parse(JSON.stringify({ type: "ask", toolCallId: "call_1", input }), (s) => s, state() as never, {} as never)!;
  expect(ev.ask).toEqual({ id: "call_1", questions: [{ question: "Which example fig variety should we use?", options: [{ label: "Brown Turkey", leads: "Hardy." }, { label: "Black Mission" }] }] });
  const b = threadBuilder({ cli: "fx", idPrefix: "t" } as never);
  expect([{ type: "update", update: { sessionUpdate: "tool_call", toolCallId: "call_1", name: "ask_user_question", rawInput: input } }, { type: "ask", toolCallId: "call_1", input },
    { type: "update", update: { sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed", content: [] } }].flatMap((l) => b.event(l))).toEqual([]);
  // A planner on fx may ask: its rules refuse what they don't name.
  expect(fxOrchestrateRules([]).ask_user_question).toBe("allow");
});

test("a question of its own recommends nothing, and nothing says it does", () => {
  const q = row(parseOwn([{ question: "Which one?", options: [{ label: "A", leads: "Fast." }, { label: "B" }] }]));
  expect(q).toMatchObject({ question: "Which one?", recommend: "", options: ["A", "B"], leads: ["Fast.", null], why: null });
  expect(q.questions).toBeUndefined();
  expect(isRecommended(q, "")).toBe(false);
  expect(questionItem(q, { rev: 1 }).question!.options.map((o) => o.recommended)).toEqual([false, false]);
  const told = questionMessage(q, { up: null });
  expect(told).toContain("Its options: A, which leads to: Fast.; B");
  expect(told).not.toMatch(/ecommended/);
});

test("several at once stay apart, numbered, and one answer answers them all", () => {
  const q = row(parseOwn(codexQuestions(THREE)));
  expect(q.question).toBe("1. Which fig variety should the page use as its example? 2. Which formats should we publish? Choose one combination or type all that apply. 3. What should the page title be?");
  expect(q.options).toEqual([]);
  expect(questionItem(q, { rev: 1 }).question!.questions!.map((p) => p.options.length)).toEqual([2, 2, 0]);
  expect(questionMessage(q, { up: null })).toContain("Options for 2: PDF, web, and print; PDF only");
  expect(answerMessage(q, { by: "client:x", answer: "1. Brown Turkey 2. PDF only 3. Figs", note: null })).toContain("1. Brown Turkey 2. PDF only 3. Figs");
  // It can't be told to ask again: what is too long is cut, never lost.
  const long = parseOwn([{ question: "x".repeat(5000), options: [] }]);
  expect([...long.question].length).toBe(ASK_LIMITS.question);
  expect(long.question.endsWith("…")).toBe(true);
});
