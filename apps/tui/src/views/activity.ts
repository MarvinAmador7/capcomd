// What each agent is doing now, read from the event log: its latest step, question, message, verify or merge.
// Pure, so it is testable without Ink.
import type { AgentNode, RunEvent } from "../adapters/types";
import { oneLine } from "./text";

const s = (v: unknown) => (v === undefined || v === null ? "" : oneLine(typeof v === "string" ? v : JSON.stringify(v), 400));
const short = (id: unknown) => s(id).replace(/^agt-/, "").slice(0, 8);

/** Events that say nothing about what the agent is doing (bookkeeping), so an older one stays the answer. */
const QUIET = new Set(["AGENT_TITLED", "TOKEN_REVOKED", "AGENT_GRANTED", "AGENT_WAKE_ARMED", "AGENT_MODEL_CHANGED", "CREATED"]);

/**
 * One event as a short phrase, or null when it isn't about the agent's work. An end with nothing to add (a bare
 * done or cancel) is null too: the status glyph already says it, so the line keeps the last thing it did.
 */
export function describe(e: RunEvent, agentId: string): string | null {
  const d: any = e.data ?? {};
  if (QUIET.has(e.type)) return null;
  if (e.type === "AGENT_SPAWNED") return e.agentId === agentId ? "queued" : `spawned ${[s(d.profile), short(e.agentId)].filter(Boolean).join(" ")}`;
  switch (e.type) {
    case "AGENT_STARTED": return "started";
    case "AGENT_STEP": return `${s(d.kind) || "step"}${Number(d.n) > 1 ? ` ×${Number(d.n)}` : ""}`;
    case "AGENT_ASKED": return `asked: ${s(d.question ?? d.text ?? d.q)}`;
    case "AGENT_QUESTION_PASSED": return "passed a question up";
    case "MESSAGE_SENT": return `→ ${short(d.to) || "?"}: ${s(d.text)}`;
    case "AGENT_CHECKPOINT": return `checkpoint ${s(d.sha).slice(0, 7)}`;
    case "AGENT_PAUSED": return "paused";
    case "AGENT_RESUMED": case "AGENT_CONTINUED": return "resumed";
    case "AGENT_DONE": return d.result?.summary ? `done: ${s(d.result.summary)}` : null;
    case "AGENT_FAILED": { const why = d.reason ?? d.error ?? d.result?.error; return why ? `failed: ${s(why)}` : null; }
    case "AGENT_CANCELLED": case "AGENT_REAPED": return d.reason ? `${e.type === "AGENT_REAPED" ? "reaped" : "cancelled"}: ${s(d.reason)}` : null;
    case "VERIFY_STARTED": return "verifying";
    case "VERIFY_PASSED": return "checks passed";
    case "VERIFY_FAILED": return "checks failed";
    case "MERGE_STARTED": return "merging";
    case "MERGED": return "merged";
    case "MERGE_AWAITING_APPROVAL": return "awaiting merge approval";
    case "MERGE_DENIED": return "merge denied";
    case "MERGE_FAILED": return "merge failed";
    case "KV_PUT": return `kv ${s(d.key)}`;
    case "TASK_CLAIMED": return `claimed ${s(d.taskId ?? d.title)}`;
    case "TASK_DONE": return `task done ${s(d.taskId)}`;
  }
  // `capcomd run --json` (recipe) events: agent.status carries the worker's own words.
  if (e.type === "agent.status" && d.text) return s(d.text);
  const kind = e.type.replace(/^(task|agent|worker)\./, "").replace(/_/g, " ").toLowerCase();
  const why = d.reason ?? d.text ?? d.message;
  return why ? `${kind}: ${s(why)}` : kind;
}

/** The agent's latest activity, newest event first; null when nothing is known yet. */
export function latestActivity(a: Pick<AgentNode, "agentId" | "taskId">, events: RunEvent[]): { text: string; at: number } | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    const d: any = e.data ?? {};
    const mine = e.agentId === a.agentId || (e.type === "AGENT_SPAWNED" && d.parent === a.agentId)
      || (e.type === "MESSAGE_SENT" && e.entity === `scope:${a.agentId}`) || (e.agentId == null && typeof d.taskId === "string" && (d.taskId === a.taskId || `agt-${d.taskId}` === a.agentId));
    if (!mine) continue;
    const text = describe(e, a.agentId);
    if (text) return { text, at: e.at };
  }
  return null;
}

/** Index of latest activity per agent (one pass per agent; trees are small). */
export function activities(agents: AgentNode[], events: RunEvent[]): Map<string, { text: string; at: number }> {
  const out = new Map<string, { text: string; at: number }>();
  for (const a of agents) { const x = latestActivity(a, events); if (x) out.set(a.agentId, x); }
  return out;
}
