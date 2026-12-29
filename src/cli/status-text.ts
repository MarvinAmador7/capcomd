import type { RunStatus } from "../core/relay";
import type { Recovery } from "../utils/recovery";

/** What the daemon is recovering from, as one line: its own words, then what isn't back yet. */
export function recoveryLine(r: Recovery): string {
  return `${r.text}${r.recovering.length ? ` (recovering: ${r.recovering.join(", ")})` : ""}`;
}

/** `capcomd status`'s first lines. A run of agents (`run new`: an MCP driver's, a planner's) is described by its agents'
 *  state, budget and spend; a recipe run by its own lifecycle and ledger. `recovery`: what the daemon is recovering
 *  from (after the machine slept), as a last line. */
export function statusText(s: RunStatus, recovery?: Recovery | null): string[] {
  return [...runText(s), ...(recovery ? [`Daemon: ${recoveryLine(recovery)}`] : [])];
}

function runText(s: RunStatus): string[] {
  const usd = (n: number) => `$${n.toFixed(n && n < 0.01 ? 4 : 2)}`;
  const sc = s.scope;
  if (!sc) return [`Run: ${s.runId}`, `State: ${s.state}`, `Goal: ${s.goal ?? "-"}`, `Budget: $${s.budget.spent.toFixed(4)} / $${s.budget.maxCost.toFixed(2)}`];
  const counts = Object.entries(sc.byStatus).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(", ");
  const spent = Number(sc.spent?.usd ?? 0), cap = sc.budget?.usd, notional = sc.notionalUsd ?? 0;
  const other = Object.entries(sc.budget ?? {}).filter(([u]) => u !== "usd").map(([u, max]) => `${u} ${Number(sc.spent?.[u] ?? 0)} of ${max}`);
  return [
    `Run: ${s.runId}`,
    `State: ${sc.state}`,
    `Goal: ${s.goal || sc.goal || sc.label || "-"}`,
    `Agents: ${sc.agents} (${counts})`,
    `Budget: ${usd(spent)} billed${cap !== undefined ? ` of ${usd(cap)}` : " (no limit)"}${notional > 0 ? `; ${usd(notional)} notional on plan logins` : ""}${other.length ? `; ${other.join(", ")}` : ""}`,
  ];
}

/** `capcomd status`'s open questions (capability agents.ask), oldest first: each one's id, who asked (and its title), of
 *  whom, since when, the question, its recommendation and other options, and how to answer it. Nothing when none is open. */
export function openQuestionsText(runId: string, qs: RunStatus["openQuestions"] | undefined, now = Date.now()): string[] {
  if (!qs?.length) return [];
  const lines = [`Open questions (${qs.length}): each waits on an answer`];
  for (const q of qs) {
    const who = `${q.agentId}${q.title ? ` (${q.title})` : ""}`;
    lines.push(`  ${q.questionId} from ${who}, asked of ${q.to ? `${q.to} (you can answer it too)` : "you"}, ${ago(now - q.sinceMs)} (${q.since})`);
    lines.push(`    ${q.question}`);
    const others = q.options.filter((o) => o !== q.recommend);
    if (q.recommend) lines.push(`    Recommended: ${q.recommend}${others.length ? `; other options: ${others.join(" | ")}` : ""}`);
    else if (others.length) lines.push(`    Options: ${others.join(" | ")}`);
    q.questions?.forEach((p, i) => { if (p.options.length) lines.push(`    Options for ${i + 1}: ${p.options.map((o) => o.label).join(" | ")}`); });
    if (q.why) lines.push(`    Why: ${q.why}`);
    if (q.holds) lines.push(`    Holds: ${q.holds}`);
    lines.push(q.kind === "profile" ? "    A profile proposal: create or decline it in the capcomd app"
      : `    Answer: capcomd answer ${runId} ${q.questionId} "<your answer>"${q.recommend ? "   (or --recommended)" : ""}`);
  }
  return lines;
}

function ago(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m ago` : `${Math.floor(h / 24)}d ${h % 24}h ago`;
}

/** `capcomd merge`'s and `capcomd approve`'s lines for a merge a plugin held (merge.landing): who held it and why, the
 *  files it changes (the approval's subject.files, at most `max` named), and how to approve that hold (`again`: after
 *  an approval of something else). */
export function heldMergeText(runId: string, mrgId: string, m: { heldBy: { plugin: string; reason: string }; diff?: { files?: Array<{ path: string }>; filesTotal?: number; added?: number; removed?: number } }, o: { again?: boolean; max?: number } = {}): string[] {
  const max = o.max ?? 5;
  const lines = [`  held by the ${m.heldBy.plugin} plugin: ${m.heldBy.reason}`];
  const d = m.diff;
  if (d && Array.isArray(d.files) && typeof d.filesTotal === "number") {
    const named = d.files.slice(0, max).map((f) => f.path);
    const more = d.filesTotal > named.length && named.length ? `, and ${d.filesTotal - named.length} more` : "";
    lines.push(`  changes ${d.filesTotal} file(s), +${d.added ?? 0} -${d.removed ?? 0}${named.length ? `: ${named.join(", ")}${more}` : ""}`);
  }
  lines.push(`  approve it${o.again ? " again" : ""} to land it: capcomd approve ${runId} ${mrgId}`);
  return lines;
}
