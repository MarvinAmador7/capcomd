import { afterEach, describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import stringWidth from "string-width";
import { InspectState } from "../src/adapters/source";
import type { RunEvent } from "../src/adapters/types";
import { App, type TabKey } from "../src/app";
import { describe as describeEvent, latestActivity } from "../src/views/activity";
import { fit, goalSummary, oneLine, wrap } from "../src/views/text";
import { longGoal, longGoalRun } from "./long-goal-data";

const ANSI = /\x1b\[[0-9;]*m/g;
const mounted: Array<{ unmount: () => void }> = [];
afterEach(() => { while (mounted.length) mounted.pop()!.unmount(); });

const tick = () => new Promise((r) => setTimeout(r, 30));
async function show(o: { width: number; height: number; tab?: TabKey; goal?: boolean }) {
  const r = render(<App data={longGoalRun(1_800_000_000_000)} initialTab={o.tab ?? "live"} width={o.width} height={o.height} subscribe={() => () => {}} liveGoalOpen={o.goal} />);
  mounted.push(r);
  await tick();
  const frame = () => { const l = (r.lastFrame() ?? "").replace(ANSI, "").split("\n"); while (l.length && !l.at(-1)!.trim()) l.pop(); return l; };
  return { r, frame, press: async (k: string) => { r.stdin.write(k); await tick(); } };
}

describe("the goal in one line", () => {
  test("the run's title wins; else the goal's first sentence; else the run id", () => {
    expect(goalSummary({ title: "crew columns", goal: "Do a lot. Then more.", runId: "r" })).toBe("crew columns");
    expect(goalSummary({ goal: "Add rate limiting. Then document it.\nMore detail.", runId: "r" })).toBe("Add rate limiting.");
    expect(goalSummary({ goal: "\n\n# Crew columns: a calmer desktop\n\nThe desktop app opens…", runId: "r" })).toBe("Crew columns: a calmer desktop");
    expect(goalSummary({ goal: "  \n ", runId: "run-x" })).toBe("run-x");
    expect(goalSummary({ goal: longGoal(), runId: "r" })).toBe("Crew columns: a calmer desktop for long runs");
  });
  test("fit cuts to terminal cells with an ellipsis; oneLine folds newlines", () => {
    expect(fit("abcdef", 4)).toBe("abc…");
    expect(fit("abc", 4)).toBe("abc");
    expect(stringWidth(fit("漢字漢字漢字", 5))).toBeLessThanOrEqual(5);
    expect(oneLine("a\n\n  b\tc")).toBe("a b c");
  });
  test("wrap keeps paragraphs, stays inside the width and breaks a word longer than a line", () => {
    const lines = wrap(longGoal(), 78);
    expect(lines.length).toBeGreaterThan(300);
    expect(Math.max(...lines.map((l) => stringWidth(l)))).toBeLessThanOrEqual(78);
    expect(lines).toContain("");
    expect(wrap("aa bb " + "x".repeat(25), 10)).toEqual(["aa bb", "xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"]);
  });
});

describe("what each agent is doing now", () => {
  const ev = (at: number, type: string, agentId: string | null, data: Record<string, unknown> = {}): RunEvent => ({ at, type, entity: agentId ? `scope:${agentId}` : "run", agentId, data });
  test("its latest step, question or message; bookkeeping and a bare end keep the one before", () => {
    const events = [ev(1, "AGENT_STEP", "agt-a", { kind: "edit", n: 3 }), ev(2, "TOKEN_REVOKED", "agt-a"), ev(3, "AGENT_DONE", "agt-a", { result: {} })];
    expect(latestActivity({ agentId: "agt-a" }, events)?.text).toBe("edit ×3");
    expect(latestActivity({ agentId: "agt-a" }, [...events, ev(4, "AGENT_DONE", "agt-a", { result: { summary: "built\nit" } })])?.text).toBe("done: built it");
    expect(describeEvent(ev(1, "AGENT_ASKED", "agt-a", { question: "which\nbranch?" }), "agt-a")).toBe("asked: which branch?");
    expect(latestActivity({ agentId: "agt-p" }, [ev(1, "AGENT_SPAWNED", "agt-kid", { parent: "agt-p", profile: "worker" })])?.text).toBe("spawned worker kid");
    expect(latestActivity({ agentId: "agt-z" }, events)).toBeNull();
  });
  test("recipe runs: agent.status by task id", () => {
    expect(latestActivity({ agentId: "agt-task-1" }, [ev(1, "agent.status", null, { taskId: "task-1", text: "reading src/api" })])?.text).toBe("reading src/api");
  });
});

describe("titles from the event log", () => {
  test("RUN_TITLED names the run; AGENT_TITLED names an agent (a hidden one doesn't)", () => {
    const s = new InspectState("run-t", "live");
    const line = (o: unknown) => s.line(JSON.stringify(o));
    line({ type: "inspect.snapshot", status: { goal: longGoal() }, tree: [{ agentId: "agt-p", status: "running", children: [] }], events: [] });
    line({ type: "event", seq: 1, event: { seq: 1, entitySeq: 1, at: 1, agentId: "agt-p", entity: "scope:agt-p", type: "RUN_TITLED", title: "crew columns", setBy: "agt-p" } });
    line({ type: "event", seq: 2, event: { seq: 2, entitySeq: 2, at: 2, agentId: "agt-p", entity: "scope:agt-p", type: "AGENT_TITLED", title: "plan the crew", shown: true } });
    line({ type: "event", seq: 3, event: { seq: 3, entitySeq: 3, at: 3, agentId: "agt-p", entity: "scope:agt-p", type: "AGENT_TITLED", title: "under the user's", shown: false } });
    const d = s.data();
    expect(d.title).toBe("crew columns");
    expect(d.agents[0]!.title).toBe("plan the crew");
  });
});

describe("Live with a 19 KB goal", () => {
  for (const [width, height] of [[120, 40], [80, 24]] as const) {
    test(`${width}x${height}: never taller or wider than the screen; the goal is one line; the tree gets the room`, async () => {
      const { frame } = await show({ width, height });
      const lines = frame();
      expect(lines.length).toBeLessThanOrEqual(height);
      for (const l of lines) expect(stringWidth(l)).toBeLessThanOrEqual(width);
      expect(lines[0]).toContain("run-mx7crewcols");
      expect(lines[0]).toContain("running");
      expect(lines[3]).toContain("Crew columns: a calmer desktop for long runs");
      expect(lines[3]).toContain("g full goal");
      expect(lines.filter((l) => l.includes("The desktop app opens"))).toHaveLength(0); // the brief itself isn't on screen
      const agentsAt = lines.findIndex((l) => l.startsWith("AGENTS"));
      const eventsAt = lines.findIndex((l) => l.startsWith("RECENT EVENTS"));
      expect(agentsAt).toBe(5);
      expect(eventsAt).toBeGreaterThan(agentsAt + (height === 24 ? 8 : 20));
      expect(lines.slice(eventsAt + 1, -1).some((l) => /AGENT_STEP|KV_PUT|MERGE/.test(l))).toBe(true);
      expect(lines.at(-1)).toContain("g full goal");
    });
  }

  test("80x24: a long tree says how many agents are below and scrolls with j/k", async () => {
    const { frame, press } = await show({ width: 80, height: 24 });
    const more = frame().find((l) => /and \d+ more agents/.test(l));
    expect(more).toBeDefined();
    const before = frame().slice(6, 12).join("\n");
    await press("jjj"); // key repeat arrives as one input
    const after = frame();
    expect(after.slice(6, 12).join("\n")).not.toBe(before);
    expect(after.some((l) => /↑ .*above/.test(l))).toBe(true);
    expect(after.length).toBeLessThanOrEqual(24);
  });

  test("g opens the whole goal in a panel that scrolls; q and esc close it without quitting", async () => {
    const { frame, press } = await show({ width: 80, height: 24 });
    await press("g");
    let lines = frame();
    expect(lines[3]).toMatch(/^GOAL {2}lines 1–\d+ of \d+/);
    expect(lines.join("\n")).toContain("The desktop app opens on one project at a time");
    expect(lines.at(-1)).toContain("g/q/esc close");
    expect(lines.length).toBeLessThanOrEqual(24);
    await press(" ");
    expect(frame()[3]).toMatch(/lines 1[89]–/);
    await press("   "); // three pages in one input
    expect(frame()[3]).toMatch(/lines (6\d|7\d)–/);
    await press("q");
    lines = frame();
    expect(lines.some((l) => l.startsWith("AGENTS"))).toBe(true);
    await press("g"); await press("\u001b");
    await tick();
    expect(frame().some((l) => l.startsWith("AGENTS"))).toBe(true);
  });

  test("the other views stay inside the screen with the same run", async () => {
    for (const tab of ["waterfall", "timeline", "rollups", "events", "replay"] as const) {
      const { frame } = await show({ width: 80, height: 24, tab });
      const lines = frame();
      expect(lines.length).toBeLessThanOrEqual(24);
      for (const l of lines) expect(stringWidth(l)).toBeLessThanOrEqual(80);
    }
  });
});
