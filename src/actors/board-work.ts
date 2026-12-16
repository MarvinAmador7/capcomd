// The run scope is the single writer. Work, access, history, retries and wake events
// share its transaction. No board write can be committed without its notification.
import type { RawAccess } from "rivetkit/db";
import { randomUUID } from "node:crypto";
import {
  applyWork,
  member,
  project,
  visible,
  owns,
  type Board,
  type Command,
  type Receipt,
  type Fail,
  type Work,
} from "../primitives/collaboration";
import { paramsHash } from "../primitives/policy";

export const BOARD_SQL = [
  "CREATE TABLE IF NOT EXISTS board_work (task_id TEXT PRIMARY KEY, owner TEXT NOT NULL, cursor INTEGER UNIQUE, body TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS board_owner ON board_work(owner)",
  "CREATE TABLE IF NOT EXISTS board_access (principal TEXT, task_id TEXT, cursor INTEGER, PRIMARY KEY (task_id,principal))",
  "CREATE INDEX IF NOT EXISTS board_inbox ON board_access(principal,cursor)",
  "CREATE TABLE IF NOT EXISTS board_links (source TEXT, consumer TEXT, PRIMARY KEY(source,consumer))",
  "CREATE INDEX IF NOT EXISTS board_reverse ON board_links(consumer)",
  "CREATE TABLE IF NOT EXISTS board_history (seq INTEGER PRIMARY KEY, task_id TEXT, body TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS board_thread ON board_history(task_id,seq)",
  "CREATE TABLE IF NOT EXISTS board_writes (idem TEXT PRIMARY KEY, hash TEXT, result TEXT)",
];
export type BoardCall = { who: string; cmd: Command; key?: string; proof?: Omit<Receipt, "started"> };
type Append = (tx: RawAccess, type: "TASK_CHANGED", agent: null, data: Record<string, unknown>, key: string) => Promise<void>;
const head = async (tx: RawAccess) => Number((await tx.execute("SELECT COALESCE(MAX(seq),0) AS n FROM scope_events"))[0]!.n);
const decode = (row: { body?: unknown }): Work => JSON.parse(String(row.body));

async function save(tx: RawAccess, w: Work) {
  await tx.execute("INSERT OR REPLACE INTO board_work VALUES (?,?,?,?)", w.taskId, w.owner, w.cursor, JSON.stringify(w));
  await tx.execute("DELETE FROM board_links WHERE consumer=?", w.taskId);
  for (const source of dependencies(w)) await tx.execute("INSERT INTO board_links VALUES (?,?)", source, w.taskId);
  await tx.execute("DELETE FROM board_access WHERE task_id=?", w.taskId);
  const readers = new Set([
    "driver",
    w.owner,
    ...w.workers,
    ...w.outcomes.flatMap((o) => o.needs.filter((n) => !n.resolution).map((n) => n.to)),
  ]);
  for (const principal of readers) await tx.execute("INSERT INTO board_access VALUES (?,?,?)", principal, w.taskId, w.cursor);
}

function dependencies(w: Work) {
  return new Set([
    ...(w.after ?? []),
    ...w.outcomes.flatMap((o) => [...o.requires, ...o.needs.map((n) => n.source)].flatMap((k) => (k ? [k.split(".")[0]!] : []))),
  ]);
}

// A page loads its direct dependencies only. Cross-owner dependencies are disallowed.
async function hydrate(tx: RawAccess, tasks: Work[]): Promise<Board> {
  const board: Board = new Map(tasks.map((w) => [w.taskId, w]));
  const ids = new Set(tasks.flatMap((w) => [...dependencies(w)]));
  for (const k of board.keys()) ids.delete(k);
  const rest = [...ids];
  while (rest.length) {
    const keys = rest.splice(0, 100);
    for (const row of await tx.execute(
      "SELECT body FROM board_work WHERE task_id IN (" + keys.map(() => "?").join(",") + ")",
      ...keys,
    )) {
      const w = decode(row);
      board.set(w.taskId, w);
    }
  }
  return board;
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
): Promise<Record<string, unknown>> {
  const { cmd, who, key } = p;
  const now = Date.now();
  const cursor = await head(tx);
  if ("since" in cmd && cmd.since > cursor) return fail("conflict", "Cursor ahead of this run");
  const read = ["work", "wait", "show", "history"].includes(cmd.action);
  const idem = !read && key ? JSON.stringify([who, key]) : null;
  if (idem) {
    const prior = (await tx.execute("SELECT hash,result FROM board_writes WHERE idem=?", idem))[0];
    if (prior) {
      if (prior.hash !== paramsHash(cmd)) return fail("conflict", "Key already used for a different request");
      return JSON.parse(String(prior.result));
    }
  }
  let task: Work | undefined;
  if ("task" in cmd && cmd.task) {
    const row = (await tx.execute("SELECT body FROM board_work WHERE task_id=?", cmd.task))[0];
    if (!row || !visible((task = decode(row)), who)) return fail("not_found", "Unknown task " + cmd.task);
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
  if (cmd.action === "show") return { task: project(await hydrate(tx, [task!]), task!, who, now, true) };
  if (cmd.action === "wait") return { changed: task!.cursor > cmd.since, cursor: task!.cursor, observed: cursor };
  if (cmd.action === "work") {
    const rows = task
      ? task.cursor > cmd.since
        ? [task]
        : []
      : (
          await tx.execute(
            "SELECT w.body FROM board_access a JOIN board_work w ON a.task_id=w.task_id WHERE a.principal=? AND a.cursor>? ORDER BY a.cursor LIMIT ?",
            who,
            cmd.since,
            cmd.limit + 1,
          )
        ).map(decode);
    const page = rows.slice(0, cmd.limit);
    const board = await hydrate(tx, page);
    const tasks = bounded(page.map((w) => project(board, w, who, now)));
    return { tasks, cursor: tasks.at(-1)?.cursor ?? cmd.since, more: rows.length > tasks.length };
  }
  if (archived) return fail("archived", "This run is archived");
  if ((await tx.execute("SELECT k FROM scope_meta WHERE k='ended'")).length) return fail("conflict", "Run has ended");
  let proof: Receipt | undefined;
  if (cmd.action === "accept" && cmd.vfy) {
    const outcome = task!.outcomes.find((o) => o.id === cmd.outcome);
    if (!owns(task!, who)) return fail("forbidden", "Only the owner can accept a submission");
    if (!outcome?.verify || outcome.revision !== cmd.revision || outcome.candidate?.id !== cmd.submission)
      return fail("conflict", "No matching verification contract and submission");
    if (!p.proof) return { pendingProof: true };
    const event = (
      await tx.execute("SELECT seq FROM scope_events WHERE type='VERIFY_STARTED' AND idem_key=?", "start-" + cmd.vfy)
    )[0];
    proof = { ...p.proof, started: Number(event?.seq ?? 0) };
  }
  const board: Board = new Map();
  // Only graph edits need cycle detection. Ordinary writes and acceptance load
  // their direct inputs and (for acceptance) consumers, independent of board size.
  if (["plan", "need", "revise"].includes(cmd.action)) {
    if (cmd.action === "plan")
      for (const t of cmd.tasks) {
        if ((await tx.execute("SELECT 1 AS n FROM board_work WHERE task_id=?", t.task)).length)
          return fail("conflict", "Task ID already in use");
      }
    for (const row of await tx.execute("SELECT body FROM board_work WHERE owner=?", task?.owner ?? who)) {
      const w = decode(row);
      board.set(w.taskId, w);
    }
  } else if (task) {
    for (const [k, w] of await hydrate(tx, [task])) board.set(k, w);
    if (cmd.action === "accept") {
      for (const row of await tx.execute(
        "SELECT w.body FROM board_links l JOIN board_work w ON w.task_id=l.consumer WHERE l.source=?",
        task.taskId,
      )) {
        const consumer = decode(row);
        board.set(consumer.taskId, consumer);
      }
    }
  }
  const id = "act-" + randomUUID();
  const dirty = applyWork(board, cmd, who, id, cursor, now, fail, proof);
  const changed = [];
  for (const taskId of dirty) {
    const w = board.get(taskId)!;
    const direct = cmd.action === "plan" || cmd.task === taskId;
    const action = direct ? cmd.action : "input";
    await append(tx, "TASK_CHANGED", null, { taskId, action, version: w.version }, id + "-" + taskId);
    // Matching a wake can append more events in this transaction. The task's
    // cursor names the actual change, including in a late subscription's cause.
    w.cursor = Number((await tx.execute("SELECT seq FROM scope_events WHERE idem_key=?", id + "-" + taskId))[0]!.seq);
    await save(tx, w);
    const result = { taskId, version: w.version, epoch: w.epoch, status: w.status, leaseUntil: w.leaseUntil, cursor: w.cursor };
    if (direct) changed.push(result);
    const data = cmd.action === "plan" ? cmd.tasks.find((t) => t.task === taskId) : direct ? cmd : { source: cmd.task };
    const candidate = cmd.action === "submit" ? w.outcomes.find(o => o.id === cmd.outcome)?.candidate : undefined;
    const revisions = cmd.action === "revise" ? w.outcomes.map(o => ({id:o.id,revision:o.revision})) : undefined;
    const event = { ...result, id, at: now, by: who, action, data, candidate, revisions, ...(direct && proof ? { proof } : {}) };
    await tx.execute("INSERT INTO board_history VALUES (?,?,?)", w.cursor, taskId, JSON.stringify(event));
  }
  // Only new requests and decisions interrupt another agent. A waiting worker
  // subscribes explicitly. Replays return before either delivery path.
  if (task) {
    const target =
      cmd.action === "need"
        ? (cmd.to ?? task.owner)
        : cmd.action === "route"
          ? cmd.to
          : cmd.action === "submit" || (cmd.action === "respond" && cmd.declined)
            ? task.owner
            : null;
    if (target && target !== "driver" && target !== who) await notify(target, task.taskId, cmd.action, id);
  }
  const result = {
    id,
    action: cmd.action,
    ...(cmd.action === "plan" ? { tasks: changed } : changed[0]),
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
