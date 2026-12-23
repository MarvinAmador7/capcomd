// The run scope is the single writer. Work, access, history, retries and wake events
// share its transaction. No board write can be committed without its notification.
import type { RawAccess } from "rivetkit/db";
import { randomUUID } from "node:crypto";
import {
  applyWork,
  briefWork,
  decisionActions,
  decisionSummary,
  dependencies,
  publishers,
  inspectWork,
  WORK_SCAN,
  member,
  project,
  visible,
  owns,
  type Board,
  type BoardReader,
  type Command,
  type Receipt,
  type Fail,
  type Work,
} from "../primitives/collaboration";
import { ACTION_SQL, actionBoundary, actionPage, availableAction, indexActions, readers } from "./board-actions";
import { boardStats, measureMutation, measureResponse, type Delta } from "./board-metrics";
import { advertise, matchWorkers, REPORT_SQL, roster } from "./board-roster";
import { prepareTransfer, recordInheritedDecision } from "./board-transfer";
import { repairOptions } from "./board-options";
import { recoveryContext } from "./board-recovery";
import { paramsHash } from "../primitives/policy";

export const BOARD_SQL = [
  "CREATE TABLE IF NOT EXISTS board_work (task_id TEXT PRIMARY KEY, owner TEXT NOT NULL, cursor INTEGER UNIQUE, body TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS board_owner ON board_work(owner)",
  "CREATE TABLE IF NOT EXISTS board_access (principal TEXT, task_id TEXT, cursor INTEGER, PRIMARY KEY (task_id,principal))",
  "CREATE INDEX IF NOT EXISTS board_inbox ON board_access(principal,cursor)",
  "CREATE TABLE IF NOT EXISTS board_links (source TEXT, consumer TEXT, PRIMARY KEY(source,consumer))",
  "CREATE INDEX IF NOT EXISTS board_reverse ON board_links(consumer)",
  // Shared rulings and submitted handbacks invalidate pins without joining ownership groups.
  "CREATE TABLE IF NOT EXISTS board_publications (source TEXT, consumer TEXT, PRIMARY KEY(source,consumer))",
  "CREATE INDEX IF NOT EXISTS board_publication_consumer ON board_publications(consumer)",
  "CREATE TABLE IF NOT EXISTS board_history (seq INTEGER PRIMARY KEY, task_id TEXT, body TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS board_thread ON board_history(task_id,seq)",
  "CREATE TABLE IF NOT EXISTS board_writes (idem TEXT PRIMARY KEY, hash TEXT, result TEXT)",
  REPORT_SQL,
  ...ACTION_SQL,
];
export type BoardCall = { who: string; cmd: Command; key?: string; proof?: Omit<Receipt, "started">;
  /** Run the write and roll it back: `{checked:true}`, or `{checked:true, replayed:true}` when the key already
   *  recorded this request. A delegation checks its plan this way before it spawns the child. */
  check?: boolean };
type Append = (tx: RawAccess, type: "TASK_CHANGED", agent: null, data: Record<string, unknown>, key: string) => Promise<void>;
const head = async (tx: RawAccess) => Number((await tx.execute("SELECT COALESCE(MAX(seq),0) AS n FROM scope_events"))[0]!.n);
const decode = (row: { body?: unknown }): Work => JSON.parse(String(row.body));

async function save(tx: RawAccess, w: Work, cmd: Command) {
  await tx.execute("INSERT OR REPLACE INTO board_work VALUES (?,?,?,?)", w.taskId, w.owner, w.cursor, JSON.stringify(w));
  const fresh = cmd.action === "plan";
  // Invalidation reopens consumers but preserves their edges, including
  // resolved source needs. Only the replacement changes the graph.
  if (fresh || (cmd.action === "revise" && cmd.task === w.taskId) || cmd.action === "withdraw" || (cmd.action === "need" && cmd.source)) {
    if (!fresh) await tx.execute("DELETE FROM board_links WHERE consumer=?", w.taskId);
    const sources = [...dependencies(w)];
    for (let i = 0; i < sources.length; i += 50) {
      const batch = sources.slice(i, i + 50);
      await tx.execute("INSERT INTO board_links VALUES " + batch.map(() => "(?,?)").join(","),
        ...batch.flatMap((source) => [source, w.taskId]));
    }
  }
  if (cmd.action === "revise" || cmd.action === "transfer" || cmd.action === "withdraw" ||
      (cmd.action === "need" && cmd.decision) || (cmd.action === "submit" && cmd.handbacks) ||
      (cmd.action === "reject" && w.outcomes.some(o => o.id === cmd.outcome && o.verify?.handbacks))) {
    await tx.execute("DELETE FROM board_publications WHERE consumer=?", w.taskId);
    for (const source of publishers(w))
      await tx.execute("INSERT INTO board_publications VALUES (?,?)", source, w.taskId);
  }
  // A lease, offer, checkpoint or decision only moves existing readers'
  // cursors. Rebuild membership when workers or addressed requests can change.
  if (["claim", "renew", "release", "respond", "checkpoint", "submit", "accept", "reject"].includes(cmd.action)) {
    await tx.execute("UPDATE board_access SET cursor=? WHERE task_id=?", w.cursor, w.taskId);
    return;
  }
  if (!fresh) await tx.execute("DELETE FROM board_access WHERE task_id=?", w.taskId);
  const principals = readers(w);
  for (let i = 0; i < principals.length; i += 32) {
    const batch = principals.slice(i, i + 32);
    await tx.execute("INSERT INTO board_access VALUES " + batch.map(() => "(?,?,?)").join(","),
      ...batch.flatMap((principal) => [principal, w.taskId, w.cursor]));
  }
}

// A page loads its direct dependencies only. Cross-owner dependencies are disallowed.
async function hydrate(tx: RawAccess, tasks: Work[]): Promise<Board> {
  const board: Board = new Map(tasks.map((w) => [w.taskId, w]));
  const ids = new Set(tasks.flatMap((w) => [...dependencies(w)]));
  await loadTasks(tx, board, ids);
  return board;
}

async function loadTasks(tx: RawAccess, board: Board, ids: Set<string>, ancestorsOf?: Work) {
  const rest = [...ids].filter(id => !board.has(id));
  // On a long chain, avoid a round trip per input. Only a single-outcome
  // task guarantees that all its indexed links apply. Stop at a split,
  // the original task or the batch limit and resume from exact contracts.
  if (ancestorsOf && rest.length === 1) {
    const rows = await tx.execute(
      `SELECT body FROM board_work WHERE task_id IN (
         WITH RECURSIVE inputs(id) AS (
           VALUES (?)
           UNION
           SELECT l.source FROM inputs i
             CROSS JOIN board_work w ON w.task_id=i.id
             CROSS JOIN board_links l ON l.consumer=i.id
           WHERE w.owner=? AND l.source<>? AND json_array_length(w.body,'$.outcomes')=1
           LIMIT 100
         ) SELECT id FROM inputs
       )`, rest[0]!, ancestorsOf.owner, ancestorsOf.taskId,
    );
    for (const row of rows) {
      const w = decode(row);
      if (!board.has(w.taskId)) board.set(w.taskId, w);
    }
    return;
  }
  for (let i = 0; i < rest.length; i += 100) {
    const keys = rest.slice(i, i + 100);
    for (const row of await tx.execute(
      "SELECT body FROM board_work WHERE task_id IN (" + keys.map(() => "?").join(",") + ")",
      ...keys,
    )) {
      const w = decode(row);
      board.set(w.taskId, w);
    }
  }
}

// The reverse index gives candidate tasks. Exact outcome links live in
// the contract. Share the identity map even for tasks reached several ways.
function graphReader(tx: RawAccess, board: Board): BoardReader {
  const indexed = new Set<string>();
  return {
    load: (ids, ancestorsOf) => loadTasks(tx, board, ids, ancestorsOf),
    async consumers(ids) {
      const sources = [...ids];
      const consumers = new Set<string>();
      for (let i = 0; i < sources.length; i += 100) {
        const batch = sources.slice(i, i + 100);
        for (const row of await tx.execute(
          "SELECT consumer FROM board_links WHERE source IN (" + batch.map(() => "?").join(",") + ")" +
          " UNION SELECT consumer FROM board_publications WHERE source IN (" + batch.map(() => "?").join(",") + ")",
          ...batch, ...batch,
        )) {
          const id = String(row.consumer);
          if (!indexed.has(id)) consumers.add(id);
        }
      }
      await loadTasks(tx, board, consumers);
      for (const id of consumers) indexed.add(id);
      return [...consumers].map(id => board.get(id)!);
    },
  };
}

// A one-call take or subscription cannot treat a cold migration page
// as an empty queue. Materialize only this reader's remaining old rows.
export async function prepareActions(tx: RawAccess, who: string) {
  for (;;) {
    const rows = await tx.execute(
      `SELECT w.body FROM board_actions q CROSS JOIN board_work w ON w.cursor=q.cursor
       WHERE q.principal=? AND q.action='@pending' LIMIT 50`, who,
    );
    if (!rows.length) break;
    const tasks = rows.map(decode);
    await indexActions(tx, await hydrate(tx, tasks), tasks);
    if (rows.length < 50) break;
  }
}

// Keep only a receipt in the replay log. Returning a cached projection after
// reassignment could disclose current work or authorize a superseded lease.
async function acquisition(tx: RawAccess, who: string, result: Record<string, unknown>, fail: Fail) {
  if (!result.taken) return result;
  const row = (await tx.execute("SELECT body FROM board_work WHERE task_id=?", String(result.taskId)))[0];
  const w = row && decode(row);
  if (!w || !member(w, who) || w.holder !== who || w.epoch !== result.epoch || w.status !== "claimed")
    return fail("lease_lost", "That acquisition is no longer held. Start a new attempt with a new key.");
  return {
    ...result, cursor: w.cursor, version: w.version, leaseUntil: w.leaseUntil,
    task: project(await hydrate(tx, [w]), w, who, Date.now(), true),
  };
}

// Keep scans bounded even for sparse filters. Advance past misses, never past
// a match deferred by the byte or row limit. A final empty page is legal.
async function workPage(
  tx: RawAccess,
  cmd: Extract<Command, { action: "work" }>,
  who: string,
  now: number,
  task?: Work,
) {
  const limit = cmd.limit ?? (cmd.brief ? WORK_SCAN : 20);
  const tasks = [];
  let cursor = cmd.since;
  const indexed = !task && cmd.next;
  let bytes = 128; // envelope including cursors, refresh deadline and untrusted marker
  let more = false;
  let warming = false;
  for (let scanned = 0; scanned < WORK_SCAN; ) {
    // If a small page encountered legacy rows, backfill in batches even
    // for --limit 1. The response still stops at the first requested match.
    const size = Math.min(50, WORK_SCAN - scanned, warming ? 50 : limit - tasks.length);
    const rows = task
      ? []
      : indexed
        ? await actionPage(tx, who, indexed, cursor, now, size + 1)
        : await tx.execute(
            "SELECT w.body FROM board_access a JOIN board_work w ON a.task_id=w.task_id WHERE a.principal=? AND a.cursor>? ORDER BY a.cursor LIMIT ?",
            who,
            cursor,
            size + 1,
          );
    const page = task ? (task.cursor > cursor ? [task] : []) : rows.slice(0, size).map(decode);
    more = rows.length > size;
    const pending = indexed ? page.filter((_, i) => rows[i]!.action === "@pending") : [];
    warming = pending.length > 0;
    const board = await hydrate(tx, warming ? page : page.filter((w) => member(w, who)));
    if (pending.length) await indexActions(tx, board, pending);
    for (const w of page) {
      if (indexed && !visible(w, who)) {
        cursor = w.cursor;
        continue;
      }
      const inspection = inspectWork(board, w, who, now);
      const decision = cmd.next === "decision";
      if (!cmd.next || (decision ? decisionActions.some(a => inspection.next.includes(a)) : inspection.next.includes(cmd.next))) {
        const view = cmd.brief ? briefWork(w, inspection) : project(board, w, who, now, false, inspection);
        const item = decision ? { ...view, decisions: decisionSummary(board, w, who) } : view;
        bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
        if (tasks.length && bytes > 16 * 1024) {
          more = true;
          break;
        }
        tasks.push(item);
      }
      cursor = w.cursor;
      if (tasks.length === limit) {
        more ||= w !== page.at(-1);
        break;
      }
    }
    scanned += page.length;
    if (!more || tasks.length === limit || bytes > 16 * 1024) break;
  }
  // A filtered page can skip many nonmatches, including a leased task
  // that becomes claimable without another event. Keep single-ID reads local.
  const boundary = indexed
    ? await actionBoundary(tx, who, cmd.since, now, more ? cursor : undefined)
    : { cursor };
  const page = { tasks, ...boundary, more, ...(cmd.brief ? { untrusted: true } : {}) };
  if (cmd.next && task && cursor > cmd.since && task.leaseUntil > now && task.workers.includes(who) && task.holder !== who)
    return { ...page, refreshAt: task.leaseUntil };
  return page;
}

// Don't split a record. Always advance by at least one item even if a single
// record exceeds the page budget.
function bounded<T>(items: T[]): T[] {
  let bytes = 0;
  for (const [i, item] of items.entries()) {
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (i && bytes > 16 * 1024) return items.slice(0, i);
  }
  return items;
}
type Notify = (to: string, taskId: string, action: string, id: string) => Promise<void>;

export async function boardTx(
  tx: RawAccess,
  p: BoardCall,
  fail: Fail,
  append: Append,
  archived: boolean,
  notify: Notify,
  afterIndex?: () => Promise<void>,
): Promise<Record<string, unknown>> {
  const delta: Delta = {};
  const result = await executeBoard(tx, p, delta, fail, append, archived, notify, afterIndex);
  if (p.cmd.action !== "stats") await measureResponse(tx, p.who, p.cmd, delta, result);
  return result;
}

async function executeBoard(
  tx: RawAccess, p: BoardCall, delta: Delta, fail: Fail, append: Append, archived: boolean, notify: Notify,
  afterIndex?: () => Promise<void>,
): Promise<Record<string, unknown>> {
  const { cmd, who, key } = p;
  if (cmd.action === "stats") return boardStats(tx, who, cmd.scope === "run", fail);
  const now = Date.now();
  if (cmd.action === "roster") {
    const closed = archived || !!(await tx.execute("SELECT 1 FROM scope_meta WHERE k='ended'")).length;
    return roster(tx, who, cmd, now, closed);
  }
  const cursor = await head(tx);
  if ("since" in cmd && cmd.since > cursor) return fail("conflict", "Cursor ahead of this run");
  const read = (cmd.action === "transfer" && !cmd.confirm) || ["work", "wait", "show", "history", "recover", "match", "options"].includes(cmd.action);
  const idem = !read && key ? JSON.stringify([who, key]) : null;
  if (idem) {
    const prior = (await tx.execute("SELECT hash,result FROM board_writes WHERE idem=?", idem))[0];
    if (prior) {
      if (prior.hash !== paramsHash(cmd)) return fail("conflict", "Key already used for a different request");
      const result = JSON.parse(String(prior.result));
      delta.replays = 1;
      if (cmd.action !== "take") return result;
      delta.takeReplays = 1;
      return acquisition(tx, who, result, fail);
    }
  }
  if (cmd.action === "take" || (cmd.action === "wait" && cmd.next)) {
    await prepareActions(tx, who);
    const match = await availableAction(tx, who, cmd.next!, Date.now());
    if (cmd.action === "wait")
      return { changed: !!match.taskId, next: cmd.next, observed: cursor, ...match };
    if (archived) return fail("archived", "This run is archived");
    if ((await tx.execute("SELECT k FROM scope_meta WHERE k='ended'")).length) return fail("conflict", "Run has ended");
    // Reuse the explicit claim inside this same scope transaction. Its history
    // stays a claim and its fencing and eligibility checks cannot diverge.
    const claim = match.taskId ? await executeBoard(tx, {
      who, cmd: { action: "claim", task: match.taskId, leaseMs: cmd.leaseMs },
    }, delta, fail, append, archived, notify, afterIndex) : null;
    const receipt = claim ? { ...claim, action: "take", taken: true } : { action: "take", taken: false, ...match };
    delta[claim ? "taken" : "empty"] = 1;
    if (idem) await tx.execute("INSERT INTO board_writes VALUES (?,?,?)", idem, paramsHash(cmd), JSON.stringify(receipt));
    return acquisition(tx, who, receipt, fail);
  }
  let task: Work | undefined;
  if ("task" in cmd && cmd.task) {
    const row = (await tx.execute("SELECT body FROM board_work WHERE task_id=?", cmd.task))[0];
    if (!row || !visible((task = decode(row)), who)) return fail("not_found", "Unknown task " + cmd.task);
  }
  if (cmd.action === "match") {
    if (task && !member(task, who)) return fail("forbidden", "Matching a task requires its owner or an assigned worker");
    const closed = archived || !!(await tx.execute("SELECT 1 FROM scope_meta WHERE k='ended'")).length;
    return matchWorkers(tx, who, cmd, now, closed, task?.workers);
  }
  if (cmd.action === "options") {
    if (!owns(task!, who)) return fail("forbidden", "Only the owner can inspect repair options");
    if (archived || (await tx.execute("SELECT 1 FROM scope_meta WHERE k='ended'")).length)
      return fail("conflict", "Cannot route repairs on a closed board");
    return repairOptions(tx, await hydrate(tx, [task!]), task!, cmd, who, now, fail);
  }
  if (cmd.action === "recover") {
    if (archived || (await tx.execute("SELECT k FROM scope_meta WHERE k='ended'")).length)
      return fail("conflict", "Cannot recover a closed board");
    return recoveryContext(tx, task!, cmd, who, cursor, fail);
  }
  if (cmd.action === "history") {
    if (!member(task!, who)) return fail("forbidden", "Task history is for assigned workers and the owner");
    const rows = await tx.execute(
      "SELECT seq,body FROM board_history WHERE task_id=? AND seq>? ORDER BY seq LIMIT ?",
      cmd.task,
      cmd.since,
      cmd.limit + 1,
    );
    const events = bounded(rows.slice(0, cmd.limit).map((r) => JSON.parse(String(r.body))));
    return { events, cursor: events.at(-1)?.cursor ?? cmd.since, more: rows.length > events.length, untrusted: true };
  }
  if (cmd.action === "show") {
    const board = member(task!, who) ? await hydrate(tx, [task!]) : new Map();
    return { task: project(board, task!, who, now, true) };
  }
  if (cmd.action === "wait") return { changed: task!.cursor > cmd.since, cursor: task!.cursor, observed: cursor };
  if (cmd.action === "work") return workPage(tx, cmd, who, now, task);
  if (archived) return fail("archived", "This run is archived");
  if ((await tx.execute("SELECT k FROM scope_meta WHERE k='ended'")).length) return fail("conflict", "Run has ended");
  if (cmd.action === "advertise") {
    const receipt = await advertise(tx, who, cmd, now, fail);
    if (idem) await tx.execute("INSERT INTO board_writes VALUES (?,?,?)", idem, paramsHash(cmd), JSON.stringify(receipt));
    return receipt;
  }
  let proof: Receipt | undefined;
  if (cmd.action === "accept" && cmd.vfy) {
    const outcome = task!.outcomes.find((o) => o.id === cmd.outcome);
    if (!owns(task!, who)) return fail("forbidden", "Only the owner can accept a submission");
    if (!outcome?.verify || outcome.revision !== cmd.revision || outcome.candidate?.id !== cmd.submission)
      return fail("conflict", "No matching verification contract and submission");
    if (!p.proof) return { pendingProof: true,
      ...(outcome.candidate.handbacks ? { handbacks: outcome.candidate.handbacks } : {}) };
    const event = (
      await tx.execute("SELECT seq FROM scope_events WHERE type='VERIFY_STARTED' AND idem_key=?", "start-" + cmd.vfy)
    )[0];
    proof = { ...p.proof, started: Number(event?.seq ?? 0) };
  }
  if (cmd.action === "claim" && task?.holder) delta.takeovers = 1;
  if (cmd.action === "assign" && task &&
      (cmd.workers.length !== task.workers.length || cmd.workers.some(id => !task!.workers.includes(id))))
    delta.reassignments = 1;
  const board: Board = new Map();
  const from = cmd.action === "transfer" ? task!.owner : undefined;
  if (cmd.action === "transfer") {
    const group = await prepareTransfer(tx, task!, cmd, who, fail);
    if (group.preview) return group.preview;
    board.set(cmd.task, task!);
    await loadTasks(tx, board, group.ids);
    if (board.size !== group.ids.size) return fail("conflict", "Incomplete transfer group");
  } else if (cmd.action === "plan") {
    // Load colliding IDs and external endpoints in batches. Existing edges
    // can never point back into this batch of previously unknown tasks.
    const ids = new Set<string>();
    for (const t of cmd.tasks) {
      ids.add(t.task);
      for (const dep of t.after) ids.add(dep);
      for (const o of t.outcomes) for (const ref of o.requires) ids.add(ref.split(".")[0]!);
    }
    await loadTasks(tx, board, ids);
  } else if (task) {
    if (["claim", "submit", "accept", "reject", "resolve"].includes(cmd.action)) {
      for (const [k, w] of await hydrate(tx, [task])) board.set(k, w);
    } else board.set(task.taskId, task);
    if (cmd.action === "accept") {
      for (const row of await tx.execute(
        `SELECT body FROM board_work WHERE task_id IN (
           SELECT consumer FROM board_links WHERE source=?
           UNION SELECT consumer FROM board_publications WHERE source=?
         )`, task.taskId, task.taskId,
      )) {
        const consumer = decode(row);
        board.set(consumer.taskId, consumer);
      }
    }
  }
  const id = "act-" + randomUUID();
  const previousCursor = task?.cursor;
  const dirty = await applyWork(board, cmd, who, id, cursor, now, fail, graphReader(tx, board), proof);
  const changed = [];
  for (const taskId of dirty) {
    const w = board.get(taskId)!;
    const direct = cmd.action === "plan" || cmd.action === "transfer" || cmd.task === taskId;
    const action = direct ? cmd.action : "input";
    await append(tx, "TASK_CHANGED", null, { taskId, action, version: w.version }, id + "-" + taskId);
    // Matching a wake can append more events in this transaction. The task's
    // cursor names the actual change, including in a late subscription's cause.
    w.cursor = Number((await tx.execute("SELECT seq FROM scope_events WHERE idem_key=?", id + "-" + taskId))[0]!.seq);
    await save(tx, w, cmd);
    const result = { taskId, version: w.version, epoch: w.epoch, status: w.status, leaseUntil: w.leaseUntil, cursor: w.cursor };
    if (direct) changed.push(result);
    const data = cmd.action === "transfer" ? { from, to: cmd.to, reason: cmd.reason, anchor: cmd.task }
      : cmd.action === "plan" ? cmd.tasks.find((t) => t.task === taskId) : direct ? cmd : task?.owner === w.owner ? { source: cmd.task } : { shared: true };
    const candidate = cmd.action === "submit" ? w.outcomes.find(o => o.id === cmd.outcome)?.candidate : undefined;
    const revisions = cmd.action === "revise" ? w.outcomes.map(o => ({id:o.id,revision:o.revision})) : undefined;
    const event = { ...result, id, at: now, by: direct || task?.owner === w.owner ? who : undefined, action, data, candidate, revisions, ...(direct && proof ? { proof } : {}) };
    await tx.execute("INSERT INTO board_history VALUES (?,?,?)", w.cursor, taskId, JSON.stringify(event));
  }
  if (cmd.action === "checkpoint" || cmd.action === "renew") {
    // Neither changes the action sets on either side of expiry. Move the
    // existing rows (including any upgrade markers) without reloading inputs.
    const w = board.get(cmd.task)!;
    await tx.execute(
      `UPDATE board_actions SET cursor=?,
         starts=CASE WHEN starts>0 THEN ? ELSE 0 END,
         ends=CASE WHEN ends>0 THEN ? ELSE 0 END
       WHERE task_id=? AND cursor=?`,
      w.cursor, w.leaseUntil, w.leaseUntil, w.taskId, previousCursor,
    );
  } else {
    // An acceptance can unblock consumers whose other inputs are outside
    // the producer's neighborhood. Fill only missing direct dependencies.
    const touched = [...dirty].map((key) => board.get(key)!);
    const missing = new Set<string>();
    for (const w of touched) for (const dep of dependencies(w)) if (!board.has(dep)) missing.add(dep);
    await loadTasks(tx, board, missing);
    await indexActions(tx, board, touched, cmd.action === "plan");
  }
  if (task?.transferId) await recordInheritedDecision(tx, task, who, cmd.action, id);
  await measureMutation(tx, delta, cmd, who, task, now);
  await afterIndex?.();
  // Requests, decisions and handoffs can interrupt another agent. A waiting worker
  // subscribes explicitly. Replays return before either delivery path.
  if (task) {
    const target =
      cmd.action === "need"
        ? (cmd.decision ? null : cmd.to ?? task.owner)
        : cmd.action === "route" || cmd.action === "transfer"
          ? cmd.to
          : cmd.action === "submit" || (cmd.action === "respond" && cmd.declined)
            ? task.owner
            : null;
    if (target && target !== "driver" && target !== who) await notify(target, task.taskId, cmd.action, id);
  }
  const result = {
    id,
    action: cmd.action,
    ...(cmd.action === "plan" ? { tasks: changed }
      : cmd.action === "transfer" ? { ...changed.find(t => t.taskId === cmd.task), from, to: cmd.to, count: changed.length }
      : changed[0]),
    ...(cmd.action === "need"
      ? { need: id }
      : cmd.action === "respond"
        ? { offer: id }
        : cmd.action === "submit"
          ? { submission: id }
          : {}),
  };
  if (idem) await tx.execute("INSERT INTO board_writes VALUES (?,?,?)", idem, paramsHash(cmd), JSON.stringify(result));
  return result;
}
