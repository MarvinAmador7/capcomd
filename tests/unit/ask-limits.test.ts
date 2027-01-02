// An agent's question is never silently cut short: an ask over a limit is refused with a message the agent can act on
// (which part, how long it is, what to do), one at exactly the limit is taken whole, and every surface that tells an agent
// how to ask quotes the same numbers as the one ASK_LIMITS constant.
import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { ASK_LIMITS, parseAsk, heldUp, parseWhyHolds, questionItem, questionMessage, type QuestionRow } from "../../src/actors/questions";
import { workerSkill } from "../../src/subagents/skill";

const BASE = { question: "Ship it?", recommend: "yes" };
const n = (k: number) => k.toLocaleString("en-US");

test("the limits: one constant", () => {
  expect(ASK_LIMITS).toEqual({ question: 1500, option: 300, why: 1200, holds: 400, options: 5, note: 2000, leads: 160, files: 3 });
});

test("each part is taken whole at exactly its limit and refused one character over, saying which and how long", () => {
  const at = (len: number) => "x".repeat(len);
  const full = parseAsk({ question: at(ASK_LIMITS.question), recommend: at(ASK_LIMITS.option), options: [`${at(ASK_LIMITS.option - 1)}y`], why: at(ASK_LIMITS.why), holds: at(ASK_LIMITS.holds) });
  expect(full.question.length).toBe(ASK_LIMITS.question);
  expect(full.options.map((o) => o.length)).toEqual([ASK_LIMITS.option, ASK_LIMITS.option]);
  expect(full.why!.length).toBe(ASK_LIMITS.why);
  expect(full.holds!.length).toBe(ASK_LIMITS.holds);

  const refuse = (over: Record<string, unknown>) => { try { parseAsk({ ...BASE, ...over }); } catch (e) { return (e as Error).message; } throw new Error("accepted an ask over its limit"); };
  expect(refuse({ question: at(ASK_LIMITS.question + 1) })).toMatch(new RegExp(`^the question is ${n(ASK_LIMITS.question + 1)} characters; the limit is ${n(ASK_LIMITS.question)}\\. Nothing was sent\\. Ask ONE short question`));
  expect(refuse({ recommend: at(ASK_LIMITS.option + 1) })).toContain(`(--recommend) is ${ASK_LIMITS.option + 1} characters; the limit is ${ASK_LIMITS.option}`);
  expect(refuse({ options: ["fine", at(ASK_LIMITS.option + 1)] })).toContain(`option 2 (--option) is ${ASK_LIMITS.option + 1} characters; the limit is ${ASK_LIMITS.option}`);
  expect(refuse({ why: at(ASK_LIMITS.why + 1) })).toContain(`--why is ${n(ASK_LIMITS.why + 1)} characters; the limit is ${n(ASK_LIMITS.why)}`);
  expect(refuse({ holds: at(ASK_LIMITS.holds + 1) })).toContain(`--holds is ${ASK_LIMITS.holds + 1} characters; the limit is ${ASK_LIMITS.holds}`);
  expect(refuse({ options: Array.from({ length: ASK_LIMITS.options + 1 }, (_, i) => `option ${i}`) })).toContain(`at most ${ASK_LIMITS.options} options besides the recommended one (you gave ${ASK_LIMITS.options + 1})`);
  // The guidance names where the details go.
  expect(refuse({ question: at(ASK_LIMITS.question + 1) })).toMatch(/in the thread as markdown/);
  expect(refuse({ question: at(ASK_LIMITS.question + 1) })).toMatch(/put the reasoning in --why/);
});

test("five options besides the recommended one are fine; repeats and blanks don't count", () => {
  const v = parseAsk({ ...BASE, options: ["a", "b", "c", "d", "e", "YES", " ", "a"] });
  expect(v.options).toEqual(["yes", "a", "b", "c", "d", "e"]);
});

test("length counts the stored text: whitespace is folded first, characters not UTF-16 units", () => {
  // A long run of blanks and line breaks folds to one space, so it doesn't count against the limit.
  expect(parseAsk({ ...BASE, question: `a${" \n\t ".repeat(2000)}b` }).question).toBe("a b");
  // 1,500 emoji are 3,000 UTF-16 units but 1,500 characters.
  expect(parseAsk({ ...BASE, question: "🙂".repeat(ASK_LIMITS.question) }).question.length).toBe(ASK_LIMITS.question * 2);
  expect(() => parseAsk({ ...BASE, question: "🙂".repeat(ASK_LIMITS.question + 1) })).toThrow(/limit is 1,500/);
});

test("the old behaviour is gone: an architecture plan in the question is refused, not cut at 500", () => {
  const plan = "Plan: " + "(1) Store: add a table. (2) API: a route. (3) Query: a 'bun scripts/x.ts' reads it. ".repeat(20);
  expect(plan.length).toBeGreaterThan(1500);
  expect(() => parseAsk({ ...BASE, question: plan })).toThrow(/the question is [\d,]+ characters; the limit is 1,500/);
  const middling = plan.slice(0, 900);
  expect(parseAsk({ ...BASE, question: middling }).question).toBe(middling.replace(/\s+/g, " ").trim());
});

test("a profile proposal's why and holds are refused over the same limits, not cut", () => {
  expect(parseWhyHolds({ why: "y".repeat(ASK_LIMITS.why), holds: "h".repeat(ASK_LIMITS.holds) })).toMatchObject({ why: "y".repeat(ASK_LIMITS.why) });
  expect(parseWhyHolds({})).toEqual({ why: null, holds: null });
  expect(() => parseWhyHolds({ why: "y".repeat(ASK_LIMITS.why + 1) })).toThrow(/--why is 1,201 characters; the limit is 1,200/);
  expect(() => parseWhyHolds({ holds: "h".repeat(ASK_LIMITS.holds + 1) })).toThrow(/--holds is 401 characters; the limit is 400/);
});

test("the thread item keeps a question, options, reason and holds at their limits whole (no ellipsis)", () => {
  const long = (k: number) => "w".repeat(k);
  const q: QuestionRow = {
    questionId: "qst-1", agentId: "agt-1", epoch: 1, to: null, question: long(ASK_LIMITS.question), recommend: long(ASK_LIMITS.option),
    options: [long(ASK_LIMITS.option), long(ASK_LIMITS.option - 1)], why: long(ASK_LIMITS.why), holds: long(ASK_LIMITS.holds), state: "open", askedAt: 1,
    answer: null, answeredBy: null, note: null, answeredAt: null, messageSeq: null, passed: [], kind: "question", proposal: null,
  };
  const item: any = questionItem(q, { rev: 1 });
  expect(item.question.question).toBe(long(ASK_LIMITS.question));
  expect(item.question.options.map((o: { label: string }) => o.label.length)).toEqual([ASK_LIMITS.option, ASK_LIMITS.option - 1]);
  expect(item.question.why).toBe(long(ASK_LIMITS.why));
  expect(item.question.holds).toBe(long(ASK_LIMITS.holds));
  expect(item.text).not.toContain("…");
});

test("every surface that tells an agent how to ask quotes the same numbers", () => {
  const q = n(ASK_LIMITS.question), why = n(ASK_LIMITS.why);
  const nums = [q, String(ASK_LIMITS.option), why, String(ASK_LIMITS.holds), String(ASK_LIMITS.options)];
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  const squash = (s: string) => s.replace(/\s+/g, " ");
  const has = (what: string, text: string, ...wanted: string[]) => { for (const w of wanted) if (!squash(text).includes(w)) throw new Error(`${what} doesn't say ${w}`); };
  // The agent's skill (generated from ASK_LIMITS), the in-VM CLI's help and its MCP tool, the orchestration skill, the planner's brief, the contract.
  has("worker skill", workerSkill({ mcp: true, jobs: true }), ...nums);
  const cli = read("src/subagents/vm-cli.mjs");
  has("CLI help", cli, `at most ${q} characters; an option or --recommend ${ASK_LIMITS.option}; --why ${why}; --holds ${ASK_LIMITS.holds}; ${ASK_LIMITS.options} options`);
  has("MCP tool", cli, `at most ${q} characters), options as short labels (at most ${ASK_LIMITS.option} each, ${ASK_LIMITS.options} besides the recommended), why at most ${why}, holds at most ${ASK_LIMITS.holds}`);
  has("orchestration skill", read("plugins/capcomd/skills/capcomd-orchestration/SKILL.md"), `at most ${q} characters (an option ${ASK_LIMITS.option}, \`--why\` ${why}, \`--holds\` ${ASK_LIMITS.holds}, ${ASK_LIMITS.options} options`);
  has("planner brief", read("src/recipes/planner-agent.ts"), `at most ${q} characters; an option at most ${ASK_LIMITS.option}, why ${why}, holds ${ASK_LIMITS.holds}`);
  has("contract", read("src/api/contract.ts"), `the question ${q} characters, an option or the recommended answer ${ASK_LIMITS.option}, why ${why}, holds ${ASK_LIMITS.holds}, at most ${ASK_LIMITS.options} options`);
  has("driver guide", read("docs/driver.md"), `the question may be ${q} characters, an option or the recommended answer ${ASK_LIMITS.option}, \`--why\` ${why}, \`--holds\` ${ASK_LIMITS.holds}, with at most ${ASK_LIMITS.options} options`);
});

test("an answer says where it leads after ::, and the files it was decided from come along", () => {
  const v = parseAsk({ ...BASE, recommend: "Stripe :: Matches the code", options: ["Adyen  ::  Needs a new account", "std::none", "stripe :: again"], files: [{ name: "src/pay.ts:4-6", text: "a\nb" }] });
  expect(v.recommend).toBe("Stripe");
  expect(v.options).toEqual(["Stripe", "Adyen", "std::none"]);
  expect(v.leads).toEqual(["Matches the code", "Needs a new account", null]);
  expect(v.files).toEqual([{ name: "src/pay.ts:4-6", text: "a\nb" }]);
  expect(() => parseAsk({ ...BASE, recommend: `a :: ${"x".repeat(161)}` })).toThrow(/leads \(after ::\) is 161 characters; the limit is 160/);
  expect(() => parseAsk({ ...BASE, files: [{ name: "gone.ts", text: "" }] })).toThrow(/nothing to show from gone.ts/);
  expect(() => parseAsk({ ...BASE, files: Array.from({ length: 4 }, (_, i) => ({ name: `f${i}`, text: "x" })) })).toThrow(/at most 3 files/);
  expect(() => parseAsk({ ...BASE, files: [{ name: "big", text: "x".repeat(64 * 1024 + 1) }] })).toThrow(/over 64 KB/);
  const q: QuestionRow = { questionId: "qst-1", agentId: "agt-1", epoch: 1, to: "agt-0", question: "Which?", recommend: "Stripe", options: v.options, leads: v.leads, files: [{ name: "src/pay.ts:4-6", attachment: "att-1" }],
    why: "Found it.", holds: null, state: "open", askedAt: 1, answer: null, answeredBy: null, note: null, answeredAt: null, messageSeq: null, passed: [], kind: "question", proposal: null };
  expect(questionMessage(q, { up: null })).toContain("Other options: Adyen, which leads to: Needs a new account; std::none\nIt looked at: src/pay.ts:4-6");
  expect((questionItem(q, { rev: 1 }) as any).question.options[1]).toEqual({ label: "Adyen", recommended: false, leads: "Needs a new account" });
});

test("who a question holds up: whoever waits on the asker, and whoever waits on them, once each", () => {
  const edges: Array<[string, string]> = [["ada", "milo"], ["kit", "ada"], ["ada", "kit"], ["sol", "nova"]];
  expect(heldUp(["milo", "nova", "iris"], edges)).toEqual({ milo: ["ada", "kit"], nova: ["sol"], iris: [] });
});
