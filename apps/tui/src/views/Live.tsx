import { Box, Text, useInput } from "ink";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { flattenAgents } from "../adapters/tree";
import type { AgentNode, RunData } from "../adapters/types";
import { bar, clock, cost, dur, lpad, pad, usd } from "../format";
import { c, statusColor, statusGlyph } from "../theme";
import { activities } from "./activity";
import { Empty, Section, type ViewProps, compact } from "./common";
import { eventColor } from "./Events";
import { fit, goalSummary, oneLine, wrap } from "./text";
import { treeRows, type Pipeline, type TreeRow } from "./tree-rows";

/** Lines the Live view keeps for itself around the tree: goal, blank, AGENTS, then blank + RECENT EVENTS. */
const FIXED = 5;

export function Live({ data, width, height, active = true, live, onTyping, initialGoalOpen = false }: ViewProps & {
  data: RunData; live?: boolean; onTyping?: (t: boolean) => void; initialGoalOpen?: boolean;
}) {
  const [goalOpen, setGoalOpenRaw] = useState(initialGoalOpen);
  const [goalTop, setGoalTop] = useState(0);
  const [treeTop, setTreeTop] = useState(0);
  const setGoalOpen = (o: boolean) => { setGoalOpenRaw(o); setGoalTop(0); onTyping?.(o); };
  useEffect(() => { if (initialGoalOpen) onTyping?.(true); }, []);

  const w = Math.max(40, width - 1);
  const goalLines = useMemo(() => {
    const body = data.goal ? wrap(data.goal, w - 2) : ["No goal recorded for this run."];
    return data.title ? [data.title, "", ...body] : body;
  }, [data.goal, data.title, w]);
  const goalRows = Math.max(1, height - 1);
  const goalMax = Math.max(0, goalLines.length - goalRows);

  const agents = flattenAgents(data.agents);
  const starts = agents.map((a) => a.startedAt).filter((x): x is number => !!x);
  const win = starts.length ? { t0: Math.min(...starts, data.trace?.start ?? Infinity), t1: Math.max(...agents.map((a) => a.endedAt ?? Date.now()).filter(Boolean), data.trace?.end ?? 0) } : null;
  const t0 = data.events[0]?.at ?? 0;
  const acts = useMemo(() => activities(agents, data.events), [data.agents, data.events]);

  // Height budget: approvals and a few events first, then the tree takes what it needs, the events strip the rest.
  const approvals = data.pendingApprovals;
  const apShown = approvals.slice(0, 3);
  const apLines = approvals.length ? 2 + apShown.length + (approvals.length > apShown.length ? 1 : 0) : 0;
  const avail = Math.max(2, height - FIXED - apLines);
  const minEvents = Math.min(3, Math.max(1, data.events.length));
  const treeCap = Math.max(1, avail - minEvents);
  const rows = agents.length ? treeRows(data.agents, data.events) : [];
  let lines = treeLines(rows, { width: w, win, t0: win?.t0 ?? t0, acts, activity: "all" });
  if (lines.length > treeCap) lines = treeLines(rows, { width: w, win, t0: win?.t0 ?? t0, acts, activity: "live" });
  const over = lines.length > treeCap;
  const maxTop = over ? lines.length - (treeCap - 1) : 0;
  const top = Math.max(0, Math.min(treeTop, maxTop));
  const above = top > 0 ? 1 : 0;
  let room = treeCap - above;
  const below = over && top + room < lines.length;
  if (below) room -= 1;
  const visible = over ? lines.slice(top, top + room) : lines;
  const hiddenBelow = below ? lines.slice(top + room).filter((l) => l.agent).length : 0;
  const hiddenAbove = above ? lines.slice(0, top).filter((l) => l.agent).length : 0;
  const treeUsed = visible.length + above + (below ? 1 : 0) || 1;
  const recent = data.events.slice(-Math.max(1, avail - treeUsed));

  useInput((input, key) => {
    // Key repeat (or a fast typist) can deliver "jjjj" as one input: each press counts.
    const times = (ch: string) => [...input].filter((x) => x === ch).length;
    const down = times("j") + (key.downArrow ? 1 : 0), up = times("k") + (key.upArrow ? 1 : 0);
    if (goalOpen) {
      if (input.includes("q") || input.includes("g") || key.escape) setGoalOpen(false);
      else if (input.includes("G")) setGoalTop(goalMax);
      else {
        const pages = times(" ") + (key.pageDown ? 1 : 0) - times("b") - (key.pageUp ? 1 : 0);
        const step = down - up + pages * (goalRows - 1);
        if (step) setGoalTop((t) => Math.max(0, Math.min(goalMax, t + step)));
      }
      return;
    }
    if (input.includes("g")) setGoalOpen(true);
    else if (down - up) setTreeTop(Math.max(0, Math.min(maxTop, top + down - up)));
  }, { isActive: active });

  if (goalOpen) {
    const gt = Math.min(goalTop, goalMax);
    const shown = goalLines.slice(gt, gt + goalRows);
    const where = goalLines.length > goalRows ? `lines ${gt + 1}–${gt + shown.length} of ${goalLines.length} · j/k scroll · space/b page · ` : "";
    return (
      <Box flexDirection="column">
        <Text wrap="truncate"><Text color={c.dim} bold>GOAL</Text><Text color={c.faint}>{`  ${where}g/q/esc close`}</Text></Text>
        {shown.map((l, i) => <Text key={gt + i} wrap="truncate" color={data.title && gt + i === 0 ? c.fg : c.dim} bold={!!data.title && gt + i === 0}>{l || " "}</Text>)}
      </Box>
    );
  }

  const summary = goalSummary(data);
  const more = !!data.goal && oneLine(data.goal) !== summary;
  const tail = (live ? 7 : 0) + (more ? 13 : 0);
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text color={c.fg}>{fit(summary, w - tail)}</Text>
        {more ? <Text color={c.faint}>{"  g full goal"}</Text> : null}
        {live ? <Text color={c.accent}>{"  ● live"}</Text> : null}
      </Text>
      <Text> </Text>
      <Section title="Agents" hint={(data.agentsFromTree ? "capcomd tree" : "inferred from trace") + (over ? "  ·  j/k scroll" : "")}>
        {above ? <Text color={c.faint}>{`  ↑ ${hiddenAbove ? `${hiddenAbove} more agent${hiddenAbove === 1 ? "" : "s"}` : "more"} above`}</Text> : null}
        {lines.length ? visible.map((l) => <Box key={l.key}>{l.el}</Box>) : <Empty>No agents yet.</Empty>}
        {below ? <Text color={c.faint}>{`  … and ${hiddenBelow ? `${hiddenBelow} more agent${hiddenBelow === 1 ? "" : "s"}` : "more"} (j/k scroll)`}</Text> : null}
      </Section>
      {approvals.length ? (
        <Box flexDirection="column">
          <Text> </Text>
          <Section title="Awaiting approval">
            {apShown.map((p) => <Text key={p.taskId} color={c.warn} wrap="truncate">{`⋯ ${p.taskId}  ${p.kind ?? ""} → ${p.targetBranch ?? ""}  waiting ${dur(Date.now() - p.since)}`}</Text>)}
            {approvals.length > apShown.length ? <Text color={c.faint}>{`  … and ${approvals.length - apShown.length} more`}</Text> : null}
          </Section>
        </Box>
      ) : null}
      <Text> </Text>
      <Section title="Recent events">
        {recent.length ? recent.map((e, i) => (
          <Text key={i} wrap="truncate">
            <Text color={c.dim}>{lpad(clock(e.at - t0), 8)}  </Text>
            <Text color={eventColor(e)}>{pad(e.type, 23)} </Text>
            <Text color={c.faint}>{compact(e.data, Math.max(10, w - 34))}</Text>
          </Text>
        )) : <Empty>No events.</Empty>}
      </Section>
    </Box>
  );
}

type Line = { key: string; el: ReactNode; agent?: boolean };
type Acts = Map<string, { text: string; at: number }>;
const TERMINAL = /done|complet|fail|cancel|reap|merged/;

/** Where a row's own lines (activity, stuck, error) continue under it: the tree's verticals, then past the glyph. */
const under = (prefix: string) => prefix.replace(/[├│]/g, "│").replace(/[└─┬]/g, " ") + "  ";

/**
 * The tree as terminal lines, one element per line, so the view can budget and scroll them exactly. `activity`
 * "all" gives every agent its "doing now" line; "live" only the ones still working (when the tree doesn't fit).
 */
function treeLines(rows: TreeRow[], o: { width: number; win: { t0: number; t1: number } | null; t0: number; acts: Acts; activity: "all" | "live" }): Line[] {
  const out: Line[] = [];
  rows.forEach((row, i) => {
    if (row.kind !== "agent") {
      const label = row.kind === "group" ? `parallel ×${row.count}` : row.text;
      out.push({ key: `r${i}`, el: (
        <Text wrap="truncate">
          <Text color={c.faint}>{row.prefix}</Text>
          <Text color={row.kind === "group" ? c.accent : c.dim}>{label}</Text>
          <Text color={c.faint}>{`   ${clock(row.window[0] - o.t0)} → ${clock(row.window[1] - o.t0)}`}</Text>
        </Text>
      ) });
      return;
    }
    const a = row.agent;
    out.push({ key: `r${i}`, agent: true, el: <AgentRow a={a} prefix={row.prefix} label={row.label} pipeline={row.pipeline} verdict={row.verdict} width={o.width} win={o.win} /> });
    const ind = under(row.prefix);
    const act = o.acts.get(a.agentId);
    const working = !TERMINAL.test(a.status);
    if (act && (o.activity === "all" || working)) {
      out.push({ key: `r${i}a`, el: (
        <Text wrap="truncate"><Text color={c.faint}>{ind}↳ </Text><Text color={working ? c.fg : c.dim}>{fit(act.text, Math.max(8, o.width - ind.length - 3))}</Text></Text>
      ) });
    }
    if (a.stuck) out.push({ key: `r${i}s`, el: <Text wrap="truncate" color={c.warn}>{ind + oneLine(a.stuck)}</Text> });
    if (a.errorKind && a.status !== "cancelled") out.push({ key: `r${i}e`, el: <Text wrap="truncate" color={c.err}>{ind + "✗ " + oneLine(a.errorKind)}</Text> });
  });
  return out;
}

const UNIT_MARK: Record<string, string> = { usd: "$", turns: "t", wallSeconds: "s" };

/**
 * How much of its budget an agent has used, in the unit closest to its limit (the one that stops
 * it). Subscription agents spend $0, so a USD-only meter would stay empty while turns run out.
 */
export function budgetUse(a: Pick<AgentNode, "spent" | "budget">): { frac: number; unit: string } | null {
  let best: { frac: number; unit: string } | null = null;
  for (const unit of ["turns", "wallSeconds", "usd"]) { // ties (e.g. nothing used yet) read as turns
    const cap = a.budget[unit];
    if (!cap || cap <= 0) continue;
    const frac = Math.min(1, (a.spent[unit] ?? 0) / cap);
    if (!best || frac > best.frac) best = { frac, unit };
  }
  return best;
}

/**
 * One agent on one line: glyph, title, role, cost, turns, its lane (where in the run it was alive) and elapsed, then
 * its pipeline or budget meter. Under 100 columns the lane and turns go, so the title keeps its room; elapsed stays.
 */
function AgentRow({ a, prefix, label, pipeline, verdict, width, win }: { a: AgentNode; prefix: string; label: string; pipeline: Pipeline | null; verdict: string | null; width: number; win: { t0: number; t1: number } | null }) {
  const narrow = width < 100;
  const laneW = win && !narrow ? (width >= 130 ? 14 : 10) : 0;
  const roleW = narrow ? 9 : 13;
  const right = roleW + 7 + (narrow ? 0 : 5) + 2 + laneW + 8 + 2 + (narrow ? 14 : 24); // role, cost, turns, lane, elapsed, "checks✓ review✓ merged✓"
  const nameW = Math.max(14, width - right - 2);
  const use = budgetUse(a);
  const frac = use?.frac ?? 0;
  const meterW = 8;
  const filled = frac > 0 ? Math.max(1, Math.round(frac * meterW)) : 0; // any use shows (3% would round to nothing)
  const id = a.agentId.replace(/^agt-/, "").slice(0, 8);
  const nameRoom = Math.max(4, nameW - prefix.length - 2);
  const showId = !narrow && label !== a.agentId.replace(/^agt-/, "").slice(0, 10) && label.length + 1 + id.length <= nameRoom;
  const end = a.endedAt ?? win?.t1 ?? Date.now();
  const elapsed = a.startedAt ? dur(end - a.startedAt) : "";
  return (
    <Text wrap="truncate">
      <Text color={c.faint}>{prefix}</Text>
      <Text color={statusColor(a.status)}>{statusGlyph(a.status)} </Text>
      <Text color={a.reviewOf ? c.dim : c.fg}>{showId ? label : pad(label, nameRoom)}</Text>
      {showId ? <Text color={c.faint}>{" " + pad(id, nameRoom - label.length - 1)}</Text> : null}
      <Text> </Text>
      <Text color={c.dim}>{pad(a.profile ?? "", roleW)}</Text>
      <Text color={a.spent.usd ? c.fg : c.dim}>{lpad(cost(a.spent.usd, a.notionalUsd), 7)}</Text>
      {narrow ? null : <Text color={c.dim}>{lpad(`${a.spent.turns ?? 0}t`, 5)}</Text>}
      <Text>  </Text>
      {laneW && win && a.startedAt ? <AgentLane a={a} win={win} w={laneW} /> : laneW ? <Text>{" ".repeat(laneW)}</Text> : null}
      <Text color={c.dim}>{lpad(elapsed, 8)}  </Text>
      {pipeline ? <PipelineView p={pipeline} /> : verdict ? <Text color={verdict.startsWith("passed") ? c.ok : c.err}>{verdict}</Text>
        : use ? <Text><Text color={frac > 0.8 ? c.warn : c.accent}>{"▰".repeat(filled)}</Text><Text color={c.faint}>{"▱".repeat(meterW - filled)} {UNIT_MARK[use.unit]}</Text></Text> : null}
    </Text>
  );
}

/** checks → review → merge, each only once it happened. */
function PipelineView({ p }: { p: Pipeline }) {
  const step = (name: string, ok: boolean | null) => (ok === null ? null : <Text key={name}><Text color={c.dim}>{name}</Text><Text color={ok ? c.ok : c.err}>{ok ? "✓" : "✗"}</Text><Text> </Text></Text>);
  const merge = p.merged === "merged" ? step("merged", true) : p.merged === "awaiting" ? <Text key="m" color={c.warn}>awaiting approval</Text>
    : p.merged === "denied" ? <Text key="m" color={c.err}>denied</Text> : p.merged === "failed" ? step("merge", false) : null;
  return <Text>{step("checks", p.checks)}{step("review", p.review)}{merge}</Text>;
}

/** Where in the run this agent was alive: start→end on a shared axis, so sub-agents read as nested. */
function AgentLane({ a, win, w }: { a: AgentNode; win: { t0: number; t1: number }; w: number }) {
  const total = Math.max(1, win.t1 - win.t0);
  const end = a.endedAt ?? win.t1;
  const [lead, fill, trail] = bar(a.startedAt! - win.t0, end - win.t0, total, w);
  const col = /fail/.test(a.status) ? c.err : a.endedAt === null || /run/.test(a.status) ? c.accent : c.dim;
  return (
    <Text>
      <Text color={c.faint}>{lead.replace(/ /g, "─")}</Text><Text color={col}>{fill}</Text><Text color={c.faint}>{trail.replace(/ /g, "─")}</Text>
    </Text>
  );
}
