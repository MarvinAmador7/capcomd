import { withFiles, type SentFile } from "../files/store";
import type { AskedPart } from "../../packages/agent-thread/src/ask";
import { modelNote } from "../config/models";
import { notingChanges, runChanged } from "./revision";
import { dispatchBoard } from "./board-wakes";
import { countBoard } from "./board-metrics";
import { decisionKey } from "./board-transfer";
import { BOARD_SQL, boardTx, type BoardCall } from "./board-work";
import { goalState } from "../core/goal-state";
import { countStatuses, reviewAgent, reviewOp, type ReviewSnapshot } from "../core/review";
import { redactShapes } from "../agents/redact";
// ADR-016 primitives, step 1: one scope actor per run. It holds the agent tree, the
// idempotency keys and the primitive event log. Every spawn and cancel is a single
// transaction, so children limits and the budget carve can't be raced, and a crash
// either leaves the whole spawn or none of it.
import { strictEventData, type ScopeEventType } from "../api/legacy-events";
import { dottedType } from "../api/envelope";
import { eventTypeOwner } from "../../packages/plugin/src/event-type";
import { attach, inlineOrAttach } from "../api/inline-cap";
import { workspaceOf, type AgentWorkspace } from "../api/workspace";
import type { FeedRow } from "../api/feed";
import { PROFILE_WORK_MAX, workResult, type WorkRow } from "../api/profile-work";
import { RUN_REPO_KV } from "../merge/run-config";
import { sameHold, type PluginHold } from "../merge/types";
import { env as envVar } from "../utils/env";
import type { RawAccess } from "rivetkit/db";
import { actor, UserError } from "rivetkit";
import { db } from "./db";
import { traceActions } from "../utils/tracing-simple";
import { killpoint } from "../utils/killpoint";
import { ENGINE_INSTANCE } from "../utils/engine-instance";
import { startDriver } from "../primitives/drivers";
import { agentWorkflowOn } from "../utils/agent-workflow-flag";
import { changedHooks, tellCreated, tellWorked } from "../plugins/changes";
import { hooks, principalOf } from "../plugins/hooks";
import { verdictSummary } from "../plugins/gate-reviewer/review";
import { HANDBACK, REVIEW_VERDICT, REVIEW_VERDICT_2 } from "../schemas/builtin";

/**
 * ADR-022: tell connected awaiters that agents changed (status, notice), so they look again instead of polling. (With
 * CAPCOMD_AGENT_WORKFLOW=0 nobody listens: awaits poll.)
 */
function agentsChanged(c: any): void {
  try { c.broadcast("agentsChanged", { at: Date.now() }); } catch { /* no connections: nothing to tell */ }
}
/** ADR-026 §3: tell connected runners that these agents' mailboxes changed (a message, a wake fired): each one that
 *  runs one of them looks for its new messages now instead of at its next fallback poll. */
function messagesChanged(c: any, to: string[]): void {
  try { c.broadcast("messagesChanged", { at: Date.now(), to: [...new Set(to)] }); } catch { /* no connections: nothing to tell */ }
}
/** Capability events.wait (ADR-026 §3): tell connected waiters the log grew, up to `seq` (sent after the transaction that
 *  appended it committed, so a read on hearing it sees the event). Only a "look now": a waiter still reads the log. */
function eventsChanged(c: any, seq: number): void {
  try { c.broadcast("eventsChanged", { at: Date.now(), seq }); } catch { /* no connections: nothing to tell */ }
}
const APPENDED = Symbol("capcomd.scope.appended");
/** The highest seq a transaction appended to scope_events (0: none), noted by every insert into it. */
const appendedIn = (tx: RawAccess): number => ((tx as any)[APPENDED] as number | undefined) ?? 0;
const noteAppended = (tx: RawAccess, seq: number) => { (tx as any)[APPENDED] = Math.max(appendedIn(tx), seq); };
/** Tell connected awaiters that a verify or merge changed state (started, finished, parked, decided): waits on ops look again. */
function opsChanged(c: any, opId: string): void {
  try { c.broadcast("opsChanged", { at: Date.now(), opId }); } catch { /* no connections: nothing to tell */ }
}
import { stableId, available, budgetUsed, checkGrant, checkSpawn, type Grant, growRun, overBudget, profileDefaults, TERMINAL_AGENT, treeSpend, UNIT_LIMIT, UNITS, type AgentRow, type AgentStatus, type Budget, type Limits } from "../primitives/policy";
import type { AgentSpec, ProfileLayer } from "../profiles";
import type { AttachedSkill } from "../agents/skills";
import { ACTIVITY_KINDS, SETUP_PHASES, setupMayReplace, type SetupState, type StoredActivity } from "../agents/activity";
import { handoffDraft, IMAGE_MAX_BYTES, IMAGE_TYPES, threadNote, type ItemDraft } from "../../packages/agent-thread/src/index";
import { applyTitle, normalizeTitle, renameRefusal, shownTitle, type TitleBy, type TitleState } from "../primitives/agent-title";
import { blockers, casOk, claimable, DEFAULT_KV_MAX_BYTES, fence, findCycle, pickNext, valueBytes, type BoardTask } from "../primitives/board";
import { fitJobRecord } from "../jobs/record";
import { IMPLICIT_NOTE, WAKES_SQL, jobFilterText, WAKE_MAX_MS, alreadySatisfied, armedData, cancelWake, fireSlot, fireWake, holdIn, matchWakes, parseFilter, recurring, wakeRow, wokenIn, type AddEvent, type WakeRow } from "./wakes";
import { parseOwn, ASK_LIMITS, PROPOSAL_OPTIONS, QUESTIONS_SQL, QUESTION_PROPOSAL_COLUMNS, answerMessage, proposalMessage, proposalQuestion, type StoredProposal, askedState, askedData, heldUp, isPerson, openQuestion, type QuestionFile, parseAsk, parseWhyHolds, questionItem, questionMessage, questionRow, recordAnswer, withdrawQuestions, type AddEvent as QuestionEvent, type AskedState, type QuestionRow } from "./questions";

function rowToTask(r: any): BoardTask & { key: string | null; createdAt: number; updatedAt: number } {
  return {
    taskId: r.task_id as string, title: r.title as string, data: r.data ? JSON.parse(r.data) : null, status: r.status,
    holder: (r.holder as string | null) ?? null, epoch: Number(r.epoch), leaseUntil: Number(r.lease_until ?? 0),
    result: r.result ? JSON.parse(r.result) : null, key: (r.idem_key as string | null) ?? null,
    after: r.after_ids ? (JSON.parse(r.after_ids) as string[]) : [],
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
  };
}
export type ScopeTask = ReturnType<typeof rowToTask>;
const kvRow = (r: any) => ({ k: r.k as string, value: JSON.parse(r.v), version: Number(r.version), deleted: Number(r.deleted ?? 0) === 1, writer: (r.writer as string | null) ?? null, updatedAt: Number(r.updated_at) });
const KV_MAX_BYTES = Number(process.env.CAPCOMD_KV_MAX_BYTES ?? DEFAULT_KV_MAX_BYTES);

/** Columns added after a table first shipped: add them if missing (existing scope actors). */
async function addColumn(db: any, table: string, col: string, decl: string) {
  const cols = await db.execute(`PRAGMA table_info(${table})`);
  if (!cols.some((c: any) => c.name === col)) await db.execute(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
}
/** An image a tool returned, stored as an attachment (base64 body, media type `<mime>;base64`). */
export type ThreadAttachment = { id: string; sha256: string; bytes: number; mime: string; base64: string };

/** Write one thread item (a new rev only): a fresh seq on every write, its position kept from its first. */
async function putItemTx(tx: RawAccess, agentId: string, it: ItemDraft): Promise<number | null> {
  const prev = (await tx.execute("SELECT rev, ord, agent_id FROM agent_items WHERE id = ?", it.id)) as any[];
  if (prev.length && (Number(prev[0].rev) >= it.rev || prev[0].agent_id !== agentId)) return null;
  const seq = Number(((await tx.execute("SELECT COALESCE(MAX(seq), 0) AS m FROM agent_items")) as any[])[0].m) + 1;
  const body = JSON.stringify(redactShapes(it));
  await tx.execute("INSERT OR REPLACE INTO agent_items (id, agent_id, seq, ord, rev, at, body, internal) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    it.id, agentId, seq, prev.length ? Number(prev[0].ord) : seq, it.rev, Date.parse(it.at) || Date.now(), body, it.internal ? 1 : 0);
  return seq;
}

/**
 * ADR-026 §4 and §1 (the thread is the record): a question's item in its asker's thread, at the question's current
 * state (open, passed up, answered, withdrawn; each change a new rev of the same item), and one in the thread of every
 * other agent it concerns, at the same state: each agent it was asked of (its parent, then each one it was passed up
 * to), an agent that answered it (or whose answer a person's replaced), and, once it is the user's, the asker's root
 * agent (the thread the user reads). One item per (thread, question); another agent's is placed when the question
 * reached it. In the caller's transaction. `replaces`: whose answer a person's answer replaced.
 */
async function putQuestionItemTx(tx: RawAccess, questionId: string | null, o: { replaces?: string | null } = {}): Promise<void> {
  if (!questionId) return;
  const r = (await tx.execute("SELECT * FROM questions WHERE question_id = ?", questionId)) as any[];
  if (!r.length) return;
  const q = questionRow(r[0]);
  const prevOf = async (id: string) => ((await tx.execute("SELECT rev, at FROM agent_items WHERE id = ?", id)) as any[])[0] as { rev: number; at: number } | undefined;
  const mine = await prevOf(`itm-${q.agentId}-question-${q.questionId}`);
  await putItemTx(tx, q.agentId, questionItem(q, { rev: mine ? Number(mine.rev) + 1 : 1, replaces: o.replaces ?? null }));
  const holders = new Set<string>([...q.passed, ...(q.to ? [q.to] : [])]);
  for (const a of [q.state === "answered" ? q.answeredBy : null, o.replaces ?? null]) if (a && a.startsWith("agt-")) holders.add(a);
  if (!q.to) { const root = await rootOf(tx, q.agentId); if (root) holders.add(root); }
  holders.delete(q.agentId);
  const first = q.passed[0] ?? q.to;
  for (const h of holders) {
    const prev = await prevOf(`itm-${h}-asked-${q.questionId}`);
    const at = prev ? Number(prev.at) : h === first ? q.askedAt : Date.now();
    await putItemTx(tx, h, questionItem(q, { rev: prev ? Number(prev.rev) + 1 : 1, replaces: o.replaces ?? null, holder: h, at }));
  }
}

/** The top of an agent's tree (the run's root agent it descends from; itself when it has no parent). */
async function rootOf(tx: RawAccess, agentId: string): Promise<string | null> {
  let cur = agentId;
  for (let i = 0; i < 64; i++) {
    const r = (await tx.execute("SELECT parent FROM agents_v2 WHERE agent_id = ?", cur)) as any[];
    if (!r.length) return null;
    if (!r[0].parent) return cur;
    cur = r[0].parent;
  }
  return cur;
}

/** A stored thread item as the routes serve it. */
function itemRow(r: any) {
  const it = JSON.parse(r.body as string);
  // tool.diff came later: a row written before it reads as no diff.
  if (it.tool && !("diff" in it.tool)) it.tool.diff = null;
  // internal came later too: a row written before it is no bookkeeping.
  return { ...it, seq: Number(r.seq), order: Number(r.ord), agentId: r.agent_id as string, internal: Number(r.internal ?? 0) === 1 };
}

/**
 * A finished child's hand-back card for its parent's thread. A reviewer declares no summary (its final message is its
 * verdict): its card is the verdict, `{"passed", "reasons"}` on its result, never a bare "Finished.". A typed hand-back
 * (ADR-026 §7, `result.typed`) goes on the card as its fields: handback@1 as `child.handback`, review-verdict's
 * findings on the verdict.
 */
export function handoffOf(parent: string, child: string, status: string, result: Record<string, unknown>, epoch = 1, replyTo: string | null = parent): ItemDraft {
  const s = (x: unknown) => (typeof x === "string" ? x : "");
  const typed = result.typed && typeof result.typed === "object" ? (result.typed as { schema?: unknown; value?: any }) : null;
  const v = result.verdict as { passed?: unknown; reasons?: unknown } | null | undefined;
  const findings = (typed?.schema === REVIEW_VERDICT || typed?.schema === REVIEW_VERDICT_2) && Array.isArray(typed.value?.findings) ? { findings: typed.value.findings as unknown[] } : {};
  const verdict = v && typeof v === "object" && typeof v.passed === "boolean"
    ? { passed: v.passed, reasons: Array.isArray(v.reasons) ? v.reasons.filter((r): r is string => typeof r === "string") : [], ...findings } : null;
  // A reviewer that ended without a verdict says so (its gate fails closed on it).
  const fallback = status !== "done" ? "Failed." : "verdict" in result && !verdict ? "Finished without a verdict." : "Finished.";
  // A reviewer's summary is its verdict restated (verdictSummary): the card shows the verdict itself, not both.
  const declared = verdict && s(result.summary) === verdictSummary(verdict) ? "" : s(result.summary);
  const summary = declared || s(result.report) || s(result.error) || (verdict ? "" : fallback);
  const artifacts = Array.isArray(result.artifacts) ? result.artifacts.filter((a: any) => a && typeof a.ref === "string").map((a: any) => ({ name: s(a.name), ref: s(a.ref) })) : [];
  const handback = typed?.schema === HANDBACK ? typed.value : null;
  return handoffDraft({ id: perEpoch(`itm-${parent}-handoff-${child}`, epoch), at: Date.now(), child: { agentId: child, status, ...(replyTo ? { replyTo } : {}), ...(s(result.say).trim() ? { say: s(result.say) } : {}) }, summary, verdict, handback, artifacts });
}

export type KvEntry = ReturnType<typeof kvRow>;

/** Replay a keyed write: same key + same params returns the recorded result; other params = conflict. */
async function replay(tx: any, key: string | undefined, hash: string): Promise<Record<string, unknown> | null> {
  if (!key) return null;
  const r = await tx.execute("SELECT params_hash, result FROM idem WHERE idem_key = ?", key);
  if (!r.length) return null;
  if (r[0].params_hash !== hash) fail("conflict", `key ${key} was already used with different parameters`);
  return { ...JSON.parse(r[0].result), replayed: true };
}
async function remember(tx: any, key: string | undefined, kind: string, hash: string, result: Record<string, unknown>) {
  if (key) await tx.execute("INSERT INTO idem (idem_key, kind, params_hash, result, at) VALUES (?, ?, ?, ?, ?)", key, kind, hash, JSON.stringify(result), Date.now());
}

const fail = (code: string, message: string): never => { throw new UserError(message, { code }); };
/** A setup activity's phase and bytes as stored: a known phase, whole non-negative byte counts; null otherwise. */
function cleanSetup(s: unknown): SetupState | null {
  const o = s && typeof s === "object" ? s as Record<string, unknown> : null;
  if (!o || !(SETUP_PHASES as readonly string[]).includes(String(o.phase))) return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
  const bytes = n(o.bytes), total = n(o.total);
  return { phase: o.phase as SetupState["phase"], ...(bytes !== null ? { bytes } : {}), ...(total !== null ? { total } : {}) };
}
/** A message row's attached skills ([{name, content}] JSON, or NULL). */
const skillsOf = (v: unknown): AttachedSkill[] => { try { return v ? (JSON.parse(String(v)) as AttachedSkill[]) : []; } catch { return []; } };

/** ADR-019 §2: why a running agent looks stuck ("idle", "spinning", "failing"; "dead" is derived, never stored). */
export interface AgentNotice { kind: string; detail: string; at: number }

// Both the full view and an agent review use the same interpretation of a turn.
// A review never needs its contract, task, budget, credentials or drive environment.
function reviewFields(r: any) {
  return {
    agentId: r.agent_id as string,
    parent: (r.parent as string | null) ?? null,
    status: r.status as AgentStatus,
    result: r.result ? JSON.parse(r.result) : null,
    /** Attempt number, counting from 1. */
    epoch: Number(r.epoch ?? 1),
    /** ADR-019 §3, latest checkpoint of the workspace. */
    checkpoint: r.checkpoint ? (JSON.parse(r.checkpoint as string) as { ref: string; sha: string; at: number; reason: string; files: number }) : null,
    /** An orchestrate agent whose attempt ended (done) with a wake kept armed, because agents of its own were still
     *  working or an op it waits on was running (finish): not finished, it continues when the wake fires. Derived from
     *  its armed wakes (listAgents, getAgent), so a row read any other way says false. */
    held: r.status === "done" && Number(r.armed_wakes ?? 0) > 0,
  };
}

function rowToAgent(r: any) {
  return {
    ...reviewFields(r),
    runId: r.run_id as string,
    depth: Number(r.depth),
    profile: (r.profile as string | null) ?? null,
    ref: (r.ref as string | null) ?? null,
    spec: r.spec ? (JSON.parse(r.spec) as AgentSpec | Record<string, unknown>) : null,
    limits: JSON.parse(r.limits) as Limits,
    task: r.task as string,
    contract: r.contract ? JSON.parse(r.contract) : null,
    budget: JSON.parse(r.budget) as Budget,
    spent: JSON.parse(r.spent ?? "{}") as Budget,
    key: (r.idem_key as string | null) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    driver: (r.driver as string | null) ?? null,
    driverUntil: Number(r.driver_until ?? 0),
    heartbeatAt: Number(r.heartbeat_at ?? 0),
    heartbeatNote: (r.heartbeat_note as string | null) ?? null,
    /** Paused until (ms epoch) when its provider gave a reset time; 0 = until `resume`. */
    pausedUntil: Number(r.paused_until ?? 0),
    /** ADR-019 §2: the agent looks stuck (idle, spinning, failing) while it runs; cleared when it doesn't. */
    notice: r.notice ? (JSON.parse(r.notice as string) as AgentNotice) : null,
    /** ADR-019 §4: when it was last given more budget (0: never). */
    grantedAt: Number(r.granted_at ?? 0),
    /** What it is doing now, as the daemon classified its events (src/agents/activity.ts); not an event, kept on the row. */
    activity: r.activity ? (JSON.parse(r.activity as string) as StoredActivity) : null,
    /** Where it works (harness.v1 Agent.workspace), fixed at spawn; null when the run had no repository (or the row predates it). */
    workspace: r.workspace ? (JSON.parse(r.workspace as string) as AgentWorkspace) : null,
    /** Who asked this running agent to pause (`requestPause`): its runner stops it, keeps its work and pauses it. */
    pauseRequested: (r.pause_requested as string | null) ?? null,
    /** ADR-022: how it is driven (CAPCOMD_SPAWN_EXEC, CAPCOMD_SCRIPT_*, driver timings), as its spawner's env had it. */
    driveEnv: r.drive_env ? (JSON.parse(r.drive_env as string) as Record<string, string>) : null,
    /** Its title (capability agents.title): the user's, the latest agent-set one, the rename counts; null: nobody named it. */
    titleState: r.title ? (JSON.parse(r.title as string) as TitleState) : null,
    /** ADR-024 §2.4: the version of its profile it was spawned with and the layer that profile came from (harness.v1
     *  Agent.profileVersion, profileSource); null without a profile (a fake agent, CAPCOMD_AGENT=claude-code) or on a
     *  row that predates them. */
    profileVersion: r.profile_version == null ? null : Number(r.profile_version),
    profileSource: (r.profile_source as ProfileLayer | null) ?? null,
    /** Capability profiles.avatar: its profile's `identity.avatar.seed` at spawn (harness.v1 Agent.avatarSeed); null when
     *  it set none, or on a row that predates it. */
    avatarSeed: (r.avatar_seed as string | null) ?? null,
    /** The parts its profile chose for that face at spawn (Agent.avatarParts). */
    avatarParts: r.avatar_parts ? (JSON.parse(String(r.avatar_parts)) as Record<string, string>) : null,
    /** ADR-026 §1: what it had spent when its current attempt began (its earlier attempts'); its spend is this plus what
     *  this attempt's runner reports. Null on its first attempt (and rows from before it). */
    spentBase: r.spent_base ? (JSON.parse(r.spent_base as string) as Budget) : null,
    /** ADR-026 §1: a message woke it into its current attempt (agent.continued): when, by whom, from which message, and
     *  how its last attempt had ended. Null when its current attempt is its first, or a resume. */
    continued: r.continued ? (JSON.parse(r.continued as string) as Continued) : null,
    /** Capability agents.messages.model: a model/effort change a message asked for while it worked, applied when its
     *  current attempt ends (its next one runs with it). */
    nextTurn: r.next_turn ? (JSON.parse(r.next_turn as string) as NextTurn) : null,
    /** ADR-026 §4: the question it asked and stopped on, while nobody has answered it (harness.v1 Agent.asked). */
    asked: r.asked ? (JSON.parse(r.asked as string) as AskedState) : null,
  };
}
export type ScopeAgent = ReturnType<typeof rowToAgent>;
/** The wakes an agent still has armed that wait for something (not its own check-ins): what makes an ended agent `held`. */
const ARMED_WAKES = "(SELECT COUNT(*) FROM wakes w WHERE w.agent_id = a.agent_id AND w.state = 'armed' AND w.filter NOT LIKE '{\"kind\":\"timer\"%') AS armed_wakes";
/** How a message woke an idle agent into a new attempt (agents_v2.continued). */
export type Continued = {
  epoch: number; at: number; by: string; seq: number; from: "done" | "failed" | "cancelled";
  /** What woke it was an answer to something it asked: who it was working for when it asked, and still is. */
  asker?: string | null;
};
/** A model or effort a message asked for (capability agents.messages.model). */
export type NextTurn = { model: string | null; effort: string | null; swap?: AgentSwap; seq: number; by: string };
/** Capability agents.messages.provider: another agent program takes the thread over, as sendToAgent checked it can. */
export type AgentSwap = { provider: string; kind: string; auth: string };
/** The spec an agent goes on with. Another provider's model and effort mean nothing to the new one: its own, or the ones
 *  asked for. `switched` marks its saved session as the earlier provider's (src/agents/continue.ts). */
function nextSpec(spec: Record<string, unknown>, next: NextTurn, at: number): Record<string, unknown> {
  const own = { ...spec, ...(next.model ? { model: next.model } : {}), ...(next.effort ? { effort: next.effort } : {}) };
  if (!next.swap) return own;
  if (!next.model) delete (own as { model?: unknown }).model;
  if (!next.effort) delete (own as { effort?: unknown }).effort;
  return { ...own, ...next.swap, switched: { from: spec.provider ?? null, at } };
}

/** An idempotency key for an agent's change that can happen once per attempt (its start, end, cancel): the first
 *  attempt's keys are as before, a later attempt's carry its epoch. */
const perEpoch = (base: string, epoch: number) => (epoch > 1 ? `${base}-e${epoch}` : base);
const addSpent = (a: Budget | null, b: Budget): Budget => {
  if (!a) return b;
  const out: Budget = { ...a };
  for (const u of UNITS) if (b[u] !== undefined) out[u] = Math.round(((a[u] ?? 0) + b[u]!) * 1e6) / 1e6;
  return out;
};
/** Whether the run is archived (scope_meta archived): read-only, its agents take no messages until it is restored. */
async function archivedOf(db: any): Promise<{ at: number; by: string } | null> {
  const r = await db.execute("SELECT v FROM scope_meta WHERE k = 'archived'");
  return r.length ? (JSON.parse(r[0]!.v as string) as { at: number; by: string }) : null;
}
export const ARCHIVED_HINT = "restore to continue";

/**
 * ADR-026 §1, at the end of an attempt (in finish's transaction): messages its CLI never took (sent while the attempt was
 * ending, held back for a model change, or never read by a CLI that reads none while it runs) start its next attempt
 * now, unless the run is archived. True when it continued.
 */
async function continueIfUnread(tx: RawAccess, agentId: string): Promise<boolean> {
  const next = await pendingContinuation(tx, agentId);
  if (!next) return false;
  await continueTx(tx, next.agent, next.message);
  return true;
}

/** Decide against the same delivery cursor that will supply the next attempt's first message. */
async function pendingContinuation(tx: RawAccess, agentId: string) {
  const [row] = await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", agentId) as any[];
  if (!row || !TERMINAL_AGENT.has(row.status) || (await archivedOf(tx))) return null;
  const [first] = await tx.execute("SELECT seq, from_agent FROM messages WHERE to_agent = ? AND seq > ? AND quiet = 0 ORDER BY seq LIMIT 1", agentId, Number(row.delivered_seq ?? 0)) as any[];
  return first ? { agent: rowToAgent(row), message: { by: String(first.from_agent), seq: Number(first.seq) } } : null;
}

/** What an orchestrate agent that ended its turn has still going: its agents that work, the ops it waits on, the wakes it left armed. */
export interface HeldWork { kids: string[]; ops: string[]; armed: number }
const isOrchestrate = (a: Pick<ScopeAgent, "spec">) => (a.spec as { toolMode?: string } | null)?.toolMode === "orchestrate";

/**
 * ADR-026 §1, §3: does an orchestrate agent whose attempt just ended still have work going? Agents of its own that
 * haven't ended (a reviewer a verify started counts: it is its child), or a verify, merge or check of its subtree (or
 * one it asked for) that runs. It is then not done: it waits, and a wake continues it. A wake it armed on nothing that
 * runs holds nothing. null: nothing is going, it finished.
 */
async function heldWork(tx: RawAccess, a: ScopeAgent): Promise<HeldWork | null> {
  const rows = (await tx.execute("SELECT * FROM agents_v2")) as any[];
  const sub = new Set<string>();
  for (let grew = true; grew; ) { grew = false; for (const r of rows) if (r.parent && (r.parent === a.agentId || sub.has(r.parent)) && !sub.has(r.agent_id)) { sub.add(r.agent_id); grew = true; } }
  // A child that asked a question has stopped, waiting for its answer (its question reached this agent as a message).
  const kids = rows.filter((r) => r.parent === a.agentId && !TERMINAL_AGENT.has(String(r.status)) && !r.asked && !answersOther(rowToAgent(r))).map((r) => String(r.agent_id));
  const ops: string[] = [];
  for (const o of (await tx.execute("SELECT op_id, data FROM ops WHERE state = 'running'")) as any[]) {
    let d: Record<string, any> = {};
    try { d = JSON.parse(String(o.data)); } catch { /* unreadable: not attributable */ }
    if (d.askedBy === a.agentId || (typeof d.agentId === "string" && sub.has(d.agentId)) || (typeof d.askedBy === "string" && sub.has(d.askedBy))) ops.push(String(o.op_id));
  }
  const armed = Number(((await tx.execute(`SELECT COUNT(*) AS n FROM wakes w WHERE w.agent_id = ? AND w.state = 'armed' AND w.filter NOT LIKE '{"kind":"timer"%'`, a.agentId)) as any[])[0]?.n ?? 0);
  // A wake alone (one it forgot, on nothing that still runs) holds nothing: it is cancelled as the agent ends.
  return kids.length || ops.length ? { kids, ops, armed } : null;
}

/** The thread line for a held agent: it says what it waits on, in capcomd's words. */
function heldNote(h: HeldWork): string {
  const part = [h.kids.length ? `${h.kids.length} agent${h.kids.length === 1 ? "" : "s"} still working (${h.kids.slice(0, 4).join(", ")}${h.kids.length > 4 ? ", …" : ""})` : "", h.ops.length ? `${h.ops.join(", ")} still running` : ""].filter(Boolean);
  return `Its turn ended with ${part.length ? part.join(" and ") : "a wake it armed pending"}, so it isn't finished: it continues when ${h.armed ? "what it waits for" : "one of them"} ends.`;
}

/** The wakes capcomd arms for a held agent that armed none: one on its working agents (any), one per running op. In the caller's transaction. */
async function armImplicit(tx: RawAccess, a: ScopeAgent, h: HeldWork): Promise<Array<{ wakeId: string; at: number }>> {
  const out: Array<{ wakeId: string; at: number }> = [];
  const now = Date.now(), at = now + WAKE_MAX_MS();
  const filters: Array<{ tag: string; filter: Record<string, unknown>; note: string }> = [];
  if (h.kids.length) filters.push({ tag: "agents", filter: { kind: "agents", agents: h.kids.slice(0, 50), mode: "any" }, note: `${IMPLICIT_NOTE} while ${h.kids.length} of your agents were still working: this wakes you when one ends` });
  for (const op of h.ops.slice(0, 5)) filters.push({ tag: op, filter: { kind: "op", op }, note: `${IMPLICIT_NOTE} while ${op} was still running: this wakes you when it ends` });
  for (const f of filters) {
    const key = `implicit:${a.epoch}:${f.tag}`;
    const wakeId = stableId("job", `${a.agentId}:wake`, key).replace(/^job-/, "wk-");
    await tx.execute("INSERT OR IGNORE INTO wakes (wake_id, agent_id, idem_key, filter, note, state, at, created_at) VALUES (?, ?, ?, ?, ?, 'armed', ?, ?)", wakeId, a.agentId, key, JSON.stringify(parseFilter(f.filter)), f.note, at, now);
    const w = wakeRow(((await tx.execute("SELECT * FROM wakes WHERE wake_id = ?", wakeId)) as any[])[0]);
    await addEvent(tx, "AGENT_WAKE_ARMED", a.agentId, armedData(w), `wake-armed-${wakeId}`);
    out.push({ wakeId, at });
  }
  return out;
}

/** The result of an agent's last finished attempt (its last agent.done / agent.failed), for a continued attempt's prompt. */
function lastResultOf(rows: any[]): Record<string, unknown> | null {
  try { return rows.length ? ((JSON.parse(String(rows[0].data)) as { result?: Record<string, unknown> }).result ?? null) : null; } catch { return null; }
}

/** A quiet daemon-written line in an agent's thread (item kind `note`): a model change, a session rebuilt from the thread. */
function noteDraft(id: string, text: string): ItemDraft {
  return threadNote({ id, at: Date.now(), text });
}

/**
 * ADR-026 §1: an idle agent (its last attempt done, failed or cancelled) continues: its next attempt (epoch), running
 * now, picks up its thread with the message `seq` as its first turn. Its earlier spend stays (spent_base), its declared
 * result of the last attempt is cleared (the new attempt declares its own), and a model/effort the message asked for is
 * applied to its spec. In the caller's transaction. Returns the new epoch.
 */
async function continueTx(tx: RawAccess, a: ScopeAgent, o: { by: string; seq: number; next?: NextTurn | null }): Promise<number> {
  const epoch = a.epoch + 1, now = Date.now();
  const from = a.status as Continued["from"];
  const next = o.next ?? a.nextTurn;
  const spec = next && a.spec ? nextSpec(a.spec as Record<string, unknown>, next, now) : a.spec;
  // An answer it asked for is nobody's question to it: without this, two agents that agree thank each other for ever.
  const [sender] = await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", o.by) as any[];
  const answer = !!sender && askerOf(rowToAgent(sender)) === a.agentId;
  const continued: Continued = { epoch, at: now, by: o.by, seq: o.seq, from, ...(answer ? { asker: askerOf(a) === o.by ? a.parent : askerOf(a) } : {}) };
  await tx.execute(`UPDATE agents_v2 SET status = 'running', epoch = ?, spent_base = ?, continued = ?, next_turn = NULL, spec = ?, result = NULL, notice = NULL,
    activity = NULL, paused_until = NULL, pause_requested = NULL, driver = NULL, driver_until = 0, heartbeat_at = ?, updated_at = ? WHERE agent_id = ?`,
    epoch, JSON.stringify(a.spent ?? {}), JSON.stringify(continued), spec ? JSON.stringify(spec) : null, now, now, a.agentId);
  // Its last attempt's declared result (`capcomd result`) isn't this attempt's.
  await tx.execute("UPDATE kv SET deleted = 1, version = version + 1, updated_at = ? WHERE k = ? AND deleted = 0", now, `_result/${a.agentId}`);
  // A planner that goes on isn't stopped: the run's reason (goal_stopped) was for its last attempt's end.
  await tx.execute("DELETE FROM scope_meta WHERE k = 'goal_stopped'");
  // Nor is a run a person stopped and then went on with: it takes new agents again (a reviewer is one). Only a person
  // reopens it: word from an agent stopped with it must not.
  if (isPerson(o.by)) await tx.execute("DELETE FROM scope_meta WHERE k = 'ended' AND json_extract(v, '$.state') = 'cancelled'");
  await addEvent(tx, "AGENT_CONTINUED", a.agentId, { epoch, from, by: o.by, messageSeq: o.seq }, `continue-${a.agentId}-e${epoch}`);
  return epoch;
}


/** What a message carries (scope.sendMessage). `answers`: it answers that question (ADR-026 §4: an approval decided with
 *  an answer, `capcomd answer`), with the answer and note as recorded; without it, a plain message from a person or an
 *  ancestor to an agent that asked is its answer. */
type SendParams = { to: string; from: string; body: string; key?: string; skills?: AttachedSkill[]; model?: string | null; effort?: string | null; swap?: AgentSwap; answers?: { questionId: string; answer: string; note: string | null }; files?: SentFile[]; internal?: boolean; quiet?: boolean; tagged?: Tagged[] };

/**
 * Append a message to an agent's mailbox, with its MESSAGE_SENT event, in the caller's transaction. Returns its seq.
 * `internal` (ADR-026 §7 bookkeeping): a message the daemon writes to carry something the thread already shows, a
 * question delivered to its addressee or an answer to its asker (the `question` item says both): the agent reads it as
 * any other, but clients leave it out of the thread unless they show bookkeeping, and a rebuilt conversation skips it.
 */
async function putMessageTx(tx: RawAccess, params: { to: string; from: string; body: string; key?: string | null; skills?: AttachedSkill[]; files?: SentFile[]; nextTurn?: { model: string | null; effort: string | null } | null; internal?: boolean; quiet?: boolean; tagged?: Tagged[] }): Promise<number> {
  const seq = Number(((await tx.execute("SELECT COALESCE(MAX(seq), 0) AS m FROM messages")) as any[])[0]!.m) + 1;
  const skills = (params.skills ?? []).map((s) => ({ name: String(s.name), content: String(s.content), ...(s.folder ? { folder: String(s.folder) } : {}) }));
  await tx.execute("INSERT INTO messages (seq, to_agent, from_agent, body, at, idem_key, skills, next_turn, internal, quiet, tagged, files) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", seq, params.to, params.from, params.body, Date.now(), params.key ?? null, skills.length ? JSON.stringify(skills) : null, params.nextTurn ? JSON.stringify(params.nextTurn) : null, params.internal ? 1 : 0, params.quiet ? 1 : 0, params.tagged?.length ? JSON.stringify(params.tagged) : null, params.files?.length ? JSON.stringify(params.files) : null);
  // 64 KB inline cap: longer bodies are stored in full as an attachment and the event carries a pointer.
  const inl = inlineOrAttach(redactShapes(params.body));
  if (inl.attachment) await tx.execute("INSERT OR IGNORE INTO attachments (id, sha256, bytes, media_type, body, at) VALUES (?, ?, ?, ?, ?, ?)", inl.attachment.id, inl.attachment.sha256, inl.attachment.bytes, inl.attachment.mediaType, inl.body, Date.now());
  // The skills' names only: their SKILL.md goes to the agent (inbox, live delivery), not into the event log.
  await addEvent(tx, "MESSAGE_SENT", params.from, { to: params.to, seq, bytes: params.body.length, text: inl.text, attachment: inl.attachment, skills: skills.map((s) => s.name), ...(params.files?.length ? { files: params.files } : {}), ...(params.internal ? { internal: true } : {}), ...(params.tagged?.length ? { tagged: params.tagged } : {}) }, `msg-${seq}`);
  return seq;
}

/** Someone of the team a message was written to by name (`@Alba …`). */
export interface Tagged { agentId: string; name: string }
/**
 * What an agent reads of a quiet message: something said in its thread that wasn't for it (the user wrote to one of its
 * team, who answered them). It never wakes the agent: it is read with the next message that is for it.
 */
function bodyOf(m: { body: string; quiet?: unknown; tagged?: unknown; files?: unknown }): string {
  const body = withFiles(m.body, m.files ? (JSON.parse(String(m.files)) as SentFile[]) : null);
  if (!Number(m.quiet)) return body;
  const to = m.tagged ? (JSON.parse(String(m.tagged)) as Tagged[]).map((x) => `${x.name} (${x.agentId})`).join(" and ") : "";
  return `[capcomd: for you to know, already taken care of; don't answer or repeat it]\n${to ? `The user wrote to ${to}, who answers them: ` : ""}${body}`;
}
/** Who started the attempt an agent is in: who gave it its task, or whose message continued it. Its reply is for them. */
export function askerOf(a: Pick<ScopeAgent, "parent" | "contract" | "continued" | "epoch">): string | null {
  if (a.continued?.epoch === a.epoch && a.continued.asker !== undefined) return a.continued.asker;
  if (a.continued?.epoch === a.epoch && !/^(wake-|job-|capcomd)/.test(a.continued.by)) return isPerson(a.continued.by) ? "operator" : a.continued.by;
  return (a.contract as { direct?: unknown } | null)?.direct === true ? "operator" : a.parent;
}
/** Is it answering someone other than its parent (the user, or a teammate)? Its parent then neither waits for it nor owns it. */
export const answersOther = (a: Pick<ScopeAgent, "parent" | "contract" | "continued" | "epoch">): boolean => !!a.parent && askerOf(a) !== a.parent;

/** Is `who` an ancestor of `agentId` (its parent, or further up)? */
async function isAncestor(tx: RawAccess, who: string, agentId: string): Promise<boolean> {
  let cur: string | null = agentId;
  for (let i = 0; cur && i < 64; i++) {
    const r = (await tx.execute("SELECT parent FROM agents_v2 WHERE agent_id = ?", cur)) as any[];
    cur = r.length ? (r[0].parent ?? null) : null;
    if (cur === who) return true;
  }
  return false;
}

/**
 * ADR-026 §4: tell a question's addressee (an agent), in the caller's transaction, right after agent.asked (or the pass up)
 * was appended. A wake it armed on the asker already fired on agent.asked (its message carries the question); otherwise
 * the question goes to its mailbox, and an idle addressee continues to read it. "none" | "told" | "continued".
 */
async function tellAddressee(tx: RawAccess, q: QuestionRow, to: string, passedFrom: string | null): Promise<"none" | "told" | "continued"> {
  const key = passedFrom ? `ask-${q.questionId}-${to}` : `ask-${q.questionId}`;
  const ev = ((await tx.execute("SELECT seq FROM scope_events WHERE idem_key = ?", `ask-${q.questionId}`)) as any[])[0];
  if (!passedFrom && ev && ((await tx.execute("SELECT 1 FROM wakes WHERE agent_id = ? AND fired_seq = ?", to, Number(ev.seq))) as any[]).length) return "none";
  if (((await tx.execute("SELECT 1 FROM messages WHERE idem_key = ?", key)) as any[]).length) return "none";
  const up = ((await tx.execute("SELECT parent FROM agents_v2 WHERE agent_id = ?", to)) as any[])[0]?.parent ?? null;
  // Bookkeeping: the question's item in the addressee's thread is what shows it there (ADR-026 §7).
  await putMessageTx(tx, { to, from: q.agentId, body: questionMessage(q, { up, passedFrom }), key, internal: true });
  return (await continueIfUnread(tx, to)) ? "continued" : "told";
}

/**
 * scope.sendMessage: append a message (idempotent by key). An idle agent continues with it as its next attempt; a model or
 * effort change is applied (or queued for a working agent); and a message that answers a question records the answer
 * (ADR-026 §4: `answers`, or a plain message from a person or an ancestor to an agent that asked).
 */
async function sendImpl(c: any, params: SendParams): Promise<{ seq: number; replayed?: true; continued?: true; epoch?: number; answered?: string }> {
  if (params.key) { const r = await c.db.execute("SELECT seq FROM messages WHERE idem_key = ?", params.key); if (r.length) return { seq: Number(r[0]!.seq), replayed: true }; }
  let seq = 0;
  let continued: number | null = null;
  let answered: string | null = null;
  await txn(c, async (tx: RawAccess) => {
    if (await archivedOf(tx)) fail("archived", `run ${runIdOf(c) ?? ""} is archived · ${ARCHIVED_HINT}`.replace("run  is", "this run is"));
    const row = ((await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.to)) as any[])[0];
    const target = row ? rowToAgent(row) : null;
    const next = ((await tx.execute("SELECT COALESCE(MAX(seq), 0) AS m FROM messages")) as any[])[0];
    const change: NextTurn | null = target && (params.model || params.effort || params.swap) ? { model: params.model ?? null, effort: params.effort ?? null, ...(params.swap ? { swap: params.swap } : {}), seq: Number(next!.m) + 1, by: params.from } : null;
    seq = await putMessageTx(tx, { to: params.to, from: params.from, body: params.body, key: params.key ?? null, ...(params.skills ? { skills: params.skills } : {}), ...(params.files ? { files: params.files } : {}), nextTurn: change ? { model: change.model, effort: change.effort } : null, internal: params.internal, quiet: params.quiet, tagged: params.tagged });
    if (!target || params.quiet) return;
    // ADR-026 §4: the answer to its question (§9.4: a plain message from a person or an ancestor is its answer).
    if (params.answers) {
      const q = questionRow(((await tx.execute("SELECT * FROM questions WHERE question_id = ?", params.answers.questionId)) as any[])[0]);
      const { replaces } = await recordAnswer(tx, q, { by: params.from, answer: params.answers.answer, note: params.answers.note, seq }, addEvent as QuestionEvent);
      await putQuestionItemTx(tx, q.questionId, { replaces });
      answered = q.questionId;
    } else {
      const q = await openQuestion(tx, target.agentId);
      // A profile proposal is answered only by Create or Decline (capability profiles.propose), never by a message.
      if (q && q.kind !== "profile" && (isPerson(params.from) || (await isAncestor(tx, params.from, target.agentId)))) {
        const { replaces } = await recordAnswer(tx, q, { by: params.from, answer: params.body.replace(/\s+/g, " ").trim(), note: null, seq }, addEvent as QuestionEvent);
        await putQuestionItemTx(tx, q.questionId, { replaces });
        answered = q.questionId;
      }
    }
    const idle = TERMINAL_AGENT.has(target.status);
    if (change) {
      const spec = (target.spec ?? {}) as { provider?: unknown; model?: unknown; effort?: unknown };
      const previous = { model: typeof spec.model === "string" ? spec.model : null, effort: typeof spec.effort === "string" ? spec.effort : null };
      if (!idle) await tx.execute("UPDATE agents_v2 SET next_turn = ? WHERE agent_id = ?", JSON.stringify(change), target.agentId);
      await addEvent(tx, "AGENT_MODEL_CHANGED", target.agentId, { model: change.model, effort: change.effort, ...(change.swap ? { provider: change.swap.provider, previousProvider: typeof spec.provider === "string" ? spec.provider : null } : {}), previous, by: params.from, messageSeq: seq, applied: idle }, `model-${target.agentId}-${seq}`);
      await putItemTx(tx, target.agentId, noteDraft(`itm-${target.agentId}-model-${seq}`, modelNote(change)));
    }
    if (idle) continued = await continueTx(tx, target, { by: params.from, seq, next: change });
  }, { name: "scopeSend" });
  messagesChanged(c, [params.to]);
  if (continued !== null || answered) agentsChanged(c);
  if (continued !== null) await startDriver(runIdOf(c) ?? "", params.to).catch(() => {});
  return { seq, ...(continued !== null ? { continued: true, epoch: continued } : {}), ...(answered ? { answered } : {}) } as { seq: number; continued?: true; epoch?: number; answered?: string };
}

/**
 * An agent answered someone other than its parent. The card in its parent's thread is the answer the user reads. A teammate
 * who asked gets it as a message; the parent only reads of it with its next turn, unless there is work to land or it
 * failed: then it is woken, since only it verifies and merges. Returns whom it told.
 */
async function replyTx(tx: RawAccess, a: ScopeAgent, params: { status: string; result: Record<string, unknown> }): Promise<string[]> {
  const asker = askerOf(a)!, s = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  const said = s(params.result.summary) || s(params.result.report) || s(params.result.error) || "(nothing)";
  const who = a.profile ?? a.agentId, peer = asker !== "operator";
  // Its commit may have landed already: it only answered then, and there is nothing to merge.
  const commit = s(params.result.commit);
  const ops = commit ? ((await tx.execute("SELECT * FROM ops WHERE kind IN ('verify', 'merge')")) as any[]).map(opRow) : [];
  const landed = ops.some((m) => m.kind === "merge" && m.state === "merged" && m.data.agentId === a.agentId && ops.some((v) => v.id === m.data.require && v.result?.commit === commit));
  const work = !!commit && !landed, told: string[] = [];
  const key = perEpoch(`reply-${a.agentId}`, a.epoch);
  if (peer) {
    // It may have answered with a message already: this is then for them to know, and wakes nobody.
    const [sent] = await tx.execute("SELECT 1 AS n FROM messages WHERE from_agent = ? AND to_agent = ? AND internal = 0 AND at >= ? LIMIT 1", a.agentId, asker, a.continued?.at ?? 0) as any[];
    await putMessageTx(tx, { to: asker, from: a.agentId, body: `${who} answered you: ${said}`, key: `${key}-asker`, internal: true, quiet: !!sent });
    await continueIfUnread(tx, asker);
    told.push(asker);
  }
  const asked = peer ? "a teammate" : "the user";
  const body = work && params.status === "done"
    ? `${who} finished what ${asked} asked of them directly, and the user has read their answer: don't repeat it. Their change isn't on the goal branch yet: verify and merge it (\`${a.agentId}\`). They said: ${said}`
    : params.status === "done" ? `${who} answered ${asked}: ${said}` : `${who} couldn't do what ${asked} asked of them directly: ${said}`;
  await putMessageTx(tx, { to: a.parent!, from: a.agentId, body, key, internal: true, quiet: params.status === "done" && !work });
  await continueIfUnread(tx, a.parent!);
  told.push(a.parent!);
  return told;
}

/** After a transaction that told a question's addressee: start its driver when the message continued it (it was idle). */
async function continueAddressee(c: any, to: string): Promise<void> {
  const r = ((await c.db.execute("SELECT status, driver FROM agents_v2 WHERE agent_id = ?", to)) as any[])[0];
  if (r && r.status === "running" && !r.driver) await startDriver(runIdOf(c) ?? "", to).catch(() => {});
}

function opRow(r: any) {
  return {
    id: r.op_id as string, kind: r.kind as "verify" | "merge" | "check", paramsHash: r.params_hash as string, state: r.state as string,
    data: JSON.parse(r.data) as Record<string, any>, result: r.result ? (JSON.parse(r.result) as Record<string, any>) : null,
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
  };
}
export type ScopeOp = ReturnType<typeof opRow>;
/** The agent an op's events are about: the one whose work it verifies or merges; for a check, the one it checks, else
 *  the agent that asked for it (an in-VM check of a branch). */
function opAgent(kind: string, data: Record<string, unknown>): string | null {
  const a = typeof data.agentId === "string" ? data.agentId : null;
  return kind === "check" ? a ?? (typeof data.askedBy === "string" ? data.askedBy : null) : a;
}
/** How a run ended by itself (scope.endRun), not by its agents ending. */
export type RunEnd = { state: "failed" | "cancelled"; reason: string | null; by: string | null; at: number };

/** The run's goal branch (ops GOAL_KV, written by `run new --goal-branch`), read inside a transaction. */
async function goalOf(tx: any): Promise<{ branch: string; base: string } | null> {
  const r = await tx.execute("SELECT v, deleted FROM kv WHERE k = '_goal'");
  if (!r.length || Number(r[0]!.deleted) === 1) return null;
  const v = JSON.parse(r[0]!.v as string);
  return typeof v?.branch === "string" && typeof v?.base === "string" ? { branch: v.branch, base: v.base } : null;
}
/**
 * The run's planner agent, when it has one: `capcomd run` with a planner (src/recipes/planner-agent.ts) records it under
 * `_planner` before spawning it. A run without one is driven from outside (an MCP driver, the CLI): its root agents are
 * workers, and its goal is ready when the driver says so (goalDone), never when one of them finishes.
 */
async function plannerOf(tx: any, runId: string | null): Promise<string | null> {
  const r = await tx.execute("SELECT v, deleted FROM kv WHERE k = '_planner'");
  if (r.length && Number(r[0]!.deleted) !== 1) {
    const v = JSON.parse(r[0]!.v as string);
    if (typeof v?.agentId === "string") return v.agentId;
  }
  // Runs from before the record (and a driver that spawns its own planner with --key planner): the top-level agent
  // spawned with the key "planner", which is how `capcomd run` has always spawned its planner, when there is one.
  if (!runId) return null;
  const id = stableId("agt", `${runId}\0operator`, "planner");
  return (await tx.execute("SELECT agent_id FROM agents_v2 WHERE agent_id = ? AND parent IS NULL", id)).length ? id : null;
}
const runIdOf = (c: any): string | null => (Array.isArray(c?.key) && typeof c.key[0] === "string" ? c.key[0] : null);
/** What the user chose for a ready goal branch (scope_meta goal_decision): a pull request, or keeping the branch. */
export type GoalDecision = { choice: "pull_request" | "keep"; by: string; at: number; pr?: { number: number; url: string | null } };
/** The goal branch as getScope reports it: the branch, when its planner finished (`ready`), and the user's choice. */
export type GoalState = {
  branch: string; base: string;
  /** Ready: its planner finished (plannerId), or, in a run without one, its driver declared it done (by, summary). */
  ready: { at: number; plannerId: string | null; by?: string; summary?: string | null } | null;
  decision: GoalDecision | null;
  /** Why the run is stopped when its planner ended without the goal being ready (a sentence the daemon wrote); null otherwise.
   *  plannerId null: a driver's run it marked done with nothing landed on the goal branch. */
  stopped?: { at: number; plannerId: string | null; reason: string; talked?: true } | null;
  /** The run's planner agent (null: a driver's run, whose root agents are workers). Absent on records from older daemons. */
  planner?: string | null;
};

/** What the process that created a run knew of where it ran (`run new`, src/primitives/ops.ts), kept with the run so
 *  the daemon's observers can record it (observe-runs-index, observe-traces: src/plugins/observe.ts). */
export type RunOrigin = {
  cwd: string; repo: string | null; traceDir: string; goalBranch?: string;
  /** The runs index that process lists runs from (its CAPCOMD_RUNS_INDEX, else its home's), so the run is listed where
   *  it would have written it itself. */
  index?: string;
};

/** The run's title as its planner set it (`capcomd title --run`, scope_meta run_title), with its rename counts. */
export type RunAgentTitle = { title: string; setBy: string; at: number; count: number; last: Record<string, number> };

/** agent.titled: what an agent's title change records (by "cleared": the user cleared theirs; `title` is then the one shown). */
function titledEvent(agentId: string, title: string | null, by: TitleBy | "cleared", setBy: string, ch: { shown: boolean; titleSource: string | null }) {
  return { agentId, title, by, setBy, shown: ch.shown, titleSource: ch.titleSource };
}

/** recordStep: an agent's step history (agent.step) keeps at most this many; later steps are dropped. */
export const STEPS_MAX = 500;

/** The idempotency key of the next of a repeatable change (a merge parked again, approved again): `base` the first time,
 *  then `base-2`, `base-3`… The caller's state check (running, awaiting_approval) keeps a replay from adding one. */
async function nthKey(tx: any, base: string): Promise<string> {
  const n = Number((await tx.execute("SELECT COUNT(*) AS n FROM scope_events WHERE idem_key = ? OR idem_key LIKE ?", base, `${base}-%`))[0]?.n ?? 0);
  return n ? `${base}-${n + 1}` : base;
}

async function addEvent(tx: any, type: ScopeEventType, agentId: string | null, data: Record<string, unknown>, idemKey: string, opts?: { continuing: boolean }) {
  // harness.v1 §6.2: the published payload schemas are open, but the daemon emits only declared fields.
  const chk = strictEventData(dottedType(type), data);
  if (!chk.ok) {
    if (process.env.NODE_ENV === "test" || process.env.CAPCOMD_STRICT_EVENTS === "1") throw new Error(`event ${type} payload: ${chk.error}`);
    console.warn(`capcomd: event ${type} payload does not match its schema: ${chk.error}`);
  }
  const dup = await tx.execute("SELECT seq FROM scope_events WHERE idem_key = ?", idemKey);
  if (dup.length) return;
  const last = await tx.execute("SELECT COALESCE(MAX(seq), 0) AS s FROM scope_events");
  const seq = Number(last[0]?.s ?? 0) + 1;
  await tx.execute(
    "INSERT INTO scope_events (seq, at, type, agent_id, data, idem_key) VALUES (?, ?, ?, ?, ?, ?)",
    seq, Date.now(), type, agentId, JSON.stringify(data), idemKey
  );
  noteAppended(tx, seq);
  // ADR-026 §3: every armed wake this event satisfies fires in this same transaction (src/actors/wakes.ts).
  await matchWakes(tx, { seq, type, agentId, data: data as Record<string, any>, continuing: opts?.continuing }, addEvent as AddEvent);
  // ADR-026 §4: a cancelled agent's question is withdrawn (nobody would read its answer as one).
  if ((type === "AGENT_CANCELLED" || type === "AGENT_REAPED") && agentId) await putQuestionItemTx(tx, await withdrawQuestions(tx, agentId, "cancelled", addEvent as QuestionEvent));
}

/**
 * A scope transaction (c.db.transaction), after which the runners of the agents a wake woke in it are told their
 * mailbox changed (ADR-026 §3 push delivery): a wake fires in whatever transaction appends the event it waits on. Every
 * append to the event log is made in one, so its commit is where events.wait's waiters hear of it (eventsChanged).
 */
async function txn(c: any, fn: (tx: RawAccess) => Promise<unknown>, opts?: { name: string }): Promise<void> {
  let woken: string[] = [];
  let appended = 0;
  const continued: string[] = [];
  await c.db.transaction(async (tx: RawAccess) => {
    await fn(tx);
    woken = wokenIn(tx);
    // ADR-026 §3 schedules: a check-in that fires for an idle agent (its turn ended, its CLI gone) continues it, as a
    // message to it would.
    for (const id of new Set(woken)) if (await continueIfUnread(tx, id)) continued.push(id);
    appended = appendedIn(tx);
  }, opts);
  // Before anyone is told: who hears of it reads the run as it is now.
  runChanged(runIdOf(c));
  if (appended) eventsChanged(c, appended);
  if (woken.length) messagesChanged(c, woken);
  if (continued.length) {
    agentsChanged(c);
    for (const id of continued) await startDriver(runIdOf(c) ?? "", id).catch(() => {});
  }
}

function findPath(edges: Map<string, string[]>, from: string, to: string, seen = new Set<string>()): string[] | null {
  if (from === to) return [to];
  if (seen.has(from)) return null;
  seen.add(from);
  for (const n of edges.get(from) ?? []) { const p = findPath(edges, n, to, seen); if (p) return [from, ...p]; }
  return null;
}

/**
 * A finished parent's live children are orphans (ADR-017). Policy from the parent's contract
 * `orphans`: "reap" (default: cancel each orphan subtree) or "adopt" (re-parent to the nearest
 * live ancestor, or the run's top level). Drivers see the cancel and tear the VMs down.
 */
async function reapOrphans(c: any, parent: ScopeAgent): Promise<{ reaped: string[]; adopted: string[] }> {
  const all: ScopeAgent[] = (await c.db.execute("SELECT * FROM agents_v2")).map(rowToAgent);
  // A child that asked a question (ADR-026 §4) has stopped, waiting for its answer, even while its runner is still
  // ending its turn (its status not yet `done`): it's no orphan to reap, as it isn't once its turn has ended. Its
  // question stays open for whoever it is addressed to now (the user, when it was passed up).
  // Nor is one the user or a teammate wrote to: it answers them, whatever its leader does.
  const kids = all.filter((a) => a.parent === parent.agentId && !TERMINAL_AGENT.has(a.status) && !a.asked && !answersOther(a));
  const out = { reaped: [] as string[], adopted: [] as string[] };
  if (!kids.length) return out;
  const policy = parent.contract?.orphans === "adopt" ? "adopt" : "reap";
  const byId = new Map(all.map((a) => [a.agentId, a]));
  let heir: string | null = parent.parent;
  while (heir && TERMINAL_AGENT.has(byId.get(heir)?.status ?? "done")) heir = byId.get(heir)?.parent ?? null;
  const children = new Map<string, ScopeAgent[]>();
  for (const a of all) if (a.parent) children.set(a.parent, [...(children.get(a.parent) ?? []), a]);
  for (const k of kids) {
    if (policy === "adopt") {
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("UPDATE agents_v2 SET parent = ?, updated_at = ? WHERE agent_id = ?", heir, Date.now(), k.agentId);
        await addEvent(tx, "AGENT_ADOPTED", k.agentId, { from: parent.agentId, to: heir }, `adopt-${k.agentId}-${parent.agentId}`);
      }, { name: "scopeAdopt" });
      out.adopted.push(k.agentId);
      continue;
    }
    const order: ScopeAgent[] = [];
    const walk = (a: ScopeAgent) => { order.push(a); for (const g of children.get(a.agentId) ?? []) walk(g); };
    walk(k);
    for (const a of order) {
      if (TERMINAL_AGENT.has(a.status)) continue;
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("UPDATE agents_v2 SET status = 'cancelled', driver = NULL, driver_until = 0, updated_at = ? WHERE agent_id = ? AND status NOT IN ('done','failed','cancelled')", Date.now(), a.agentId);
        await addEvent(tx, "AGENT_REAPED", a.agentId, { orphanOf: parent.agentId, parentStatus: parent.status === "running" ? "finished" : parent.status }, perEpoch(`reap-${a.agentId}`, a.epoch));
      }, { name: "scopeReap" });
      out.reaped.push(a.agentId);
    }
  }
  return out;
}

/** An agent and its descendants (or every agent of the run when agentId is omitted), target first. */
async function preorder(c: { db: RawAccess }, agentId?: string): Promise<ScopeAgent[]> {
  const all: ScopeAgent[] = (await c.db.execute("SELECT * FROM agents_v2")).map(rowToAgent);
  const kids = new Map<string | null, ScopeAgent[]>();
  for (const a of all) kids.set(a.parent, [...(kids.get(a.parent) ?? []), a]);
  let targets: ScopeAgent[];
  if (agentId) {
    const t = all.find((a) => a.agentId === agentId);
    if (!t) fail("not_found", `agent ${agentId} not found`);
    targets = [t!];
  } else targets = kids.get(null) ?? [];
  const order: ScopeAgent[] = [];
  const walk = (a: ScopeAgent) => { order.push(a); for (const k of kids.get(a.agentId) ?? []) walk(k); };
  targets.forEach(walk);
  return order;
}

async function resumeAgent(c: { db: RawAccess }, agentId: string, by?: string) {
  const r = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", agentId);
  if (!r.length) fail("not_found", `agent ${agentId} not found`);
  const a = rowToAgent(r[0]);
  if (a.status !== "paused") return { changed: false, agent: a };
  await txn(c, async (tx: RawAccess) => {
    await tx.execute("UPDATE agents_v2 SET status = 'running', epoch = ?, paused_until = NULL, pause_requested = NULL, result = NULL, activity = NULL, heartbeat_at = ?, updated_at = ? WHERE agent_id = ? AND status = 'paused'",
      a.epoch + 1, Date.now(), Date.now(), agentId);
    await addEvent(tx, "AGENT_RESUMED", agentId, { epoch: a.epoch + 1, by: by ?? null }, `resume-${agentId}-e${a.epoch + 1}`);
  }, { name: "scopeResume" });
  return { changed: true, agent: rowToAgent((await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", agentId))[0]) };
}

export const scopeActor = actor({
  db: db({
    onMigrate: async (database) => {
      await database.execute(`CREATE TABLE IF NOT EXISTS scope_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
      await database.execute(`
        CREATE TABLE IF NOT EXISTS agents_v2 (
          agent_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, parent TEXT, depth INTEGER NOT NULL,
          profile TEXT, ref TEXT, spec TEXT, limits TEXT NOT NULL, task TEXT NOT NULL, contract TEXT,
          status TEXT NOT NULL, budget TEXT NOT NULL, spent TEXT NOT NULL DEFAULT '{}',
          result TEXT, idem_key TEXT UNIQUE, params_hash TEXT NOT NULL,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, driver TEXT, driver_until INTEGER
        )`);
      await database.execute(`
        CREATE TABLE IF NOT EXISTS ops (
          op_id TEXT PRIMARY KEY, kind TEXT NOT NULL, params_hash TEXT NOT NULL, state TEXT NOT NULL,
          data TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        )`);
      await database.execute(`
        CREATE TABLE IF NOT EXISTS board_tasks (
          task_id TEXT PRIMARY KEY, title TEXT NOT NULL, data TEXT, status TEXT NOT NULL, holder TEXT,
          epoch INTEGER NOT NULL DEFAULT 0, lease_until INTEGER, result TEXT, idem_key TEXT UNIQUE,
          params_hash TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        )`);
      await database.execute(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, version INTEGER NOT NULL, writer TEXT, updated_at INTEGER NOT NULL)`);
      await database.execute("CREATE INDEX IF NOT EXISTS agents_by_parent ON agents_v2(parent,agent_id)");
      for (const sql of BOARD_SQL) await database.execute(sql);
      await addColumn(database, "board_tasks", "after_ids", "TEXT");
      await addColumn(database, "kv", "deleted", "INTEGER NOT NULL DEFAULT 0");
      // ADR-017: agent heartbeats, await edges (deadlock detection), token revocation, mailbox, logs.
      await addColumn(database, "agents_v2", "heartbeat_at", "INTEGER");
      await addColumn(database, "agents_v2", "heartbeat_note", "TEXT");
      await addColumn(database, "agents_v2", "epoch", "INTEGER NOT NULL DEFAULT 1");
      await addColumn(database, "agents_v2", "paused_until", "INTEGER");
      await addColumn(database, "agents_v2", "checkpoint", "TEXT");
      await addColumn(database, "agents_v2", "notice", "TEXT");
      await addColumn(database, "agents_v2", "granted_at", "INTEGER");
      await addColumn(database, "agents_v2", "activity", "TEXT");
      await addColumn(database, "agents_v2", "workspace", "TEXT");
      await addColumn(database, "agents_v2", "pause_requested", "TEXT");
      await addColumn(database, "agents_v2", "drive_env", "TEXT");
      await addColumn(database, "agents_v2", "title", "TEXT");
      await addColumn(database, "agents_v2", "profile_version", "INTEGER");
      await addColumn(database, "agents_v2", "profile_source", "TEXT");
      // Capability profiles.avatar: its profile's identity.avatar.seed at spawn.
      await addColumn(database, "agents_v2", "avatar_seed", "TEXT");
      await addColumn(database, "agents_v2", "avatar_parts", "TEXT");
      await database.execute(`CREATE TABLE IF NOT EXISTS awaits (waiter TEXT NOT NULL, target TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (waiter, target))`);
      await database.execute(`CREATE TABLE IF NOT EXISTS revoked (jti TEXT PRIMARY KEY, reason TEXT, at INTEGER NOT NULL)`);
      await database.execute(`CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, to_agent TEXT NOT NULL, from_agent TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, idem_key TEXT UNIQUE)`);
      await database.execute("CREATE INDEX IF NOT EXISTS messages_recipient_seq ON messages(to_agent, seq)");
      // Skills the sender attached ([{name, content}] JSON): the agent reads each SKILL.md with the message.
      await addColumn(database, "messages", "skills", "TEXT");
      await database.execute(`CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, media_type TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL)`);
      await database.execute(`CREATE TABLE IF NOT EXISTS agent_logs (seq INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, at INTEGER NOT NULL, stream TEXT NOT NULL, line TEXT NOT NULL)`);
      // harness.v1 thread items (packages/agent-thread): one row per item, rewritten on each rev; seq is the run-wide
      // cursor (advanced by every write), ord its position in the thread (fixed at creation).
      await database.execute(`CREATE TABLE IF NOT EXISTS agent_items (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, seq INTEGER NOT NULL UNIQUE, ord INTEGER NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL)`);
      await database.execute(`CREATE INDEX IF NOT EXISTS agent_items_agent_seq ON agent_items (agent_id, seq)`);
      // The thread's newest items first (GET …/thread/tail): by position, not by write.
      await database.execute(`CREATE INDEX IF NOT EXISTS agent_items_agent_ord ON agent_items (agent_id, ord)`);
      // ADR-026 §7: 1 for an agent's bookkeeping (the item's `internal`), which the thread routes leave out unless asked.
      await addColumn(database, "agent_items", "internal", "INTEGER NOT NULL DEFAULT 0");
      await database.execute(`CREATE TABLE IF NOT EXISTS idem (idem_key TEXT PRIMARY KEY, kind TEXT NOT NULL, params_hash TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL)`);
      await database.execute(`
        CREATE TABLE IF NOT EXISTS scope_events (
          seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, type TEXT NOT NULL, agent_id TEXT,
          data TEXT NOT NULL, idem_key TEXT NOT NULL UNIQUE
        )`);
      // recordStep counts an agent's steps on every write (the STEPS_MAX cap).
      await database.execute(`CREATE INDEX IF NOT EXISTS scope_events_agent_type ON scope_events (agent_id, type)`);
      // A plugin's own events (plugin.<name>.<event>, recordPluginEvent) carry the plugin's entity and sentence.
      await addColumn(database, "scope_events", "entity", "TEXT");
      await addColumn(database, "scope_events", "text", "TEXT");
      // ADR-026 §3: durable wake subscriptions, and the ops' ends by op id (src/actors/wakes.ts).
      for (const q of WAKES_SQL) await database.execute(q);
      await addColumn(database, "wakes", "board_action", "TEXT");
      await database.execute("CREATE INDEX IF NOT EXISTS wake_board ON wakes(state,board_action,created_at,wake_id)");
      // ADR-026 §3: the last message seq the agent's CLI took (its supervisor said it), across attempts: a new attempt
      // never hands it a message again.
      await addColumn(database, "agents_v2", "delivered_seq", "INTEGER");
      // ADR-026 §1: an idle agent continues as a new attempt: its earlier attempts' spend, what woke it, and a model or
      // effort change queued for its next attempt (capability agents.messages.model), on the agent and its message.
      await addColumn(database, "agents_v2", "spent_base", "TEXT");
      await addColumn(database, "agents_v2", "continued", "TEXT");
      await addColumn(database, "agents_v2", "next_turn", "TEXT");
      await addColumn(database, "messages", "next_turn", "TEXT");
      // ADR-026 §7: 1 for a message that is bookkeeping (a question delivered, an answer worded by capcomd).
      await addColumn(database, "messages", "internal", "INTEGER NOT NULL DEFAULT 0");
      await addColumn(database, "messages", "quiet", "INTEGER NOT NULL DEFAULT 0");
      await addColumn(database, "messages", "tagged", "TEXT");
      await addColumn(database, "messages", "files", "TEXT");
      // ADR-026 §4: ask and stop: the questions agents asked, and the open one on its agent (Agent.asked).
      for (const q of QUESTIONS_SQL) await database.execute(q);
      await addColumn(database, "agents_v2", "asked", "TEXT");
      // Capability profiles.propose: a proposal is a row of the same table (kind profile, its proposal as JSON).
      for (const [col, type] of QUESTION_PROPOSAL_COLUMNS) await addColumn(database, "questions", col, type);
      // ADR-026 §3 schedules: a recurring check-in's next slot (0 first) and the slots it skipped.
      await addColumn(database, "wakes", "slot", "INTEGER NOT NULL DEFAULT 0");
      await addColumn(database, "wakes", "skipped", "INTEGER NOT NULL DEFAULT 0");
    },
  }),

  // Plugins hear what each action changed (the `*.changed` hooks, src/plugins/changes.ts) only while one listens.
  actions: notingChanges(changedHooks({
  ...traceActions("scope", {
    async init(c, params: { runId: string; budget: Budget; label?: string; goal?: string; files?: SentFile[]; skills?: string[]; paramsHash: string }) {
      const have = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'init'");
      if (have.length) {
        const prev = JSON.parse(have[0]!.v as string);
        if (prev.paramsHash !== params.paramsHash) fail("conflict", `run ${params.runId} already exists with different parameters (budget ${JSON.stringify(prev.budget)})`);
        return { runId: params.runId, created: false, budget: prev.budget as Budget };
      }
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("INSERT OR IGNORE INTO scope_meta (k, v) VALUES ('init', ?)", JSON.stringify({ budget: params.budget, label: params.label ?? null, ...(params.goal ? { goal: params.goal } : {}), ...(params.files?.length ? { files: params.files } : {}), ...(params.skills?.length ? { skills: params.skills } : {}), paramsHash: params.paramsHash, createdAt: Date.now() }));
        await addEvent(tx, "RUN_NEW", null, { budget: params.budget, label: params.label ?? null, ...(params.goal ? { goal: params.goal.slice(0, 65536) } : {}) }, `run-new`);
      }, { name: "scopeInit" });
      return { runId: params.runId, created: true, budget: params.budget };
    },

    /**
     * `run new` finished creating the run (src/primitives/ops.ts runNew, its last step): what its process knew of where
     * it ran is kept, once, and the daemon's plugins are told the run was created (`run.changed` `created`, plugin API
     * §6.6.4). A run whose `run new` failed partway gets here only when a retry of that call finishes it, so it isn't
     * told as created (nor listed) before. Every call that finishes a run calls it; only the first is kept and told.
     */
    async setOrigin(c, params: { origin: RunOrigin }) {
      const have = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'init'");
      if (!have.length) fail("not_found", `run ${runIdOf(c)} has no scope`);
      // The insert says whether this call kept it: two calls at once (a retry while the first is still finishing) both
      // get past any read before it, and only one may tell.
      const kept = await c.db.execute("INSERT OR IGNORE INTO scope_meta (k, v) VALUES ('origin', ?) RETURNING k", JSON.stringify(params.origin));
      if (!kept.length) return { recorded: false };
      const meta = JSON.parse(have[0]!.v as string);
      tellCreated(runIdOf(c), { label: meta.label ?? null, goal: meta.goal ?? null, createdAt: meta.createdAt ?? null });
      return { recorded: true };
    },

    /** Where and how the run was created (`run new`'s process: its folder, repository, trace directory, goal branch),
     *  with its label and creation time; null until `run new` finished it (setOrigin), and for a run from before
     *  capcomd kept it. */
    async getOrigin(c, _p: Record<string, never>): Promise<(RunOrigin & { label: string | null; createdAt: number }) | null> {
      const rows = (await c.db.execute("SELECT k, v FROM scope_meta WHERE k IN ('init', 'origin')")) as Array<{ k: string; v: string }>;
      const init = rows.find((r) => r.k === "init"), origin = rows.find((r) => r.k === "origin");
      if (!init || !origin) return null;
      const meta = JSON.parse(init.v);
      return { ...(JSON.parse(origin.v) as RunOrigin), label: (meta.label as string | null) ?? null, createdAt: meta.createdAt as number };
    },

    async getScope(c, _p: Record<string, never>) {
      const have = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'init'");
      if (!have.length) return null;
      const meta = JSON.parse(have[0]!.v as string);
      const all: ScopeAgent[] = (await c.db.execute("SELECT * FROM agents_v2")).map(rowToAgent);
      const tree = treeSpend(all);
      const spent: Budget = {};
      for (const u of UNITS) {
        const sp = all.reduce((x, a) => x + (a.spent[u] ?? 0), 0);
        if (sp) spent[u] = Math.round(sp * 1e6) / 1e6;
      }
      const unallocated = available(meta.budget, {}, all.filter((a) => !a.parent).map((a) => ({ ...a, tree: tree.get(a.agentId) })));
      const ended = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'ended'");
      const g = await goalOf(c.db);
      const meta2 = g ? await c.db.execute("SELECT k, v FROM scope_meta WHERE k IN ('goal_ready', 'goal_decision', 'goal_stopped')") : [];
      const pick = (k: string) => { const row = meta2.find((x: any) => x.k === k); return row ? JSON.parse(row.v as string) : null; };
      const goalBranch: GoalState | null = g ? { ...g, ready: pick("goal_ready"), decision: pick("goal_decision"), stopped: pick("goal_stopped"), planner: await plannerOf(c.db, runIdOf(c)) } : null;
      const rt = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'run_title'");
      const agentTitle = rt.length ? (({ title, setBy, at }: RunAgentTitle) => ({ title, setBy, at }))(JSON.parse(rt[0]!.v as string) as RunAgentTitle) : null;
      return { budget: meta.budget as Budget, label: meta.label as string | null, goal: (meta.goal as string | undefined) ?? null, ...(meta.files ? { files: meta.files as SentFile[] } : {}), ...(meta.skills ? { skills: meta.skills as string[] } : {}), createdAt: meta.createdAt as number, spent, unallocated,
        ended: ended.length ? (JSON.parse(ended[0]!.v as string) as RunEnd) : null, goalBranch, agentTitle, archived: await archivedOf(c.db) };
    },

    /**
     * Capability runs.archive: the run becomes read-only (its agents take no messages) until it is restored. Refused
     * while an agent of it is still pending, running or paused (stop the run first). Idempotent.
     */
    async archive(c, params: { by: string }) {
      let out: { changed: boolean; archived: { at: number; by: string } | null } = { changed: false, archived: null };
      await txn(c, async (tx: RawAccess) => {
        if (!(await tx.execute("SELECT 1 FROM scope_meta WHERE k = 'init'")).length) fail("not_found", "run not found");
        const had = await archivedOf(tx);
        if (had) { out = { changed: false, archived: had }; return; }
        const live = (await tx.execute("SELECT agent_id FROM agents_v2 WHERE status NOT IN ('done','failed','cancelled')")) as any[];
        if (live.length) fail("conflict", `${live.length === 1 ? `agent ${live[0].agent_id} is` : `${live.length} agents are`} still working: stop the run before archiving it`);
        const a = { at: Date.now(), by: params.by };
        await tx.execute("INSERT OR REPLACE INTO scope_meta (k, v) VALUES ('archived', ?)", JSON.stringify(a));
        await addEvent(tx, "RUN_ARCHIVED", null, { by: params.by }, `archive-${a.at}`);
        // ADR-026 §3: its idle agents' schedules end with it (an archived run takes no messages, a check-in included).
        for (const w of ((await tx.execute("SELECT * FROM wakes WHERE state = 'armed'")) as any[]).map(wakeRow)) await cancelWake(tx, w, "archived", addEvent as AddEvent);
        out = { changed: true, archived: a };
      }, { name: "scopeArchive" });
      if (out.changed) agentsChanged(c);
      return out;
    },
    /** Capability runs.archive: an archived run takes messages again (each agent is idle, as it was). Idempotent. */
    async restore(c, params: { by: string }) {
      let changed = false;
      await txn(c, async (tx: RawAccess) => {
        if (!(await tx.execute("SELECT 1 FROM scope_meta WHERE k = 'init'")).length) fail("not_found", "run not found");
        if (!(await archivedOf(tx))) return;
        await tx.execute("DELETE FROM scope_meta WHERE k = 'archived'");
        await addEvent(tx, "RUN_RESTORED", null, { by: params.by }, `restore-${Date.now()}`);
        changed = true;
      }, { name: "scopeRestore" });
      if (changed) agentsChanged(c);
      return { changed };
    },

    /**
     * The run itself ended without its agents ending it: its first agent couldn't be spawned (failed), or it was stopped
     * (cancelled). Recorded once (RUN_ENDED); a later call returns the first end unchanged, unless a person went on with
     * the stopped run since (continueTx): it can then be stopped again.
     */
    async endRun(c, params: { state: RunEnd["state"]; reason?: string | null; by?: string | null }) {
      const meta = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'init'");
      if (!meta.length) fail("not_found", "run not found (create it with capcomd run new)");
      const read = async () => { const r = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'ended'"); return r.length ? (JSON.parse(r[0]!.v as string) as RunEnd) : null; };
      const had = await read();
      if (had) return { changed: false, ended: had };
      const end: RunEnd = { state: params.state, reason: params.reason ? redactShapes(String(params.reason)).slice(0, 2000) : null, by: params.by ?? null, at: Date.now() };
      await txn(c, async (tx: RawAccess) => {
        if ((await tx.execute("SELECT 1 FROM scope_meta WHERE k = 'ended'")).length) return;
        await tx.execute("INSERT INTO scope_meta (k, v) VALUES ('ended', ?)", JSON.stringify(end));
        const before = Number(((await tx.execute("SELECT COUNT(*) AS n FROM scope_events WHERE type = 'RUN_ENDED'")) as any[])[0]!.n);
        await addEvent(tx, "RUN_ENDED", null, { state: end.state, reason: end.reason, by: end.by }, before ? `run-ended-${before + 1}` : "run-ended");
      }, { name: "scopeEndRun" });
      return { changed: true, ended: (await read())! };
    },

    /**
     * A driver's run (no planner agent) is done: its goal branch is ready for the user (run.goal_completed), with the
     * driver's summary. Refused while an agent still works, and in a run whose planner decides that. Once per run. With
     * nothing landed on the goal branch (no merge into it) it isn't ready: the goal is stopped (`stopped`: why), no event.
     */
    async goalDone(c, params: { by: string; summary?: string | null }) {
      let out: { changed: boolean; ready: NonNullable<GoalState["ready"]> | null; stopped?: string } = { changed: false, ready: null };
      const goalMod = await import("../primitives/goal");
      await txn(c, async (tx: RawAccess) => {
        const g = await goalOf(tx);
        if (!g) fail("not_found", "this run has no goal branch");
        const prior = await tx.execute("SELECT v FROM scope_meta WHERE k = 'goal_ready'");
        if (prior.length) { out = { changed: false, ready: JSON.parse(prior[0]!.v as string) }; return; }
        if (await plannerOf(tx, runIdOf(c))) fail("conflict", "this run's planner agent decides when its goal is done");
        const live = (await tx.execute("SELECT agent_id FROM agents_v2 WHERE status IN ('pending','running','paused')")).map((x: any) => String(x.agent_id));
        if (live.length) fail("conflict", `${live.length} agent${live.length === 1 ? " is" : "s are"} still working (${live.slice(0, 5).join(", ")}${live.length > 5 ? ", …" : ""}): mark the goal done once they finish`);
        if (!goalMod.landedOnGoal(g!.branch, ((await tx.execute("SELECT * FROM ops WHERE kind = 'merge'")) as any[]).map(opRow))) {
          const reason = goalMod.nothingLanded(g!.branch);
          await tx.execute("INSERT OR REPLACE INTO scope_meta (k, v) VALUES ('goal_stopped', ?)", JSON.stringify({ at: Date.now(), plannerId: null, reason }));
          out = { changed: false, ready: null, stopped: reason };
          return;
        }
        await tx.execute("DELETE FROM scope_meta WHERE k = 'goal_stopped'");
        const ready = { at: Date.now(), plannerId: null, by: params.by, summary: params.summary ? String(params.summary).slice(0, 64 * 1024) : null };
        await tx.execute("INSERT OR IGNORE INTO scope_meta (k, v) VALUES ('goal_ready', ?)", JSON.stringify(ready));
        await addEvent(tx, "RUN_GOAL_COMPLETED", null, { branch: g!.branch, base: g!.base, plannerId: null, by: params.by }, "goal-ready");
        out = { changed: true, ready };
      }, { name: "scopeGoalDone" });
      return out;
    },

    /**
     * The user's choice for the run's goal branch once its planner is done: a pull request into the base (opened by the
     * caller; recorded here with its number), or keeping the branch. A pull request is recorded once (run.pr_opened);
     * keeping it is recorded once (run.branch_kept), and refused after a pull request was opened.
     */
    async goalDecision(c, params: { choice: GoalDecision["choice"]; by: string; pr?: { number: number; url: string | null } }) {
      let out: { changed: boolean; decision: GoalDecision | null } = { changed: false, decision: null };
      await txn(c, async (tx: RawAccess) => {
        const g = await goalOf(tx);
        if (!g) fail("not_found", "this run has no goal branch");
        const prior = await tx.execute("SELECT v FROM scope_meta WHERE k = 'goal_decision'");
        const had = prior.length ? (JSON.parse(prior[0]!.v as string) as GoalDecision) : null;
        if (had?.choice === "pull_request") {
          if (params.choice === "keep") fail("conflict", `a pull request (#${had.pr?.number}) is open from ${g!.branch}: there's nothing to keep`);
          out = { changed: false, decision: had }; return;
        }
        if (had?.choice === params.choice) { out = { changed: false, decision: had }; return; }
        if (params.choice === "pull_request" && !params.pr) fail("usage", "a pull request decision needs the pull request");
        const d: GoalDecision = { choice: params.choice, by: params.by, at: Date.now(), ...(params.pr ? { pr: { number: params.pr.number, url: params.pr.url } } : {}) };
        await tx.execute("INSERT INTO scope_meta (k, v) VALUES ('goal_decision', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", JSON.stringify(d));
        if (d.choice === "pull_request") await addEvent(tx, "RUN_PR_OPENED", null, { branch: g!.branch, base: g!.base, number: d.pr!.number, url: d.pr!.url, by: d.by }, `goal-pr-${d.pr!.number}`);
        else await addEvent(tx, "RUN_BRANCH_KEPT", null, { branch: g!.branch, base: g!.base, by: d.by }, "goal-kept");
        out = { changed: true, decision: d };
      }, { name: "scopeGoalDecision" });
      return out;
    },

    /**
     * Set an agent's title (capability agents.title), or clear the user's (title null, by "user"). The agent's own and
     * its parent's renames are rate limited (RENAME_WINDOW_MS per setter, RENAMES_MAX per agent); a user title sticks:
     * a later agent or parent title is recorded under it (shown: false) and shows once the user clears theirs. The same
     * title from the same source again changes nothing. `key`: a retry with the same key answers as the first call did.
     */
    async setTitle(c, params: { agentId: string; title: string | null; by: TitleBy; setBy: string; key?: string }) {
      let out: { agentId: string; changed: boolean; shown: boolean; title: string | null; titleSource: string | null; kept?: true } | null = null;
      await txn(c, async (tx: RawAccess) => {
        const r = await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
        if (!r.length) fail("not_found", `agent ${params.agentId} not found`);
        const a = rowToAgent(r[0]);
        const task = redactShapes(a.task);
        const idem = `title-${a.agentId}-${params.key ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`}`;
        if (params.key && (await tx.execute("SELECT 1 FROM scope_events WHERE idem_key = ?", idem)).length) {
          const s = shownTitle(a.titleState, task);
          out = { agentId: a.agentId, changed: false, shown: params.title === null || s.title === params.title, ...s };
          return;
        }
        let title: string | null = null;
        if (params.title !== null) {
          const n = normalizeTitle(params.title);
          if (!n.ok) fail("usage", n.error);
          title = (n as { title: string }).title;
        } else if (params.by !== "user") fail("usage", "only the user clears a title");
        // A thread keeps the name its own agent first gave it: people find it by that name. Only they, or whatever
        // they drive capcomd with, name it again. Helpers' names say what each is at, so those may change.
        if (params.by === "self" && !a.parent && a.titleState?.agent?.by === "self") {
          out = { agentId: a.agentId, changed: false, shown: true, ...shownTitle(a.titleState, task), kept: true };
          return;
        }
        const now = Date.now();
        const ch = applyTitle(a.titleState, task, { title, by: params.by, setBy: params.setBy, now });
        if (ch.changed && (params.by === "self" || params.by === "parent")) {
          const no = renameRefusal(a.titleState, params.setBy, params.by === "self" ? "your tab" : a.agentId, now);
          if (no) fail("rate_limited", no);
        }
        out = { agentId: a.agentId, changed: ch.changed, shown: ch.shown, title: ch.title, titleSource: ch.titleSource };
        if (!ch.changed) return;
        await tx.execute("UPDATE agents_v2 SET title = ? WHERE agent_id = ?", JSON.stringify(ch.next), a.agentId);
        await addEvent(tx, "AGENT_TITLED", a.agentId, title === null ? titledEvent(a.agentId, ch.title, "cleared", params.setBy, ch) : titledEvent(a.agentId, title, params.by, params.setBy, ch), idem);
      }, { name: "scopeSetTitle" });
      return out!;
    },

    /**
     * The run's title from its planner (`capcomd title --run`): Run.title with titleSource agent, below a label of the
     * run's own. Given once: the first one stays. `key`: a retry with the same key answers as the first did.
     */
    async setRunTitle(c, params: { title: string; setBy: string; key?: string }) {
      let out: { changed: boolean; title: string; kept?: true } | null = null;
      await txn(c, async (tx: RawAccess) => {
        const n = normalizeTitle(params.title);
        if (!n.ok) fail("usage", n.error);
        const title = (n as { title: string }).title;
        const idem = `run-title-${params.key ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`}`;
        const prev = await tx.execute("SELECT v FROM scope_meta WHERE k = 'run_title'");
        const had = prev.length ? (JSON.parse(prev[0]!.v as string) as RunAgentTitle) : null;
        if (params.key && (await tx.execute("SELECT 1 FROM scope_events WHERE idem_key = ?", idem)).length) { out = { changed: false, title: had?.title ?? title }; return; }
        // The first name stays, as a thread's own does (setTitle).
        if (had) { out = { changed: false, title: had.title, ...(had.title === title ? {} : { kept: true as const }) }; return; }
        const now = Date.now();
        const next: RunAgentTitle = { title, setBy: params.setBy, at: now, count: 1, last: { [params.setBy]: now } };
        await tx.execute("INSERT INTO scope_meta (k, v) VALUES ('run_title', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", JSON.stringify(next));
        await addEvent(tx, "RUN_TITLED", params.setBy.startsWith("agt-") ? params.setBy : null, { title, setBy: params.setBy }, idem);
        out = { changed: true, title };
      }, { name: "scopeSetRunTitle" });
      return out!;
    },

    async spawn(
      c,
      params: {
        runId: string; agentId: string; key?: string; paramsHash: string; parent?: string | null;
        profile: string | null; ref: string | null; spec: Record<string, unknown> | null;
        task: string; contract?: Record<string, unknown> | null; budget?: Budget; operator?: boolean; grant?: Grant; review?: boolean;
        /** ADR-022: the spawner's drive settings (not part of the params hash: a retry from another shell is the same spawn). */
        driveEnv?: Record<string, string>;
        /** Its title, from its spawner (`spawn --title`; already normalized). Not part of the params hash: a retry is the same spawn. */
        title?: { title: string; by: "parent" | "driver"; setBy: string };
        /** ADR-024 §2.4: the resolved profile's version and layer. Not part of the params hash: a retry after the
         *  profile was edited is the same spawn, and keeps the version it was first recorded with. */
        profileVersion?: number | null; profileSource?: ProfileLayer | null;
        /** Capability profiles.avatar: its profile's identity.avatar.seed. Not part of the params hash, as its version. */
        avatarSeed?: string | null; avatarParts?: Record<string, string> | null;
        /** Its profile's skills' SKILL.md texts (ADR-024 §7 step 5), pinned by hash in `spec.skills`: kept as attachments
         *  (content-addressed), so whoever prepares the agent gives it exactly what was resolved at spawn. */
        skillTexts?: string[];
        /** Its profile's persona text (ADR-024 `identity.persona`), pinned by hash in `spec.persona`: kept the same way. */
        personaText?: string;
        /** Who asked, when it isn't the parent or the operator: a plugin (`plugin:<name>`, ctx.agents.spawn). Not part of
         *  the params hash: a plugin's key is its own already. */
        by?: string;
      }
    ) {
      const existing = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (existing.length) {
        const a = existing[0]!;
        if (a.params_hash !== params.paramsHash) fail("conflict", `--key already used for ${params.agentId} with different parameters`);
        return { created: false, agent: rowToAgent(a) };
      }
      const meta = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'init'");
      if (!meta.length) fail("not_found", `run ${params.runId} not found (create it with capcomd run new)`);
      const runBudget = JSON.parse(meta[0]!.v as string).budget as Budget;
      // A run that ended by itself (endRun: stopped before it started, or it couldn't start) takes no new agents.
      const ended = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'ended'");
      if (ended.length) fail("conflict", `run ${params.runId} has ended (${JSON.parse(ended[0]!.v as string).state}); start a new run`);

      let out: ScopeAgent | null = null;
      let created = false;
      await txn(c, async (tx: RawAccess) => {
        const again = await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
        if (again.length) {
          if (again[0]!.params_hash !== params.paramsHash) fail("conflict", `--key already used for ${params.agentId} with different parameters`);
          out = rowToAgent(again[0]); return;
        }
        const get = async (id: string) => { const r = await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", id); return r.length ? rowToAgent(r[0]) : null; };
        let parent: ScopeAgent | null = null;
        if (params.parent) {
          parent = await get(params.parent);
          if (!parent) fail("not_found", `parent agent ${params.parent} not found in ${params.runId}`);
        }
        const ancestors: ScopeAgent[] = [];
        for (let a = parent; a; a = a.parent ? await get(a.parent) : null) ancestors.push(a);
        const all = (await tx.execute("SELECT * FROM agents_v2")).map(rowToAgent);
        const kids = new Map<string, string[]>();
        for (const r of all) if (r.parent) kids.set(r.parent, [...(kids.get(r.parent) ?? []), r.agentId]);
        const countDesc = (id: string): number => (kids.get(id) ?? []).reduce((n, k) => n + 1 + countDesc(k), 0);
        // A sibling that reserved nothing holds what its subtree has spent so far (ADR-019).
        const tree = treeSpend(all);
        const siblings = all.filter((a) => a.parent === (params.parent ?? null)).map((a) => ({ ...a, tree: tree.get(a.agentId) }));
        const d = checkSpawn({
          parent: parent as AgentRow | null, ancestors: ancestors as AgentRow[], descendantCounts: ancestors.map((a) => countDesc(a.agentId)),
          siblings: siblings as AgentRow[], childProfile: params.profile, childSpec: (params.spec as unknown as AgentSpec) ?? null,
          requested: params.budget, runBudget, operator: params.operator, grant: params.grant, review: params.review,
          direct: params.operator === true && (params.contract as { direct?: unknown } | null | undefined)?.direct === true,
        });
        if (!d.ok) fail(d.code, d.error);
        if (!d.ok) return;
        const now = Date.now();
        // The worker clones the run's recorded repository (kv _repo), else this engine's CAPCOMD_REPO (mergeConfigFor),
        // and works at its root: that is the agent's workspace.
        const repoKv = await tx.execute("SELECT v FROM kv WHERE k = ? AND deleted = 0", RUN_REPO_KV);
        let runRepo: string | undefined;
        try { if (repoKv.length) runRepo = envVar("REPO", JSON.parse(repoKv[0]!.v as string) ?? {}); } catch { /* unreadable: fall back */ }
        const workspace = workspaceOf(runRepo ?? envVar("REPO"));
        await tx.execute(
          `INSERT INTO agents_v2 (agent_id, run_id, parent, depth, profile, ref, spec, limits, task, contract, status, budget, spent, result, idem_key, params_hash, created_at, updated_at, workspace, drive_env, profile_version, profile_source, avatar_seed, avatar_parts)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, '{}', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params.agentId, params.runId, params.parent ?? null, d.depth, params.profile, params.ref,
          params.spec ? JSON.stringify(params.spec) : null, JSON.stringify(d.limits), params.task,
          params.contract ? JSON.stringify(params.contract) : null, JSON.stringify(d.budget), params.key ?? null, params.paramsHash, now, now,
          workspace ? JSON.stringify(workspace) : null,
          params.driveEnv && Object.keys(params.driveEnv).length ? JSON.stringify(params.driveEnv) : null,
          params.profileVersion ?? null, params.profileSource ?? null, params.avatarSeed ?? null, params.avatarParts ? JSON.stringify(params.avatarParts) : null
        );
        killpoint("scope.spawn.mid");
        // Same redaction path as message bodies: the row keeps the raw task for the worker; event + attachment are redacted.
        const taskInl = inlineOrAttach(redactShapes(params.task));
        const redacted = taskInl.text ?? redactShapes(params.task);
        // Its title: the spawner's (agent.titled follows agent.spawned), else derived from the task.
        const titled = params.title ? applyTitle(null, redacted, { title: params.title.title, by: params.title.by, setBy: params.title.setBy, now, counted: false }) : null;
        if (titled) await tx.execute("UPDATE agents_v2 SET title = ? WHERE agent_id = ?", JSON.stringify(titled.next), params.agentId);
        const shown = titled ?? shownTitle(null, redacted);
        if (taskInl.attachment) await tx.execute("INSERT OR IGNORE INTO attachments (id, sha256, bytes, media_type, body, at) VALUES (?, ?, ?, ?, ?, ?)", taskInl.attachment.id, taskInl.attachment.sha256, taskInl.attachment.bytes, taskInl.attachment.mediaType, taskInl.body, now);
        for (const text of [...(params.skillTexts ?? []), ...(params.personaText !== undefined ? [params.personaText] : [])]) {
          const a = attach(String(text), "text/markdown; charset=utf-8");
          await tx.execute("INSERT OR IGNORE INTO attachments (id, sha256, bytes, media_type, body, at) VALUES (?, ?, ?, ?, ?, ?)", a.id, a.sha256, a.bytes, a.mediaType, String(text), now);
        }
        await addEvent(tx, "AGENT_SPAWNED", params.agentId, {
          parent: params.parent ?? null, depth: d.depth, profile: params.profile,
          profileVersion: params.profileVersion ?? null, profileSource: params.profileSource ?? null, avatarSeed: params.avatarSeed ?? null, avatarParts: params.avatarParts ?? null, budget: d.budget, limits: d.limits,
          agent: params.spec, task: taskInl.text, ...(taskInl.attachment ? { taskAttachment: taskInl.attachment } : {}), key: params.key ?? null, operator: !!params.operator, ...(params.review ? { review: true } : {}),
          ...(params.grant && Object.keys(params.grant).length ? { grant: params.grant } : {}), workspace,
          ...(shown.title ? { title: shown.title, titleSource: shown.titleSource } : {}), ...(params.by ? { by: params.by } : {}),
        }, `spawn-${params.agentId}`);
        if (titled) await addEvent(tx, "AGENT_TITLED", params.agentId, titledEvent(params.agentId, titled.title, params.title!.by, params.title!.setBy, titled), `title-${params.agentId}-spawn`);
        out = await get(params.agentId);
        created = true;
      }, { name: "scopeSpawn" });
      return { created, agent: out! as ScopeAgent };
    },

    /** Driver lease: one live driver per agent; a stale lease (crashed CLI) can be taken over. */
    async claimDriver(c, params: { agentId: string; driver: string; ttlMs: number; epoch?: number }) {
      const r = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length) fail("not_found", `agent ${params.agentId} not found`);
      const a = rowToAgent(r[0]);
      // `instance`: which engine process answered (a driver tells a daemon restart from a fault by it).
      if (TERMINAL_AGENT.has(a.status) || a.status === "paused") return { ok: false, agent: a, instance: ENGINE_INSTANCE };
      // The driver of an attempt that isn't its current one (stopped, then sent a message): the agent isn't its to drive.
      if (params.epoch !== undefined && params.epoch !== a.epoch) return { ok: false, agent: a, instance: ENGINE_INSTANCE };
      const now = Date.now();
      if (a.driver && a.driver !== params.driver && a.driverUntil > now) return { ok: false, agent: a, instance: ENGINE_INSTANCE };
      await txn(c, async (tx: RawAccess) => {
        // Starting it is its first sign of life: its liveness window runs from here, not from spawn, so the time its
        // VM takes to come up doesn't read as "no heartbeat" (resume does the same). A takeover keeps the last heartbeat.
        await tx.execute("UPDATE agents_v2 SET driver = ?, driver_until = ?, heartbeat_at = CASE WHEN status = 'pending' THEN ? ELSE heartbeat_at END, status = CASE WHEN status = 'pending' THEN 'running' ELSE status END, updated_at = ? WHERE agent_id = ? AND status NOT IN ('done','failed','cancelled')",
          params.driver, now + params.ttlMs, now, now, params.agentId);
        if (a.status === "pending") await addEvent(tx, "AGENT_STARTED", params.agentId, {}, perEpoch(`start-${params.agentId}`, a.epoch));
      }, { name: "scopeClaim" });
      return { ok: true, agent: rowToAgent((await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId))[0]), instance: ENGINE_INSTANCE };
    },

    /** `readsMessages: false`: an agent with no CLI of its own (a scripted or fake one): it takes no message, so one
     *  left unread doesn't continue it (its script would only run again). */
    async finish(c, params: { agentId: string; status: "done" | "failed"; result: Record<string, unknown>; spent?: Budget; readsMessages?: boolean }) {
      const r = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length) fail("not_found", `agent ${params.agentId} not found`);
      const a = rowToAgent(r[0]);
      if (TERMINAL_AGENT.has(a.status)) return { changed: false, agent: a };
      // Its spend across attempts: what its earlier attempts spent, and this one's (ADR-026 §1). Wall time counts only
      // while an attempt runs: the time it was idle in between is in none of them.
      const spent = params.spent ? addSpent(a.spentBase, params.spent) : a.spent;
      let continued = false;
      // An orchestrate agent whose attempt ended while agents of its own still work, or an op it waits on runs, hasn't
      // finished (held): its wakes stay armed (capcomd arms one for it when it armed none) and the wake that fires
      // continues it. Nothing below ends the run's work for it: no goal ready, no orphans reaped, no hand-back.
      let held = null as HeldWork | null;
      const implicit: Array<{ wakeId: string; at: number }> = [];
      let stopReason = null as string | null;
      let replied: string[] = [];
      const goalMod = params.status === "done" && !a.parent && !a.asked ? await import("../primitives/goal") : null;
      await txn(c, async (tx: RawAccess) => {
        // An open question isn't "nothing going" (ADR-026 §4): an agent that asked and also has agents or ops running is held
        // like any other (its question stays open); one that asked with nothing running ends as before, waiting for its answer.
        if (params.status === "done" && params.readsMessages !== false && isOrchestrate(a) && !(await archivedOf(tx))) held = await heldWork(tx, a);
        // A task subscription has its own deadline and can outlive a leaf attempt.
        if (!held && params.status === "done" && params.readsMessages !== false && !(await archivedOf(tx))) {
          const waits = await tx.execute("SELECT filter FROM wakes WHERE agent_id=? AND state='armed'",params.agentId);
          if (waits.some(r => { const f = JSON.parse(String(r.filter)); return f.workId || f.boardAction; })) held = { kids:[], ops:[], armed:1 };
        }
        if (held) holdIn(tx, params.agentId);
        await tx.execute("UPDATE agents_v2 SET status = ?, result = ?, spent = ?, notice = NULL, driver = NULL, driver_until = 0, updated_at = ? WHERE agent_id = ?",
          params.status, JSON.stringify(params.result), JSON.stringify(spent), Date.now(), params.agentId);
        // Its wake first: the lifecycle feed reads an agent that ended with a wake armed as still going.
        if (held && !held.armed) implicit.push(...(await armImplicit(tx, a, held)));
        // An answer can arrive after the CLI's last read. Decide before matching wakes so the parent
        // never sees a terminal child between the attempt's end and its continuation in this transaction.
        const next = params.readsMessages !== false ? await pendingContinuation(tx, params.agentId) : null;
        await addEvent(tx, params.status === "done" ? "AGENT_DONE" : "AGENT_FAILED", params.agentId, { result: params.result, spent, budget: a.budget }, perEpoch(`finish-${params.agentId}`, a.epoch), { continuing: !!next });
        if (held) await putItemTx(tx, params.agentId, noteDraft(`itm-${params.agentId}-held-${a.epoch}`, heldNote(held)));
        // ADR-026 §1: a message its CLI never took (sent while this attempt was ending, or held back for a model change)
        // starts its next attempt now: nothing sent to an agent of a run that isn't archived goes unread. An agent that
        // goes on has not finished either.
        if (next) {
          await continueTx(tx, next.agent, next.message);
          continued = true;
        } else if (params.readsMessages !== false && wokenIn(tx).includes(params.agentId)) {
          // An explicit event subscription can itself put a message in this mailbox during addEvent.
          continued = await continueIfUnread(tx, params.agentId);
        }
        const ended = !held && !continued;
        // A goal-branch run is ready when its planner finished its work and no other planner is still at it: the user
        // then sees the goal branch against its base and opens a pull request (or keeps the branch). Once per run. A
        // planner that asked a question and stopped (ADR-026 §4) hasn't finished, nor has one whose agents' finished
        // work is still on its way to the goal branch (never verified, never merged, a merge waiting for a person), nor
        // one that ended with nothing landed on the goal branch (no merge into it: there is nothing to open a pull
        // request for): the run is then stopped, and says why (scope_meta goal_stopped).
        if (ended && goalMod && (await plannerOf(tx, runIdOf(c))) === params.agentId) {
          const g = await goalOf(tx);
          if (g) {
            const at = Date.now();
            // Someone answering the user right now is a conversation going on, not work this planner left behind.
            const agents = ((await tx.execute("SELECT * FROM agents_v2")) as any[]).map(rowToAgent).filter((x) => TERMINAL_AGENT.has(x.status) || !answersOther(x));
            const ops = ((await tx.execute("SELECT * FROM ops")) as any[]).map(opRow);
            const open = goalMod.landedOf({ branch: g.branch, planner: params.agentId }, agents, ops).notLanded.filter((n) => goalMod.UNSETTLED.has(n.reason));
            if (open.length) {
              stopReason = goalMod.stoppedReason(open);
              await tx.execute("INSERT OR REPLACE INTO scope_meta (k, v) VALUES ('goal_stopped', ?)", JSON.stringify({ at, plannerId: params.agentId, reason: stopReason }));
            } else if (goalMod.onlyTalked(params.agentId, agents, ops)) {
              // It only talked with the user: nothing was started, so nothing stopped. Their next message continues it.
              await tx.execute("INSERT OR REPLACE INTO scope_meta (k, v) VALUES ('goal_stopped', ?)", JSON.stringify({ at, plannerId: params.agentId, reason: "", talked: true }));
            } else if (!goalMod.landedOnGoal(g.branch, ops)) {
              stopReason = goalMod.nothingLanded(g.branch);
              await tx.execute("INSERT OR REPLACE INTO scope_meta (k, v) VALUES ('goal_stopped', ?)", JSON.stringify({ at, plannerId: params.agentId, reason: stopReason }));
            } else {
              await tx.execute("DELETE FROM scope_meta WHERE k = 'goal_stopped'");
              await tx.execute("INSERT OR IGNORE INTO scope_meta (k, v) VALUES ('goal_ready', ?)", JSON.stringify({ at, plannerId: params.agentId }));
              await addEvent(tx, "RUN_GOAL_COMPLETED", params.agentId, { branch: g.branch, base: g.base, plannerId: params.agentId }, "goal-ready");
            }
          }
        }
        await tx.execute("DELETE FROM awaits WHERE waiter = ?", params.agentId);
        // The parent's thread gets a hand-back card: the child's summary, its artifacts as links and media (one per attempt).
        // Not for an attempt that ended on a question (ADR-026 §4): it handed nothing back, it asked. Nor one that goes on.
        if (a.parent && !a.asked && ended) {
          await putItemTx(tx, a.parent, handoffOf(a.parent, params.agentId, params.status, params.result, a.epoch, askerOf(a)));
          if (answersOther(a) && !(await archivedOf(tx))) replied = await replyTx(tx, a, params);
        }
      }, { name: "scopeFinish" });
      for (const to of replied) { messagesChanged(c, [to]); await continueAddressee(c, to); }
      // An agent that asked and stopped (ADR-026 §4) is waiting for its answer, not finished: its children work on. So is
      // one that goes on (held, or continued by a message it hadn't read).
      const orphans = a.asked || held || continued ? { reaped: [], adopted: [] } : await reapOrphans(c, { ...a, status: params.status });
      // A planner that failed or ended while agents of its own still worked: they were stopped, and the run says so.
      if (orphans.reaped.length && !a.parent) {
        await txn(c, async (tx: RawAccess) => {
          if ((await plannerOf(tx, runIdOf(c))) !== params.agentId || !(await goalOf(tx))) return;
          const n = orphans.reaped.length;
          await tx.execute("INSERT OR REPLACE INTO scope_meta (k, v) VALUES ('goal_stopped', ?)", JSON.stringify({ at: Date.now(), plannerId: params.agentId, reason: `Stopped: the planner ${params.status === "failed" ? "failed" : "ended"} while ${n} agent${n === 1 ? " was" : "s were"} still working, so ${n === 1 ? "it was" : "they were"} stopped` }));
        }, { name: "scopeGoalStopped" });
      }
      for (const w of implicit) await c.schedule.at(w.at, "wakeTimer", { wakeId: w.wakeId });
      agentsChanged(c);
      if (continued) await startDriver(runIdOf(c) ?? a.runId, params.agentId).catch(() => {});
      return { changed: true, orphans, ...(held ? { held: true } : {}), ...(continued ? { continued: true } : {}), ...(stopReason ? { stopped: stopReason } : {}), agent: rowToAgent((await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId))[0]) };
    },

    /** ADR-019 §3: the supervisor checkpointed the agent's workspace and the engine pushed it to `ref`. */
    async checkpoint(c, params: { agentId: string; ref: string; sha: string; reason: string; files: number }) {
      const cp = { ref: params.ref, sha: params.sha, at: Date.now(), reason: params.reason, files: params.files };
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("UPDATE agents_v2 SET checkpoint = ?, heartbeat_at = ? WHERE agent_id = ?", JSON.stringify(cp), Date.now(), params.agentId);
        await addEvent(tx, "AGENT_CHECKPOINT", params.agentId, cp, `ckpt-${params.agentId}-${params.sha}`);
      }, { name: "scopeCheckpoint" });
      return { ok: true };
    },

    /** ADR-019 §2: the runner's stuck notice for a running agent (null: it no longer looks stuck). */
    /** `only` (with a null notice): clear only a notice of that kind (one raised by the same source). */
    async notice(c, params: { agentId: string; notice: { kind: string; detail: string } | null; only?: string }) {
      const r = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length) fail("not_found", `agent ${params.agentId} not found`);
      const a = rowToAgent(r[0]);
      if (a.status !== "running" || (a.notice?.kind ?? null) === (params.notice?.kind ?? null)) return { changed: false };
      if (!params.notice && params.only && a.notice?.kind !== params.only) return { changed: false };
      const n: AgentNotice | null = params.notice ? { kind: params.notice.kind, detail: params.notice.detail.slice(0, 300), at: Date.now() } : null;
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("UPDATE agents_v2 SET notice = ?, updated_at = ? WHERE agent_id = ?", n ? JSON.stringify(n) : null, Date.now(), params.agentId);
        await addEvent(tx, n ? "AGENT_NOTICE" : "AGENT_NOTICE_CLEARED", params.agentId, n ? { ...n } : { kind: a.notice?.kind ?? null }, `notice-${params.agentId}-${n?.at ?? `clear-${Date.now()}`}`);
      }, { name: "scopeNotice" });
      agentsChanged(c);
      return { changed: true };
    },

    /**
     * ADR-019 §6: the agent's provider said its usage limit is reached. Its work is on its branch; it waits, neither
     * failed nor retried, until `until` (0: no reset time given) or `resume`. Releases the driver lease.
     */
    async pause(c, params: { agentId: string; until: number; result: Record<string, unknown>; spent?: Budget }) {
      const r = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length) fail("not_found", `agent ${params.agentId} not found`);
      const a = rowToAgent(r[0]);
      if (TERMINAL_AGENT.has(a.status) || a.status === "paused") return { changed: false, agent: a };
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("UPDATE agents_v2 SET status = 'paused', paused_until = ?, pause_requested = NULL, result = ?, spent = ?, notice = NULL, driver = NULL, driver_until = 0, updated_at = ? WHERE agent_id = ?",
          params.until, JSON.stringify(params.result), JSON.stringify(params.spent ? addSpent(a.spentBase, params.spent) : a.spent), Date.now(), params.agentId);
        await addEvent(tx, "AGENT_PAUSED", params.agentId, { result: params.result, until: params.until || null }, `pause-${params.agentId}-e${a.epoch}`);
      }, { name: "scopePause" });
      // Wake at the reset even when nobody awaits it (the engine host starts its driver). With the agent workflow
      // (ADR-022) the paused epoch's own workflow sleeps until then and wakes it; this alarm stays as the backstop
      // (a pause from a driver, a workflow that died): wakeDue only resumes a pause that is still this one.
      if (params.until > 0) await c.schedule.at(params.until, "wakeDue", { agentId: params.agentId, epoch: a.epoch });
      agentsChanged(c);
      return { changed: true, agent: rowToAgent((await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId))[0]) };
    },

    /**
     * The operator pauses an agent and its descendants (or every agent of the run). One that hasn't started is paused
     * now; a running one is asked to stop (`pause_requested`): its runner stops it at its next poll, pushes its work and
     * pauses it like a usage limit, and `resume` runs it on. Idempotent: an agent already asked is reported again.
     */
    async requestPause(c, params: { agentId?: string; by: string }) {
      const order = await preorder(c, params.agentId);
      const paused: string[] = [], pausing: string[] = [];
      for (const o of order) {
        // Read and write in one transaction, so a driver claiming the agent meanwhile can't start it and see it paused.
        await txn(c, async (tx: RawAccess) => {
          const a = rowToAgent((await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", o.agentId))[0]);
          if (a.status === "pending") {
            const result = { limit: "paused", by: params.by, error: `paused by the operator${params.by === "operator" ? "" : ` (${params.by})`} before it started; it runs on \`capcomd resume\`` };
            await tx.execute("UPDATE agents_v2 SET status = 'paused', paused_until = NULL, pause_requested = NULL, result = ?, driver = NULL, driver_until = 0, updated_at = ? WHERE agent_id = ? AND status = 'pending'",
              JSON.stringify(result), Date.now(), a.agentId);
            await addEvent(tx, "AGENT_PAUSED", a.agentId, { result, until: null }, `pause-${a.agentId}-e${a.epoch}`);
            paused.push(a.agentId);
          } else if (a.status === "running") {
            if (!a.pauseRequested) await tx.execute("UPDATE agents_v2 SET pause_requested = ?, updated_at = ? WHERE agent_id = ? AND status = 'running'", params.by, Date.now(), a.agentId);
            pausing.push(a.agentId);
          }
        }, { name: "scopeRequestPause" });
      }
      if (paused.length) agentsChanged(c);
      return { paused, pausing, affected: order.map((a) => a.agentId) };
    },

    /** ADR-022: how this engine drives agents (its host's CAPCOMD_AGENT_WORKFLOW): the CLI follows it. */
    async driveMode(_c) { return { agentWorkflow: agentWorkflowOn() }; },

    /** A paused agent runs again as its next epoch (a new worker and VM, continuing on its branch). */
    async resume(c, params: { agentId: string; by?: string }) {
      const r = await resumeAgent(c, params.agentId, params.by);
      if (r.changed) agentsChanged(c);
      return r;
    },

    /**
     * Scheduled by `pause` for its reset time: the agent runs again if it is still that pause (not resumed, cancelled
     * or paused again since), and the engine host starts its driver. A waiter that got there first already did both.
     */
    async wakeDue(c, params: { agentId: string; epoch: number }) {
      const r = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length) return { woken: false };
      const a = rowToAgent(r[0]);
      if (a.status !== "paused" || a.epoch !== params.epoch || !a.pausedUntil || a.pausedUntil > Date.now() + 1000) return { woken: false };
      const res = await resumeAgent(c, params.agentId, "reset");
      if (res.changed) { agentsChanged(c); await startDriver(a.runId, a.agentId); }
      return { woken: res.changed };
    },

    /** Merge fields into a finished agent's result (ADR-017: the latest verification of its branch). */
    async annotateResult(c, params: { agentId: string; patch: Record<string, unknown> }) {
      const r = await c.db.execute("SELECT result FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length) fail("not_found", `agent ${params.agentId} not found`);
      const cur = r[0]!.result ? JSON.parse(r[0]!.result as string) : {};
      await c.db.execute("UPDATE agents_v2 SET result = ? WHERE agent_id = ?", JSON.stringify({ ...cur, ...params.patch }), params.agentId);
      return { ok: true };
    },

    /** Agent liveness (ADR-017): every in-VM call and every new log line counts; `note` is free text. */
    async heartbeat(c, params: { agentId: string; note?: string }) {
      await c.db.execute("UPDATE agents_v2 SET heartbeat_at = ?, heartbeat_note = COALESCE(?, heartbeat_note) WHERE agent_id = ?", Date.now(), params.note?.slice(0, 200) ?? null, params.agentId);
      return { ok: true };
    },

    /**
     * Plugin API §16.4: what the agent's runner saw it doing since its last report: its files changed (`files`), a
     * foreground command of its CLI running since `commandSince`. A sign of life (its heartbeat), and `agent.changed`
     * `worked` for the plugins that judge progress (the watchdog), told only while it runs. No event in the run's log.
     */
    async worked(c, params: { agentId: string; files: boolean; commandSince?: number | null }) {
      const r = await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length || r[0]!.status !== "running") return { told: false };
      const at = Date.now();
      await c.db.execute("UPDATE agents_v2 SET heartbeat_at = ? WHERE agent_id = ?", at, params.agentId);
      const since = Number(params.commandSince ?? 0);
      const a = rowToAgent(r[0]);
      tellWorked(a.runId, a, { files: params.files === true, commandSince: Number.isFinite(since) && since > 0 ? Math.min(since, at) : null, at });
      return { told: true };
    },

    /**
     * ADR-019: a running agent's spend, reported live by its runner (not only when it finishes). Recorded on the agent
     * (so budget, tree and spawns see it), then checked against its own budget, every ancestor's (their subtree's
     * spend) and the run's. `stop` names the limit to stop at (result.limit) when one is over.
     */
    async reportSpend(c, params: { agentId: string; spent: Budget; inboxAfter?: number }) {
      const r = await c.db.execute("SELECT status, spent_base FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!r.length || TERMINAL_AGENT.has(r[0]!.status as string)) return { stop: null };
      // Its earlier attempts' spend counts too (ADR-026 §1: turns and money across attempts; wall time only while one runs).
      const base = r[0]!.spent_base ? (JSON.parse(r[0]!.spent_base as string) as Budget) : null;
      await c.db.execute("UPDATE agents_v2 SET spent = ? WHERE agent_id = ? AND status NOT IN ('done','failed','cancelled')", JSON.stringify(addSpent(base, params.spent)), params.agentId);
      const meta = await c.db.execute("SELECT v FROM scope_meta WHERE k = 'init'");
      const runBudget = meta.length ? (JSON.parse(meta[0]!.v as string).budget as Budget) : {};
      const all: ScopeAgent[] = (await c.db.execute("SELECT * FROM agents_v2")).map(rowToAgent);
      const over = overBudget(params.agentId, all, runBudget);
      // The runner resets its stuck window when it sees a new grant (ADR-019 §2), and checkpoints at budget steps (§3).
      const grantedAt = Number(all.find((a) => a.agentId === params.agentId)?.grantedAt ?? 0);
      const used = budgetUsed(params.agentId, all, runBudget);
      // An agent that reads messages while it runs gets the ones sent since its cursor with each report.
      const messages = params.inboxAfter === undefined ? undefined : ((await c.db.execute("SELECT seq, from_agent, body, quiet, tagged, skills, files FROM messages WHERE to_agent = ? AND seq > ? ORDER BY seq", params.agentId, params.inboxAfter)) as any[])
        .map((r) => ({ seq: Number(r.seq), from: r.from_agent as string, body: bodyOf(r), skills: skillsOf(r.skills) }));
      return { ...(over ? { stop: UNIT_LIMIT[over.unit], over } : { stop: null }), grantedAt, used, ...(messages ? { messages } : {}) };
    },

    /**
     * ADR-019 §4: more budget for a live agent, carved from what its parent (or the run) has left; without an agent,
     * a higher run budget (the operator's call). Additive, so a retry needs the same `key` to count once.
     */
    async grant(c, params: { agentId?: string; add: Budget; by: string; key?: string; paramsHash: string }) {
      let out: Record<string, unknown> = {};
      await txn(c, async (tx: RawAccess) => {
        const again = await replay(tx, params.key, params.paramsHash);
        if (again) { out = again; return; }
        const meta = await tx.execute("SELECT v FROM scope_meta WHERE k = 'init'");
        if (!meta.length) fail("not_found", "run not found (create it with capcomd run new)");
        const init = JSON.parse(meta[0]!.v as string);
        const runBudget = init.budget as Budget;
        const all: ScopeAgent[] = (await tx.execute("SELECT * FROM agents_v2")).map(rowToAgent);
        const tree = treeSpend(all);
        const withTree = (xs: ScopeAgent[]) => xs.map((x) => ({ ...x, tree: tree.get(x.agentId) }));
        if (!params.agentId) {
          const g = growRun(runBudget, params.add);
          if (!g.ok) fail("grant", g.error);
          if (!g.ok) return;
          await tx.execute("UPDATE scope_meta SET v = ? WHERE k = 'init'", JSON.stringify({ ...init, budget: g.budget }));
          await addEvent(tx, "RUN_GRANTED", null, { add: params.add, budget: g.budget, by: params.by }, `grant-run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
          out = { agentId: null, add: params.add, budget: g.budget, left: available(g.budget, {}, withTree(all.filter((x) => !x.parent))) };
        } else {
          const a = all.find((x) => x.agentId === params.agentId);
          if (!a) fail("not_found", `agent ${params.agentId} not found`);
          if (!a) return;
          if (TERMINAL_AGENT.has(a.status)) fail("finished", `agent ${a.agentId} is ${a.status}`);
          const parent = a.parent ? all.find((x) => x.agentId === a.parent) ?? null : null;
          const siblings = withTree(all.filter((x) => x.parent === a.parent));
          const avail = parent ? available(parent.budget, parent.spent, siblings) : available(runBudget, {}, siblings);
          const g = checkGrant({ agentId: a.agentId, budget: a.budget, used: tree.get(a.agentId) ?? {}, add: params.add, avail, from: parent?.agentId ?? "run", caps: profileDefaults(a.spec as AgentSpec | null).caps });
          if (!g.ok) fail("grant", g.error);
          if (!g.ok) return;
          const now = Date.now();
          await tx.execute("UPDATE agents_v2 SET budget = ?, granted_at = ?, updated_at = ? WHERE agent_id = ?", JSON.stringify(g.budget), now, now, a.agentId);
          await addEvent(tx, "AGENT_GRANTED", a.agentId, { add: params.add, budget: g.budget, by: params.by }, `grant-${a.agentId}-${now}-${Math.random().toString(36).slice(2, 8)}`);
          const after = siblings.map((x) => (x.agentId === a.agentId ? { ...x, budget: g.budget } : x));
          out = { agentId: a.agentId, add: params.add, budget: g.budget, from: parent?.agentId ?? "run", left: parent ? available(parent.budget, parent.spent, after) : available(runBudget, {}, after) };
        }
        await remember(tx, params.key, "grant", params.paramsHash, out);
      }, { name: "scopeGrant" });
      return out;
    },

    /**
     * Register that `waiter` is blocked on `targets`. Refuses (code deadlock) when a target is
     * (transitively) waiting on the waiter, or is the waiter's ancestor: neither can ever finish.
     */
    async awaitBegin(c, params: { waiter: string; targets: string[]; watchInbox?: boolean; inboxAfter?: number }) {
      // This runs on every wait poll. The graph needs no contracts, logs, prompts or results.
      const all: { agent_id: string; parent: string | null; status: string; delivered_seq: number | null; mode: string | null }[] =
        await c.db.execute(`SELECT agent_id, parent, status, delivered_seq,
        CASE WHEN agent_id = ? THEN json_extract(spec, '$.toolMode') END AS mode FROM agents_v2`, params.waiter);
      const byId = new Map(all.map(a => [a.agent_id, a]));
      const live = (id: string) => { const a = byId.get(id); return !!a && !TERMINAL_AGENT.has(a.status); };
      for (let p = byId.get(params.waiter)?.parent; p; p = byId.get(p)?.parent)
        if (params.targets.includes(p) && live(p)) fail("deadlock", `deadlock: ${params.waiter} awaits its ancestor ${p}, which cannot finish before its descendants`);
      const edges = new Map<string, string[]>();
      for (const r of (await c.db.execute("SELECT waiter, target FROM awaits")) as any[]) {
        if (!live(r.waiter) || r.waiter === params.waiter) continue;
        edges.set(r.waiter, [...(edges.get(r.waiter) ?? []), r.target]);
      }
      // Path target → … → waiter means the new edges close a cycle.
      for (const t of params.targets) {
        if (!live(t)) continue;
        const path = findPath(edges, t, params.waiter);
        if (path) {
          await txn(c, async (tx: RawAccess) => { await addEvent(tx, "DEADLOCK_DETECTED", params.waiter, { cycle: [params.waiter, ...path] }, `deadlock-${params.waiter}-${t}-${Date.now()}`); }, { name: "scopeDeadlock" });
          fail("deadlock", `deadlock: await cycle ${[params.waiter, ...path].join(" → ")}`);
        }
      }
      // Pin the start of the wait to the delivery cursor. Even if the provider takes a message
      // between polls, its current tool call must yield. Only an actual read advances delivery.
      const waiter = byId.get(params.waiter);
      const delivered = Number(waiter?.delivered_seq ?? 0);
      const inboxAfter = params.watchInbox && waiter?.mode === "orchestrate"
        ? Math.min(delivered, Math.max(0, params.inboxAfter ?? delivered)) : undefined;
      let inbox: { after: number; seq: number; nextTurn?: true } | undefined;
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("DELETE FROM awaits WHERE waiter = ?", params.waiter);
        if (inboxAfter !== undefined) {
          const [first] = await tx.execute(
            "SELECT seq, next_turn IS NOT NULL AS deferred FROM messages WHERE to_agent = ? AND seq > ? AND quiet = 0 ORDER BY seq LIMIT 1",
            params.waiter, inboxAfter,
          );
          if (first) {
            inbox = { after: inboxAfter, seq: Number(first.seq), ...(first.deferred ? { nextTurn: true } : {}) };
            return; // No stale edges while the planner handles the interruption.
          }
        }
        for (const t of params.targets) await tx.execute("INSERT OR REPLACE INTO awaits (waiter, target, since) VALUES (?, ?, ?)", params.waiter, t, Date.now());
      }, { name: "scopeAwaitBegin" });
      return { ok: true, ...(inboxAfter !== undefined ? { inboxAfter } : {}), ...(inbox ? { inbox } : {}) };
    },
    async awaitEnd(c, params: { waiter: string }) {
      await c.db.execute("DELETE FROM awaits WHERE waiter = ?", params.waiter);
      return { ok: true };
    },
    async listAwaits(c, _p: Record<string, never>) {
      return ((await c.db.execute("SELECT waiter, target, since FROM awaits ORDER BY since")) as any[]).map((r) => ({ waiter: r.waiter as string, target: r.target as string, since: Number(r.since) }));
    },

    /** A drive attempt failed: record it (redacted) and say how many identical failures are in a row. */
    async driveFailed(c, params: { agentId: string; kind: string; message: string; attempt: number; driver: string }) {
      const message = redactShapes(params.message).slice(0, 1000);
      let consecutive = 1;
      await txn(c, async (tx: RawAccess) => {
        const evs = await tx.execute("SELECT type, data FROM scope_events WHERE agent_id = ? ORDER BY seq DESC LIMIT 50", params.agentId);
        for (const e of evs as any[]) {
          if (e.type === "TOKEN_REVOKED" || e.type === "MESSAGE_SENT" || e.type === "AGENT_STEP") continue;
          if (e.type !== "DRIVE_FAILED") break;
          const d = JSON.parse(String(e.data));
          if (d.kind === params.kind && d.message === message) consecutive++; else break;
        }
        await addEvent(tx, "DRIVE_FAILED", params.agentId, { kind: params.kind, error_kind: params.kind, message, attempt: params.attempt, driver: params.driver, consecutive }, `drivefail-${params.driver}-${params.attempt}`);
        // The driver is gone for now: let the next attempt (this process or another) claim at once.
        await tx.execute("UPDATE agents_v2 SET driver = NULL, driver_until = 0 WHERE agent_id = ? AND driver = ?", params.agentId, params.driver);
      }, { name: "scopeDriveFailed" });
      return { consecutive };
    },
    async revokeToken(c, params: { jti: string; reason?: string; agentId?: string }) {
      await txn(c, async (tx: RawAccess) => {
        await tx.execute("INSERT OR IGNORE INTO revoked (jti, reason, at) VALUES (?, ?, ?)", params.jti, params.reason ?? null, Date.now());
        await addEvent(tx, "TOKEN_REVOKED", params.agentId ?? null, { jti: params.jti, reason: params.reason ?? null }, `revoke-${params.jti}`);
      }, { name: "scopeRevoke" });
      return { revoked: true };
    },
    /** A plugin gate's audit on the run's stream (plugin API §13.1): a plugin denied or held an operation
     *  (plugin.gate_denied), or `merge --operator` bypassed plugin vetoes (plugin.gate_bypassed). `key` dedupes. */
    async recordGateEvent(c, params: { type: "PLUGIN_GATE_DENIED" | "PLUGIN_GATE_BYPASSED"; data: Record<string, unknown>; key?: string }) {
      await txn(c, async (tx: RawAccess) => {
        await addEvent(tx, params.type, null, params.data, params.key ?? `gate-${params.type}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      }, { name: "scopeGateEvent" });
      return { ok: true };
    },
    /** One of the verification layer's events on the run's stream (ADR-030; verifier-interface.md §6): an evidence
     *  record was written, a claim was judged, the policy decided. `key` dedupes (a resumed verification tells each once). */
    async recordVerificationEvent(c, params: { type: "EVIDENCE_RECORDED" | "VERIFICATION_CLAIM_JUDGED" | "VERIFICATION_DECIDED"; data: Record<string, unknown>; key: string }) {
      await txn(c, async (tx: RawAccess) => {
        await addEvent(tx, params.type, null, params.data, params.key);
      }, { name: "scopeVerificationEvent" });
      return { ok: true };
    },
    /** A plugin's own event on the run's stream (plugin API §4.7.4): `type` is plugin.<name>.<event>, which only the
     *  host writes, for that plugin (the kernel never writes a three-part plugin.* type). `entity` and `text` are the
     *  plugin's; `data` is already redacted. Never an agent's event (agent_id stays null). `key` dedupes. */
    async recordPluginEvent(c, params: { type: string; entity: string; text: string; data: Record<string, unknown>; key: string }) {
      if (eventTypeOwner(params.type)?.kind !== "plugin") throw new UserError(`not a plugin's event type: ${params.type}`, { code: "invalid" });
      let seq = 0;
      await txn(c, async (tx: RawAccess) => {
        const dup = await tx.execute("SELECT seq FROM scope_events WHERE idem_key = ?", params.key);
        if (dup.length) { seq = Number(dup[0]!.seq); return; }
        const last = await tx.execute("SELECT COALESCE(MAX(seq), 0) AS s FROM scope_events");
        seq = Number(last[0]?.s ?? 0) + 1;
        await tx.execute("INSERT INTO scope_events (seq, at, type, agent_id, data, idem_key, entity, text) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)",
          seq, Date.now(), params.type, JSON.stringify(params.data), params.key, params.entity, params.text);
        noteAppended(tx, seq);
      }, { name: "scopePluginEvent" });
      return { seq };
    },
    async isRevoked(c, params: { jti: string }) {
      return { revoked: (await c.db.execute("SELECT 1 FROM revoked WHERE jti = ?", params.jti)).length > 0 };
    },

    /** Mailbox: `send` appends (idempotent by key); `inbox` reads messages after a cursor. */
    /**
     * A message to an agent (idempotent by `key`). ADR-026 §1: every agent of a run that isn't archived takes messages.
     * One whose last attempt ended (idle: done, failed, cancelled) continues: its next attempt starts with this message
     * as its first turn, in this transaction (agent.continued). An archived run refuses (`archived`). `model`/`effort`
     * (capability agents.messages.model) apply to its next turn: at once for an idle agent; for a working one, the
     * message is held until its current turn ends, then it continues as a new attempt with them.
     */
    async sendMessage(c, params: SendParams) {
      return sendImpl(c, params);
    },

    /**
     * ADR-026 §4: the agent asks a question and stops. Recorded on the agent (Agent.asked) and as agent.asked, addressed
     * to its parent (or the user at the root). A parent waiting on it with a wake is woken by agent.asked; any other
     * parent finds the question in its mailbox (an idle one continues to read it). Idempotent by `key`; one open question
     * per agent.
     */
    async ask(c, params: { agentId: string; own?: AskedPart[]; question?: string; recommend?: string; options?: string[]; files?: Array<{ name: string; text: string }>; why?: string | null; holds?: string | null; key?: string }) {
      const v = (() => { try { return params.own ? { ...parseOwn(params.own) } : { ...parseAsk(params), questions: undefined }; } catch (e) { return fail("usage", (e as Error).message); } })();
      // A CLI's own call ids start over with each attempt.
      const epoch = params.own ? `${((await c.db.execute("SELECT epoch FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[])[0]?.epoch ?? 0}:` : "";
      const idem = params.key ? `${params.agentId}:${epoch}${params.key}` : null;
      if (idem) {
        const r = (await c.db.execute("SELECT * FROM questions WHERE idem_key = ?", idem)) as any[];
        if (r.length) return { question: questionRow(r[0]), replayed: true };
      }
      const questionId = stableId("job", `${params.agentId}:ask`, idem ?? undefined).replace(/^job-/, "qst-");
      let told: string | null = null;
      await txn(c, async (tx: RawAccess) => {
        const a = ((await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[]).map(rowToAgent)[0];
        if (!a) fail("not_found", `agent ${params.agentId} not found`);
        if (TERMINAL_AGENT.has(a!.status) || a!.status === "paused") fail("conflict", `${params.agentId} is ${a!.status}: only a working agent asks`);
        const open = await openQuestion(tx, params.agentId);
        if (open) fail("conflict", `you already asked ${open.questionId} and it isn't answered yet: end your turn, its answer comes to you as a message`);
        const now = Date.now();
        const files: QuestionFile[] = [];
        for (const f of v.files) {
          const text = redactShapes(f.text), a = attach(text, "text/plain; charset=utf-8");
          await tx.execute("INSERT OR IGNORE INTO attachments (id, sha256, bytes, media_type, body, at) VALUES (?, ?, ?, ?, ?, ?)", a.id, a.sha256, a.bytes, a.mediaType, text, now);
          files.push({ name: redactShapes(f.name), attachment: a.id });
        }
        await tx.execute(`INSERT INTO questions (question_id, agent_id, epoch, idem_key, to_agent, question, recommend, options, why, holds, state, asked_at, leads, files, questions)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`, questionId, params.agentId, a!.epoch, idem, a!.parent, v.question, v.recommend, JSON.stringify(v.options), v.why, v.holds, now,
          v.leads.some(Boolean) ? JSON.stringify(v.leads) : null, files.length ? JSON.stringify(files) : null, v.questions ? JSON.stringify(v.questions) : null);
        const q = questionRow(((await tx.execute("SELECT * FROM questions WHERE question_id = ?", questionId)) as any[])[0]);
        await tx.execute("UPDATE agents_v2 SET asked = ?, updated_at = ? WHERE agent_id = ?", JSON.stringify(askedState(q)), now, params.agentId);
        await addEvent(tx, "AGENT_ASKED", params.agentId, askedData(q), `ask-${questionId}`);
        await putQuestionItemTx(tx, questionId);
        if (a!.parent && (await tellAddressee(tx, q, a!.parent, null)) !== "none") told = a!.parent;
      }, { name: "scopeAsk" });
      agentsChanged(c);
      if (told) { messagesChanged(c, [told]); await continueAddressee(c, told); }
      return { question: questionRow(((await c.db.execute("SELECT * FROM questions WHERE question_id = ?", questionId)) as any[])[0]) };
    },

    /**
     * ADR-026 §4, §9.1: answer a question (an approval decided with an answer, `capcomd answer` in a VM). The answer is a
     * message to the asker that continues it. `recommended`: take its recommendation. A person may answer a question an
     * agent already answered, and their answer replaces it (the user's answer wins); nobody answers after a person did.
     */
    async answerQuestion(c, params: { questionId: string; by: string; answer?: string | null; recommended?: boolean; note?: string | null; key?: string }) {
      const r = (await c.db.execute("SELECT * FROM questions WHERE question_id = ?", params.questionId)) as any[];
      if (!r.length) fail("not_found", `question ${params.questionId} not found`);
      const q = questionRow(r[0]);
      if (q.kind === "profile") fail("forbidden", `${q.questionId} is a profile ${q.agentId} proposed: only the user decides it (Create or Decline in the app)`);
      if (params.key) { const m = (await c.db.execute("SELECT seq FROM messages WHERE idem_key = ?", params.key)) as any[]; if (m.length) return { question: q, seq: Number(m[0]!.seq), replayed: true }; }
      if (q.state === "withdrawn") fail("conflict", `${q.questionId} was withdrawn: ${q.agentId} was cancelled`);
      if (q.state === "answered" && !(isPerson(params.by) && q.answeredBy && !isPerson(q.answeredBy))) fail("already_answered", `${q.questionId} was already answered by ${isPerson(q.answeredBy ?? "") ? "the user" : q.answeredBy}: ${q.answer}`);
      if (params.recommended && !q.recommend) fail("usage", `${q.agentId} recommended no answer to ${q.questionId}: write the answer`);
      const answer = (params.recommended ? q.recommend : String(params.answer ?? "")).replace(/\s+/g, " ").trim();
      if (!answer) fail("usage", "an answer needs its text (or take the recommendation)");
      const note = params.note ? String(params.note).trim() || null : null;
      const body = answerMessage(q, { by: params.by, answer, note, replaces: q.state === "answered" ? q.answeredBy : null });
      // The answer as capcomd words it is bookkeeping: the asker's question item says it (a plain message that answers stays as written).
      const sent = await sendImpl(c, { to: q.agentId, from: params.by, body, ...(params.key ? { key: params.key } : {}), answers: { questionId: q.questionId, answer, note }, internal: true });
      return { question: questionRow(((await c.db.execute("SELECT * FROM questions WHERE question_id = ?", q.questionId)) as any[])[0]), ...sent };
    },

    /**
     * Capability profiles.propose: the agent proposes a profile and stops, as it does when it asks (ADR-026 §4): a row of
     * the questions table (kind profile, `prp-…`), always the user's (never an agent's, so nothing is told to its parent),
     * on the agent (Agent.asked) and as agent.asked. Idempotent by `key`; one open question or proposal per agent; at most
     * `max` proposals per run (the run's whole history: declined and withdrawn ones count).
     */
    async proposeProfile(c, params: { agentId: string; proposal: StoredProposal; why?: string | null; holds?: string | null; max: number; key?: string }) {
      const idem = params.key ? `${params.agentId}:${params.key}` : null;
      if (idem) {
        const r = (await c.db.execute("SELECT * FROM questions WHERE idem_key = ?", idem)) as any[];
        if (r.length) return { question: questionRow(r[0]), replayed: true };
      }
      const questionId = stableId("job", `${params.agentId}:propose`, idem ?? undefined).replace(/^job-/, "prp-");
      const name = params.proposal.name;
      // The reason and "what waits on it" are the proposer's words: over a limit it is refused, never cut short.
      const { why, holds } = (() => { try { return parseWhyHolds(params); } catch (e) { return fail("usage", (e as Error).message); } })();
      await txn(c, async (tx: RawAccess) => {
        const a = ((await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[]).map(rowToAgent)[0];
        if (!a) fail("not_found", `agent ${params.agentId} not found`);
        if (TERMINAL_AGENT.has(a!.status) || a!.status === "paused") fail("conflict", `${params.agentId} is ${a!.status}: only a working agent proposes`);
        const open = await openQuestion(tx, params.agentId);
        if (open) fail("conflict", `you already ${open.kind === "profile" ? "proposed" : "asked"} ${open.questionId} and it isn't answered yet: end your turn, its answer comes to you as a message`);
        const made = Number(((await tx.execute("SELECT COUNT(*) AS n FROM questions WHERE kind = 'profile'")) as any[])[0]!.n);
        if (made >= params.max) fail("limit", `this run has made ${made} profile proposal${made === 1 ? "" : "s"}, the most it may (${params.max}): don't propose another; carry on with the profiles you have, or ask the user`);
        const now = Date.now();
        await tx.execute(`INSERT INTO questions (question_id, agent_id, epoch, idem_key, to_agent, question, recommend, options, why, holds, state, asked_at, kind, proposal)
          VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'open', ?, 'profile', ?)`, questionId, params.agentId, a!.epoch, idem, proposalQuestion(name), PROPOSAL_OPTIONS[0], JSON.stringify(PROPOSAL_OPTIONS), why, holds, now, JSON.stringify(params.proposal));
        const q = questionRow(((await tx.execute("SELECT * FROM questions WHERE question_id = ?", questionId)) as any[])[0]);
        await tx.execute("UPDATE agents_v2 SET asked = ?, updated_at = ? WHERE agent_id = ?", JSON.stringify(askedState(q)), now, params.agentId);
        await addEvent(tx, "AGENT_ASKED", params.agentId, askedData(q), `ask-${questionId}`);
        await putQuestionItemTx(tx, questionId);
      }, { name: "scopePropose" });
      agentsChanged(c);
      return { question: questionRow(((await c.db.execute("SELECT * FROM questions WHERE question_id = ?", questionId)) as any[])[0]) };
    },

    /**
     * Capability profiles.propose: the user's decision on a proposal (the profile, when created, is already written: the
     * daemon writes it before it records this). The proposer reads it as a message that continues it; a created profile
     * is added to the profiles it may spawn (when it may spawn at all), so it can spawn it at once. Only a person decides.
     */
    async decideProposal(c, params: { questionId: string; by: string; outcome: "created" | "declined"; note?: string | null; created?: { name: string; place: "project" | "user"; edited: boolean } | null; key?: string }) {
      const r = (await c.db.execute("SELECT * FROM questions WHERE question_id = ?", params.questionId)) as any[];
      if (!r.length) fail("not_found", `proposal ${params.questionId} not found`);
      const q = questionRow(r[0]);
      if (q.kind !== "profile" || !q.proposal) fail("usage", `${q.questionId} is a question, not a profile proposal`);
      if (!isPerson(params.by)) fail("forbidden", `${q.questionId} is a profile ${q.agentId} proposed: only the user decides it`);
      if (params.key) { const m = (await c.db.execute("SELECT seq FROM messages WHERE idem_key = ?", params.key)) as any[]; if (m.length) return { question: q, seq: Number(m[0]!.seq), replayed: true }; }
      if (q.state === "withdrawn") fail("conflict", `${q.questionId} was withdrawn: ${q.agentId} was cancelled`);
      if (q.state === "answered") fail("already_answered", `${q.questionId} was already decided: ${q.answer}`);
      if (params.outcome === "created" && !params.created) fail("usage", "a created proposal needs the profile it created");
      const note = params.note ? String(params.note).trim().slice(0, ASK_LIMITS.note) || null : null;
      const created = params.outcome === "created" ? params.created! : null;
      const body = proposalMessage(q, { outcome: params.outcome, note, created });
      let seq = 0, continued: number | null = null;
      await txn(c, async (tx: RawAccess) => {
        const row = ((await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", q.agentId)) as any[])[0];
        const target = row ? rowToAgent(row) : null;
        const cur = questionRow(((await tx.execute("SELECT * FROM questions WHERE question_id = ?", q.questionId)) as any[])[0]);
        if (cur.state !== "open") fail(cur.state === "withdrawn" ? "conflict" : "already_answered", `${q.questionId} is ${cur.state}`);
        // Bookkeeping: the proposal's item in its thread says what the user decided.
        seq = await putMessageTx(tx, { to: q.agentId, from: params.by, body, key: params.key ?? null, internal: true });
        if (created) await tx.execute("UPDATE questions SET proposal = ? WHERE question_id = ?", JSON.stringify({ ...cur.proposal, created }), q.questionId);
        const after = questionRow(((await tx.execute("SELECT * FROM questions WHERE question_id = ?", q.questionId)) as any[])[0]);
        await recordAnswer(tx, after, { by: params.by, answer: params.outcome, note, seq, extra: { kind: "profile", ...(created ? { profile: created } : {}) } }, addEvent as QuestionEvent);
        await putQuestionItemTx(tx, q.questionId);
        // It can spawn what it proposed: the new name joins the profiles it may spawn.
        if (created && target?.limits.allowSpawn && !target.limits.allowedChildProfiles.includes(created.name)) {
          const limits = { ...target.limits, allowedChildProfiles: [...target.limits.allowedChildProfiles, created.name] };
          await tx.execute("UPDATE agents_v2 SET limits = ? WHERE agent_id = ?", JSON.stringify(limits), q.agentId);
        }
        if (target && TERMINAL_AGENT.has(target.status)) continued = await continueTx(tx, target, { by: params.by, seq, next: null });
      }, { name: "scopeDecideProposal" });
      messagesChanged(c, [q.agentId]);
      agentsChanged(c);
      if (continued !== null) await startDriver(runIdOf(c) ?? "", q.agentId).catch(() => {});
      return { question: questionRow(((await c.db.execute("SELECT * FROM questions WHERE question_id = ?", q.questionId)) as any[])[0]), seq, ...(continued !== null ? { continued: true } : {}) };
    },

    /** ADR-026 §9.1: the question's addressee can't decide: it goes to the addressee's parent, or to the user at the root. */
    async passQuestion(c, params: { questionId: string; by: string }) {
      let to: string | null = null, told: string | null = null, q: QuestionRow | null = null;
      await txn(c, async (tx: RawAccess) => {
        const r = (await tx.execute("SELECT * FROM questions WHERE question_id = ?", params.questionId)) as any[];
        if (!r.length) fail("not_found", `question ${params.questionId} not found`);
        q = questionRow(r[0]);
        if (q.state !== "open") fail("conflict", `${q.questionId} is ${q.state}: nothing to pass up`);
        if (q.to !== params.by) fail("forbidden", `${q.questionId} isn't yours to pass up: it was asked of ${q.to ?? "the user"}`);
        const p = ((await tx.execute("SELECT parent FROM agents_v2 WHERE agent_id = ?", params.by)) as any[])[0];
        to = (p?.parent as string | null) ?? null;
        const passed = [...q.passed, params.by];
        await tx.execute("UPDATE questions SET to_agent = ?, passed = ? WHERE question_id = ?", to, JSON.stringify(passed), q.questionId);
        await tx.execute("UPDATE agents_v2 SET asked = ? WHERE agent_id = ? AND asked IS NOT NULL", JSON.stringify(askedState({ ...q, to })), q.agentId);
        await addEvent(tx, "AGENT_QUESTION_PASSED", q.agentId, { questionId: q.questionId, from: params.by, to }, `pass-${q.questionId}-${passed.length}`);
        q = { ...q, to, passed };
        await putQuestionItemTx(tx, q.questionId);
        if (to && (await tellAddressee(tx, q, to, params.by)) !== "none") told = to;
      }, { name: "scopePassQuestion" });
      agentsChanged(c);
      if (told) { messagesChanged(c, [told]); await continueAddressee(c, told); }
      return { question: q!, to };
    },

    /** ADR-026 §4: questions, newest first: one agent's (or the run's), `state` narrows (open: what waits on an answer). */
    /** Who each of these agents holds up: whoever waits on it (an await, an armed wake, a task after one it holds), and
     *  whoever waits on them. An agent that failed or was cancelled waits on nothing. */
    async heldUpBy(c, params: { agentIds: string[] }) {
      const status = new Map(((await c.db.execute("SELECT agent_id, status FROM agents_v2")) as any[]).map((r) => [r.agent_id as string, r.status as string]));
      const edges: Array<[string, string]> = ((await c.db.execute("SELECT waiter, target FROM awaits")) as any[]).map((r) => [r.waiter, r.target]);
      for (const w of (await c.db.execute("SELECT agent_id, filter FROM wakes WHERE state = 'armed'")) as any[]) {
        const f = JSON.parse(w.filter);
        for (const t of f.kind === "agents" ? f.agents : []) edges.push([w.agent_id, t]);
      }
      const tasks = ((await c.db.execute("SELECT * FROM board_tasks")) as any[]).map(rowToTask);
      const holder = new Map<string, string>();
      for (const t of tasks) if (t.status !== "done" && t.holder) holder.set(t.taskId, t.holder);
      for (const t of tasks) for (const before of t.after ?? []) if (holder.has(t.taskId) && holder.has(before)) edges.push([holder.get(t.taskId)!, holder.get(before)!]);
      const waits = (id: string) => status.has(id) && !["failed", "cancelled", "reaped"].includes(status.get(id)!);
      return heldUp(params.agentIds, edges.filter(([w, on]) => w !== on && waits(w)));
    },
    async listQuestions(c, params: { agentId?: string; state?: string } = {}) {
      const rows = (await c.db.execute("SELECT * FROM questions ORDER BY asked_at DESC, question_id")) as any[];
      return rows.map(questionRow).filter((q) => (!params.agentId || q.agentId === params.agentId) && (!params.state || q.state === params.state));
    },
    async getQuestion(c, params: { questionId: string }) {
      const r = (await c.db.execute("SELECT * FROM questions WHERE question_id = ?", params.questionId)) as any[];
      return r.length ? questionRow(r[0]) : null;
    },
    /** Full text of an attachment written by the 64 KB inline cap. */
    async getAttachment(c, params: { id: string }) {
      const r = (await c.db.execute("SELECT * FROM attachments WHERE id = ?", params.id)) as any[];
      return r.length ? { id: r[0].id as string, sha256: r[0].sha256 as string, bytes: Number(r[0].bytes), mediaType: r[0].media_type as string, body: r[0].body as string } : null;
    },
    /** How many messages `from` wrote to its teammate `to` since a person or their leader last wrote to either. */
    async saidSince(c, params: { from: string; to: string; leader: string | null }): Promise<number> {
      const wrote: any[] = await c.db.execute("SELECT from_agent, MAX(seq) AS last FROM messages WHERE to_agent IN (?, ?) AND quiet = 0 GROUP BY from_agent", params.from, params.to);
      const since = Math.max(0, ...wrote.filter((r) => r.from_agent === params.leader || isPerson(String(r.from_agent))).map((r) => Number(r.last)));
      const rows: any[] = await c.db.execute("SELECT COUNT(*) AS n FROM messages WHERE from_agent = ? AND to_agent = ? AND seq > ?", params.from, params.to, since);
      return Number(rows[0]?.n ?? 0);
    },
    async inbox(c, params: { agentId: string; after?: number; vmLimit?: number }) {
      // A VM read must not acknowledge a pending model change or anything queued behind
      // it. Even a client-supplied cursor past that boundary cannot skip the next turn.
      // Operator and plugin history reads have no such restriction.
      let after = params.after ?? 0;
      let boundary: number | undefined;
      if (params.vmLimit !== undefined) {
        const [first] = await c.db.execute(
          `SELECT m.seq FROM agents_v2 a JOIN messages m ON m.to_agent = a.agent_id
           WHERE a.agent_id = ? AND a.next_turn IS NOT NULL AND m.seq > COALESCE(a.delivered_seq,0)
             AND m.next_turn IS NOT NULL ORDER BY m.seq LIMIT 1`, params.agentId,
        );
        if (first) {
          boundary = Number(first.seq);
          after = Math.min(after, boundary - 1);
        }
      }
      const rows: Record<string, unknown>[] = await c.db.execute(
        "SELECT * FROM messages WHERE to_agent = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?",
        params.agentId, after, boundary ?? Number.MAX_SAFE_INTEGER, params.vmLimit ?? -1,
      );
      return rows.map(r => ({
        seq: Number(r.seq), from: String(r.from_agent), at: Number(r.at),
        ...(Number(r.seq) === boundary ? { nextTurn: true, body: "", skills: [] } : { body: params.vmLimit === undefined ? String(r.body) : bodyOf(r as never), skills: skillsOf(r.skills) }),
      }));
    },

    async appendLog(c, params: { agentId: string; stream: string; lines: string[] }) {
      if (!params.lines.length) return { ok: true };
      await txn(c, async (tx: RawAccess) => {
        const now = Date.now();
        for (const l of params.lines) await tx.execute("INSERT INTO agent_logs (agent_id, at, stream, line) VALUES (?, ?, ?, ?)", params.agentId, now, params.stream, redactShapes(l).slice(0, 4000));
        await tx.execute("UPDATE agents_v2 SET heartbeat_at = ? WHERE agent_id = ?", now, params.agentId);
      }, { name: "scopeLog" });
      return { ok: true };
    },
    /**
     * Thread items an agent's runner built (packages/agent-thread), and the images its tools returned. An item whose
     * stored rev is already this high is left alone (a replayed write). Agent text is redacted again here.
     */
    async putItems(c, params: { agentId: string; items: ItemDraft[]; attachments?: ThreadAttachment[] }) {
      if (!params.items.length && !params.attachments?.length) return { seq: null };
      let last: number | null = null;
      const written: ItemDraft[] = [];
      await txn(c, async (tx: RawAccess) => {
        for (const a of params.attachments ?? []) {
          if (!/^att-[0-9a-f]{24}$/.test(a.id) || !IMAGE_TYPES.includes(a.mime as any) || a.bytes > IMAGE_MAX_BYTES) continue;
          await tx.execute("INSERT OR IGNORE INTO attachments (id, sha256, bytes, media_type, body, at) VALUES (?, ?, ?, ?, ?, ?)", a.id, a.sha256, a.bytes, `${a.mime};base64`, a.base64, Date.now());
        }
        for (const it of params.items) { const seq = await putItemTx(tx, params.agentId, it); if (seq !== null) { last = seq; written.push(it); } }
        await tx.execute("UPDATE agents_v2 SET heartbeat_at = ? WHERE agent_id = ?", Date.now(), params.agentId);
      }, { name: "scopeItems" });
      // agent.item (plugin API §6.6.9): each item written, after the commit, for transcript exporters and cost observers.
      if (written.length && hooks.listening("agent.item")) {
        const r = (await c.db.execute("SELECT run_id, profile FROM agents_v2 WHERE agent_id = ?", params.agentId))[0];
        const agent = { id: params.agentId, runId: String(r?.run_id ?? runIdOf(c) ?? ""), profile: (r?.profile as string | null) ?? null };
        for (const it of written) hooks.fire("agent.item", "observe", { agent, item: { ...redactShapes(it), agentId: params.agentId, untrusted: true } as any }, { principal: principalOf(null), entity: `${it.id}@${it.rev}`, runId: agent.runId, agentId: params.agentId });
      }
      return { seq: last };
    },
    /** Thread items after `after` (seq), oldest write first; one agent's, or the whole run's. `shared`: only items that
     *  aren't bookkeeping (ADR-026 §7). */
    async getItems(c, params: { agentId?: string; after?: number; limit?: number; shared?: boolean }) {
      const only = params.shared ? " AND internal = 0" : "";
      const rows = (params.agentId
        ? await c.db.execute(`SELECT * FROM agent_items WHERE agent_id = ? AND seq > ?${only} ORDER BY seq LIMIT ?`, params.agentId, params.after ?? 0, params.limit ?? 200)
        : await c.db.execute(`SELECT * FROM agent_items WHERE seq > ?${only} ORDER BY seq LIMIT ?`, params.after ?? 0, params.limit ?? 200)) as any[];
      return rows.map(itemRow);
    },
    /** One agent's items by position, newest first: those placed before `before` (an `order`), else the newest. */
    async getItemsBefore(c, params: { agentId: string; before?: number; limit?: number; shared?: boolean }) {
      const only = params.shared ? " AND internal = 0" : "";
      const rows = (params.before !== undefined
        ? await c.db.execute(`SELECT * FROM agent_items WHERE agent_id = ? AND ord < ?${only} ORDER BY ord DESC LIMIT ?`, params.agentId, params.before, params.limit ?? 200)
        : await c.db.execute(`SELECT * FROM agent_items WHERE agent_id = ?${only} ORDER BY ord DESC LIMIT ?`, params.agentId, params.limit ?? 200)) as any[];
      return rows.map(itemRow);
    },
    /** The run's newest thread write (a live-frame cursor). */
    async itemsHead(c) {
      const r = (await c.db.execute("SELECT COALESCE(MAX(seq), 0) AS m FROM agent_items")) as any[];
      return Number(r[0]?.m ?? 0);
    },

    async getLogs(c, params: { agentId: string; tail?: number; after?: number }) {
      const rows = (params.after !== undefined
        ? await c.db.execute("SELECT * FROM agent_logs WHERE agent_id = ? AND seq > ? ORDER BY seq LIMIT ?", params.agentId, params.after, params.tail ?? 200)
        : await c.db.execute("SELECT * FROM (SELECT * FROM agent_logs WHERE agent_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq", params.agentId, params.tail ?? 200)) as any[];
      return rows.map((r) => ({ seq: Number(r.seq), at: Number(r.at), stream: r.stream as string, line: r.line as string }));
    },

    /**
     * Cancel an agent and all its descendants (or the whole run when agentId is omitted).
     * Each agent is cancelled in its own transaction, in pre-order (target first, then its subtree),
     * so a crash mid-way leaves a prefix that the retried (idempotent) call completes.
     */
    async cancel(c, params: { agentId?: string; reason?: string }) {
      const order = await preorder(c, params.agentId);
      const cancelled: string[] = [];
      let i = 0;
      for (const a of order) {
        if (TERMINAL_AGENT.has(a.status)) {
          // An idle agent stays as it was, but what would start it again ends (ADR-026 §3, §4): its schedules, and the
          // question it asked (nobody waits on its answer now).
          await txn(c, async (tx: RawAccess) => {
            for (const w of ((await tx.execute("SELECT * FROM wakes WHERE agent_id = ? AND state = 'armed'", a.agentId)) as any[]).map(wakeRow)) await cancelWake(tx, w, "ended", addEvent as AddEvent);
            await putQuestionItemTx(tx, await withdrawQuestions(tx, a.agentId, "cancelled", addEvent as QuestionEvent));
          }, { name: "scopeCancelIdle" });
          continue;
        }
        await txn(c, async (tx: RawAccess) => {
          await tx.execute("UPDATE agents_v2 SET status = 'cancelled', driver = NULL, driver_until = 0, updated_at = ? WHERE agent_id = ? AND status NOT IN ('done','failed','cancelled')", Date.now(), a.agentId);
          await addEvent(tx, "AGENT_CANCELLED", a.agentId, { reason: params.reason ?? null, by: params.agentId ?? "run" }, perEpoch(`cancel-${a.agentId}`, a.epoch));
        }, { name: "scopeCancel" });
        cancelled.push(a.agentId);
        if (++i === 1) killpoint("scope.cancel.mid");
      }
      if (cancelled.length) agentsChanged(c);
      return { cancelled, affected: order.map((a) => a.agentId) };
    },

    /** verify / merge / check records (ADR-016 step 2; checks: plugin API §16.1): start is idempotent by id; same id +
     *  other params = conflict. A check's events name the agent it checked, else the agent that asked for it. */
    async startOp(c, params: { opId: string; kind: "verify" | "merge" | "check"; paramsHash: string; data: Record<string, unknown>; approvalDiff?: Record<string, unknown> }) {
      const get = async () => { const r = await c.db.execute("SELECT * FROM ops WHERE op_id = ?", params.opId); return r.length ? opRow(r[0]) : null; };
      const have = await get();
      if (have) {
        if (have.paramsHash !== params.paramsHash) fail("conflict", `${params.opId} already exists with different parameters`);
        return { created: false, op: have };
      }
      let created = false;
      await txn(c, async (tx: RawAccess) => {
        const again = await tx.execute("SELECT params_hash FROM ops WHERE op_id = ?", params.opId);
        if (again.length) { if (again[0]!.params_hash !== params.paramsHash) fail("conflict", `${params.opId} already exists with different parameters`); return; }
        const now = Date.now();
        // Recovery may run after any commit. Never expose a protected merge as runnable before approval.
        const park = params.kind === "merge" && params.data.approval === true;
        const data = park && params.approvalDiff ? { ...params.data, diff: params.approvalDiff } : params.data;
        await tx.execute("INSERT INTO ops (op_id, kind, params_hash, state, data, result, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)",
          params.opId, params.kind, params.paramsHash, park ? "awaiting_approval" : "running", JSON.stringify(data), now, now);
        await addEvent(tx, params.kind === "verify" ? "VERIFY_STARTED" : params.kind === "check" ? "CHECK_STARTED" : "MERGE_STARTED", opAgent(params.kind, params.data), { id: params.opId, ...params.data }, `start-${params.opId}`);
        if (park) await addEvent(tx, "MERGE_AWAITING_APPROVAL", opAgent(params.kind, data), {
          id: params.opId, target: data.target, ref: data.ref, branch: data.branch ?? null,
          reason: `target ${data.target} is protected`, ...(data.diff ? { diff: data.diff } : {}),
          ...(data.askedBy ? { askedBy: data.askedBy } : {}),
        }, `park-${params.opId}`);
        created = true;
      }, { name: "scopeStartOp" });
      if (created) opsChanged(c, params.opId);
      return { created, op: (await get())! };
    },

    /** Records from before atomic parking can still say running with no approval. Only a
     * decision committed in this scope authorizes recovery of a protected merge. */
    async mergeApproved(c, p: { opId: string }) {
      const rows = await c.db.execute("SELECT 1 FROM scope_events WHERE idem_key = ? AND type = 'MERGE_APPROVED'", `approve-${p.opId}`);
      return rows.length > 0;
    },

    async finishOp(c, params: { opId: string; state: "passed" | "failed" | "merged"; result: Record<string, unknown> }) {
      await txn(c, async (tx: RawAccess) => {
        const r = await tx.execute("SELECT * FROM ops WHERE op_id = ?", params.opId);
        if (!r.length) fail("not_found", `${params.opId} not found`);
        const op = opRow(r[0]);
        if (op.state !== "running") return;
        const type = op.kind === "verify" ? (params.state === "passed" ? "VERIFY_PASSED" : "VERIFY_FAILED")
          : op.kind === "check" ? (params.state === "passed" ? "CHECK_PASSED" : "CHECK_FAILED") : params.state === "merged" ? "MERGED" : "MERGE_FAILED";
        // A check's output (up to 64 KB) stays on its record; its event says how it went.
        const evData = op.kind === "check" ? { ...params.result, checks: { ...((params.result.checks ?? {}) as Record<string, unknown>), output: undefined } } : params.result;
        await tx.execute("UPDATE ops SET state = ?, result = ?, updated_at = ? WHERE op_id = ? AND state = 'running'", params.state, JSON.stringify(params.result), Date.now(), params.opId);
        // Work landed: a driver's goal that was stopped because nothing had (goalDone) isn't stopped for that any more.
        if (params.state === "merged") {
          const st = (await tx.execute("SELECT v FROM scope_meta WHERE k = 'goal_stopped'")) as any[];
          if (st.length && JSON.parse(st[0]!.v as string)?.plannerId === null) await tx.execute("DELETE FROM scope_meta WHERE k = 'goal_stopped'");
        }
        await addEvent(tx, type, opAgent(op.kind, op.data), JSON.parse(JSON.stringify({ id: params.opId, ...evData })), `finish-${params.opId}`);
      }, { name: "scopeFinishOp" });
      opsChanged(c, params.opId);
      return opRow((await c.db.execute("SELECT * FROM ops WHERE op_id = ?", params.opId))[0]);
    },

    async getOp(c, params: { opId: string }) {
      const r = await c.db.execute("SELECT * FROM ops WHERE op_id = ?", params.opId);
      return r.length ? opRow(r[0]) : null;
    },

    /** Merges into a protected target wait for the operator: running → awaiting_approval (idempotent). `diff`, the files
     *  the branch changes (read before parking), is kept on the op and the event, so the approval can show them. A merge
     *  a plugin held (`heldBy`, merge.landing) keeps the hold, and the holds approved before it (`approvedHolds`), on the
     *  op: the approval shows the plugin's reason, and only approving it satisfies that hold. A merge parks again when a
     *  plugin holds it after an approval (a protected target's, or another plugin's hold): each park is its own event. */
    async parkOp(c, params: { opId: string; reason: string; diff?: Record<string, unknown>; heldBy?: { plugin: string; reason: string; holdId?: string }; approvedHolds?: Array<{ plugin: string; reason: string; holdId?: string }> }) {
      await txn(c, async (tx: RawAccess) => {
        const r = await tx.execute("SELECT * FROM ops WHERE op_id = ?", params.opId);
        if (!r.length) fail("not_found", `${params.opId} not found`);
        const op = opRow(r[0]);
        if (op.state !== "running") return;
        const data = { ...op.data, ...(params.diff ? { diff: params.diff } : {}), ...(params.heldBy ? { heldBy: params.heldBy, approvedHolds: params.approvedHolds ?? [] } : {}) };
        await tx.execute("UPDATE ops SET state = 'awaiting_approval', data = ?, updated_at = ? WHERE op_id = ? AND state = 'running'", JSON.stringify(data), Date.now(), params.opId);
        const diff = params.diff ?? (data.diff as Record<string, unknown> | undefined);
        await addEvent(tx, "MERGE_AWAITING_APPROVAL", (op.data.agentId as string) ?? null, { id: params.opId, target: op.data.target, ref: op.data.ref, branch: op.data.branch ?? null, reason: params.reason, ...(diff ? { diff } : {}), ...(op.data.askedBy ? { askedBy: op.data.askedBy } : {}), ...(params.heldBy ? { heldBy: params.heldBy } : {}) }, await nthKey(tx, `park-${params.opId}`));
      }, { name: "scopeParkOp" });
      opsChanged(c, params.opId);
      return opRow((await c.db.execute("SELECT * FROM ops WHERE op_id = ?", params.opId))[0]);
    },

    /** The operator's decision on a parked merge: approve → running again (the merge then runs), with a plugin's hold
     *  (`heldBy`) added to its `approvedHolds`; deny → failed. */
    async decideOp(c, params: { opId: string; approve: boolean; by: string; reason?: string }) {
      let decided = false;
      await txn(c, async (tx: RawAccess) => {
        const r = await tx.execute("SELECT * FROM ops WHERE op_id = ?", params.opId);
        if (!r.length) fail("not_found", `${params.opId} not found`);
        const op = opRow(r[0]);
        if (op.state !== "awaiting_approval") return;
        const now = Date.now();
        if (params.approve) {
          // A plugin's hold the person approved goes on the merge's record with the ones approved before it
          // (`approvedHolds`, plugin API §6.6.15): what the re-run lands past, and what a reader sees was approved.
          const held = op.data.heldBy as PluginHold | undefined;
          const before = (op.data.approvedHolds as PluginHold[] | undefined) ?? [];
          const data = held && !before.some((h) => sameHold(h, { ...held, text: held.reason })) ? { ...op.data, approvedHolds: [...before, held] } : op.data;
          await tx.execute("UPDATE ops SET state = 'running', data = ?, updated_at = ? WHERE op_id = ? AND state = 'awaiting_approval'", JSON.stringify(data), now, params.opId);
          await addEvent(tx, "MERGE_APPROVED", (op.data.agentId as string) ?? null, { id: params.opId, by: params.by }, await nthKey(tx, `approve-${params.opId}`));
        } else {
          const result = { merged: false, status: "denied", by: params.by, ...(params.reason ? { reason: params.reason } : {}) };
          await tx.execute("UPDATE ops SET state = 'failed', result = ?, updated_at = ? WHERE op_id = ? AND state = 'awaiting_approval'", JSON.stringify(result), now, params.opId);
          await addEvent(tx, "MERGE_DENIED", (op.data.agentId as string) ?? null, { id: params.opId, ...result }, `deny-${params.opId}`);
        }
        decided = true;
      }, { name: "scopeDecideOp" });
      if (decided) opsChanged(c, params.opId);
      return { decided, op: opRow((await c.db.execute("SELECT * FROM ops WHERE op_id = ?", params.opId))[0]) };
    },

    /** One indexed run per lookup. Never transfer goals, contracts, transcripts or operation results to enumerate runs. */
    async reviewSummary(c, p: { brief?: boolean }): Promise<{
      progress?: { state: string; revision: number; agentsByStatus: Record<string, number>; runningOps: number;
        pendingQuestions: number; pendingApprovals: number; latestVerification: string | null };
      state: string; archived: boolean; merges: string[];
      questions: { questionId: string; agentId: string; kind: string; to: string | null }[];
    } | null> {
      return c.db.transaction(async (tx: RawAccess) => {
        const meta = await tx.execute("SELECT k, CASE WHEN k = 'ended' THEN v END AS v FROM scope_meta WHERE k IN ('init', 'ended', 'archived')");
        if (!meta.some(r => r.k === "init")) return null;
        const ended = meta.find(r => r.k === "ended");
        const agents = await tx.execute(`SELECT status, parent, asked IS NOT NULL AS asked, ${ARMED_WAKES} FROM agents_v2 a`);
        const questions = (await tx.execute("SELECT question_id, agent_id, kind, to_agent FROM questions WHERE state = 'open' ORDER BY asked_at, question_id"))
          .map(r => ({ questionId: String(r.question_id), agentId: String(r.agent_id), kind: r.kind === "profile" ? "profile" : "question", to: r.to_agent ?? null }));
        const ops = await tx.execute("SELECT op_id, state FROM ops WHERE state IN ('awaiting_approval', 'running') ORDER BY created_at, op_id");
        const merges = ops.filter(o => o.state === "awaiting_approval").map(o => String(o.op_id));
        const state = ended ? String(JSON.parse(String(ended.v)).state) : questions.length || merges.length ? "waiting" :
          ops.length ? "running" : goalState(agents.map(a => ({ status: String(a.status), parent: a.parent as string | null,
            asked: !!a.asked, held: a.status === "done" && Number(a.armed_wakes) > 0 })));
        const archived = meta.some(r => r.k === "archived");
        if (!p.brief) return { state, archived, questions, merges };
        const [head] = await tx.execute(`SELECT COALESCE(MAX(seq), 0) AS revision,
          (SELECT op_id FROM ops WHERE kind = 'verify' ORDER BY created_at DESC, op_id DESC LIMIT 1) AS latest FROM scope_events`);
        return { state, archived, questions: [], merges: [], progress: {
          state, revision: Number(head!.revision), latestVerification: head!.latest == null ? null : String(head!.latest),
          agentsByStatus: countStatuses(agents.map(a => String(a.status))),
          runningOps: ops.length - merges.length, pendingQuestions: questions.length, pendingApprovals: merges.length,
        } };
      }, { name: "scopeReviewSummary" });
    },

    /** Resolve the selected refs before fetching Git heads. Only the final read needs a full snapshot. */
    async reviewRefs(c, { opId }: { opId: string }): Promise<{ id: string; branch: string; target: string } | null> {
      const rows = await c.db.execute("SELECT data FROM ops WHERE op_id = ? AND kind = 'verify'", opId);
      if (!rows.length) return null;
      const { branch, target } = JSON.parse(String(rows[0]!.data));
      return typeof branch === "string" && typeof target === "string" ? { id: opId, branch, target } : null;
    },

    async reviewRevision(c, _p: Record<string, never>) {
      const rows = await c.db.execute("SELECT COALESCE(MAX(seq), 0) AS n FROM scope_events");
      return Number(rows[0]!.n);
    },

    /** One consistent, read-only snapshot for a returning driver. No agent environments or logs cross this boundary. */
    async reviewSnapshot(c, p: { verification?: string }) {
      let snapshot: ReviewSnapshot | null = null;
      await c.db.transaction(async (tx: RawAccess) => {
        const init = await tx.execute("SELECT 1 FROM scope_meta WHERE k = 'init'");
        if (!init.length) return;
        const ended = await tx.execute("SELECT v FROM scope_meta WHERE k = 'ended'");
        const seq = await tx.execute("SELECT COALESCE(MAX(seq), 0) AS n FROM scope_events");
        const agents = await tx.execute(`SELECT a.agent_id, a.parent, a.status, a.result, a.contract, a.epoch, a.checkpoint, ${ARMED_WAKES} FROM agents_v2 a ORDER BY a.created_at, a.agent_id`);
        const ops = await tx.execute("SELECT * FROM ops ORDER BY created_at, op_id");
        const questions = await tx.execute("SELECT question_id, agent_id, kind FROM questions WHERE state = 'open' ORDER BY asked_at, question_id");
        snapshot = {
          revision: Number(seq[0]!.n), ended: ended.length ? JSON.parse(String(ended[0]!.v)).state : null,
          agents: agents.map(r => reviewAgent(reviewFields(r), r.contract ? JSON.parse(String(r.contract))?.check : null)),
          operations: ops.map(r => reviewOp(opRow(r), r.op_id === p.verification)),
          questions: questions.map(q => ({ id: String(q.question_id), agent: String(q.agent_id), kind: q.kind === "profile" ? "profile" : "question" })),
        };
      }, { name: "scopeReview" });
      return snapshot as ReviewSnapshot | null;
    },

    /** Ops in a state (e.g. merges awaiting approval), oldest first. */
    async listOps(c, params: { state?: string; kind?: string } = {}) {
      const rows = await c.db.execute("SELECT * FROM ops ORDER BY created_at");
      return rows.map(opRow).filter((o: ScopeOp) => (!params.state || o.state === params.state) && (!params.kind || o.kind === params.kind));
    },

    /** Is it the run's planner, the agent the user talks to? */
    async isPlanner(c, params: { agentId: string }) {
      return (await plannerOf(c.db, runIdOf(c))) === params.agentId;
    },

    // Indexed lookups keep the completion check independent of swarm size.
    async hasOrchestrated(c, params: { agentId: string; epoch: number }) {
      const rows = await c.db.execute(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM agents_v2 WHERE parent=?)
           OR EXISTS (SELECT 1 FROM scope_meta WHERE k=? AND json_extract(v,'$.epoch')=?)`,
        params.agentId, decisionKey(params.agentId), params.epoch,
      );
      return rows.length > 0;
    },

    async board(c, params: BoardCall) {
      if (params.check) {
        // The same transaction as the write, rolled back: same validation, no event, wake, counter or notice. It uses
        // c.db.transaction, not txn(): txn() runs its after-commit work (waking agents a write woke, telling followers
        // of new events, continuing idle agents) from what the transaction recorded, which a check never commits.
        let replayed = false, rolledBack = false;
        await c.db.transaction(async (tx: RawAccess) => {
          const prior = params.key ? await tx.execute("SELECT 1 FROM board_writes WHERE idem=?", JSON.stringify([params.who, params.key])) : [];
          await boardTx(tx, params, (code, msg) => fail("board_" + code, msg), addEvent, !!await archivedOf(tx), async () => {});
          replayed = prior.length > 0;
          rolledBack = true;
          throw new Error("board check rolls back");
        }, { name: "scopeBoardCheck" }).catch((e: unknown) => { if (!rolledBack) throw e; });
        return { checked: true, ...(replayed ? { replayed: true } : {}) };
      }
      let result: Record<string, unknown> = {};
      const notified: string[] = [];
      let alarm: number | undefined;
      let claimFailed = false;
      await txn(c, async tx => {
        result = await boardTx(tx, params, (code, msg) => {
          claimFailed = params.cmd.action === "claim";
          return fail("board_" + code, msg);
        }, addEvent, !!await archivedOf(tx),
          async (to, taskId, action, id) => {
            // The board remains the inbox for idle agents. A live recipient gets
            // one pointer, never a peer's text or an implicit answer to an ask.
            if (wokenIn(tx).includes(to)) return;
            const live = await tx.execute("SELECT 1 AS n FROM agents_v2 WHERE agent_id=? AND status='running' AND asked IS NULL", to);
            if (!live.length) return;
            await putMessageTx(tx, { to, from:"board", key:"board-"+id,
              body: action === "transfer"
                ? `Board transfer. Read capcomd task history ${taskId} and task work --brief for tasks with transferId ${id}.`
                : "Board " + action + ". Read capcomd task show " + taskId + " before acting." });
            notified.push(to);
          }, async () => { alarm = (await dispatchBoard(tx, addEvent)).schedule; });
      }, { name: "scopeBoard" }).catch(async error => {
        // A denied claim rolls back. Never commit failed work for telemetry
        // or replace the original board error if the counter cannot be saved.
        if (claimFailed) await countBoard(c.db, params.who, { claimFailures: 1 }).catch(() => {});
        throw error;
      });
      if (alarm !== undefined) await c.schedule.at(alarm, "boardAlarm", { at: alarm });
      if (notified.length) messagesChanged(c, notified);
      return result;
    },

    async boardAlarm(c, params: { at: number }) {
      let next: number | undefined;
      await txn(c, async tx => {
        next = (await dispatchBoard(tx, addEvent, { alarm: params.at })).schedule;
      }, { name: "scopeBoardAlarm" });
      if (next !== undefined) await c.schedule.at(next, "boardAlarm", { at: next });
    },

    // ---- ADR-016 step 3: task board with leases ----
    async taskAdd(c, params: { taskId: string; title: string; data?: unknown; after?: string[]; key?: string; paramsHash: string }) {
      if (params.taskId.startsWith("wrk-")) fail("usage","Use task plan for a contract");
      const get = async (db: any) => { const r = await db.execute("SELECT * FROM board_tasks WHERE task_id = ?", params.taskId); return r.length ? rowToTask(r[0]) : null; };
      let created = false;
      await txn(c, async (tx: RawAccess) => {
        const have = await tx.execute("SELECT params_hash FROM board_tasks WHERE task_id = ?", params.taskId);
        if (have.length) { if (have[0]!.params_hash !== params.paramsHash) fail("conflict", `task ${params.taskId} already exists with different parameters`); return; }
        const after = [...new Set(params.after ?? [])];
        const all = (await tx.execute("SELECT task_id, after_ids FROM board_tasks")) as any[];
        const known = new Set(all.map((r) => r.task_id as string));
        const missing = after.filter((d) => d !== params.taskId && !known.has(d));
        if (missing.length) fail("not_found", `--after: unknown task(s) ${missing.join(", ")}`);
        const graph = new Map<string, string[]>(all.map((r) => [r.task_id as string, r.after_ids ? JSON.parse(r.after_ids) : []]));
        graph.set(params.taskId, after);
        const cycle = findCycle(graph);
        if (cycle) fail("cycle", `--after would create a dependency cycle: ${cycle.join(" -> ")}`);
        const now = Date.now();
        await tx.execute("INSERT INTO board_tasks (task_id, title, data, status, holder, epoch, lease_until, result, idem_key, params_hash, created_at, updated_at, after_ids) VALUES (?, ?, ?, 'open', NULL, 0, 0, NULL, ?, ?, ?, ?, ?)",
          params.taskId, params.title, params.data === undefined ? null : JSON.stringify(params.data), params.key ?? null, params.paramsHash, now, now, after.length ? JSON.stringify(after) : null);
        await addEvent(tx, "TASK_ADDED", null, { taskId: params.taskId, title: params.title, ...(after.length ? { after } : {}) }, `task-add-${params.taskId}`);
        created = true;
      }, { name: "scopeTaskAdd" });
      return { created, task: (await get(c.db))! };
    },

    async taskClaim(c, params: { holder: string; taskId?: string; leaseMs: number; key?: string; paramsHash: string }) {
      let out: Record<string, unknown> = {};
      await txn(c, async (tx: RawAccess) => {
        const prev = await replay(tx, params.key, params.paramsHash);
        if (prev) { out = prev; return; }
        const now = Date.now();
        let t: BoardTask | null;
        if (params.taskId) {
          const r = await tx.execute("SELECT * FROM board_tasks WHERE task_id = ?", params.taskId);
          if (!r.length) fail("not_found", `task ${params.taskId} not found`);
          t = rowToTask(r[0]);
          const ok = claimable(t, now);
          if (!ok.ok) fail("lease_held", ok.why);
          const done = new Set(((await tx.execute("SELECT task_id FROM board_tasks WHERE status = 'done'")) as any[]).map((x) => x.task_id as string));
          const b = blockers(t, done);
          if (b.length) fail("blocked", `task ${t.taskId} is blocked by ${b.join(", ")} (not done yet)`);
        } else {
          t = pickNext((await tx.execute("SELECT * FROM board_tasks ORDER BY created_at, task_id")).map(rowToTask), now);
          if (!t) { out = { claimed: false, task: null }; return; }
        }
        const take = claimable(t, now);
        const takeover = take.ok ? take.takeover : null;
        const epoch = t.epoch + 1, until = now + params.leaseMs;
        await tx.execute("UPDATE board_tasks SET status = 'claimed', holder = ?, epoch = ?, lease_until = ?, updated_at = ? WHERE task_id = ? AND epoch = ?",
          params.holder, epoch, until, now, t.taskId, t.epoch);
        killpoint("board.claim.mid");
        if (takeover) await addEvent(tx, "TASK_LEASE_EXPIRED", null, { taskId: t.taskId, holder: takeover.holder, epoch: takeover.epoch }, `task-expired-${t.taskId}-${takeover.epoch}`);
        await addEvent(tx, "TASK_CLAIMED", null, { taskId: t.taskId, holder: params.holder, epoch, leaseUntil: until, ...(takeover ? { takeoverFrom: takeover.holder } : {}) }, `task-claim-${t.taskId}-${epoch}`);
        out = { claimed: true, taskId: t.taskId, holder: params.holder, epoch, leaseUntil: until, takeover: takeover ?? null };
        await remember(tx, params.key, "claim", params.paramsHash, out);
      }, { name: "scopeTaskClaim" });
      killpoint("board.claim.after.before_reply");
      return out;
    },

    async taskRenew(c, params: { taskId: string; holder: string; epoch: number; leaseMs: number }) {
      let out: Record<string, unknown> = {};
      await txn(c, async (tx: RawAccess) => {
        const r = await tx.execute("SELECT * FROM board_tasks WHERE task_id = ?", params.taskId);
        if (!r.length) fail("not_found", `task ${params.taskId} not found`);
        const f = fence(rowToTask(r[0]), params.holder, params.epoch);
        if (!f.ok) fail(f.code, f.why);
        const until = Date.now() + params.leaseMs;
        await tx.execute("UPDATE board_tasks SET lease_until = ?, updated_at = ? WHERE task_id = ? AND epoch = ?", until, Date.now(), params.taskId, params.epoch);
        out = { taskId: params.taskId, holder: params.holder, epoch: params.epoch, leaseUntil: until };
      }, { name: "scopeTaskRenew" });
      return out; // renewals are not events: they'd flood the log
    },

    async taskFinish(c, params: { taskId: string; holder: string; epoch: number; outcome: "done" | "released"; result?: unknown; key?: string; paramsHash: string }) {
      let out: Record<string, unknown> = {};
      await txn(c, async (tx: RawAccess) => {
        const prev = await replay(tx, params.key, params.paramsHash);
        if (prev) { out = prev; return; }
        const r = await tx.execute("SELECT * FROM board_tasks WHERE task_id = ?", params.taskId);
        if (!r.length) fail("not_found", `task ${params.taskId} not found`);
        const t = rowToTask(r[0]);
        // Same holder+epoch repeating done/release without a key: already applied, report it.
        if (t.epoch === params.epoch && t.holder === params.holder && ((params.outcome === "done" && t.status === "done"))) { out = { taskId: t.taskId, status: t.status, epoch: t.epoch, replayed: true }; return; }
        const f = fence(t, params.holder, params.epoch);
        if (!f.ok) fail(f.code, f.why);
        const now = Date.now();
        if (params.outcome === "done") {
          await tx.execute("UPDATE board_tasks SET status = 'done', result = ?, lease_until = 0, updated_at = ? WHERE task_id = ? AND epoch = ?", params.result === undefined ? null : JSON.stringify(params.result), now, t.taskId, t.epoch);
          await addEvent(tx, "TASK_DONE", null, { taskId: t.taskId, holder: params.holder, epoch: t.epoch, ...(params.result === undefined ? {} : { result: params.result }) }, `task-done-${t.taskId}`);
        } else {
          await tx.execute("UPDATE board_tasks SET status = 'open', holder = NULL, lease_until = 0, updated_at = ? WHERE task_id = ? AND epoch = ?", now, t.taskId, t.epoch);
          await addEvent(tx, "TASK_RELEASED", null, { taskId: t.taskId, holder: params.holder, epoch: t.epoch }, `task-release-${t.taskId}-${t.epoch}`);
        }
        out = { taskId: t.taskId, status: params.outcome === "done" ? "done" : "open", epoch: t.epoch };
        await remember(tx, params.key, params.outcome, params.paramsHash, out);
      }, { name: "scopeTaskFinish" });
      return out;
    },

    async taskGet(c, params: { taskId: string }) {
      const r = await c.db.execute("SELECT * FROM board_tasks WHERE task_id = ?", params.taskId);
      return r.length ? rowToTask(r[0]) : null;
    },

    async taskList(c, params: { status?: string }) {
      const rows = params.status
        ? await c.db.execute("SELECT * FROM board_tasks WHERE status = ? ORDER BY created_at, task_id", params.status)
        : await c.db.execute("SELECT * FROM board_tasks ORDER BY created_at, task_id");
      const now = Date.now();
      const done = new Set(((await c.db.execute("SELECT task_id FROM board_tasks WHERE status = 'done'")) as any[]).map((x) => x.task_id as string));
      return rows.map(rowToTask).map((t: ScopeTask) => ({ ...t, expired: t.status === "claimed" && t.leaseUntil <= now, blockedBy: t.status === "done" ? [] : blockers(t, done) }));
    },

    // ---- ADR-016 step 3: blackboard (versioned kv) ----
    async kvWrite(c, params: { k: string; value: unknown; expect?: number; writer?: string; key?: string; paramsHash: string; del?: boolean }) {
      if (!params.del && valueBytes(params.value) > KV_MAX_BYTES) fail("too_large", `kv ${params.k}: value is ${valueBytes(params.value)} bytes, cap is ${KV_MAX_BYTES}`);
      let out: Record<string, unknown> = {};
      await txn(c, async (tx: RawAccess) => {
        const prev = await replay(tx, params.key, params.paramsHash);
        if (prev) { out = prev; return; }
        const r = await tx.execute("SELECT version, deleted FROM kv WHERE k = ?", params.k);
        const cur = r.length ? Number(r[0]!.version) : 0;
        if (params.del && (!r.length || Number(r[0]!.deleted) === 1) && params.expect === undefined) { out = { k: params.k, version: cur, ok: true, deleted: true, noop: true }; return; }
        if (params.expect !== undefined && !casOk(cur, params.expect)) fail("cas_mismatch", `cas ${params.k}: version is ${cur}, expected ${params.expect}`);
        const version = cur + 1, now = Date.now();
        await tx.execute("INSERT INTO kv (k, v, version, writer, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, version = excluded.version, writer = excluded.writer, updated_at = excluded.updated_at, deleted = excluded.deleted",
          params.k, JSON.stringify(params.del ? null : (params.value ?? null)), version, params.writer ?? null, now, params.del ? 1 : 0);
        killpoint("kv.cas.mid");
        await addEvent(tx, params.del ? "KV_DELETE" : params.expect === undefined ? "KV_PUT" : "KV_CAS", null, { k: params.k, version, ...(params.writer ? { writer: params.writer } : {}) }, `kv-${params.k}-${version}`);
        out = { k: params.k, version, ok: true, ...(params.del ? { deleted: true } : {}) };
        await remember(tx, params.key, "kv", params.paramsHash, out);
      }, { name: "scopeKvWrite" });
      killpoint("kv.cas.after.before_reply");
      return out;
    },

    /**
     * A background job's record (plugin API §16.2): kv `_jobs/<id>`, written by the kernel only (src/jobs/service.ts),
     * with its `job.started` or `job.ended` event in the same transaction. A record that already ended stays as it is
     * (a second settle, after a restart or from another watcher, changes nothing); `ended` says whether it had. It is
     * stored within the kv's value limit, its output's tails cut to fit (src/jobs/record.ts). Its end fires the job wake
     * armed on it (src/actors/wakes.ts, kind job) with the job's message, in this transaction: `woke` says one did. A
     * `quiet` end (no message comes for it: its agent stopped it, or ended) retires that wake without one.
     */
    async jobWrite(c, params: { job: Record<string, any>; event?: "JOB_STARTED" | "JOB_ENDED"; agentId?: string | null; data?: Record<string, unknown>; quiet?: boolean }) {
      const k = `_jobs/${params.job.jobId}`;
      let ended = false, woke = false, version = 0;
      await txn(c, async (tx: RawAccess) => {
        const r = await tx.execute("SELECT v, version FROM kv WHERE k = ? AND deleted = 0", k);
        const cur = r.length ? (JSON.parse(r[0]!.v as string) as Record<string, any> | null) : null;
        if (cur && !["running", "stopping"].includes(String(cur.state))) { ended = true; version = Number(r[0]!.version); return; }
        version = (r.length ? Number(r[0]!.version) : 0) + 1;
        await tx.execute("INSERT INTO kv (k, v, version, writer, updated_at, deleted) VALUES (?, ?, ?, 'capcomd', ?, 0) ON CONFLICT(k) DO UPDATE SET v = excluded.v, version = excluded.version, writer = excluded.writer, updated_at = excluded.updated_at, deleted = 0",
          k, JSON.stringify(fitJobRecord(params.job, KV_MAX_BYTES)), version, Date.now());
        const filter = jobFilterText(String(params.job.jobId));
        if (params.event === "JOB_ENDED" && params.quiet)
          for (const w of ((await tx.execute("SELECT * FROM wakes WHERE state = 'armed' AND filter = ?", filter)) as any[]).map(wakeRow)) await cancelWake(tx, w, "job", addEvent as AddEvent);
        if (params.event) await addEvent(tx, params.event, params.agentId ?? null, params.data ?? {}, `${params.event === "JOB_STARTED" ? "job-start" : "job-end"}-${params.job.jobId}`);
        // Fired by this end (a deadline that fired earlier has no cause seq): the job's message is in the mailbox.
        if (params.event === "JOB_ENDED") woke = ((await tx.execute("SELECT 1 FROM wakes WHERE filter = ? AND state = 'fired' AND fired_seq IS NOT NULL LIMIT 1", filter)) as any[]).length > 0;
      }, { name: "scopeJobWrite" });
      return { version, ended, ...(woke ? { woke } : {}) };
    },

    async kvGet(c, params: { k: string }) {
      const r = await c.db.execute("SELECT * FROM kv WHERE k = ?", params.k);
      return r.length ? kvRow(r[0]) : null;
    },

    async kvList(c, params: { prefix?: string; all?: boolean }) {
      const p = params.prefix ?? "";
      const rows = await c.db.execute(`SELECT * FROM kv WHERE substr(k, 1, ?) = ? ${params.all ? "" : "AND deleted = 0"} ORDER BY k`, p.length, p);
      return rows.map(kvRow);
    },

    async getAgent(c, params: { agentId: string }) {
      const r = await c.db.execute(`SELECT a.*, ${ARMED_WAKES} FROM agents_v2 a WHERE a.agent_id = ?`, params.agentId);
      return r.length ? rowToAgent(r[0]) : null;
    },

    async listAgents(c, _p: Record<string, never>) {
      return (await c.db.execute(`SELECT a.*, ${ARMED_WAKES} FROM agents_v2 a ORDER BY a.created_at, a.agent_id`)).map(rowToAgent);
    },

    /**
     * Capability profiles.work (GET /v1/profiles/{name}/work): this run's newest agents of one profile, in one query,
     * with only what a profile's page shows (src/api/profile-work.ts WorkRow): their state, the parts of their result an
     * outcome is read from, their title and their task's first characters (for a derived title); never the rest.
     */
    /** GET /v1/feed's rows (src/api/feed.ts): every agent of the run, without its spec or thread. */
    async feedRows(c): Promise<FeedRow[]> {
      const waiting = new Set(((await c.db.execute("SELECT agent_id FROM wakes WHERE state = 'armed' UNION SELECT waiter FROM awaits")) as any[]).map((r) => r.agent_id as string));
      const rows = (await c.db.execute(
        `SELECT a.agent_id, a.parent, a.profile, a.avatar_seed, a.avatar_parts, a.status, a.title, substr(a.task, 1, 2000) AS task_head, a.notice, a.asked, a.result, a.created_at, a.updated_at,
           (SELECT MAX(e.at) FROM scope_events e WHERE e.agent_id = a.agent_id AND e.type IN ('AGENT_DONE', 'AGENT_FAILED', 'AGENT_CANCELLED', 'AGENT_REAPED')) AS ended_at
         FROM agents_v2 a`)) as any[];
      const parsed = (v: unknown) => { try { return v ? JSON.parse(String(v)) : null; } catch { return null; } };
      return rows.map((r) => ({
        agentId: r.agent_id, parent: r.parent ?? null, profile: r.profile ?? null, avatarSeed: r.avatar_seed ?? null, avatarParts: parsed(r.avatar_parts), status: r.status, titleState: parsed(r.title), taskHead: String(r.task_head ?? ""),
        notice: parsed(r.notice), waiting: waiting.has(r.agent_id), asked: !!r.asked, result: parsed(r.result), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), endedAt: r.ended_at == null ? null : Number(r.ended_at),
      }));
    },
    async profileWork(c, params: { profile: string; limit?: number }) {
      const limit = Math.max(1, Math.min(PROFILE_WORK_MAX, Math.floor(Number(params.limit) || 10)));
      const rows = (await c.db.execute(
        `SELECT a.agent_id, a.status, a.title, substr(a.task, 1, 2000) AS task_head, a.result, a.updated_at,
           (SELECT MAX(e.at) FROM scope_events e WHERE e.agent_id = a.agent_id AND e.type IN ('AGENT_DONE', 'AGENT_FAILED', 'AGENT_CANCELLED', 'AGENT_REAPED')) AS ended_at
         FROM agents_v2 a WHERE a.profile = ? ORDER BY a.updated_at DESC, a.agent_id DESC LIMIT ?`, String(params.profile), limit)) as any[];
      return rows.map((r): WorkRow => {
        let result: unknown = null;
        try { result = r.result ? JSON.parse(r.result as string) : null; } catch { /* unreadable: no outcome from it */ }
        return {
          agentId: r.agent_id as string, status: r.status as string, titleState: r.title ? (JSON.parse(r.title as string) as TitleState) : null,
          taskHead: String(r.task_head ?? ""), ...workResult(result), updatedAt: Number(r.updated_at), endedAt: r.ended_at == null ? null : Number(r.ended_at),
        };
      });
    },

    /**
     * ADR-026 §3: an agent asks to be woken (a message in its mailbox) when `filter` is satisfied, or at `at` (a
     * check-in; with a filter, its deadline). Idempotent by `key` (per agent). Already satisfied: it fires now, in this
     * transaction (no lost wakeup between looking and subscribing). An agent that has ended can't arm one.
     */
    async wakeArm(c, params: { agentId: string; filter: unknown; oncePerEnd?: boolean; at?: number | null; note?: string | null; key?: string; retime?: boolean }) {
      const filter = (() => { try { return parseFilter(params.filter); } catch (e) { return fail("usage", (e as Error).message); } })();
      const at = params.at != null && Number.isFinite(Number(params.at)) ? Math.ceil(Number(params.at)) : null;
      if (filter.kind === "timer" && at === null) fail("usage", "a timer wake needs `at`");
      const idem = params.key ? `${params.agentId}:${params.key}` : null;
      if (idem) {
        const r = (await c.db.execute("SELECT * FROM wakes WHERE idem_key = ?", idem)) as any[];
        if (r.length) {
          if (((filter.kind === "events" && (filter.workId || filter.boardAction)) || r[0].board_action) && r[0].filter !== JSON.stringify(filter))
            fail("conflict","Different wait already registered under this key");
          return { wake: wakeRow(r[0]), replayed: true };
        }
      }
      // A task cursor denotes one observation. A retry with a new transport
      // request ID must not deliver its first matching event a second time.
      // A deadline has no cause seq and can be armed again.
      if (filter.kind === "events" && filter.workId) {
        const hit = (await c.db.execute("SELECT * FROM wakes WHERE agent_id=? AND filter=? AND state='fired' AND fired_seq IS NOT NULL LIMIT 1",
          params.agentId, JSON.stringify(filter)))[0];
        if (hit) return { wake: wakeRow(hit), replayed: true };
      }
      // The same wait armed again while it still waits (`await --wake` in a turn another message started): that one.
      // Once it fired (or was cancelled), the same wait is a new wake. A check-in is its own each time.
      if (filter.kind !== "timer") {
        const same = ((await c.db.execute("SELECT * FROM wakes WHERE agent_id = ? AND state = 'armed' AND filter = ?", params.agentId, JSON.stringify(filter))) as any[])[0];
        // A job's wake asked again with a time (`wake --job J --in X`): the same wake takes the new deadline (and note).
        // The old alarm stays booked; wakeTimer skips a job wake whose deadline moved later.
        const note = params.note ? String(params.note).slice(0, 2000) : null;
        if (same && params.retime && filter.kind === "job" && at !== null && (Number(same.at) !== at || (note !== null && note !== same.note))) {
          const moved = (await c.db.execute("UPDATE wakes SET at = ?, note = COALESCE(?, note) WHERE wake_id = ? AND state = 'armed' RETURNING *", at, note, same.wake_id)) as any[];
          if (moved.length) { await c.schedule.at(at, "wakeTimer", { wakeId: same.wake_id }); return { wake: wakeRow(moved[0]), retimed: true }; }
          const now = ((await c.db.execute("SELECT * FROM wakes WHERE wake_id = ?", same.wake_id)) as any[])[0];
          return { wake: wakeRow(now ?? same), replayed: true };
        }
        if (same) return { wake: wakeRow(same), replayed: true };
      }
      const wakeId = stableId("job", `${params.agentId}:wake`, idem ?? undefined).replace(/^job-/, "wk-");
      let fired: number | null = null;
      let alarm: number | undefined;
      const action = filter.kind === "events" ? filter.boardAction : undefined;
      let replay: WakeRow | undefined;
      await txn(c, async (tx: RawAccess) => {
        // Two merge starts can both miss the early lookup. Check under the same
        // transaction as insertion, including when the merge already parked.
        // An earlier approval, cancellation or deadline must allow a new wait.
        if (filter.kind === "op" && params.oncePerEnd) {
          const hit = (await tx.execute(
            `SELECT * FROM wakes WHERE agent_id=? AND filter=? AND
             (state='armed' OR (state='fired' AND fired_seq=(
               SELECT e.seq FROM op_ends e JOIN ops o ON o.op_id=e.op_id WHERE e.op_id=? AND o.state!='running'
             ))) LIMIT 1`, params.agentId, JSON.stringify(filter), filter.op))[0];
          if (hit) { replay = wakeRow(hit); return; }
        }
        if (action && (await archivedOf(tx) || (await tx.execute("SELECT 1 FROM scope_meta WHERE k='ended'")).length))
          fail("conflict", "Cannot subscribe to a closed board");
        if (filter.kind === "events" && filter.workId &&
          !(await tx.execute("SELECT cursor FROM board_access WHERE principal=? AND task_id=?",params.agentId,filter.workId)).length)
          fail("board_forbidden","Task subscription is no longer available");
        const me = (await tx.execute("SELECT status FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[];
        if (me.length && TERMINAL_AGENT.has(String(me[0].status))) fail("conflict", `${params.agentId}'s turn has ended: a message continues it (capcomd send), a wake can't`);
        await tx.execute("INSERT INTO wakes (wake_id, agent_id, idem_key, filter, note, state, at, created_at, board_action) VALUES (?, ?, ?, ?, ?, 'armed', ?, ?, ?)",
          wakeId, params.agentId, idem, JSON.stringify(filter), params.note ? String(params.note).slice(0, 2000) : null, at, Date.now(), action ?? null);
        const w = wakeRow((await tx.execute("SELECT * FROM wakes WHERE wake_id = ?", wakeId))[0]);
        await addEvent(tx, "AGENT_WAKE_ARMED", params.agentId, armedData(w), `wake-armed-${wakeId}`);
        if (filter.kind === "timer") return;
        if (action) {
          const match = await dispatchBoard(tx, addEvent, { arm: w });
          alarm = match.schedule;
          fired = match.fired ?? null;
          return;
        }
        const done = await alreadySatisfied(tx, filter);
        if (done) fired = await fireWake(tx, w, done.why, done.seq, addEvent as AddEvent);
      }, { name: "scopeWakeArm" });
      if (replay) return { wake: replay, replayed: true };
      if (alarm !== undefined) await c.schedule.at(alarm, "boardAlarm", { at: alarm });
      // The time (a check-in, or a filter's deadline): a durable alarm; wakeTimer finds a wake that fired already.
      if (fired === null && at !== null) await c.schedule.at(at, "wakeTimer", { wakeId });
      return { wake: wakeRow((await c.db.execute("SELECT * FROM wakes WHERE wake_id = ?", wakeId))[0]), ...(fired !== null ? { firedNow: true } : {}) };
    },
    /** The alarm behind a wake's time: a check-in's time came, or a filter's deadline passed (it says so). */
    async wakeTimer(c, params: { wakeId: string }) {
      let seq: number | null = null, next: number | null = null;
      await txn(c, async (tx: RawAccess) => {
        const r = (await tx.execute("SELECT * FROM wakes WHERE wake_id = ?", params.wakeId)) as any[];
        if (!r.length || r[0].state !== "armed") return;
        const w: WakeRow = wakeRow(r[0]);
        // A job wake's deadline moved later (wakeArm retime): this is the old alarm; the new one fires it.
        if (w.filter.kind === "job" && w.at !== null && w.at > Date.now() + 1000) return;
        // ADR-026 §3 schedules: a recurring one fires its due slot and books the next.
        if (recurring(w.filter)) { const before = w.slot; next = await fireSlot(tx, w, addEvent as AddEvent); seq = wakeRow(((await tx.execute("SELECT * FROM wakes WHERE wake_id = ?", w.wakeId)) as any[])[0]).slot > before ? 1 : null; return; }
        seq = await fireWake(tx, w, w.filter.kind === "timer" ? { text: "its check-in time came", by: "time" }
          : w.filter.kind === "job" ? { text: `your deadline for job ${w.filter.job} came, and it is still running`, by: "deadline" }
          : { text: "its deadline passed before what it waited for happened", by: "deadline" }, null, addEvent as AddEvent);
        if (seq !== null && w.filter.kind === "events" && w.filter.boardAction)
          await countBoard(tx, w.agentId, { deadlines: 1, wakeMs: Math.max(0, Date.now() - w.createdAt) });
      }, { name: "scopeWakeTimer" });
      if (next !== null) await c.schedule.at(next, "wakeTimer", { wakeId: params.wakeId });
      return { fired: seq !== null };
    },
    /** The agent takes back one of its armed wakes. */
    async wakeCancel(c, params: { agentId: string; wakeId: string }) {
      await txn(c, async (tx: RawAccess) => {
        const r = (await tx.execute("SELECT * FROM wakes WHERE wake_id = ? AND agent_id = ?", params.wakeId, params.agentId)) as any[];
        if (r.length) await cancelWake(tx, wakeRow(r[0]), "agent", addEvent as AddEvent);
      }, { name: "scopeWakeCancel" });
      const r = (await c.db.execute("SELECT * FROM wakes WHERE wake_id = ? AND agent_id = ?", params.wakeId, params.agentId)) as any[];
      return r.length ? wakeRow(r[0]) : null;
    },
    /** Wakes, oldest first: one agent's, or (no agentId) the run's; `state` narrows (armed: what agents wait on now). */
    async wakeList(c, params: { agentId?: string; state?: string }) {
      const rows = (params.state ? await c.db.execute("SELECT * FROM wakes WHERE state = ? ORDER BY created_at, wake_id", params.state) : await c.db.execute("SELECT * FROM wakes ORDER BY created_at, wake_id")) as any[];
      return rows.map(wakeRow).filter((w) => !params.agentId || w.agentId === params.agentId);
    },
    /** The ops an armed wake waits on that are still running (the daemon's start-up restarts them: src/primitives/wake-sweep.ts). */
    async wakeOps(c, _p: Record<string, never>) {
      const ops = new Set<string>();
      for (const r of (await c.db.execute("SELECT filter FROM wakes WHERE state = 'armed'")) as any[]) {
        const f = JSON.parse(String(r.filter));
        if (f?.kind === "op" && typeof f.op === "string") ops.add(f.op);
      }
      const out: ScopeOp[] = [];
      for (const id of ops) { const r = await c.db.execute("SELECT * FROM ops WHERE op_id = ? AND state = 'running'", id); if (r.length) out.push(opRow(r[0])); }
      return out;
    },

    /**
     * ADR-026 §3: the messages its CLI hasn't taken yet: after `after` (what this attempt's runner handed it) and after
     * its durable cursor (what any attempt's CLI took), so a new attempt never hands it one again.
     */
    async pullMessages(c, params: { agentId: string; after?: number }) {
      const r = (await c.db.execute("SELECT delivered_seq FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[];
      const after = Math.max(Number(params.after ?? 0), Number(r[0]?.delivered_seq ?? 0));
      const out: { seq: number; from: string; body: string; skills: AttachedSkill[]; nextTurn?: true }[] = [];
      const rows = (await c.db.execute("SELECT seq, from_agent, body, skills, next_turn, quiet, tagged, files FROM messages WHERE to_agent = ? AND seq > ? ORDER BY seq", params.agentId, after)) as any[];
      // What it only has to know goes with the next message that is for it, never as a turn of its own.
      while (rows.length && Number(rows.at(-1).quiet)) rows.pop();
      for (const m of rows) {
        // Capability agents.messages.model: a running CLI can't switch model, so this one (and what came after it) waits
        // for the agent's next attempt; the runner ends its input at the end of this turn (`nextTurn`).
        if (m.next_turn) { out.push({ seq: Number(m.seq), from: m.from_agent as string, body: "", skills: [], nextTurn: true }); break; }
        out.push({ seq: Number(m.seq), from: m.from_agent as string, body: bodyOf(m), skills: skillsOf(m.skills) });
      }
      return out;
    },
    /**
     * ADR-026 §5: what a continued attempt starts with: the messages after its durable cursor (the one that woke it and
     * any sent since), and, when its earlier session can't be resumed, its thread to rebuild one from. Marks nothing:
     * the CLI taking them moves the cursor (messagesDelivered).
     */
    async continuation(c, params: { agentId: string; items?: number }) {
      const a = ((await c.db.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[]).map(rowToAgent)[0];
      if (!a) return null;
      const after = Number(((await c.db.execute("SELECT delivered_seq FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[])[0]?.delivered_seq ?? 0);
      const messages = ((await c.db.execute("SELECT seq, from_agent, body, skills, at, quiet, tagged, files FROM messages WHERE to_agent = ? AND seq > ? ORDER BY seq", params.agentId, after)) as any[])
        .map((m) => ({ seq: Number(m.seq), from: m.from_agent as string, body: bodyOf(m), skills: skillsOf(m.skills), at: Number(m.at) }));
      // Read bookkeeping messages (a question delivered, an answer worded by capcomd) are left out: its question items say them.
      const earlier = ((await c.db.execute("SELECT seq, from_agent, body, at, quiet, tagged, files FROM messages WHERE to_agent = ? AND seq <= ? AND internal = 0 ORDER BY seq DESC LIMIT 50", params.agentId, after)) as any[])
        .map((m) => ({ seq: Number(m.seq), from: m.from_agent as string, body: bodyOf(m), at: Number(m.at) }));
      // Its bookkeeping (ADR-026 §7) is left out of a rebuilt conversation: what it did and said, not how it waited.
      const items = ((await c.db.execute("SELECT * FROM agent_items WHERE agent_id = ? AND internal = 0 ORDER BY ord DESC LIMIT ?", params.agentId, Math.min(500, Math.max(1, params.items ?? 200)))) as any[]).map(itemRow);
      const opened = (a.contract as { opened?: unknown } | null)?.opened;
      const first = typeof opened === "string" && !(await c.db.execute("SELECT 1 FROM agent_items WHERE agent_id = ? AND json_extract(body, '$.kind') IN ('say', 'tool') LIMIT 1", params.agentId)).length;
      return { ...(first ? { opened: opened as string } : {}), continued: a.continued, task: a.task, result: lastResultOf(await c.db.execute("SELECT data FROM scope_events WHERE agent_id = ? AND type IN ('AGENT_DONE','AGENT_FAILED') ORDER BY seq DESC LIMIT 1", params.agentId)), messages, earlier, items };
    },
    /** The run's planner may bring in whom its profile lists now (src/primitives/team.ts): `was`, what its profile listed
     *  when last read. A planner started with a narrower list keeps it; a profile it proposed stays. */
    async followProfile(c, params: { agentId: string; was: string[]; now: string[] }): Promise<{ allowed: string[] | null }> {
      let allowed: string[] | null = null;
      await txn(c, async (tx: RawAccess) => {
        const row = ((await tx.execute("SELECT * FROM agents_v2 WHERE agent_id = ?", params.agentId)) as any[])[0];
        const a = row ? rowToAgent(row) : null;
        const has = a?.limits.allowedChildProfiles ?? [];
        if (!a || a.parent || !a.limits.allowSpawn || !params.was.every((p) => has.includes(p))) return;
        allowed = [...params.now, ...has.filter((p) => !params.was.includes(p) && !params.now.includes(p))];
        const spec = (a.spec ?? {}) as { children?: Record<string, unknown> };
        await tx.execute("UPDATE agents_v2 SET limits = ?, spec = ? WHERE agent_id = ?", JSON.stringify({ ...a.limits, allowedChildProfiles: allowed }),
          JSON.stringify({ ...spec, children: { ...spec.children, allowedChildProfiles: params.now } }), params.agentId);
      }, { name: "scopeFollowProfile" });
      return { allowed };
    },
    /** ADR-026 §5 path 4: one quiet line in the agent's own thread (the fallback to a session rebuilt from its thread). */
    async threadNote(c, params: { agentId: string; id: string; text: string; internal?: boolean }) {
      await txn(c, async (tx: RawAccess) => { await putItemTx(tx, params.agentId, threadNote({ id: params.id, at: Date.now(), text: params.text, internal: params.internal })); }, { name: "scopeNote" });
      return { ok: true };
    },
    /** Its CLI took the message `seq` (the supervisor said so): the durable delivery cursor moves up to it, never back. */
    async messagesDelivered(c, params: { agentId: string; seq: number }) {
      const seq = Math.floor(Number(params.seq));
      if (!Number.isFinite(seq) || seq <= 0) return { ok: false };
      await c.db.execute("UPDATE agents_v2 SET delivered_seq = ? WHERE agent_id = ? AND COALESCE(delivered_seq, 0) < ?", seq, params.agentId, seq);
      return { ok: true };
    },

    async getEvents(c, params: { since?: number }) {
      const rows = await c.db.execute("SELECT * FROM scope_events WHERE seq > ? ORDER BY seq", params.since ?? 0);
      return rows.map((r: any) => ({ seq: Number(r.seq), at: Number(r.at), type: r.type as string, agentId: (r.agent_id as string | null) ?? null, data: JSON.parse(r.data),
        // Only a plugin's own events have these (recordPluginEvent); every other row reads as before.
        ...(r.entity != null ? { entity: r.entity as string } : {}), ...(r.text != null ? { text: r.text as string } : {}) }));
    },
  }),

  /**
   * What a working agent is doing now (harness.v1 Agent.activity), written by its runner at most once a second. Kept on
   * the agent row, not in the event log (it is not a state change), and only while the agent runs. Not traced: it would
   * add a span a second per agent to the run's trace.
   */
  async setActivity(c, params: { agentId: string; activity: StoredActivity | null }) {
    const a = params.activity;
    const at = Number(a?.at) || Date.now();
    const setup = a?.kind === "setup" ? cleanSetup(a.setup) : null;
    const v = a && (ACTIVITY_KINDS as readonly string[]).includes(a.kind) && (a.kind !== "setup" || setup)
      ? JSON.stringify({ kind: a.kind, n: Math.max(1, Math.min(9999, Math.floor(Number(a.n) || 1))), at, ...(setup ? { setup } : {}) }) : null;
    if (!setup) {
      await c.db.execute("UPDATE agents_v2 SET activity = ? WHERE agent_id = ? AND status IN ('pending','running')", v, params.agentId);
      return { ok: true };
    }
    // A setup phase never replaces what the agent itself reported after it (setupMayReplace).
    await txn(c, async (tx: RawAccess) => {
      const row = await tx.execute("SELECT activity FROM agents_v2 WHERE agent_id = ? AND status IN ('pending','running')", params.agentId);
      if (!row.length) return;
      const cur = row[0]!.activity ? (() => { try { return JSON.parse(String(row[0]!.activity)) as StoredActivity; } catch { return null; } })() : null;
      if (!setupMayReplace(cur, at)) return;
      await tx.execute("UPDATE agents_v2 SET activity = ? WHERE agent_id = ?", v, params.agentId);
    }, { name: "scopeSetupActivity" });
    return { ok: true };
  },

  /**
   * One finished step of a working agent's history (harness.v1 `agent.step`, src/agents/activity.ts onStep), appended to
   * the event log. Only while the agent is pending or running (a step reported after it ended, or after a cancel, is
   * dropped). "think" is never a step; an unknown kind is "tool". A re-report of a step (same agent, kind and start: a
   * retried call, a re-attached driver) is recorded once. At most STEPS_MAX per agent: later ones are dropped. Not traced,
   * like setActivity.
   */
  async recordStep(c, params: { agentId: string; kind: string; n: number; startedAt: number; endedAt: number }) {
    if (params.kind === "think" || params.kind === "setup") return { recorded: false };
    const kind = (ACTIVITY_KINDS as readonly string[]).includes(params.kind) ? params.kind : "tool";
    const startedAt = Math.floor(Number(params.startedAt)), end = Math.floor(Number(params.endedAt));
    if (!Number.isFinite(startedAt) || startedAt <= 0) return { recorded: false };
    const data = { kind, n: Math.max(1, Math.min(9999, Math.floor(Number(params.n) || 1))), startedAt, endedAt: Number.isFinite(end) ? Math.max(startedAt, end) : startedAt };
    let recorded = false;
    await txn(c, async (tx: RawAccess) => {
      const a = await tx.execute("SELECT status FROM agents_v2 WHERE agent_id = ?", params.agentId);
      if (!a.length || !["pending", "running"].includes(String(a[0]!.status))) return;
      const key = `step-${params.agentId}-${kind}-${startedAt}`;
      if ((await tx.execute("SELECT 1 FROM scope_events WHERE idem_key = ?", key)).length) return;
      const have = await tx.execute("SELECT COUNT(*) AS n FROM scope_events WHERE agent_id = ? AND type = 'AGENT_STEP'", params.agentId);
      if (Number(have[0]?.n ?? 0) >= STEPS_MAX) return;
      await addEvent(tx, "AGENT_STEP", params.agentId, data, key);
      recorded = true;
    }, { name: "scopeStep" });
    return { recorded };
  },
  }, { agent: rowToAgent, op: opRow })),
});
