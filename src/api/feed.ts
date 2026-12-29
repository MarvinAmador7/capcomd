// GET /v1/feed (capability feed): what every thread is doing, or came back with, for a screen that shows all agents
// across projects. One row per thread, never per step: who is on it, what looks wrong, and how it ended. The daemon only
// says what its records prove: a result is `proven` when its checks or review passed, and `unproven` names the gap.
// What needs the user is in the approvals; a row here never repeats it.
import type { z } from "zod";
import { redactShapes } from "../agents/redact";
import { shownTitle, type TitleState } from "../primitives/agent-title";
// Types only: the scope actor imports this file, and the contract imports its constants.
import type { Feed, FeedThread } from "./contract";

export const FEED_OUTCOMES = ["proven", "unproven", "failed", "answered"] as const;
/** The newest threads read, and how long a result stays in the feed. */
export const FEED_THREADS = 100;
export const FEED_RESULT_MS = 7 * 24 * 60 * 60 * 1000;
const PEOPLE = 6, TEXT = 240, AT_ONCE = 8;

type Thread = z.infer<typeof FeedThread>;

/** What the scope's `feedRows` answers for one agent. */
export interface FeedRow {
  agentId: string; parent: string | null; profile: string | null; avatarSeed: string | null; avatarParts?: Record<string, string> | null; status: string;
  titleState: TitleState | null; taskHead: string; notice: { kind: string } | null; waiting: boolean; asked: boolean;
  result: Record<string, any> | null; createdAt: number; endedAt: number | null; updatedAt: number;
}

const LIVE = new Set(["pending", "running", "paused"]);
const TROUBLE: Record<string, string> = {
  failing: "keeps hitting the same error", spinning: "is going in circles", idle: "has gone quiet",
};

/** Its first sentences as one plain line: no markdown, no `@name` it opens with. */
export function plainLine(text: unknown): string | null {
  const t = redactShapes(String(text ?? "")).replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>]+/g, "").replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ").trim().replace(/^@\S+\s+/, "");
  if (!t) return null;
  if (t.length <= TEXT) return t;
  const cut = t.slice(0, TEXT), stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return stop > TEXT / 3 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

/** What nobody proved in one agent's work, or null: a review's own words first, then what its checks say. */
function gapOf(a: FeedRow): string | null {
  const r = a.result ?? {};
  const said = (Array.isArray(r.verdict?.reasons) ? r.verdict.reasons : []).find((x: unknown) => /^not proven:/i.test(String(x)));
  if (said) return plainLine(String(said).replace(/^not proven:\s*/i, ""));
  if (r.verification?.pass === false) return "It didn't pass its checks.";
  if (r.verification?.pass === true || r.merge?.state === "merged") return null;
  // An answer that changed nothing has nothing to check.
  if (!r.commit) return null;
  const checks = r.typed?.schema === "handback@1" && Array.isArray(r.typed.value?.checked) ? r.typed.value.checked : [];
  const bad = checks.find((c: any) => c?.result === "failed") ?? checks.find((c: any) => c?.result === "not run");
  if (bad) return plainLine(`${bad.result === "failed" ? "Failed" : "Not run"}: ${bad.check}`);
  return "Nobody checked this work.";
}

/** One thread's row, or null when it has nothing to say: a question is all that is open, or it was stopped. */
export function threadRow(runId: string, rows: FeedRow[], now = Date.now()): Thread | null {
  const lead = rows.filter((a) => !a.parent).sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!lead) return null;
  const person = (a: FeedRow) => ({ agentId: a.agentId, profile: a.profile, avatarSeed: a.avatarSeed, avatarParts: a.avatarParts ?? null, title: a === lead ? null : shownTitle(a.titleState, redactShapes(a.taskHead)).title });
  const helpers = rows.filter((a) => a.parent), live = rows.filter((a) => LIVE.has(a.status) && !a.asked);
  const count = { total: helpers.length, working: helpers.filter((a) => live.includes(a)).length, done: helpers.filter((a) => a.status === "done").length, failed: helpers.filter((a) => a.status === "failed").length };
  const base = { runId, lead: person(lead), helpers: count };
  if (live.length) {
    // Whoever is doing something now, before whoever waits on them.
    const busy = live.filter((a) => !a.waiting).sort((a, b) => Number(!a.parent) - Number(!b.parent) || a.createdAt - b.createdAt);
    const bad = live.find((a) => a.notice && TROUBLE[a.notice.kind]);
    return { ...base, state: "working", on: (busy.length ? busy : live).slice(0, PEOPLE).map(person), at: Math.max(...live.map((a) => a.updatedAt)),
      trouble: bad ? { ...person(bad), text: TROUBLE[bad.notice!.kind]! } : null, result: null };
  }
  if (!["done", "failed"].includes(lead.status) || rows.some((a) => a.asked)) return null;
  const at = lead.endedAt ?? lead.updatedAt;
  if (now - at > FEED_RESULT_MS) return null;
  const r = lead.result ?? {};
  const row = (outcome: (typeof FEED_OUTCOMES)[number], who: FeedRow, text: string | null): Thread => ({ ...base, state: "ended", on: [], at, trouble: null, result: { ...person(who), outcome, text } });
  if (lead.status === "failed") return row("failed", lead, plainLine(r.error) ?? plainLine(r.summary));
  // Work that was cancelled or replaced isn't what came back; the newest gap is.
  const ended = rows.filter((a) => a.status === "done").sort((a, b) => b.updatedAt - a.updatedAt);
  for (const a of ended) {
    const gap = gapOf(a);
    // A review's gap is in the work it reviewed.
    if (gap) return row("unproven", (a.result?.verdict && ended.find((x) => x.result?.commit && x.createdAt <= a.createdAt)) || a, gap);
  }
  const proven = ended.some((a) => a.result?.verification?.pass === true || a.result?.merge?.state === "merged" || a.result?.verdict?.passed === true);
  return row(proven ? "proven" : "answered", lead, plainLine(r.say) ?? plainLine(r.summary));
}

/** The feed over `runs` (newest first): what is under way, then what ended, each newest first. */
export async function feed(runs: readonly string[], rowsOf: (runId: string) => Promise<FeedRow[] | null>, now = Date.now()): Promise<z.infer<typeof Feed>> {
  const threads: Thread[] = [];
  const read = runs.slice(0, FEED_THREADS);
  for (let i = 0; i < read.length; i += AT_ONCE) {
    const batch = await Promise.all(read.slice(i, i + AT_ONCE).map(async (id) => threadRow(id, (await rowsOf(id).catch(() => null)) ?? [], now)));
    threads.push(...batch.filter((t) => t !== null));
  }
  threads.sort((a, b) => Number(a.state === "ended") - Number(b.state === "ended") || b.at - a.at);
  return { threads };
}
