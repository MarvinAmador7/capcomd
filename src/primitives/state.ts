// ADR-016 step 3: shared state over the run's scope actor. Task board (leases with fencing
// epochs), blackboard (versioned kv with cas) and an event follower. Every write takes an
// optional --key: repeating it replays the recorded result, so a caller that crashed or lost
// the reply can retry safely; the same key with other parameters is a conflict.
import { client, assertEngine, listEvents, type EventRecord } from "../core/relay";
import { RelayError } from "../core/errors";
import { checkKey, DEFAULT_KV_MAX_BYTES, goalProblem, leaseMs, TASK_GOAL_MAX_BYTES, valueBytes } from "./board";
import { paramsHash, stableId } from "./policy";
import { WorkCommand, type Command } from "./collaboration";
import { asRelay } from "./ops";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usage = (e: unknown, hint: string): never => { throw new RelayError("usage", (e as Error).message, hint); };

async function scope(runId: string) {
  await assertEngine();
  const s = client().scope.getOrCreate([runId]);
  if (!(await s.getScope({}))) throw new RelayError("not_found", `run ${runId} has no primitives scope`, "Create it with `capcomd run new --json`.");
  return s;
}
const lease = (v: unknown) => { try { return leaseMs(v); } catch (e) { return usage(e, "--lease-ms between 100 and 86400000"); } };

export async function taskAdd(runId: string, o: { title: string; data?: unknown; after?: string[]; key?: string; id?: string }) {
  const bad = goalProblem(o.title);
  if (bad) throw new RelayError("usage", bad, `A task's title is its goal: 1 to ${TASK_GOAL_MAX_BYTES} bytes of text. Put long detail in a file in the repo, or in --data, and name it in the title.`);
  const s = await scope(runId);
  const taskId = o.id ?? stableId("tsk", runId, o.key);
  const after = o.after?.length ? [...new Set(o.after)].sort() : undefined;
  return s.taskAdd({ taskId, title: o.title, data: o.data, after, key: o.key, paramsHash: paramsHash({ title: o.title, data: o.data ?? null, ...(after ? { after } : {}) }) }).catch(asRelay);
}
export async function taskClaim(runId: string, o: { holder: string; taskId?: string; leaseMs?: number; key?: string }) {
  const s = await scope(runId);
  const ms = lease(o.leaseMs);
  return s.taskClaim({ holder: o.holder, taskId: o.taskId, leaseMs: ms, key: o.key, paramsHash: paramsHash({ holder: o.holder, taskId: o.taskId ?? null, leaseMs: ms }) }).catch(asRelay);
}
export async function taskRenew(runId: string, o: { taskId: string; holder: string; epoch: number; leaseMs?: number }) {
  const s = await scope(runId);
  return s.taskRenew({ taskId: o.taskId, holder: o.holder, epoch: o.epoch, leaseMs: lease(o.leaseMs) }).catch(asRelay);
}
export async function taskFinish(runId: string, o: { taskId: string; holder: string; epoch: number; outcome: "done" | "released"; result?: unknown; key?: string }) {
  const s = await scope(runId);
  return s.taskFinish({ ...o, paramsHash: paramsHash({ taskId: o.taskId, holder: o.holder, epoch: o.epoch, outcome: o.outcome, result: o.result ?? null }) }).catch(asRelay);
}
export async function taskList(runId: string, status?: string) {
  const s = await scope(runId);
  return { runId, tasks: await s.taskList({ ...(status ? { status } : {}) }) };
}
export async function taskGet(runId: string, taskId: string) {
  const s = await scope(runId);
  const t = await s.taskGet({ taskId });
  if (!t) throw new RelayError("not_found", `task ${taskId} not found`, "List tasks with `capcomd task list <runId> --json`.");
  return t;
}

export async function kvGet(runId: string, k: string) {
  const s = await scope(runId);
  return (await s.kvGet({ k })) ?? { k, value: null, version: 0, writer: null, updatedAt: 0 };
}
export async function kvWrite(runId: string, o: { k: string; value: unknown; expect?: number; writer?: string; key?: string; del?: boolean }) {
  try { checkKey(o.k); } catch (e) { usage(e, "Keys: letters, digits and . _ : / - (max 200)."); }
  const cap = Number(process.env.CAPCOMD_KV_MAX_BYTES ?? DEFAULT_KV_MAX_BYTES);
  if (!o.del && valueBytes(o.value) > cap) throw new RelayError("usage", `kv ${o.k}: value is ${valueBytes(o.value)} bytes, cap is ${cap}`, "Store large blobs elsewhere (a branch, a file in the repo) and put a reference in kv.");
  if (o.expect !== undefined && !(Number.isInteger(o.expect) && o.expect >= 0)) usage(new Error(`--expect must be a version >= 0, got ${o.expect}`), "0 means the key must not exist yet.");
  const s = await scope(runId);
  return s.kvWrite({ ...o, paramsHash: paramsHash({ k: o.k, value: o.del ? null : (o.value ?? null), expect: o.expect ?? null, ...(o.del ? { del: true } : {}) }) }).catch(asRelay);
}
export async function kvList(runId: string, prefix?: string, all?: boolean) {
  const s = await scope(runId);
  const entries = await s.kvList({ ...(prefix ? { prefix } : {}), ...(all ? { all: true } : {}) });
  // Reserved `_` keys are run settings (checks, reviewer, target, repo, trace), not blackboard data: listed only
  // when asked for by prefix (`--prefix _`); `kv get` reads them either way.
  return { runId, entries: prefix?.startsWith("_") ? entries : entries.filter((e: any) => !String(e.k).startsWith("_")) };
}

/** Poll the merged event log and emit each event once, in order. Stops on --until TYPE or timeout. */
export async function followEvents(runId: string, o: { emit: (e: EventRecord) => void; until?: string; timeoutMs?: number; pollMs?: number; fromStart?: boolean; sinceSeq?: number }) {
  const seen = new Set<string>();
  const id = (e: EventRecord) => `${e.entity}\0${e.entitySeq}`;
  // --since-seq N: resume after line N (emit seq > N); --from-start: everything; default: only new events.
  if (o.sinceSeq !== undefined) { for (const e of await listEvents(runId)) if (e.seq <= o.sinceSeq) seen.add(id(e)); }
  else if (!o.fromStart) for (const e of await listEvents(runId)) seen.add(id(e));
  const deadline = o.timeoutMs ? Date.now() + o.timeoutMs : Infinity;
  for (;;) {
    for (const e of await listEvents(runId)) {
      if (seen.has(id(e))) continue;
      seen.add(id(e));
      o.emit(e);
      if (o.until && e.type === o.until) return { stopped: "until", type: e.type };
    }
    if (Date.now() >= deadline) return { stopped: "timeout" };
    await sleep(o.pollMs ?? 500);
  }
}

// All front doors use the same strict wire schema. Identity and evidence never come
// from a command's data object.
export { isWorkAction, boardSchema } from "./collaboration";

type WorkArgs = { action: string; vfy?: string; task?: string; data?: unknown; epoch?: number; leaseMs?: number;
  since?: number; timeoutMs?: number; limit?: number; brief?: boolean; next?: string; key?: string };
export function boardCommand(a: WorkArgs): Command {
  const raw: Record<string,unknown> = {};
  const bad = (msg:string):never => { throw new RelayError("usage",msg,"Read dataSchema in task schema VERB. Pass the task ID and lease epoch separately."); };
  if (a.key !== undefined && (typeof a.key !== "string" || !a.key.length || a.key.length>256)) bad("Invalid board key");
  if (a.data !== undefined) {
    if (!a.data || typeof a.data !== "object" || Array.isArray(a.data)) bad("Expected a data object");
    for (const [k,v] of Object.entries(a.data as object)) {
      // A complete normalized command can be replayed as data. Routing still
      // comes from the transport, and a repeated lease must match exactly.
      if (k === "action" || k === "task" || (k === "epoch" && a.epoch !== undefined)) {
        if (a[k] === undefined || v !== a[k]) bad("Conflicting data field " + k);
        continue;
      }
      if (k === "__proto__" || k === "constructor") bad("Unexpected data field " + k);
      raw[k] = v;
    }
  }
  for (const k of ["action","task","epoch","leaseMs","since","timeoutMs","limit","brief","next","vfy"] as const) {
    if (a[k] === undefined) continue;
    if (Object.hasOwn(raw,k)) bad("Duplicate field "+k);
    raw[k] = a[k];
  }
  if (valueBytes(raw)>128*1024) bad("Request exceeds 128 KiB");
  const parsed = WorkCommand.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues.slice(0,3).map(i => i.path.join(".")+" "+i.message).join(", "));
  return parsed.data;
}

/** Validate a board write without recording it (the scope runs it and rolls it back). `replayed`: the key already
 *  recorded this exact request, so the write would replay it. */
export async function boardCheck(runId: string, who: string, cmd: Command, key?: string): Promise<{ checked: true; replayed?: true }> {
  if (!/^(driver|agt-[a-zA-Z0-9_-]{1,80})$/.test(who)) throw new RelayError("usage","Invalid board identity","Use driver or an agent ID.");
  const s = await scope(runId);
  return s.board({who,cmd,key,check:true}).catch(asRelay) as Promise<{ checked: true; replayed?: true }>;
}

export async function boardWork(runId: string, who: string, cmd: Command, key?: string, arm = false): Promise<Record<string, unknown>> {
  if (!/^(driver|agt-[a-zA-Z0-9_-]{1,80})$/.test(who)) throw new RelayError("usage","Invalid board identity","Use driver or an agent ID.");
  const s = await scope(runId);
  const request = {who,cmd,key};
  const read = () => s.board(request).catch(asRelay);
  let result = await read();
  if (cmd.action === "recover") {
    const context = result as import("../actors/board-recovery").RecoveryResult;
    if (context.action === "select_outcome") return context;
    const {recoverSubmission} = await import("./board-recovery");
    return recoverSubmission(runId, s, context, who, cmd.vfy);
  }
  if (cmd.action === "wait" && !arm) {
    const {waitReview} = await import("./ops");
    const end = performance.now()+cmd.timeoutMs;
    while (!result.changed && performance.now()<end) {
      const since = Number(result.observed);
      const left = Math.max(0, end - performance.now());
      const lease = result.refreshAt == null ? Infinity : Math.max(0, Number(result.refreshAt) - Date.now());
      const observed = await waitReview(runId, s, since, Math.min(left, lease));
      if (observed === since && lease > left) break;
      result = await read();
    }
  }
  if (cmd.action === "accept" && cmd.vfy && result.pendingProof) {
    // A replay returns above, even when refs subsequently moved. Fresh acceptance
    // requires a sealed receipt and a compare-and-swap on the run snapshot.
    const {readReview} = await import("../core/read-review");
    const handbacks = result.handbacks as import("./collaboration").Handback[] | undefined;
    const {review,snap,handbackIssues} = await readReview(runId,s,cmd.vfy,false,{},handbacks);
    const op = snap.operations.find(o => o.id === cmd.vfy);
    const receipt = review.verification;
    if (!receipt?.verified || !op?.namedCheck || !op.evidence || !op.combinedTree || !op.commit || !op.targetSha || !op.target || !op.branch)
      throw new RelayError("conflict","Verification ineligible for acceptance","Use task recover on this task with its outcome and verification ID to inspect the blockers.", {code:"board_verification"});
    if (handbacks && handbackIssues?.length !== 0)
      throw new RelayError("conflict","Child evidence or integration is incomplete",
        "Use task recover with this outcome and verification ID.",{code:"board_handback"});
    return s.board({...request,proof:{...(handbacks ? {handbackSubmission:cmd.submission} : {}),id:cmd.vfy,ref:op.agent ?? op.branch,target:op.target,check:op.namedCheck,commit:op.commit,
      tree:op.combinedTree,targetSha:op.targetSha,evidence:op.evidence,coverage:receipt.caseCoverage,observed:review.revision}}).catch(asRelay);
  }
  return result;
}
