// A run like the owner's real one: a ~19 KB multi-paragraph design brief as its goal, a planner with two leads and
// their workers (some still running), and the scope events the Live view reads activity from. Times are relative to
// `now`, so elapsed and lanes read like a run in progress.
import type { AgentNode, RunData, RunEvent } from "../src/adapters/types";

const PARA = [
  "The desktop app opens on one project at a time, and the crew of that project reads as columns, one per agent, so a glance tells you who is working, who waits on whom and what each one costs.",
  "Every column keeps its header to a single line: the agent's title, its role, its spend against the budget and how long it has been running; the body is the thread, newest at the bottom, and never pushes the header off the screen.",
  "When a run has more agents than fit, the columns scroll sideways and a counter in the corner says how many are hidden; nothing reflows while the user reads, and a new agent appears at the end without moving the others.",
  "Colors stay semantic: one accent for focus and agent work, green only when something passed or merged, amber only for waiting, red only for failures; everything else is two greys, so color always means something.",
  "Keyboard first: every action has a key, the keys are shown where they apply, and nothing animates in response to a key press except the replay playhead, which moves linearly so time reads honestly.",
];

/** ~19 KB: a heading, sections of paragraphs, bullet lists, an unbroken URL and a code line. */
export function longGoal(): string {
  const parts: string[] = ["# Crew columns: a calmer desktop for long runs", ""];
  let i = 0;
  while (parts.join("\n").length < 18_500) {
    parts.push(`## Section ${i + 1}: ${["Layout", "Headers", "Overflow", "Color", "Keys"][i % 5]}`, "");
    for (let k = 0; k < 3; k++) parts.push(PARA[(i + k) % PARA.length]!, "");
    parts.push("- keep the header to one line", "- the tree gets the space", "  - nested bullet with **emphasis** and `code`", "");
    if (i % 4 === 1) parts.push("See https://example.invalid/design/crew-columns/very/long/path/that/never/breaks/on/a/space/at/all/" + "x".repeat(140), "");
    if (i % 4 === 3) parts.push("\tconst header = oneLine(agent.title) // a tab-indented code line", "");
    i++;
  }
  return parts.join("\n");
}

export function longGoalRun(now = Date.now()): RunData {
  const T = now - 26 * 60_000;
  const at = (min: number) => T + min * 60_000;
  const agent = (agentId: string, o: Partial<AgentNode> & { children?: AgentNode[] }): AgentNode => ({
    agentId, profile: "worker", status: "done", depth: 2, spent: { usd: 0.42, turns: 14 }, budget: { usd: 2, turns: 60 }, children: [], ...o,
  });
  const workers = (lead: string, n: number, from: number, running: number): AgentNode[] =>
    Array.from({ length: n }, (_, k) => agent(`agt-${lead}-w${k + 1}`, {
      key: `${lead}-w${k + 1}`, parent: `agt-${lead}`, startedAt: at(from + k), endedAt: k < n - running ? at(from + k + 9) : null,
      status: k < n - running ? "done" : "running", spent: { usd: 0.2 + k * 0.11, turns: 6 + k * 3 },
    }));
  const leadA = agent("agt-lead-a", { profile: "lead", depth: 1, key: "lead-a", title: "crew columns layout", status: "running", startedAt: at(2), endedAt: null, spent: { usd: 1.31, turns: 22 }, budget: { usd: 6, turns: 200 }, children: workers("lead-a", 5, 3, 2) });
  const leadB = agent("agt-lead-b", { profile: "lead", depth: 1, key: "lead-b", title: "header and overflow rules", status: "running", startedAt: at(3), endedAt: null, spent: { usd: 0.97, turns: 18 }, budget: { usd: 6, turns: 200 }, children: workers("lead-b", 5, 4, 1) });
  const critic = agent("agt-critic", { profile: "critic", depth: 1, key: "critic", status: "failed", startedAt: at(6), endedAt: at(9), errorKind: "timeout", spent: { usd: 0.08, turns: 3 } });
  const planner = agent("agt-planner", { profile: "planner", depth: 0, key: "planner", status: "running", startedAt: at(0), endedAt: null, spent: { usd: 0.36, turns: 9 }, budget: { usd: 20, turns: 400 }, children: [leadA, leadB, critic] });

  const ev = (min: number, type: string, agentId: string | null, data: Record<string, unknown> = {}): RunEvent => ({ at: at(min), type, entity: agentId ? `scope:${agentId}` : "run", agentId, data });
  const goal = longGoal();
  const events: RunEvent[] = [
    ev(0, "RUN_NEW", null, { goal, budget: { usd: 20 } }),
    ev(0.1, "AGENT_STARTED", "agt-planner"),
    ev(2, "AGENT_SPAWNED", "agt-lead-a", { parent: "agt-planner", profile: "lead" }),
    ev(3, "AGENT_SPAWNED", "agt-lead-b", { parent: "agt-planner", profile: "lead" }),
    ev(9, "AGENT_FAILED", "agt-critic", { result: { error: "agent timed out after 3m" } }),
    ev(14, "AGENT_STEP", "agt-lead-a-w1", { kind: "edit", n: 4 }),
    ev(16, "VERIFY_STARTED", "agt-lead-a-w1", { id: "vfy-1" }),
    ev(17, "VERIFY_PASSED", "agt-lead-a-w1", { id: "vfy-1", checks: { passed: true } }),
    ev(18, "MERGED", "agt-lead-a-w1", { id: "mrg-1" }),
    ev(21, "MESSAGE_SENT", "agt-planner", { to: "agt-lead-b", text: "Hold the overflow rule until lead-a lands the column header.\nThen rebase." }),
    ev(22, "AGENT_ASKED", "agt-lead-b-w5", { question: "Should hidden columns count reviewers?\nThe brief doesn't say." }),
    ev(23, "AGENT_STEP", "agt-lead-a", { kind: "spawn", n: 1 }),
    ev(24, "AGENT_STEP", "agt-lead-a-w4", { kind: "test", n: 2 }),
    ev(25, "AGENT_STEP", "agt-lead-a-w5", { kind: "edit", n: 7 }),
    ev(25.5, "AGENT_STEP", "agt-lead-b", { kind: "review", n: 1 }),
    ev(25.8, "MERGE_AWAITING_APPROVAL", "agt-lead-a-w2", { id: "mrg-2" }),
  ];
  for (let k = 0; k < 24; k++) events.push(ev(10 + k * 0.6, "KV_PUT", `agt-lead-${k % 2 ? "a" : "b"}-w${(k % 5) + 1}`, { k: `notes/${k}`, version: 1 }));
  events.sort((x, y) => x.at - y.at);
  return {
    runId: "run-mx7crewcols", source: "fixture:long-goal", goal, state: "running", trace: null, events,
    agents: [planner], agentsFromTree: true, pendingApprovals: [],
  };
}
