// ADR-026 §3: waits happen between turns, never inside a tool call. Durable wake subscriptions in the scope actor.
//
// An agent that would otherwise sit in a polling loop (`capcomd verify`, `check`, `await`) ends its turn with "wake me
// when X" instead. The subscription is a row in the scope's database; the event that satisfies it is matched in the
// SAME transaction that appends the event to the scope's log (addEvent), and firing it appends a message to the agent's
// mailbox in that transaction too. So:
//   - no lost wakeup: arming checks the current state (an op that already ended, agents already finished, events after
//     the agent's cursor) in the arming transaction; anything later is matched as it is appended. There is no window
//     between "look" and "subscribe".
//   - no duplicate delivery: a wake fires once (armed → fired, guarded in SQL), and its message has the idempotency key
//     `wake-<id>`; arming is idempotent by the caller's key.
//   - ordering: the message's mailbox seq is assigned in the event's transaction, so the agent reads wakes in the order
//     their events were appended to the log, interleaved correctly with other messages.
// A time wake (`at`) and a deadline on any wake are the actor's durable alarms (c.schedule.at → wakeTimer), which
// survive an engine restart; a timer that fires after the wake already fired finds it fired and does nothing.
// Each change is an event of the agent's: agent.wake_armed, agent.woken, agent.wake_cancelled (an agent that ends has
// its armed wakes cancelled in the transaction that ends it: nothing would read their message).
//
// Schedules (ADR-026 §3, Vercel Board's rules): a timer wake is the agent's own check-in, and it outlives the agent's
// turn. When the agent's attempt ends (done or failed: idle), its timers stay armed, and one that fires continues the
// idle agent as a message to it would (scope.ts txn). A recurring one (`capcomd wake --every 30m [--times N]`) fires once
// per slot: slot n is due at from + n·every, its message's id is derived from (schedule, n) (`wake-<id>-<n>`), and a
// slot that came and went while nothing ran (the engine was down) is skipped, not delivered late in a burst: only the
// latest due slot fires. A schedule ends when its agent is cancelled or reaped, or its run archived.
//
// Delivery from the mailbox into the agent: the runner hands new messages to its CLI (the supervisor's stdin, a new
// user turn), pushed by the scope's `messagesChanged` broadcast. The supervisor keeps a waiting CLI's input open (warm).
// What isn't here yet (ADR-026 phase 2, the "cold" wake): an agent whose CLI has exited, started again on the message.
import type { RawAccess } from "rivetkit/db";
import { dottedType } from "../api/envelope";
import { SCOPE_EVENT_TYPES } from "../api/legacy-events";
import { nextAction, type NextAction } from "../primitives/collaboration";
import { questionHint } from "./questions";
import { jobEndedKey, jobMessage, type EndedJob } from "../jobs/record";

export type WakeFilter =
  /** A verify, check or merge settles (or a merge parks for approval). */
  | { kind: "op"; op: string }
  /** Agents end (done, failed, cancelled): any of them, or all. */
  | { kind: "agents"; agents: string[]; mode: "any" | "all" }
  /** Any of these event types (optionally about one agent) appended after the cursor `after` (a scope event seq), about
   *  an agent in the subtree of `within` (what the arming agent may see: its parent's subtree, else its own). */
  | { kind: "events"; types: string[]; agent?: string; after: number; within?: string; workId?: string; boardAction?: NextAction }
  /** Only the time: a check-in the agent scheduled for itself. With `every` (ms), a recurring schedule whose slot 0 is due
   *  at `from` (epoch ms), at most `times` slots (null: until it ends). */
  | { kind: "timer"; every?: number; times?: number | null; from?: number }
  /** One of the agent's own background jobs ends (`job start --deadline`, `wake --job`): its result is the wake's message
   *  (the job's own message, which then comes once), and the wake's time is its fallback deadline ("still running"). */
  | { kind: "job"; job: string };

/** A job wake's filter as stored (the wakes table's `filter`, compared as text). */
export const jobFilterText = (jobId: string) => JSON.stringify({ kind: "job", job: jobId });
const JOB_ID = /^job-[A-Za-z0-9]{6,40}$/;

export interface WakeRow {
  wakeId: string; agentId: string; filter: WakeFilter; note: string | null; state: "armed" | "fired" | "cancelled";
  at: number | null; createdAt: number; firedAt: number | null; firedSeq: number | null; messageSeq: number | null; reason: string | null;
  /** A recurring schedule's next slot (0 first), and how many slots it skipped (due while nothing ran). */
  slot: number; skipped: number;
}

export const WAKES_SQL = [
  `CREATE TABLE IF NOT EXISTS wakes (
    wake_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, idem_key TEXT UNIQUE, filter TEXT NOT NULL, note TEXT,
    state TEXT NOT NULL, at INTEGER, created_at INTEGER NOT NULL, fired_at INTEGER, fired_seq INTEGER, message_seq INTEGER, reason TEXT, board_action TEXT)`,
  "CREATE INDEX IF NOT EXISTS wakes_state ON wakes (state)",
  // The event that ended each op, by op id (an op wake armed after the op ended reads it here, not by scanning the log).
  "CREATE TABLE IF NOT EXISTS op_ends (op_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, type TEXT NOT NULL)",
];

export const OP_END = new Set(["VERIFY_PASSED", "VERIFY_FAILED", "CHECK_PASSED", "CHECK_FAILED", "MERGED", "MERGE_FAILED", "MERGE_AWAITING_APPROVAL", "MERGE_DENIED"]);
const AGENT_END = new Set(["AGENT_DONE", "AGENT_FAILED", "AGENT_CANCELLED", "AGENT_REAPED"]);
const TERMINAL = new Set(["done", "failed", "cancelled"]);
/** The wakes' own events: never matched by a wake (a wake can't wake on another wake). */
const OWN = new Set(["AGENT_WAKE_ARMED", "AGENT_WOKEN", "AGENT_WAKE_CANCELLED"]);
/** Event types an events wake may name: the scope's own (by legacy or dotted name), minus the wakes'. */
const WAKEABLE = new Map<string, string>(SCOPE_EVENT_TYPES.filter((t) => !OWN.has(t)).flatMap((t) => [[t, t], [dottedType(t), t]] as [string, string][]));

/** Most a wake may be set ahead, and the default deadline of an event wake (its message then says it ran out). */
export const WAKE_MAX_MS = () => Number(process.env.CAPCOMD_WAKE_MAX_MS ?? 6 * 3600_000);

export const wakeRow = (r: any): WakeRow => ({
  wakeId: r.wake_id, agentId: r.agent_id, filter: JSON.parse(r.filter), note: r.note ?? null, state: r.state,
  at: r.at == null ? null : Number(r.at), createdAt: Number(r.created_at), firedAt: r.fired_at == null ? null : Number(r.fired_at),
  firedSeq: r.fired_seq == null ? null : Number(r.fired_seq), messageSeq: r.message_seq == null ? null : Number(r.message_seq), reason: r.reason ?? null,
  slot: Number(r.slot ?? 0), skipped: Number(r.skipped ?? 0),
});

/** Is this wake a recurring schedule (`--every`)? */
export const recurring = (f: WakeFilter): f is Extract<WakeFilter, { kind: "timer" }> & { every: number; from: number } => f.kind === "timer" && typeof f.every === "number" && f.every > 0 && typeof f.from === "number";
/** Shortest interval of a recurring schedule (CAPCOMD_SCHEDULE_MIN_MS; 1 minute). */
export const SCHEDULE_MIN_MS = () => Number(process.env.CAPCOMD_SCHEDULE_MIN_MS ?? 60_000);
/** Most slots a schedule may book. */
export const SCHEDULE_MAX_TIMES = 1000;

export const opKindOf = (op: string): "verify" | "check" | "merge" => (op.startsWith("vfy-") ? "verify" : op.startsWith("chk-") ? "check" : "merge");

/** What fired a wake: the daemon's short sentence (trusted: ids, kinds, states), and the longer detail for the agent's
 *  message (a check's failure reason: may quote agent or check output, so it never goes in an event's text). */
interface Why {
  text: string; detail?: string; by: "event" | "time" | "deadline"; hint?: string;
  /** The whole message, its key and sender instead of the wake's own (a job wake: the job's ended message). */
  message?: { body: string; key: string; from: string };
}

/** A job's record in the run's kv (src/jobs/service.ts writes it), or null. */
async function jobRecordIn(tx: RawAccess, jobId: string): Promise<(EndedJob & { state: string }) | null> {
  const r = ((await tx.execute("SELECT v FROM kv WHERE k = ? AND deleted = 0", `_jobs/${jobId}`)) as any[])[0];
  try { return r ? JSON.parse(String(r.v)) : null; } catch { return null; }
}
const jobLive = (state: string) => state === "running" || state === "stopping";

/** A job that ended, as a wake's reason: the job's own message, keyed and sent as its normal delivery is. */
function jobWhy(rec: EndedJob): Why {
  return { text: `job ${rec.jobId} ended: ${rec.state}`, by: "event", message: { body: jobMessage(rec), key: jobEndedKey(rec.jobId), from: rec.jobId } };
}

/** How an op ended, in a few words: "verify vfy-… passed", "merge mrg-… is waiting for a person's approval". */
function opWhy(op: string, type: string, data: Record<string, any> | null): Why {
  const how = type.endsWith("_PASSED") ? "passed" : type.endsWith("_FAILED") ? "failed" : type === "MERGED" ? "merged" : type === "MERGE_AWAITING_APPROVAL" ? "is waiting for a person's approval" : type === "MERGE_DENIED" ? "was denied" : "ended";
  const why = data?.checks?.reason ?? data?.reason ?? data?.text;
  return { text: `${opKindOf(op)} ${op} ${how}`, ...(typeof why === "string" && why ? { detail: why.slice(0, 500) } : {}), by: "event" };
}

/** Is `agentId` `root` or below it? Walks up its parents (a tree is shallow). */
async function inSubtree(tx: RawAccess, root: string, agentId: string): Promise<boolean> {
  let cur: string | null = agentId;
  for (let i = 0; cur && i < 64; i++) {
    if (cur === root) return true;
    const r = (await tx.execute("SELECT parent FROM agents_v2 WHERE agent_id = ?", cur)) as any[];
    cur = r.length ? (r[0].parent ?? null) : null;
  }
  return false;
}

/** What the event means for one wake: a reason to fire, or null. */
async function satisfies(tx: RawAccess, f: WakeFilter, ev: { seq: number; type: string; agentId: string | null; data: Record<string, any> }): Promise<Why | null> {
  if (f.kind === "op") {
    if (!OP_END.has(ev.type) || ev.data?.id !== f.op) return null;
    return opWhy(f.op, ev.type, ev.data);
  }
  if (f.kind === "agents") {
    if (!ev.agentId || !f.agents.includes(ev.agentId)) return null;
    // As a blocking await returns early with notices: one of them looks stuck while it waits (it still runs).
    if (ev.type === "AGENT_NOTICE") {
      const kind = typeof ev.data?.kind === "string" && /^[a-z_]{1,20}$/.test(ev.data.kind) ? ev.data.kind : "stuck";
      return { text: `${ev.agentId} looks stuck (${kind})`, by: "event", hint: `It still runs: \`capcomd inspect ${ev.agentId}\` shows why. Send it a hint, cancel it, or wait on it again (\`capcomd await ${f.agents.join(" ")} --wake\`).` };
    }
    // ADR-026 §4: as a blocking await returns on it: one of them asked a question and stopped until it is answered.
    if (ev.type === "AGENT_ASKED") return askedWhy(tx, ev.agentId, ev.data);
    if (!AGENT_END.has(ev.type)) return null;
    const rows = (await tx.execute(`SELECT agent_id, status FROM agents_v2 WHERE agent_id IN (${f.agents.map(() => "?").join(",")})`, ...f.agents)) as any[];
    return agentsWhy(f, rows, ev.agentId);
  }
  if (f.kind === "events") {
    if (f.boardAction) return null;
    if (ev.seq <= f.after || !f.types.includes(ev.type) || (f.agent && ev.agentId !== f.agent)) return null;
    if (f.workId && ev.data.taskId !== f.workId) return null;
    // Only what the agent that armed it may see (src/subagents/rpc.ts `events`: its subtree, or its parent's).
    if (f.within && (!ev.agentId || !(await inSubtree(tx, f.within, ev.agentId)))) return null;
    return { text: `${dottedType(ev.type)}${ev.agentId ? ` from ${ev.agentId}` : ""}`, by: "event" };
  }
  if (f.kind === "job") {
    if (ev.type !== "JOB_ENDED" || ev.data?.jobId !== f.job) return null;
    const rec = await jobRecordIn(tx, f.job);
    return rec && !jobLive(rec.state) ? jobWhy(rec) : null;
  }
  return null;
}

/** A question one of them asked (agent.asked's data): the daemon's line, the question in the asker's words as the detail,
 *  and how to answer it as the hint. */
async function askedWhy(tx: RawAccess, agentId: string, d: Record<string, any>): Promise<Why> {
  const qid = typeof d?.questionId === "string" ? d.questionId : "";
  // Capability profiles.propose: a profile it proposed is the user's to decide, never this agent's.
  if (d?.kind === "profile") return { text: `${agentId} proposed a profile to the user (${qid}) and stopped until they decide`, detail: typeof d?.proposal?.name === "string" ? `Profile: ${d.proposal.name}` : "", by: "event",
    hint: `Only the user decides it; ${agentId} continues by itself once they do. Wait on it again (\`capcomd await ${agentId} --wake\`), or carry on meanwhile.` };
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  const others = Array.isArray(d?.options) ? d.options.slice(s(d?.recommend) ? 1 : 0).map(s).filter(Boolean) : [];
  const detail = [s(d?.question), s(d?.recommend) ? `Recommended: ${s(d.recommend)}${s(d?.why) ? ` (${s(d.why)})` : ""}.` : "", others.length ? `${s(d?.recommend) ? "Other options" : "Its options"}: ${others.join("; ")}.` : "", s(d?.holds) ? `Waiting on this: ${s(d.holds)}.` : ""].filter(Boolean).join(" ");
  const to = typeof d?.to === "string" ? d.to : null;
  const up = to ? (((await tx.execute("SELECT parent FROM agents_v2 WHERE agent_id = ?", to)) as any[])[0]?.parent ?? null) : null;
  return { text: `${agentId} asked a question (${qid}) and stopped until it is answered`, detail: detail.slice(0, 1500).replace(/\.$/, ""), by: "event",
    hint: `${questionHint({ questionId: qid, recommend: s(d?.recommend) } as never, up)} Then wait on it again (\`capcomd await ${agentId} --wake\`).` };
}

/** The agents' end as a reason, or null while it isn't one (all: one still runs). `ended`: the agent that just ended. */
function agentsWhy(f: Extract<WakeFilter, { kind: "agents" }>, rows: any[], ended?: string): Why | null {
  const done = rows.filter((r) => TERMINAL.has(String(r.status)));
  if (f.mode === "all") {
    if (rows.length < f.agents.length || done.length < f.agents.length) return null;
    return { text: f.agents.length === 1 ? `${f.agents[0]} ended: ${done[0].status}` : `${f.agents.length} agents ended (${done.map((r) => `${r.agent_id}: ${r.status}`).join(", ")})`, by: "event" };
  }
  const first = done.find((r) => r.agent_id === ended) ?? done[0];
  return first ? { text: `${first.agent_id} ended: ${first.status}`, by: "event" } : null;
}

/** What the woken agent can do next: where the full record is (an op's agent, read from the op in the transaction). */
async function nextHint(tx: RawAccess, f: WakeFilter, why: Why): Promise<string> {
  if (f.kind === "events" && f.workId) return "Read capcomd task show " + f.workId + " before acting.";
  if (why.hint) return why.hint;
  if (f.kind === "agents") return "`capcomd status <agt>` shows each one's result.";
  if (f.kind === "job") return `Its result still comes to you as a message when it ends: nothing to arm for that. \`capcomd job output ${f.job}\` shows its output so far, \`capcomd job kill ${f.job}\` stops it, \`capcomd wake --job ${f.job} --in 20m\` sets another deadline.`;
  if (f.kind !== "op") return "";
  if (opKindOf(f.op) === "check") return `\`capcomd check --id ${f.op}\` shows its full output.`;
  const r = ((await tx.execute("SELECT data FROM ops WHERE op_id = ?", f.op)) as any[])[0];
  const d = r ? JSON.parse(String(r.data)) : {};
  const agt = typeof d.agentId === "string" ? d.agentId : typeof d.ref === "string" && d.ref.startsWith("agt-") ? d.ref : null;
  if (!agt) return "";
  return opKindOf(f.op) === "verify"
    ? `\`capcomd status ${agt}\` shows it on the agent's result (verification). When it passed: \`capcomd merge --ref ${agt} --require ${f.op} --wake\`.`
    : `\`capcomd status ${agt}\` shows it on the agent's result (merge).`;
}

/** Every wake change's event goes through this (scope.ts addEvent, which skips matching for these types). */
export type AddEvent = (tx: RawAccess, type: "AGENT_WAKE_ARMED" | "AGENT_WOKEN" | "AGENT_WAKE_CANCELLED", agentId: string, data: Record<string, unknown>, key: string) => Promise<void>;

/** The agents a transaction put a message in front of (a wake fired): the scope tells their runners after it commits. */
const WOKEN = Symbol("capcomd.woken");
export function wokenIn(tx: RawAccess): string[] { return ((tx as any)[WOKEN] as string[] | undefined) ?? []; }
const noteWoken = (tx: RawAccess, agentId: string) => { ((tx as any)[WOKEN] ??= [] as string[]).push(agentId); };

/** Agents whose attempt this transaction ends while they stay (held): an orchestrate agent whose turn ended with agents
 *  of its own still working or an op it waits on running keeps its wakes armed, and one that fires continues it. */
const HELD = Symbol("capcomd.held");
export function holdIn(tx: RawAccess, agentId: string): void { ((tx as any)[HELD] ??= [] as string[]).push(agentId); }
const isHeld = (tx: RawAccess, agentId: string) => (((tx as any)[HELD] as string[] | undefined) ?? []).includes(agentId);

/** The note of a wake capcomd armed for an agent (it ended its turn with work still going): worded as capcomd's. */
export const IMPLICIT_NOTE = "capcomd armed this when your turn ended";

/** agent.wake_armed's data: what it waits for, in the contract's terms (dotted event types). */
export function armedData(w: WakeRow): Record<string, unknown> {
  const f = w.filter;
  return {
    wakeId: w.wakeId, kind: f.kind,
    ...(f.kind === "op" ? { op: f.op, opKind: opKindOf(f.op) } : {}),
    ...(f.kind === "agents" ? { agents: f.agents, mode: f.mode } : {}),
    ...(f.kind === "events" ? { types: f.types.map(dottedType), ...(f.agent ? { agent: f.agent } : {}) } : {}),
    ...(f.kind === "job" ? { job: f.job } : {}),
    ...(recurring(f) ? { every: f.every, times: f.times ?? null } : {}),
    at: w.at, note: w.note,
  };
}

/**
 * Fire one wake (armed → fired) and put its message in the agent's mailbox, in the caller's transaction. Returns the
 * message seq, or null when it had already fired or was cancelled (a second match, a late timer: nothing happens).
 */
export async function fireWake(tx: RawAccess, w: WakeRow, why: Why, seq: number | null, addEvent: AddEvent): Promise<number | null> {
  const now = Date.now();
  // Inside the caller's transaction: the read and the update can't interleave with another fire.
  const cur = ((await tx.execute("SELECT state FROM wakes WHERE wake_id = ?", w.wakeId)) as any[])[0];
  if (!cur || cur.state !== "armed") return null;
  await tx.execute("UPDATE wakes SET state = 'fired', fired_at = ?, fired_seq = ?, reason = ? WHERE wake_id = ? AND state = 'armed'", now, seq, why.text, w.wakeId);
  // A job wake's completion is the job's own message (its key and sender): one that was already sent is the wake's.
  const key = why.message?.key ?? `wake-${w.wakeId}`;
  const dup = (await tx.execute("SELECT seq FROM messages WHERE idem_key = ?", key)) as any[];
  let m = dup.length ? Number(dup[0].seq) : 0;
  if (!m) {
    m = Number(((await tx.execute("SELECT COALESCE(MAX(seq), 0) AS m FROM messages")) as any[])[0]?.m ?? 0) + 1;
    const noted = w.note ? (w.note.startsWith(IMPLICIT_NOTE) ? `Note: ${w.note}` : `Your note when you asked for it: ${w.note}`) : "";
    const body = why.message ? [why.message.body, noted].filter(Boolean).join("\n\n")
      : [`Wake-up ${w.wakeId}: ${why.text}${why.detail ? `: ${why.detail}` : ""}.`, noted, await nextHint(tx, w.filter, why)].filter(Boolean).join("\n");
    await tx.execute("INSERT INTO messages (seq, to_agent, from_agent, body, at, idem_key, skills) VALUES (?, ?, ?, ?, ?, ?, NULL)", m, w.agentId, why.message?.from ?? `wake-${w.wakeId}`, body, now, key);
  }
  await tx.execute("UPDATE wakes SET message_seq = ? WHERE wake_id = ?", m, w.wakeId);
  await addEvent(tx, "AGENT_WOKEN", w.agentId, { wakeId: w.wakeId, kind: w.filter.kind, by: why.by, text: why.text, causeSeq: seq, messageSeq: m, armedAt: w.createdAt }, `woken-${w.wakeId}`);
  noteWoken(tx, w.agentId);
  return m;
}

/**
 * A recurring schedule's alarm, in the caller's transaction: fire the latest slot that is due (the ones before it that
 * never fired are skipped), with its message keyed by (schedule, n), and book the next. Returns the next slot's time, or
 * null when the schedule is over (its last slot fired or was missed) or wasn't armed.
 */
export async function fireSlot(tx: RawAccess, w: WakeRow, addEvent: AddEvent, now = Date.now()): Promise<number | null> {
  const f = w.filter;
  if (!recurring(f)) return null;
  const cur = ((await tx.execute("SELECT state, slot, skipped FROM wakes WHERE wake_id = ?", w.wakeId)) as any[])[0];
  if (!cur || cur.state !== "armed") return null;
  const next = Number(cur.slot ?? 0);
  // The latest slot due by now; a slot is due for one interval, then it was missed.
  const due = Math.floor((now - f.from) / f.every);
  // Not due yet: an alarm left over from a slot that already fired (the one booked when it fired comes at its time).
  if (due < next) return null;
  const times = f.times ?? null;
  const skipped = Number(cur.skipped ?? 0) + (Math.min(due, times ?? due) - next);
  if (times !== null && due >= times) {
    // Its last slot came and went while nothing ran: the schedule is over, nothing delivered late.
    await tx.execute("UPDATE wakes SET state = 'fired', fired_at = ?, slot = ?, skipped = ?, reason = ? WHERE wake_id = ? AND state = 'armed'", now, times, skipped, "its last check-in was missed", w.wakeId);
    return null;
  }
  const n = due, now2 = now;
  const key = `wake-${w.wakeId}-${n}`;
  const dup = (await tx.execute("SELECT seq FROM messages WHERE idem_key = ?", key)) as any[];
  let m = dup.length ? Number(dup[0].seq) : 0;
  const text = `its check-in time came (${n + 1}${times !== null ? ` of ${times}` : ""}, every ${everyText(f.every)})`;
  if (!m) {
    m = Number(((await tx.execute("SELECT COALESCE(MAX(seq), 0) AS m FROM messages")) as any[])[0]?.m ?? 0) + 1;
    const missed = skipped - Number(cur.skipped ?? 0);
    const body = [`Wake-up ${w.wakeId}: ${text}.`, missed > 0 ? `${missed} earlier check-in${missed === 1 ? " was" : "s were"} missed while nothing ran, and skipped.` : "",
      w.note ? `Your note when you asked for it: ${w.note}` : "", `\`capcomd wake --cancel ${w.wakeId}\` ends the schedule.`].filter(Boolean).join("\n");
    await tx.execute("INSERT INTO messages (seq, to_agent, from_agent, body, at, idem_key, skills) VALUES (?, ?, ?, ?, ?, ?, NULL)", m, w.agentId, `wake-${w.wakeId}`, body, now2, key);
  }
  const last = times !== null && n + 1 >= times;
  const at = last ? null : f.from + (n + 1) * f.every;
  await tx.execute(`UPDATE wakes SET slot = ?, skipped = ?, message_seq = ?, fired_at = ?, at = ?, state = ?, reason = ? WHERE wake_id = ?`,
    n + 1, skipped, m, now2, at ?? w.at, last ? "fired" : "armed", last ? text : null, w.wakeId);
  await addEvent(tx, "AGENT_WOKEN", w.agentId, { wakeId: w.wakeId, kind: "timer", by: "time", text, causeSeq: null, messageSeq: m, armedAt: w.createdAt, slot: n, skipped: skipped - Number(cur.skipped ?? 0) }, `woken-${w.wakeId}-${n}`);
  noteWoken(tx, w.agentId);
  return at;
}

/** An interval in a few words: "30 s", "5 min", "2 h". */
export function everyText(ms: number): string {
  if (ms % 3600_000 === 0) return `${ms / 3600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  return `${Math.round(ms / 1000)} s`;
}

/** Cancel one armed wake (its agent asked, or ended; its run was archived), with its event. False when it wasn't armed. */
export async function cancelWake(tx: RawAccess, w: WakeRow, reason: "agent" | "ended" | "archived" | "job", addEvent: AddEvent): Promise<boolean> {
  const cur = ((await tx.execute("SELECT state FROM wakes WHERE wake_id = ?", w.wakeId)) as any[])[0];
  if (!cur || cur.state !== "armed") return false;
  await tx.execute("UPDATE wakes SET state = 'cancelled', reason = ? WHERE wake_id = ? AND state = 'armed'", reason, w.wakeId);
  await addEvent(tx, "AGENT_WAKE_CANCELLED", w.agentId, { wakeId: w.wakeId, reason }, `wake-cancel-${w.wakeId}`);
  return true;
}

/**
 * Called by addEvent for every event it appends, in its transaction: index an op's end by its id, fire each armed wake
 * the event satisfies, and cancel the wakes of an agent that ended (nothing would read their message).
 */
export async function matchWakes(tx: RawAccess, ev: { continuing?: boolean; seq: number; type: string; agentId: string | null; data: Record<string, any> }, addEvent: AddEvent): Promise<number> {
  if (OWN.has(ev.type)) return 0;
  if (OP_END.has(ev.type) && typeof ev.data?.id === "string") await tx.execute("INSERT OR REPLACE INTO op_ends (op_id, seq, type) VALUES (?, ?, ?)", ev.data.id, ev.seq, ev.type);
  // Action subscriptions are matched once per board transaction. Only an
  // agent end needs to see them here for cancellation.
  const armed = (await tx.execute(AGENT_END.has(ev.type)
    ? "SELECT * FROM wakes WHERE state='armed' ORDER BY created_at,wake_id"
    : "SELECT * FROM wakes WHERE state='armed' AND board_action IS NULL ORDER BY created_at,wake_id"
  )).map(wakeRow);
  if (!armed.length) return 0;
  let n = 0;
  for (const w of armed) {
    // Explicit event subscriptions see every attempt. An agent wait follows the work across attempts.
    if (ev.continuing && w.filter.kind === "agents") continue;
    const why = await satisfies(tx, w.filter, ev);
    if (why && (await fireWake(tx, w, why, ev.seq, addEvent)) !== null) n++;
  }
  // An agent's end cancels what it waited on (nothing would read it), but not its check-ins (schedules): a turn that ended
  // idle keeps them, and one that fires continues it. Cancelled or reaped, it keeps nothing.
  const gone = ev.type === "AGENT_CANCELLED" || ev.type === "AGENT_REAPED";
  if (!ev.continuing && AGENT_END.has(ev.type) && ev.agentId) for (const w of armed) if (w.agentId === ev.agentId && (gone || w.filter.kind !== "timer") && (gone || !isHeld(tx, ev.agentId))) await cancelWake(tx, w, "ended", addEvent);
  return n;
}

/**
 * Is the wake already satisfied by what happened before it was armed? The current state, not the log: an op that is
 * no longer running (its end event by op id), agents already ended, a matching event after the cursor.
 */
export async function alreadySatisfied(tx: RawAccess, f: WakeFilter): Promise<{ why: Why; seq: number | null } | null> {
  if (f.kind === "op") {
    const r = ((await tx.execute("SELECT state, result FROM ops WHERE op_id = ?", f.op)) as any[])[0];
    if (!r || r.state === "running") return null;
    const end = ((await tx.execute("SELECT seq, type FROM op_ends WHERE op_id = ?", f.op)) as any[])[0];
    const ev = end ? ((await tx.execute("SELECT data FROM scope_events WHERE seq = ?", Number(end.seq))) as any[])[0] : null;
    if (end && ev) return { why: opWhy(f.op, String(end.type), JSON.parse(ev.data)), seq: Number(end.seq) };
    // An op that ended before its end was indexed (a run from an older daemon): its record says how.
    const type = r.state === "passed" ? `${opKindOf(f.op).toUpperCase()}_PASSED` : r.state === "merged" ? "MERGED" : r.state === "awaiting_approval" ? "MERGE_AWAITING_APPROVAL" : opKindOf(f.op) === "merge" ? "MERGE_FAILED" : `${opKindOf(f.op).toUpperCase()}_FAILED`;
    return { why: opWhy(f.op, type, r.result ? JSON.parse(r.result) : null), seq: null };
  }
  if (f.kind === "agents") {
    const rows = (await tx.execute(`SELECT agent_id, status FROM agents_v2 WHERE agent_id IN (${f.agents.map(() => "?").join(",")})`, ...f.agents)) as any[];
    const why = agentsWhy(f, rows);
    return why ? { why, seq: null } : null;
  }
  if (f.kind === "events") {
    if (f.boardAction) return null;
    if (f.workId) {
      const row = (await tx.execute("SELECT seq FROM board_history WHERE task_id=? AND seq>? ORDER BY seq LIMIT 1",f.workId,f.after))[0];
      return row ? {why:{text:"task.changed",by:"event"},seq:Number(row.seq)} : null;
    }
    const evs = (await tx.execute(`SELECT seq, type, agent_id, data FROM scope_events WHERE seq > ? AND type IN (${f.types.map(() => "?").join(",")}) ORDER BY seq`, f.after, ...f.types)) as any[];
    for (const e of evs) {
      const why = await satisfies(tx, f, { seq: Number(e.seq), type: String(e.type), agentId: e.agent_id ?? null, data: JSON.parse(e.data) });
      if (why) return { why, seq: Number(e.seq) };
    }
  }
  if (f.kind === "job") {
    // It ended before the wake was armed: its message (sent already, or sent now under the same key) is the wake's.
    const rec = await jobRecordIn(tx, f.job);
    if (rec && !jobLive(rec.state)) return { why: jobWhy(rec), seq: null };
  }
  return null;
}

/** Validate what an agent asked for (from the RPC): a filter it may hold. Event types by legacy or dotted name. */
export function parseFilter(v: any): WakeFilter {
  if (!v || typeof v !== "object") throw new Error("a wake needs a filter");
  if (v.kind === "op" && typeof v.op === "string" && /^(vfy|chk|mrg)-[A-Za-z0-9_-]{1,80}$/.test(v.op)) return { kind: "op", op: v.op };
  if (v.kind === "agents" && Array.isArray(v.agents) && v.agents.length && v.agents.length <= 50 && v.agents.every((a: unknown) => typeof a === "string" && /^agt-[A-Za-z0-9_-]{1,80}$/.test(a)))
    return { kind: "agents", agents: [...new Set<string>(v.agents)], mode: v.mode === "all" ? "all" : "any" };
  if (v.kind === "events" && Array.isArray(v.types) && v.types.length && v.types.length <= 20) {
    const types = v.types.map((t: unknown) => WAKEABLE.get(String(t)));
    if (types.some((t: string | undefined) => !t)) throw new Error(`not an event type a wake can wait for: ${v.types.filter((t: unknown) => !WAKEABLE.has(String(t))).map(String).join(", ").slice(0, 200)} (use the event's name, e.g. agent.done)`);
    if (v.boardAction !== undefined) {
      const parsed = nextAction.safeParse(v.boardAction);
      if (types.length !== 1 || types[0] !== "TASK_CHANGED" || v.workId !== undefined || !parsed.success || v.after !== 0)
        throw new Error("Invalid action subscription");
      return { kind: "events", types: ["TASK_CHANGED"], boardAction: parsed.data, after: 0 };
    }
    if (v.workId !== undefined) {
      if (types.length !== 1 || types[0] !== "TASK_CHANGED" || !/^wrk-[a-zA-Z0-9_-]{1,60}$/.test(v.workId) || !Number.isSafeInteger(v.after) || v.after < 0)
        throw new Error("Invalid task subscription");
      return {kind:"events", types:["TASK_CHANGED"], workId:v.workId, after:v.after};
    }
    return { kind: "events", types: [...new Set<string>(types)], ...(typeof v.agent === "string" && /^agt-/.test(v.agent) ? { agent: v.agent } : {}), after: Math.max(0, Number(v.after ?? 0) || 0), ...(typeof v.within === "string" ? { within: v.within } : {}) };
  }
  if (v.kind === "job" && typeof v.job === "string" && JOB_ID.test(v.job)) return { kind: "job", job: v.job };
  if (v.kind === "timer") {
    if (v.every === undefined || v.every === null) return { kind: "timer" };
    const every = Math.round(Number(v.every)), from = Math.round(Number(v.from));
    if (!(Number.isFinite(every) && every >= SCHEDULE_MIN_MS())) throw new Error(`a schedule repeats at most once every ${everyText(SCHEDULE_MIN_MS())}`);
    if (every > WAKE_MAX_MS()) throw new Error(`a schedule repeats at least every ${everyText(WAKE_MAX_MS())}`);
    if (!Number.isFinite(from)) throw new Error("a schedule needs its first time");
    const times = v.times === undefined || v.times === null ? null : Math.round(Number(v.times));
    if (times !== null && !(times >= 1 && times <= SCHEDULE_MAX_TIMES)) throw new Error(`--times is 1 to ${SCHEDULE_MAX_TIMES}`);
    return { kind: "timer", every, times, from };
  }
  throw new Error(`not a wake filter: ${JSON.stringify(v).slice(0, 200)}`);
}
