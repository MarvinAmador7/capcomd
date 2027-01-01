// ADR-017: the orchestrator side of in-VM capcomd. Every request carries a capability token;
// authority comes only from the token and the scope's limits, never from request text, so a
// prompt-injected agent can at most use what its own token already grants.
//
// Scopes: WRITE ops (spawn, cancel, send, verify, merge, handoff, grant) touch only the caller's own
// subtree; `title` names the caller itself or one of its own children (the planner: also the run). READ ops (status, await, tree, inspect, logs, events) may also see the caller's
// parent's subtree (its siblings), so peers can coordinate and await-cycles can be detected.
// Agent-authored text in responses (results, messages, logs) is fenced.
import { redactShapes } from "../agents/redact";
import { withSkills, type AttachedSkill } from "../agents/skills";
import { RelayError } from "../core/errors";
import { HOST_CONTRACT_KEYS } from "../plugins/hooks";
import { client } from "../core/relay";
import * as O from "../primitives/ops";
import * as S from "../primitives/state";
import { TERMINAL_AGENT, parseBudget } from "../primitives/policy";
import type { ScopeAgent } from "../actors/scope";
import { verifyToken, type Claims, type Op } from "./token";
import { capText, fence, fenceTyped, MESSAGE_MAX_BYTES, normalizeResult, subtree, type Truncation } from "./results";
import { checkPayload, HANDBACK, handbackMarkdown, type Typed } from "../schemas";
import type { JobMachine } from "../jobs/machine";
import { WAKE_MAX_MS } from "../actors/wakes";
import { noteOpWake } from "../primitives/wake-sweep";
import { env } from "../utils/env";
import { stateDir } from "../utils/home";
import { ExhibitBody } from "../api/contract";
import { addExhibit, imageType } from "../cli/commands/evidence";
import { openStore } from "../verification/store";

/** After this many messages from one teammate to another in a thread, their leader settles it. */
const TEAMMATE_MESSAGES_MAX = 4;

/** `holdMs`: how long the caller still waits for this answer, less a margin for the spool's round trip (the CLI sends it;
 *  a verify, merge or check is held no longer than that, so a retry with little time left isn't answered after it gave up). */
export interface RpcRequest { id: string; token: string; op: string; args?: Record<string, any>; holdMs?: number }
export type RpcResponse = { id: string; ok: true; result: unknown } | { id: string; ok: false; error: { code: string; reason?: string; message: string; hint?: string; retryable?: boolean } };

const RESERVED_KV = ["_", "approval/", "recipe/", "handoff/"];
const RESPONSE_MAX_BYTES = 256 * 1024;
/** Hold an in-VM verify this long before answering "running" (below the CLI's 120s RPC timeout). */
const VERIFY_HOLD_MS = Number(process.env.CAPCOMD_VERIFY_HOLD_MS ?? 90_000);

const deny = (message: string, hint = "Your token only covers your own subtree and the ops your parent granted."): never => {
  throw new RelayError("conflict", message, hint, { code: "forbidden" });
};

export interface RpcContext {
  runId: string; agentId: string; onCall?: (op: string, ok: boolean) => void;
  /** A command in the caller's own machine (its VM, or this host for a scripted agent), without credentials, and a
   *  file put there: `fetch` brings the host's fetch in as a bundle (plugin API §11.7). */
  exec?: (cmd: string[], opts: { cwd?: string; timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
  upload?: (path: string, data: Uint8Array) => Promise<void>;
  /** The caller's machine as its background jobs run in it (plugin API §16.2; src/jobs/service.ts). */
  jobs?: JobMachine;
  /** How long a verify, merge or check is held before it answers "running": VERIFY_HOLD_MS, or less when the caller says so. */
  holdMs?: number;
}

/** The engine call under a long verify gave up waiting (the HTTP request timed out) while the verification goes on in
 *  the verifier: not an error of the verification, so the poll answers "running" and the next one attaches again. */
const transportTimeout = (e: unknown): boolean => {
  const x = e as { name?: string; message?: string } | null;
  return /HTTP request error/.test(String(x?.message ?? "")) && /TimeoutError|timed out/i.test(String(x?.message ?? ""));
};

export async function handleRpc(req: RpcRequest, ctx: RpcContext): Promise<RpcResponse> {
  const id = String(req?.id ?? "?");
  try {
    const claims = await authorize(req, ctx);
    // Never store a capability token (or other known secret shapes) an agent pasted into its args.
    const asked = typeof req?.holdMs === "number" ? req.holdMs : NaN;
    const holdMs = Number.isFinite(asked) && asked >= 0 ? Math.min(VERIFY_HOLD_MS, asked) : VERIFY_HOLD_MS;
    const args = redactShapes(req.args ?? {}) as Record<string, any>;
    // The one place a secret is meant to arrive: it goes from here into the vault and nowhere else.
    if (req.op === "vault" && req.args?.action === "save") args.value = req.args.value;
    // A request that would go out changed is not sent: what was taken out may be what the service needs.
    if (req.op === "vault" && req.args?.action === "call" && JSON.stringify(args.request) !== JSON.stringify(req.args.request)) throw new RelayError("usage", "that request has a key or token written in it", "Leave it out: --auth puts the key in. For one a service gave you, keep it with capcomd vault save and use it by name.");
    if (req.op === "artifact" && req.args?.action === "read" && JSON.stringify(args) !== JSON.stringify(req.args)) throw new RelayError("usage", "that request has a key or token written in it", "Leave it out: capcomd puts the key in.");
    let result = await dispatch(claims, req.op as Op, args, id, { ...ctx, holdMs });
    const js = JSON.stringify(result ?? null);
    const bytes = Buffer.byteLength(js);
    if (bytes > RESPONSE_MAX_BYTES) {
      // A successful take already fenced the assignment. Never discard the
      // lease receipt when many expanded upstream artifacts exceed RPC limits.
      if (req.op === "task" && req.args?.action === "take" && (result as any)?.taken === true) {
        const { task, ...receipt } = result as Record<string, unknown>;
        result = { ...receipt, truncated: [{ field: "task", bytes: Buffer.byteLength(JSON.stringify(task)), kept: 0 }],
          hint: "Lease granted. Inspect task work " + receipt.taskId + " or release it with the returned epoch." };
      } else if ((req.op === "await" || req.op === "wait-any") && (result as any)?.interrupted === "inbox") {
        // A large tree of fenced agent results must never hide the signal to leave the poll loop.
        const { done, interrupted, inbox, hint } = result as Record<string, unknown>;
        result = { done, interrupted, inbox, hint, truncated: [{ field: "agents", bytes, kept: 0 }] };
      } else result = { truncated: [{ field: "response", bytes, kept: 0 }], hint: "Response too large; narrow the query (e.g. --tail, --limit, a subtree root)." };
    }
    ctx.onCall?.(req.op, true);
    return { id, ok: true, result };
  } catch (e) {
    ctx.onCall?.(String(req?.op), false);
    const r = e instanceof RelayError ? e : null;
    return { id, ok: false, error: r ? { code: r.code, ...(r.reason ? { reason: r.reason } : {}), message: r.message, hint: r.hint, ...(r.retryable ? { retryable: true } : {}) } : { code: "internal", message: String((e as Error)?.message ?? e).slice(0, 500) } };
  }
}

async function authorize(req: RpcRequest, ctx: RpcContext): Promise<Claims> {
  const v = verifyToken(req.token);
  if (!v.ok) throw new RelayError("conflict", `token rejected: ${v.reason}`, v.reason === "expired" ? "The orchestrator refreshes tokens while you run; retry once." : "Use the token in $CAPCOMD_TOKEN_FILE unmodified.", { code: "unauthorized" });
  const c = v.claims;
  // The spool is per agent: a token minted for another agent or run is refused here.
  if (c.run !== ctx.runId || c.sub !== ctx.agentId) throw new RelayError("conflict", "token does not belong to this agent", "Use your own token.", { code: "unauthorized" });
  const s = client().scope.getOrCreate([c.run]);
  if ((await s.isRevoked({ jti: c.jti })).revoked) throw new RelayError("conflict", "token revoked", "Your capabilities were revoked by the operator.", { code: "unauthorized" });
  const me: ScopeAgent | null = await s.getAgent({ agentId: c.sub });
  if (!me || TERMINAL_AGENT.has(me.status)) throw new RelayError("conflict", `agent ${c.sub} is ${me?.status ?? "gone"}; its token is dead`, "Stop: you were cancelled or already finished.", { code: "unauthorized" });
  if (!c.ops.includes(req.op as Op)) deny(`op "${req.op}" is not in your token (${c.ops.join(", ")})`, req.op === "spawn" ? "Your profile/parent did not grant children.allowSpawn." : undefined);
  s.heartbeat({ agentId: c.sub }).catch(() => {});
  return c;
}

async function scopeAgents(runId: string): Promise<ScopeAgent[]> { return client().scope.getOrCreate([runId]).listAgents({}); }

/** Write scope = own subtree; with `strict`, excluding the caller itself. */
async function assertWritable(c: Claims, target: string, strict = false) {
  const all = await scopeAgents(c.run);
  const own = subtree(all, c.sub);
  if (!own.has(target) || (strict && target === c.sub)) deny(`${target} is outside your subtree (${c.sub})`);
}
/** Skills an agent hands on with a task or a message, read whole. One of the user's own only goes to this Mac: what is
 *  copied to another machine is theirs to pick. */
async function handed(run: string, names: unknown): Promise<AttachedSkill[]> {
  const want = ([] as unknown[]).concat(names ?? []).map(String).filter(Boolean);
  if (!want.length) return [];
  const { readSkill, readSkillSync, resolveSkills } = await import("../agents/skills");
  const project = (await (await import("../mcp/projects")).runProject(run))?.path ?? null;
  const RS = await import("../providers/run-sandbox"), place = (await RS.agentSandbox(run, null)) ?? (await import("../providers/registry")).sandboxName();
  const theirs = place === "host" ? undefined : want.find((n) => ["user", "plugin"].includes(readSkillSync(n, project)?.source ?? ""));
  if (theirs) throw new RelayError("usage", `${theirs} is the user's own skill, and this work runs on another machine`, "Say in the task what it needs, or ask the user to send the skill themselves.");
  const r = await resolveSkills(want, { read: (n) => readSkill(n, project), listedBy: "your instructions" });
  if ("error" in r) throw new RelayError("usage", r.error, "Leave out --skill, or name one you know of.");
  return r.skills;
}

async function readable(c: Claims): Promise<{ all: ScopeAgent[]; ids: Set<string>; me: ScopeAgent }> {
  const all = await scopeAgents(c.run);
  const me = all.find((a) => a.agentId === c.sub)!;
  const ids = me.parent ? new Set([...subtree(all, me.parent)]) : subtree(all, c.sub);
  return { all, ids, me };
}
async function assertReadable(c: Claims, targets: string[]) {
  const { ids } = await readable(c);
  for (const t of targets) if (!ids.has(t)) deny(`${t} is not visible to ${c.sub} (only your subtree and your siblings')`);
}

type PlanCmd = Extract<ReturnType<typeof S.boardCommand>, { action: "plan" | "assign" | "revise" }>;
/** A sandbox plans, assigns and revises within its own subtree (`extra`: a child about to be spawned, which joins it):
 *  workers and verification subjects in it, requests and rulings to it, its parent or the driver. */
export function planAuthority(agents: Array<{ agentId: string; parent: string | null }>, sub: string, cmd: PlanCmd, extra?: string) {
  const own = subtree(agents, sub);
  if (extra) own.add(extra);
  const parent = agents.find(a => a.agentId === sub)?.parent;
  const plans = cmd.action === "plan" ? cmd.tasks : cmd.action === "assign" ? [cmd] : [];
  const outcomes = cmd.action === "plan" ? cmd.tasks.flatMap(t => t.outcomes) : cmd.action === "revise" ? [cmd.replacement] : [];
  for (const id of [...plans.flatMap(t => t.workers), ...outcomes.flatMap(o => o.verify ? [o.verify.ref] : [])])
    if (!own.has(id)) deny("Workers and verification subjects must stay inside your subtree");
  for (const id of [...plans.flatMap(t => t.peers), ...outcomes.flatMap(o => o.publishTo ?? [])])
    if (id !== "driver" && id !== parent && !own.has(id)) deny("Only your parent, driver or subtree can receive requests or published rulings");
}
const assertPlanAuthority = async (c: Claims, cmd: PlanCmd, extra?: string) => planAuthority(await scopeAgents(c.run), c.sub, cmd, extra);

/** Agent view for another agent: its result text is fenced; the caller's own record is not. */
function agentFor(c: Claims, a: ScopeAgent) {
  const v: any = O.view(a);
  if (a.agentId !== c.sub && v.result) {
    const r = { ...v.result };
    for (const k of ["summary", "error", "claim"]) if (typeof r[k] === "string") r[k] = fence(a.agentId, r[k]);
    if (r.typed) r.typed = fenceTyped(a.agentId, r.typed);
    v.result = r;
  }
  // A failing notice quotes the agent's own error output.
  if (a.agentId !== c.sub && v.notice) { v.notice = { ...v.notice, detail: fence(a.agentId, String(v.notice.detail)) }; v.stuck = v.notice.detail; }
  delete v.limits?.allowedChildProfiles?.__proto__;
  return v;
}

function ids(args: Record<string, any>, key = "agents"): string[] {
  const v = args[key] ?? args.agent;
  const list = Array.isArray(v) ? v : v ? [v] : [];
  if (!list.length) throw new RelayError("usage", `${key} required`, "Pass one or more agent ids (agt-…).");
  return list.map(String);
}

async function dispatch(c: Claims, op: Op, args: Record<string, any>, reqId: string, ctx: RpcContext): Promise<unknown> {
  const run = c.run;
  // spawn --work is idempotent only under the caller's own key (a lost reply's retry is a new request): seen before the default.
  const callerKey = args.key;
  // Writes are idempotent per request: the CLI retries a transient failure with the same id.
  if (args.key === undefined && ["spawn", "send", "verify", "merge", "task", "grant", "title", "job.start", "wake", "ask", "answer", "profile.propose"].includes(op)) args = { ...args, key: `r:${reqId}` };
  const s = client().scope.getOrCreate([run]);
  switch (op) {
    case "spawn": {
      // Parent is always the caller; never operator; contracts can't carry host-side checks.
      const contract = { ...(args.contract ?? {}) };
      for (const k of Object.keys(HOST_CONTRACT_KEYS)) delete contract[k]; // review mode is verify's alone; from is --continue's
      if (args.owns !== undefined) contract.owns = args.owns; // the files it may change (ops.ts checks them)
      if (args.why !== undefined) contract.why = args.why; // why this one of the team: the person reads it on the task
      const key = args.key ? `${c.sub}:${args.key}` : undefined;
      // Someone added to the team since this thread began: the planner's list is its profile's as it is now.
      const by = await s.getAgent({ agentId: c.sub });
      if (by && args.profile && !by.limits.allowedChildProfiles.includes(String(args.profile))) await (await import("../primitives/team")).followed(run, by);
      const picked = await handed(run, args.skills);
      const go = (task: string, contract: Record<string, unknown>, start?: false) => O.spawnAgent({
        runId: run, parent: c.sub, task, profile: args.profile, key,
        budget: args.budget !== undefined ? parseBudget(args.budget) : undefined, contract, grant: args.children, operator: false,
        overrides: args.set ? { set: args.set } : undefined, ...(args.check !== undefined ? { check: String(args.check) } : {}), ...(args.report === true || args.report === "true" ? { report: true } : {}),
        ...(picked.length ? { skills: picked } : {}), ...(typeof args.continue === "string" && args.continue ? { continueFrom: args.continue } : {}),
        ...(args.title !== undefined ? { title: String(args.title) } : {}), ...(start === false ? { start } : {}),
      });
      const shown = (a: Awaited<ReturnType<typeof go>>) => ({ agentId: a.agentId, status: a.status, depth: a.depth, budget: a.budget, limits: a.limits, created: a.created, ...(a.title ? { title: a.title } : {}) });
      // Delegate with an outcome: the child is the task's only worker and the caller its owner, under the same
      // authority as the caller's own task plan (src/primitives/delegate.ts).
      if (args.work !== undefined) {
        // The pair is idempotent only under the caller's key: a retry after a lost reply is a new request, so the
        // per-request default (r:<id>) would give a new child and a conflicting task. No key, or an empty one, is refused.
        if (typeof callerKey !== "string" || !callerKey.trim()) throw new RelayError("usage", "spawn --work needs --key", "Pass --key <stable-name> and reuse it on a retry: the same key gives the same child and task.");
        const { delegate } = await import("../primitives/delegate");
        const a = await delegate({ runId: run, owner: c.sub, parent: c.sub, key: key!, work: args.work, task: String(args.task ?? ""), contract,
          authorize: (cmd, child) => assertPlanAuthority(c, cmd, child), spawn: (x) => go(x.task, x.contract, false) });
        return { ...shown(a), work: a.work };
      }
      return shown(await go(String(args.task ?? ""), contract));
    }
    case "status": {
      const targets = args.agents || args.agent ? ids(args) : [c.sub];
      await assertReadable(c, targets);
      const agents = await Promise.all(targets.map((t) => O.getAgentOrThrow(run, t)));
      // ADR-025 §5.2: an agent that may spawn the consolidator sees, with its own status, what the run holds for the
      // project's memory (counts and the consolidators' states, no lesson's text): when to spawn it, and whether to.
      const me = agents.find((a) => a.agentId === c.sub);
      const { CONSOLIDATOR_PROFILE } = await import("../context/consolidate");
      if (me?.limits.allowSpawn && me.limits.allowedChildProfiles.includes(CONSOLIDATOR_PROFILE)) {
        const C = await import("../context/consolidator");
        const l = await C.runLessons(run);
        return { agents: agents.map((a) => agentFor(c, a)), lessons: { ...l, text: C.lessonsText(l) } };
      }
      return { agents: agents.map((a) => agentFor(c, a)) };
    }
    case "await":
    case "wait-any": {
      // Non-blocking: the in-VM client polls. Each poll re-registers the await edges, which is
      // where a cycle (or awaiting an ancestor) is refused as a deadlock.
      const targets = ids(args);
      await assertReadable(c, targets);
      // ADR-026 §3: `await … --wake` doesn't wait: the agent ends its turn and is woken when they end.
      if (isWake(args)) return armWake(c, reqId, { kind: "agents", agents: targets, mode: op === "wait-any" ? "any" : "all" }, args, { agents: targets });
      if (args.end) { await s.awaitEnd({ waiter: c.sub }); return { ended: true }; }
      const agents = await O.peekAgents(run, targets);
      const live = agents.filter((a) => !TERMINAL_AGENT.has(a.status)).map((a) => a.agentId);
      const doneNow = op === "wait-any" ? live.length < targets.length : live.length === 0;
      const waiting = doneNow ? undefined : await s.awaitBegin({
        waiter: c.sub, targets: live, watchInbox: args.watchInbox === true,
        ...(Number.isSafeInteger(args.inboxAfter) ? { inboxAfter: args.inboxAfter } : {}),
      }).catch(O.asRelay);
      if (doneNow) await s.awaitEnd({ waiter: c.sub });
      // ADR-019 §2: stuck notices on what's still running; the in-VM client returns on one raised while it waits.
      const notices = agents.filter((a) => a.status === "running" && a.notice).map((a) => ({ agentId: a.agentId, ...a.notice!, detail: fence(a.agentId, a.notice!.detail) }));
      // ADR-026 §4: and the questions they asked: the in-VM client returns on one asked while it waits.
      const asked = agents.filter((a) => a.asked).map((a) => askedView(a));
      const inbox = waiting?.inbox;
      return {
        done: doneNow, agents: agents.map((a) => agentFor(c, a)), ...(notices.length ? { notices } : {}), ...(asked.length ? { asked } : {}),
        ...(inbox ? {
          interrupted: "inbox", inbox,
          hint: inbox.nextTurn ? "End this turn for the queued model change."
            : `Read capcomd inbox --after ${inbox.after}, handle pending decisions and recheck unfinished agents.`,
        } : waiting?.inboxAfter !== undefined ? { inboxAfter: waiting.inboxAfter } : {}),
      };
    }
    case "team": {
      const { all, ids, me } = await readable(c);
      return (await import("../primitives/team")).teamNow(run, me, all.filter((a) => ids.has(a.agentId) || a.agentId === me.parent));
    }
    case "tree": {
      const root = args.root ? String(args.root) : c.sub;
      await assertReadable(c, [root]);
      return O.treeOf(run, root);
    }
    case "cancel": {
      const t = ids(args)[0]!;
      await assertWritable(c, t, true);
      return O.cancelAgents(run, t, `by ${c.sub}: ${String(args.reason ?? "").slice(0, 200)}`);
    }
    case "send": {
      const { me } = await readable(c);
      let to = String(args.to ?? "");
      if (to === "parent") to = me.parent ?? deny("you have no parent agent (you were spawned by the operator)");
      // A teammate under the same leader, by name or profile: people of a team talk to each other.
      const mate = await (await import("../primitives/team")).teammate(run, me, to);
      if (mate) {
        const said = await s.saidSince({ from: c.sub, to: mate.agentId, leader: me.parent });
        if (said >= TEAMMATE_MESSAGES_MAX) throw new RelayError("conflict", `you have written to ${mate.name} ${said} times about this`, "Settle it with your leader: capcomd send parent \"<where you two differ, and what you'd do>\".", { code: "back_and_forth" });
        to = mate.agentId;
      } else if (to !== me.parent) await assertWritable(c, to, true);
      const tr: Truncation[] = [];
      const body = capText(String(args.body ?? ""), MESSAGE_MAX_BYTES, "body", tr);
      const picked = await handed(run, args.skills);
      const sent = await s.sendMessage({ to, from: c.sub, body, ...(picked.length ? { skills: picked } : {}), ...(args.key ? { key: `${c.sub}:${args.key}` } : {}) });
      // ADR-026 §1: an idle child continues with the message as its next turn.
      const note = (sent as { continued?: boolean }).continued ? O.continuedNote(to) : await O.messageNote(run, to);
      return { ...sent, to, ...(tr.length ? { truncated: tr } : {}), ...(note ? { note } : {}), ...(mate ? { hint: `${mate.name}'s answer comes to you as a message. If you can't go on without it: capcomd await ${to}` } : {}) };
    }
    case "inbox": {
      // The transport discards oversized responses. Fit whole fenced messages before moving
      // the delivery cursor so a burst cannot silently acknowledge the rest of the inbox.
      const after = Number(args.after ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new RelayError("usage", "inbox after must be a non-negative sequence", "Use the previous inbox page’s after value.");
      const limit = 32;
      const rows = await s.inbox({ agentId: c.sub, after, vmLimit: limit + 1 });
      const messages = [];
      let nextTurn = false;
      let bytes = 256; // envelope, pagination fields and separators
      for (const m of rows.slice(0, limit)) {
        if ("nextTurn" in m) { nextTurn = true; break; }
        const item = {
          seq: m.seq, from: m.from, at: m.at, body: fence(m.from, withSkills(m.body, m.skills)),
          ...(m.skills?.length ? { skills: m.skills.map((x: AttachedSkill) => x.name) } : {}),
        };
        bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
        if (bytes > RESPONSE_MAX_BYTES) break;
        messages.push(item);
      }
      const last = messages.at(-1)?.seq;
      if (!last && rows.length && !nextTurn) {
        throw new RelayError("usage", "One inbox message exceeds the response limit. It remains unread.",
          "End the turn so the runner can deliver the message.");
      }
      if (last) await s.messagesDelivered({ agentId: c.sub, seq: last });
      if (nextTurn) return { messages, nextTurn: true, hint: "End this turn for the queued model change." };
      return { messages, ...(messages.length < rows.length ? { more: true, after: last } : {}) };
    }
    case "handoff": {
      // Hand the rest of my task to a successor child; my result becomes its result.
      const a = await O.spawnAgent({
        runId: run, parent: c.sub, task: String(args.task ?? ""), profile: args.profile, key: `${c.sub}:handoff`,
        contract: { handoffFrom: c.sub, context: args.context ?? null }, grant: args.children,
      });
      await S.kvWrite(run, { k: `handoff/${c.sub}`, value: { to: a.agentId, at: Date.now() }, writer: c.sub, key: `${c.sub}:handoff-kv` });
      return { handoffTo: a.agentId, status: a.status, note: "Exit now; your result will be your successor's result." };
    }
    case "events": {
      const { ids: vis } = await readable(c);
      const evs = (await s.getEvents({ since: Number(args.after ?? 0) })).filter((e: any) => e.agentId && vis.has(e.agentId));
      const limit = Math.min(Number(args.limit ?? 200), 1000);
      return { events: evs.slice(0, limit).map((e: any) => ({ seq: e.seq, ts: new Date(e.at).toISOString(), epochMs: e.at, at: e.at, type: e.type, agentId: e.agentId ?? null, data: e.agentId === c.sub ? e.data : redactEvent(e) })), more: evs.length > limit };
    }
    case "budget": return O.budgetShow(run, c.sub);
    case "grant": {
      // More budget for one of the caller's own children, from what the caller has left (ADR-019 §4).
      const t = ids(args)[0]!;
      if ((await O.getAgentOrThrow(run, t)).parent !== c.sub) deny(`${t} is not your child: you can give budget only to agents you spawned`);
      let add;
      try { add = parseBudget(args.budget); } catch (e) { throw new RelayError("usage", `budget: ${(e as Error).message}`, "Units: usd, turns, wallSeconds, e.g. --budget usd=1,turns=20."); }
      return O.grantBudget(run, { agentId: t, add, by: c.sub, key: `${c.sub}:${args.key}` });
    }
    case "inspect": {
      const t = ids(args)[0]!;
      await assertReadable(c, [t]);
      const r: any = await O.inspectAgent(run, t, { logTail: Number(args.tail ?? 50) });
      if (t !== c.sub) { r.logs = r.logs.map((l: any) => ({ ...l, line: fence(t, l.line).text })); r.result = agentFor(c, await O.getAgentOrThrow(run, t)).result; r.events = r.events.map(redactEvent); delete r.contract?.checks; }
      return r;
    }
    case "logs": {
      const t = ids(args)[0]!;
      await assertReadable(c, [t]);
      const r = await O.agentLogs(run, t, Math.min(Number(args.tail ?? 200), 2000));
      return t === c.sub ? r : { ...r, lines: r.lines.map((l: any) => ({ ...l, line: fence(t, l.line).text })) };
    }
    case "heartbeat": { await s.heartbeat({ agentId: c.sub, note: args.note ? String(args.note) : undefined }); return { ok: true }; }
    case "title": {
      // Capability agents.title: name your own tab, one of your children's, or (the planner) the run. Rate limited.
      const title = String(args.title ?? "");
      const key = `${c.sub}:${args.key}`;
      if (args.run === true || args.run === "true") {
        const { me } = await readable(c);
        if (me.parent || (me.contract as Record<string, unknown> | null)?.review) deny("only the run's planner names the run", "Name your own tab: capcomd title \"<2-4 words>\".");
        return O.setRunTitle(run, title, { setBy: c.sub, key });
      }
      const t = args.agent ? String(args.agent) : c.sub;
      if (t !== c.sub && (await O.getAgentOrThrow(run, t)).parent !== c.sub) deny(`${t} is not your child: you can name only yourself and the agents you spawned`);
      return O.setAgentTitle(run, t, title, { by: t === c.sub ? "self" : "parent", setBy: c.sub, key });
    }
    case "result": {
      // ADR-026 §7: a typed hand-back is checked against its schema before anything is recorded; without a summary of
      // its own, its prose form is the summary (what older readers, and the commit subject, read).
      const typed = typedOf(args);
      const said = typeof args.summary === "string" && args.summary.trim() ? args.summary : typed?.schema === HANDBACK ? handbackMarkdown(typed.value) : args.summary;
      const r = normalizeResult({ ...args, summary: said, ...(typed ? { typed } : {}) });
      // An empty call (a tool called before its schema was read gives `{}`) would record nothing, or erase a result.
      if (!r.summary.trim() && !r.say && !r.artifacts.length && r.data === undefined && !r.typed) throw new RelayError("usage", "result needs a summary (or a hand-back, artifacts or data): nothing was recorded", "capcomd result --handback '{\"status\": \"done\", \"outcome\": \"…\"}' or capcomd result --summary \"<what you did, what you checked, what is left>\"");
      await S.kvWrite(run, { k: `_result/${c.sub}`, value: r, writer: c.sub });
      return { recorded: true, ...(r.truncated ? { truncated: r.truncated } : {}) };
    }
    case "evidence": {
      const body = ExhibitBody.safeParse({ name: args.name, mediaType: args.mediaType, summary: args.summary, ...(args.text !== undefined ? { text: args.text } : { data: args.data }) });
      const how = 'capcomd evidence add <file> --summary "<one line: what it shows>"';
      if (!body.success) throw new RelayError("usage", `${body.error.issues[0]!.path.join(".") || "evidence"}: ${body.error.issues[0]!.message}`, how);
      // What the bytes are decides how it is shown, not what the caller says.
      const media = body.data.data === undefined ? "text/plain" : imageType(Buffer.from(body.data.data, "base64")) ?? "application/octet-stream";
      const r = await addExhibit(openStore(stateDir()), run, { ...body.data, mediaType: media }, c.sub);
      return { evidenceId: r.evidenceId, name: r.artifacts[0]!.name, mediaType: r.artifacts[0]!.mediaType };
    }
    case "artifact": {
      const { artifactOp } = await import("../artifacts/op");
      return artifactOp(run, c.sub, args);
    }
    case "vault": {
      // A command with a key is still a command: only for who may run any (as `job start`).
      if (args.action === "run" && (!c.ops.includes("job.start") || ((await O.getAgentOrThrow(run, c.sub)).spec as { toolMode?: unknown } | null)?.toolMode === "orchestrate")) deny("you may not run commands, so not one with a key either", "Use capcomd vault call, or have a helper that runs commands do it.");
      const { vaultOp } = await import("../vault/op");
      return vaultOp(run, c.sub, args, reqId);
    }
    case "kv": {
      const action = String(args.action ?? "get"), k = String(args.k ?? "");
      if (action !== "get" && action !== "list" && RESERVED_KV.some((p) => k.startsWith(p))) deny(`kv key "${k}" is reserved for the orchestrator`, `Don't write keys starting with ${RESERVED_KV.join(", ")}.`);
      const tag = (v: any) => (v && v.writer && v.writer !== c.sub ? { ...v, untrusted: true } : v);
      if (action === "get") return tag(await S.kvGet(run, k));
      if (action === "list") return { items: ((await S.kvList(run, args.prefix, !!args.all)).entries as any[]).filter((v) => !String(v.k).startsWith("_")).map(tag) };
      if (action === "put") return S.kvWrite(run, { k, value: args.value, writer: c.sub, key: args.key ? `${c.sub}:${args.key}` : undefined });
      if (action === "cas") return S.kvWrite(run, { k, value: args.value, expect: Number(args.expect), writer: c.sub, key: args.key ? `${c.sub}:${args.key}` : undefined });
      if (action === "del") return S.kvWrite(run, { k, value: null, del: true, writer: c.sub, ...(args.expect !== undefined ? { expect: Number(args.expect) } : {}) });
      throw new RelayError("usage", `kv action ${action}?`, "get|put|cas|del|list");
    }
    case "task": {
      const action = String(args.action ?? "list");
      const holder = c.sub; // a VM agent can only hold leases as itself
      const key = args.key ? `${c.sub}:${args.key}` : undefined;
      if (action === "schema") return S.boardSchema(args.task);
      if (S.isWorkAction(action,args.task)) {
        const cmd = S.boardCommand({...args,action});
        if (cmd.action === "transfer" && cmd.to !== "driver") await assertWritable(c, cmd.to, true);
        if (cmd.action === "plan" || cmd.action === "assign" || cmd.action === "revise") await assertPlanAuthority(c, cmd);
        const arm = cmd.action === "wait" && args.wake === true;
        if (cmd.action === "wait" && arm && cmd.next) return armWake(c,reqId,
          {kind:"events",types:["TASK_CHANGED"],boardAction:cmd.next,after:0},
          {key:args.key,inMs:args.timeoutMs ?? args.data?.timeoutMs},{next:cmd.next});
        const result = await S.boardWork(run,holder,cmd,args.key,arm);
        if (cmd.action === "wait" && arm) return armWake(c,reqId,
          {kind:"events",types:["TASK_CHANGED"],workId:cmd.task,after:cmd.since},
          {key:args.key,inMs:cmd.timeoutMs},{taskId:cmd.task,cursor:result.cursor});
        return result;
      }
      if (action === "add") return S.taskAdd(run, { title: String(args.title ?? ""), data: args.data, after: args.after, key });
      if (action === "list") return { tasks: (await S.taskList(run, args.status)).tasks };
      if (action === "show") return S.taskGet(run, String(args.task));
      if (action === "claim") return S.taskClaim(run, { holder, taskId: args.task, leaseMs: args.leaseMs, key });
      if (action === "renew") return S.taskRenew(run, { taskId: String(args.task), holder, epoch: Number(args.epoch), leaseMs: args.leaseMs });
      if (action === "done" || action === "release") return S.taskFinish(run, { taskId: String(args.task), holder, epoch: Number(args.epoch), outcome: action === "done" ? "done" : "released", result: args.result, key });
      throw new RelayError("usage", `task action ${action}?`, "add|list|show|claim|renew|release|done");
    }
    case "verify": {
      if (args.reviewProfile !== undefined || args.judgeProfile !== undefined) deny("in-VM verify cannot choose a reviewer: the operator sets it per run (`run new --reviewer P`)", "Verify with just --ref; the run's reviewer, if any, reviews every verification.");
      if (args.checks !== undefined) deny("in-VM verify cannot set --checks: test commands come only from the operator", "Pin one of the run's operator-named checks when spawning (`capcomd spawn … --check NAME`; `capcomd kv get _checks` lists them), then verify with just --ref.");
      const ref = String(args.ref ?? "");
      if (!ref.startsWith("agt-")) deny("in-VM verify takes a child agent id, not a branch");
      await assertWritable(c, ref, true);
      // Checks never come from the VM: the operator-named check pinned to the child at spawn, else
      // the run's root contract (operator-set), else the repo's test command. A pin can't be swapped
      // after the fact (no shopping for an easier check once one fails).
      const pinned = (await O.getAgentOrThrow(run, ref)).contract?.check as string | undefined;
      if (args.check !== undefined && String(args.check) !== pinned) {
        deny(pinned ? `${ref} was pinned to check "${pinned}" at spawn; it can't be verified with "${args.check}"` : `${ref} has no pinned check; named checks are pinned at spawn`,
          pinned ? "Verify with just --ref: it uses the pinned check." : "Spawn the child with --check NAME, then verify with just --ref.");
      }
      const key = args.key ? `${c.sub}:${args.key}` : undefined;
      // A poll of a verification that already finished gets its record at once (one lookup, not the
      // whole verify path, which can outlast a short hold and would answer "running" forever).
      const id = O.verifyIdFor(run, ref, key);
      const done = await O.finishedVerify(run, id);
      if (done) return done;
      // ADR-026 §3: `verify --wake` holds nothing: it starts the verification and arms a wake on its end.
      const wake = isWake(args);
      if (wake) await assertWakeable(c);
      // A review takes minutes, longer than one RPC: answer "running" after VERIFY_HOLD_MS; the CLI polls
      // with the same key, and the in-flight verify is shared (never re-run) until it finishes.
      const p = O.verifyRef({ runId: run, id, ref, ...(pinned ? { check: pinned } : { checks: await operatorChecks(c) }), acceptance: args.acceptance, key, reviewParent: c.sub });
      await O.whenRecorded(run, id, p, { ref, acceptance: args.acceptance });
      if (wake) {
        return armWake(c, reqId, { kind: "op", op: id }, { ...args, key: undefined }, { id, kind: "verify", state: "running", ref });
      }
      return holdOperation(p, { id, kind: "verify", state: "running", ref }, ctx.holdMs);
    }
    case "fetch": return fetchInto(ctx, args);
    case "job.start": case "job.output": case "job.list": case "job.kill": return jobOp(c, op, args, ctx);
    case "check": {
      // Plugin API §16.1: the run's checks on any ref's commit as it is (the target, a goal branch, a child's branch),
      // in a sandbox; it lands nothing, so any agent that may spawn may ask, orchestrate agents included. The command is
      // never the VM's: an operator-named check, else the one pinned to the agent checked, else the run's own.
      if (args.checks !== undefined) deny("in-VM check cannot set --checks: check commands come only from the operator", "Name one of the run's operator-named checks with --check NAME (`capcomd kv get _checks` lists them), or none for the run's own checks.");
      if (args.id !== undefined && args.ref === undefined) {
        const { id, done } = await O.startCheck({ runId: run, id: String(args.id) });
        return holdCheck(id, done, ctx.holdMs);
      }
      const ref = args.ref !== undefined && String(args.ref).trim() ? String(args.ref).trim() : undefined;
      let pinned = false;
      if (ref?.startsWith("agt-")) { await assertReadable(c, [ref]); pinned = typeof (await O.getAgentOrThrow(run, ref)).contract?.check === "string"; }
      const oc = args.check === undefined && !pinned ? await operatorChecks(c) : undefined;
      if (isWake(args)) await assertWakeable(c);
      const { id, done } = await O.startCheck({
        runId: run, ...(ref ? { ref } : {}), ...(args.check !== undefined ? { check: String(args.check) } : oc ? { checks: oc } : {}),
        ...(args.key !== undefined ? { key: String(args.key) } : {}), askedBy: c.sub,
      });
      // ADR-026 §3: `check --wake` holds nothing: the check runs on, and its end wakes the agent.
      if (isWake(args)) { done.catch(() => {}); return armWake(c, reqId, { kind: "op", op: id }, { ...args, key: undefined }, { id, kind: "check", state: "running" }); }
      return holdCheck(id, done, ctx.holdMs);
    }
    case "wake": {
      // ADR-026 §3: `capcomd wake --op ID | --agents a,b [--all] | --events T,… [--agent agt] [--after SEQ] | --in 5m | --at ISO [--note …]`.
      if (args.cancel) {
        const w = await s.wakeCancel({ agentId: c.sub, wakeId: String(args.cancel) });
        if (!w) throw new RelayError("not_found", `${String(args.cancel).slice(0, 80)} isn't one of your wakes`, "capcomd wake --list shows yours.");
        return { wake: wakeView(w) };
      }
      if (args.list === true || args.list === "true") return { wakes: (await s.wakeList({ agentId: c.sub })).map(wakeView) };
      const list = (v: unknown) => [].concat(v as any).flatMap((x: unknown) => String(x).split(",")).map((x) => x.trim()).filter(Boolean);
      // Only what the agent may see (its subtree and its siblings', as status, events and inspect): an op of one of them
      // (or one it asked for itself), those agents, events about them.
      if (args.op !== undefined) {
        const id = String(args.op);
        const o = await s.getOp({ opId: id });
        if (!o) throw new RelayError("not_found", `${id.slice(0, 80)} not found in this run`, "Pass a vfy-/chk-/mrg- id that verify, check or merge returned.");
        await assertOpVisible(c, o);
        return armWake(c, reqId, { kind: "op", op: id }, args, {});
      }
      if (args.agents !== undefined) {
        const agents = list(args.agents);
        await assertReadable(c, agents);
        return armWake(c, reqId, { kind: "agents", agents, mode: args.all === true || args.all === "true" ? "all" : "any" }, args, {});
      }
      // One of its own background jobs ends (its result is the message), or at --in/--at it is still running.
      if (args.job !== undefined) {
        const J = await import("../jobs/service");
        const id = String(args.job);
        const j = await J.ownJobOf(id, c.run, c.sub);
        if (!j || j.spec.kind !== "exec") throw new RelayError("not_found", `job ${id.slice(0, 80)} isn't one of yours`, "capcomd job list shows your jobs: you can wait only on your own.");
        return armWake(c, reqId, { kind: "job", job: j.jobId }, args, { jobId: j.jobId, jobState: j.state });
      }
      if (args.events !== undefined) {
        const { me } = await readable(c);
        if (args.agent !== undefined) await assertReadable(c, [String(args.agent)]);
        return armWake(c, reqId, { kind: "events", types: list(args.events), ...(args.agent !== undefined ? { agent: String(args.agent) } : {}), after: Number(args.after ?? 0) || 0, within: me.parent ?? c.sub }, args, {});
      }
      // ADR-026 §3 schedules: `--every 30m [--times N]`: a recurring check-in (its first at --in/--at, else one interval out).
      if (args.every !== undefined) {
        const every = parseDuration(args.every);
        if (every === null) throw new RelayError("usage", `--every ${String(args.every).slice(0, 40)}: not a duration`, "e.g. --every 30m, --every 2h.");
        const first = args.in === undefined && args.inMs === undefined && args.at === undefined ? { inMs: every } : {};
        return armWake(c, reqId, { kind: "timer", every, times: args.times !== undefined ? Number(args.times) : null }, { ...args, ...first }, {});
      }
      return armWake(c, reqId, { kind: "timer" }, args, {});
    }
    case "ask": {
      // ADR-026 §4: `capcomd ask "<question>" --recommend "<answer>" [--option …] [--why …] [--holds …]`: recorded and sent
      // to the parent (the user at the root); the agent ends its turn and its answer continues it.
      if (String(args.recommend ?? "").trim() && !String(args.why ?? "").trim()) throw new RelayError("usage", "ask needs --why: what you found, in a line or two, so whoever answers can decide without reading your work. Nothing was sent.", 'Ask again with --why "<what you found>".');
      const r: any = await s.ask({ agentId: c.sub, files: Array.isArray(args.files) ? args.files : [], question: String(args.question ?? ""), recommend: String(args.recommend ?? ""),
        options: [].concat(args.options ?? args.option ?? []).map(String), why: args.why !== undefined ? String(args.why) : null, holds: args.holds !== undefined ? String(args.holds) : null,
        key: `ask:${args.key}` }).catch(O.asRelay);
      const q = r.question;
      return {
        asked: q.questionId, to: q.to ?? "user", state: q.state,
        hint: q.state === "open"
          ? `Asked ${q.to ? `your parent ${q.to}` : "the user"}. End your turn now (don't wait, poll or sleep): your work is saved as your turn ends, and the answer comes to you as a message that starts your next turn.`
          : `Already answered: ${q.answer}`,
      };
    }
    case "profile.propose": return proposeOp(c, args);
    case "answer": {
      // ADR-026 §4, §9.1: answer a question one of your descendants asked (`capcomd answer <qst|agt> "<answer>" [--note …]`,
      // `--recommended`), or pass it up when you can't decide (`--up`): to your parent, or the user at the root.
      const q = await questionFor(c, args);
      if (args.up === true || args.up === "true") return { ...(await s.passQuestion({ questionId: q.questionId, by: c.sub }).catch(O.asRelay)), hint: "Passed up. End your turn unless you have other work: the asker continues once it's answered." };
      const recommended = args.recommended === true || args.recommended === "true";
      const tr: Truncation[] = [];
      const answer = recommended ? null : capText(String(args.answer ?? ""), 2000, "answer", tr);
      if (!recommended && !answer?.trim()) throw new RelayError("usage", "answer needs the answer (or --recommended)", `capcomd answer ${q.questionId} "<your answer>" [--note "why"], --recommended, or --up to pass it up.`);
      const r: any = await s.answerQuestion({ questionId: q.questionId, by: c.sub, answer, recommended, note: args.note !== undefined ? String(args.note).slice(0, 2000) : null, key: `${c.sub}:answer:${args.key}` }).catch(O.asRelay);
      return { answered: q.questionId, agentId: q.agentId, answer: r.question?.answer, recommended: r.question ? r.question.answer === q.recommend : recommended, ...(r.continued ? { continued: true } : {}), ...(tr.length ? { truncated: tr } : {}) };
    }
    case "merge": {
      const ref = String(args.ref ?? "");
      if (!ref.startsWith("agt-")) deny("in-VM merge takes a child agent id, not a branch");
      await assertWritable(c, ref, true);
      if (!args.require) throw new RelayError("usage", "merge needs --require <vfyId>", "Verify the child first: capcomd verify --ref <agt>.");
      // A planner can finish its turn while a slow landing is in flight. Older, synchronous
      // callers and providers without wake support still get bounded round trips on one key.
      // A tool mode describes permissions. Only the registered planner owns the run's
      // continuation. Standalone routers and leads may consume the final result inline.
      const registered = args.wake === undefined ? await s.kvGet({ k: O.PLANNER_KV }) : null;
      const me = (registered?.value as { agentId?: string } | undefined)?.agentId === c.sub
        ? await O.getAgentOrThrow(run, c.sub) : null;
      const spec = me?.spec as { provider?: string; toolMode?: string } | null;
      const planner = spec?.toolMode === "orchestrate";
      const wake = args.wake === undefined
        ? planner && c.ops.includes("wake") && spec.provider === "claude"
        : isWake(args);
      if (wake) {
        if (!c.ops.includes("wake")) deny("this token cannot arm wakes");
        await assertWakeable(c);
      }
      const key = `${c.sub}:${args.key}`;
      const id = await O.mergeIdFor(run, ref, key);
      const request = { runId: run, id, ref, require: String(args.require), operator: false, requestApproval: true, askedBy: c.sub, key };
      const defer = planner && !wake;
      const existing = wake || defer ? await s.getOp({ opId: id }) : null;
      const done = O.mergeRef(request);
      // Never announce work until the scope can recover it. whenRecorded also checks the
      // verification ID on a concurrent retry. An already-settled operation returns its receipt.
      await O.whenRecorded(run, id, done, request);
      const pending = { id, kind: "merge", state: "running", ref };
      if (existing && existing.state !== "running") return done;
      if (defer) {
        // A prompt-only provider cannot resume after its turn. Return control to the planner
        // with the same key so it can handle its inbox and join this operation later.
        return { ...pending, key: args.key, deferred: true,
          hint: "No automatic wake. Keep your turn open, handle other work and repeat merge with the same ref, require and key to read the result." };
      }
      if (wake) {
        // The scope coalesces matching armed filters and checks for completion inside wakeArm.
        // A new request can rearm after a cancelled wake, deadline or approval.
        return armWake(c, reqId, { kind: "op", op: id }, { note: args.note }, pending, true);
      }
      return holdOperation(done, pending, ctx.holdMs);
    }
  }
  throw new RelayError("usage", `unknown op ${op}`, "See `capcomd help` inside the VM.");
}

/**
 * `capcomd job start -- <cmd>` and its siblings (plugin API §16.2): background work in the caller's own machine, or with
 * `--run` in the run's job machine (it outlives the agent, until the run ends). A start waits `--foreground-ms` (else
 * the agent's jobs.foregroundMs) and answers `done`/`failed` with the result, or `running`: its result then arrives as a
 * message. An agent sees and stops only its own jobs (and the run's it started). An orchestrate agent runs nothing
 * (§16.1), so it starts none.
 */
async function jobOp(c: Claims, op: Op, args: Record<string, any>, ctx: RpcContext) {
  const J = await import("../jobs/service");
  // Its own: the jobs it owns, and the run-owned ones it started (`--run`).
  const own = async (id: unknown) => {
    const jobId = String(id ?? "");
    const j = await J.ownJobOf(jobId, c.run, c.sub);
    if (!j) throw new RelayError("not_found", `job ${jobId.slice(0, 80)} isn't one of yours`, "capcomd job list shows your jobs.");
    return j;
  };
  if (op === "job.list") return { jobs: (await J.listJobs({ runId: c.run, of: c.sub })).map(jobView) };
  if (op === "job.kill") { const j = await own(args.job); return jobView(await J.cancelJob(j.jobId, `by ${c.sub}${args.reason ? `: ${String(args.reason).slice(0, 200)}` : ""}`, { runId: c.run, byOwner: true })); }
  if (op === "job.output") {
    const j = await own(args.job);
    const tail = Math.min(Math.max(Number(args.tail ?? 16_384) || 16_384, 1), 64 * 1024);
    const running = j.state === "running" || j.state === "stopping";
    const live = !running ? null : (await J.liveOutput(j, tail)) ?? (ctx.jobs && "agentId" in j.spec.owner ? await (await import("../jobs/machine")).tails(ctx.jobs, j.jobId, tail, tail).catch(() => null) : null);
    const res = j.result && "code" in j.result ? j.result : null;
    const cut = (s: string) => (Buffer.byteLength(s) <= tail ? s : Buffer.from(s).subarray(-tail).toString("utf8"));
    return { jobId: j.jobId, state: j.state, ...(res ? { code: res.code } : {}), stdout: live?.stdout ?? cut(res?.stdout ?? ""), stderr: live?.stderr ?? cut(res?.stderr ?? ""), truncated: live?.truncated ?? res?.truncated ?? false };
  }
  // job.start
  if (!ctx.jobs) throw new RelayError("usage", "capcomd job works only in an agent's machine", "Run it from inside your VM.");
  const me = await O.getAgentOrThrow(c.run, c.sub);
  if ((me.spec as { toolMode?: string } | null)?.toolMode === "orchestrate") deny("an orchestrate agent runs nothing, in the background either (plugin API §16.1)", "Give the command to a helper you spawn, or read the results of `capcomd check`.");
  const cmd = Array.isArray(args.cmd) ? args.cmd.map(String) : typeof args.cmd === "string" ? [args.cmd] : [];
  if (!cmd.length) throw new RelayError("usage", "job start needs a command", "capcomd job start -- npm test");
  const label = String(args.label ?? cmd.join(" ")).replace(/\s+/g, " ").trim().slice(0, 200);
  // `--run`: the run's job, in the run's job machine: it outlives this agent. Its own folder and PATH there, not this
  // shell's (the agent's checkout isn't in that machine).
  const ofRun = args.run === true;
  const cwd = !ofRun && typeof args.cwd === "string" && args.cwd.startsWith("/") ? args.cwd : undefined;
  // The agent's PATH, so the job finds what its shell does (its npm, its tools).
  const env = !ofRun && typeof args.path === "string" && args.path.length < 4096 ? { PATH: args.path } : undefined;
  const fg = args.foregroundMs !== undefined ? Number(args.foregroundMs) : undefined;
  if (fg !== undefined && !(Number.isInteger(fg) && fg >= 0)) throw new RelayError("usage", "--foreground-ms is a whole number of milliseconds", "e.g. --foreground-ms 1000.");
  const timeoutMs = args.timeoutMs !== undefined ? Number(args.timeoutMs) : undefined;
  // `--deadline 40m`: one durable wait on the job (a job wake): its end is your one message, or at the deadline a
  // "still running" one (and its result later). Never a separate timer, which would keep you open after its result.
  const deadlineMs = args.deadlineMs !== undefined ? Number(args.deadlineMs) : args.deadline !== undefined ? parseDuration(args.deadline) : undefined;
  if (deadlineMs === null || (deadlineMs !== undefined && !(Number.isFinite(deadlineMs) && deadlineMs >= 1000))) throw new RelayError("usage", `--deadline ${String(args.deadline ?? args.deadlineMs).slice(0, 40)}: not a duration`, "e.g. --deadline 40m, --deadline 2h.");
  if (deadlineMs !== undefined && deadlineMs > WAKE_MAX_MS() + 1000) throw new RelayError("usage", `a deadline is at most ${Math.round(WAKE_MAX_MS() / 3600_000)} hours ahead`, "Set a shorter one; when it comes, set another (capcomd wake --job <id> --in 2h).");
  // A provider that reads no message after its prompt (Codex) can't be woken: its deadline is a foreground wait, as
  // long as one call may be held, and then it looks at the job itself (job output), which answers at once.
  const wakeable = deadlineMs === undefined ? false : (me.spec as { provider?: string } | null)?.provider !== "codex";
  const fgMs = fg ?? (deadlineMs !== undefined && !wakeable ? Math.min(deadlineMs, J.FOREGROUND_MAX_MS) : undefined);
  const j = await J.startJob({ kind: "exec", runId: c.run, owner: ofRun ? { run: true } : { agentId: c.sub }, cmd, label: label || "job", ...(cwd ? { cwd } : {}), ...(env ? { env } : {}), ...(fgMs !== undefined ? { foregroundMs: fgMs } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
    { by: c.sub, machine: ctx.jobs, ...(args.key ? { key: `${c.sub}:${args.key}` } : {}), ...(Number(args.maxForegroundMs) > 0 ? { foregroundCapMs: Number(args.maxForegroundMs) } : {}) });
  const v = jobView(j);
  if (j.state !== "running") return v;
  const more = `capcomd job output ${j.jobId} shows its output so far; capcomd job kill ${j.jobId} stops it.`;
  if (deadlineMs !== undefined && !wakeable)
    return { ...v, deadline: "not armed", hint: `Still running. Your provider reads no message after its prompt, so no wake can reach you: look at it with capcomd job output ${j.jobId} (it answers at once) until its state isn't running, and stop it with capcomd job kill ${j.jobId} if it outlives your deadline.` };
  if (deadlineMs !== undefined) {
    // Keyed by the job: a retried start (the same --key, the same job) is the same wait.
    const w = await armWake(c, j.jobId, { kind: "job", job: j.jobId }, { inMs: deadlineMs, note: args.note, key: `job-deadline:${j.jobId}` }, {});
    return { ...v, wake: w.wake, wakeState: w.wakeState, wakeKind: w.wakeKind, wakeAt: w.wakeAt, wakeJob: j.jobId,
      hint: w.wakeState === "fired" ? `It already ended: its result is in your inbox (capcomd inbox) and reaches you as your next message.`
        : `Still running. End your turn now: its result comes to you as one message when it ends, or at its deadline a message that it still runs (its result still comes after). Arm no other timer for it. ${more}` };
  }
  return { ...v, hint: ofRun ? `Still running, in the run's job machine: it keeps running after you finish, until the run ends (or its timeout). Its result reaches you as a message while you run. ${more}` : `Still running: its result arrives as a message (capcomd inbox). ${more}` };
}

/** A job as the agent that owns it reads it: its own words are its own (not fenced). */
function jobView(j: import("../../packages/plugin/src/shapes").Job) {
  const res = j.result && "code" in j.result ? j.result : null;
  return {
    jobId: j.jobId, state: j.state, label: j.spec.label, startedAt: j.startedAt, endedAt: j.endedAt, reason: j.reason,
    ...("run" in j.spec.owner ? { run: true } : {}), ...(j.spec.kind === "exec" ? { cmd: j.spec.cmd } : {}), ...(res ? { code: res.code, stdout: res.stdout, stderr: res.stderr, truncated: res.truncated } : {}),
  };
}

const isWake = (args: Record<string, any>) => args.wake === true || args.wake === "true";

/** A duration: "90s", "5m", "2h", "1500ms", or a bare number of seconds. */
export function parseDuration(v: unknown): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|m|min|h|hr)?\s*$/i.exec(String(v ?? ""));
  if (!m) return null;
  const n = Number(m[1]), u = (m[2] ?? "s").toLowerCase();
  return Math.round(n * (u === "ms" ? 1 : u === "s" || u === "sec" ? 1000 : u === "m" || u === "min" ? 60_000 : 3600_000));
}

/** An agent can be woken only when it reads messages while it runs: a Codex agent reads none after its prompt. */
async function assertWakeable(c: Claims) {
  const me = await O.getAgentOrThrow(c.run, c.sub);
  if ((me.spec as { provider?: string } | null)?.provider === "codex")
    throw new RelayError("usage", "a Codex agent can't be woken: it reads no message after its prompt, so its turn ending ends it", "Wait without --wake (capcomd await, verify, merge, check), or poll capcomd inbox.");
}

/** An op the agent may wait on: one it asked for, or one about an agent it may see. */
async function assertOpVisible(c: Claims, op: { id: string; data: Record<string, unknown> }) {
  if (op.data.askedBy === c.sub) return;
  const about = typeof op.data.agentId === "string" ? op.data.agentId : typeof op.data.ref === "string" && op.data.ref.startsWith("agt-") ? op.data.ref : null;
  const { ids } = await readable(c);
  if (!about || !ids.has(about)) deny(`${op.id} is not visible to ${c.sub}: it is about an agent outside your subtree and your siblings'`, "Wait on the verify, check or merge ids your own calls returned.");
}

/** A question an agent asked, as its waiter reads it: the asker's words fenced (they are another agent's). */
function askedView(a: ScopeAgent) {
  // Capability profiles.propose: a proposal is the user's alone; the asker continues once they decide.
  if (a.asked!.kind === "profile") return { agentId: a.agentId, questionId: a.asked!.questionId, question: fence(a.agentId, a.asked!.question), at: a.asked!.at, kind: "profile",
    hint: `${a.agentId} proposed a profile to the user and stopped until they decide (only they can): wait on it again, or carry on meanwhile.` };
  return { agentId: a.agentId, questionId: a.asked!.questionId, question: fence(a.agentId, a.asked!.question), at: a.asked!.at,
    hint: `capcomd answer ${a.asked!.questionId} "<answer>" (or --recommended, or --up to pass it up); \`capcomd status ${a.agentId}\` shows it.` };
}

/**
 * Capability profiles.propose: `capcomd profile propose <name> [--extends P] [--set id=value]… [--persona-file F]`. The
 * profile is resolved as the run sees its profiles (nothing is written), compared with the caller's own powers, and
 * recorded as a proposal owed to the user; the caller ends its turn and the user's decision continues it. Refused with
 * what to fix when it wouldn't resolve, when its name is taken, or past the run's CAPCOMD_PROFILE_PROPOSALS_MAX (3).
 */
async function proposeOp(c: Claims, args: Record<string, any>) {
  const P = await import("../profiles/propose");
  const { agentsFilePath } = await import("../profiles/load");
  const { PROPOSALS_PER_RUN } = await import("../actors/questions");
  let input: import("../profiles/propose").ProposalInput;
  try { input = P.parseProposal(args); } catch (e) {
    if (e instanceof P.ProposalError) throw new RelayError("usage", e.message, PROPOSE_HINT, { code: "invalid" });
    throw e;
  }
  const agentsFile = agentsFilePath();
  const project = P.proposalProject(agentsFile);
  const place = input.place ?? (project ? "project" : "user");
  if (place === "project" && !project) throw new RelayError("usage", "this run's project has no profiles of its own: propose it for all projects (place user)", PROPOSE_HINT, { code: "invalid" });
  let preview: ReturnType<typeof P.previewProposal>;
  try { preview = P.previewProposal(input, { agentsFile, place }); } catch (e) {
    if (e instanceof P.ProposalError) throw new RelayError("usage", e.message, PROPOSE_HINT, { code: "invalid" });
    throw e;
  }
  const me = await O.getAgentOrThrow(c.run, c.sub);
  const powers = P.proposalPowers({ spec: me.spec, limits: me.limits, budget: me.budget as { usd?: number } }, preview.profile);
  const { profileSummaryOf } = await import("../api/profiles");
  const { profileFields } = await import("../profiles/fields");
  const raw = Number(env("PROFILE_PROPOSALS_MAX") ?? PROPOSALS_PER_RUN);
  const max = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : PROPOSALS_PER_RUN;
  const s = client().scope.getOrCreate([c.run]);
  const r: any = await s.proposeProfile({
    agentId: c.sub, max, key: `propose:${args.key}`,
    why: args.why !== undefined ? String(args.why) : null, holds: args.holds !== undefined ? String(args.holds) : null,
    proposal: {
      name: input.name, extends: input.extends, persona: input.persona, values: input.values, place, project, agentsFile,
      profile: profileSummaryOf(preview.set, preview.profile) as unknown as Record<string, unknown>, fields: profileFields(preview.profile), powers,
    },
  }).catch(O.asRelay);
  const q = r.question;
  return {
    proposed: q.questionId, name: input.name, to: "user", state: q.state, ...(powers.length ? { beyondYou: powers.map((x: { text: string }) => x.text) } : {}),
    hint: q.state === "open"
      ? "Proposed to the user (only they decide it). End your turn now (don't wait, poll or sleep): your work is saved as your turn ends, and their decision comes to you as a message that starts your next turn: created (spawn it then) or declined, with their note."
      : `Already decided: ${q.answer}`,
  };
}
const PROPOSE_HINT = "capcomd profile propose <name> [--extends <profile>] [--set <field>=<value>]… [--persona-file SOUL.md] [--why \"…\"] [--holds \"…\"]: fields as GET /v1/profiles/{name} names them (harness.model, limits.maxTurns, tools.allowed as a JSON list).";

/** The question `capcomd answer` names (a qst- id, or the agent that asked it), which must be one a descendant asked. */
async function questionFor(c: Claims, args: Record<string, any>) {
  const s = client().scope.getOrCreate([c.run]);
  const ref = String(args.question ?? args.agent ?? "").trim();
  if (!ref) throw new RelayError("usage", "answer needs the question (qst-…) or the agent that asked it", "capcomd answer <qst|agt> \"<your answer>\"");
  const q: any = ref.startsWith("qst-") || ref.startsWith("prp-") ? await s.getQuestion({ questionId: ref })
    : ((await s.listQuestions({ agentId: ref })) as any[]).find((x) => x.state === "open") ?? ((await s.listQuestions({ agentId: ref })) as any[])[0] ?? null;
  if (!q) throw new RelayError("not_found", `no question ${ref.slice(0, 80)} in this run`, "capcomd status <agt> shows what an agent asked (its asked field).");
  await assertWritable(c, q.agentId, true);
  return q as import("../actors/questions").QuestionRow;
}

/** A wake as the agent that armed it reads it (its note is its own). */
function wakeView(w: import("../actors/wakes").WakeRow) {
  return { wake: w.wakeId, state: w.state, kind: w.filter.kind, filter: w.filter.kind === "events" ? { ...w.filter, within: undefined } : w.filter, at: w.at, note: w.note, createdAt: w.createdAt, firedAt: w.firedAt, reason: w.reason };
}

/**
 * ADR-026 §3: arm a wake for the caller (src/actors/wakes.ts) and answer at once. The agent's turn can end: the wake's
 * message reaches it as its next turn. `in` (a duration) or `at` (an ISO time or epoch ms) is the time (a check-in),
 * or an event wake's deadline (default and most WAKE_MAX_MS).
 */
async function armWake(c: Claims, reqId: string, filter: Record<string, any>, args: Record<string, any>, extra: Record<string, unknown>, oncePerEnd = false) {
  await assertWakeable(c);
  const inMs = args.inMs !== undefined ? Number(args.inMs) : args.in !== undefined ? parseDuration(args.in) : undefined;
  if (inMs === null || (inMs !== undefined && !(Number.isFinite(inMs) && inMs >= 0))) throw new RelayError("usage", `--in ${String(args.in).slice(0, 40)}: not a duration`, "e.g. --in 10m, --in 90s, --in 2h.");
  const atArg = args.at !== undefined ? (/^\d+$/.test(String(args.at)) ? Number(args.at) : Date.parse(String(args.at))) : undefined;
  const asked = atArg !== undefined ? atArg : inMs !== undefined ? Date.now() + inMs : undefined;
  if (asked !== undefined && !(Number.isFinite(asked) && asked > Date.now() - 1000)) throw new RelayError("usage", "a wake's time must be in the future", "--in 10m (from now) or --at <ISO time>.");
  if (filter.kind === "timer" && asked === undefined) throw new RelayError("usage", "wake needs what to wait for (--op, --agents, --events) or a time (--in, --at)", "e.g. capcomd wake --in 10m --note \"look at the deploy\".");
  const max = WAKE_MAX_MS();
  if (asked !== undefined && asked > Date.now() + max + 1000) throw new RelayError("usage", `a wake can be set at most ${Math.round(max / 3600_000)} hours ahead`, "Wake sooner and arm another one then if you still need to wait.");
  const at = Math.min(asked ?? Date.now() + max, Date.now() + max);
  // A schedule's slot 0 is its first time.
  if (filter.kind === "timer" && filter.every !== undefined) filter = { ...filter, from: at };
  // Idempotent: a retried call (the CLI retries a transient failure with the same request id) arms one wake; the same
  // wait armed again while it still waits is that wake (scope wakeArm).
  const key = args.key !== undefined ? `wake:${String(args.key)}` : `req:${reqId}`;
  const r: any = await client().scope.getOrCreate([c.run]).wakeArm({ agentId: c.sub, filter, oncePerEnd, at, note: args.note !== undefined ? String(args.note).slice(0, 2000) : null, ...(key ? { key } : {}), ...(filter.kind === "job" && asked !== undefined ? { retime: true } : {}) }).catch(O.asRelay);
  const w = r.wake;
  // An op it waits on is restarted when the daemon starts again (src/primitives/wake-sweep.ts): nobody polls it.
  if (filter.kind === "op" && w.state === "armed") noteOpWake(c.run);
  return {
    ...extra, wake: w.wakeId, wakeState: w.state, wakeKind: w.filter.kind, wakeAt: w.at, ...(w.filter.kind === "job" ? { wakeJob: w.filter.job } : {}), ...(r.retimed ? { retimed: true } : {}),
    hint: w.state === "fired" ? "It already happened: the wake-up message is in your inbox (capcomd inbox), and reaches you as your next message."
      : "End your turn now (don't poll, sleep or wait in a tool call): the wake-up comes to you as a message when it happens, or at its time.",
  };
}

/** A check takes as long as the checks: answer "running" (with its id, which the CLI polls) after VERIFY_HOLD_MS. */
async function holdCheck(id: string, done: Promise<any>, holdMs = VERIFY_HOLD_MS) {
  return holdOperation(done, { id, kind: "check", state: "running" }, holdMs);
}

async function holdOperation(done: Promise<unknown>, pending: { id: string; kind: string; state: string; ref?: string }, holdMs = VERIFY_HOLD_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      done.catch((e) => { if (transportTimeout(e)) return pending; throw e; }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(pending), holdMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

const FETCH_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * `capcomd fetch [branch…]` (plugin API §16.1: an orchestrate agent sees everything): the host fetches the run's
 * repository (by its URL, with the host's git credentials) into its own mirror and hands the caller's checkout (`dir`,
 * which the in-VM CLI finds) the new commits as a bundle (§11.7): no credential reaches the VM, and nothing in the
 * checkout (its git settings, hooks or remotes) takes part in the fetch from the remote. A CLI sandbox that blocks a
 * fetch (codex) doesn't stop it either. Read-only for code: it moves only `refs/remotes/origin/*`. Answers each
 * fetched branch's commit, for `git log` / `git show origin/<branch>:<path>`.
 */
async function fetchInto(ctx: RpcContext, args: Record<string, any>) {
  if (!ctx.exec || !ctx.upload) throw new RelayError("usage", "capcomd fetch works only in an agent's VM", "Run `git fetch` yourself here.");
  const dir = String(args.dir ?? "");
  if (!dir.startsWith("/") || !/^[A-Za-z0-9._/-]+$/.test(dir) || dir.split("/").includes("..")) throw new RelayError("usage", `fetch needs your checkout's absolute path (got ${JSON.stringify(dir).slice(0, 200)})`, "Run it from inside your checkout.");
  const refs = (Array.isArray(args.refs) ? args.refs : args.ref !== undefined ? [args.ref] : []).map(String);
  for (const r of refs) if (!FETCH_REF.test(r) || r.includes("..") || r.endsWith(".lock")) throw new RelayError("usage", `not a branch name: ${JSON.stringify(r).slice(0, 200)}`, "Pass branch names, e.g. capcomd fetch main.");
  // The run's repository by its URL, fetched by the host into its mirror; the checkout gets a bundle. The fetch from
  // the remote never runs in the checkout, so its settings (a credential helper, url.*.insteadOf, hooks, …) can't
  // redirect it or see a credential.
  const cfg = (await import("../merge/config")).loadMergeConfig(await (await import("../merge/run-config")).runEnv(ctx.runId));
  if (!cfg?.remote) throw new RelayError("usage", "this run has no repository to fetch from", "Runs with a repository (CAPCOMD_REPO) can fetch.");
  await (await import("../primitives/run-setup")).runSetupDone(ctx.runId);
  const T = await import("../merge/transfer");
  try {
    await T.sendToSandbox({ remote: cfg.remote, workdir: cfg.workdir }, { exec: ctx.exec, upload: ctx.upload }, dir, { branches: refs.length ? refs : "all", timeoutMs: 300_000 });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (e instanceof T.TransferError && e.kind === "sandbox" && /isn't a git checkout/.test(msg)) throw new RelayError("usage", `${dir} isn't a git checkout`, "Run it from inside your checkout.");
    throw new RelayError("conflict", `git fetch failed: ${msg.slice(-500)}`, "Check the branch names (capcomd fetch with none fetches every branch).", { code: "failed" });
  }
  const l = await ctx.exec(["git", "for-each-ref", "--sort=-committerdate", "--count=50", "--format=%(refname:lstrip=3)%09%(objectname)%09%(subject)", ...(refs.length ? refs.map((r) => `refs/remotes/origin/${r}`) : ["refs/remotes/origin"])], { cwd: dir, timeoutMs: 60_000 });
  const branches = l.stdout.split("\n").filter((x) => x.trim()).map((x) => { const [branch, sha, ...s] = x.split("\t"); return { branch: branch!, ref: `origin/${branch}`, sha: sha!, subject: s.join("\t").slice(0, 200) }; }).filter((b) => b.branch !== "HEAD");
  return { fetched: true, branches, hint: "Read a branch without changing anything: git log origin/<branch>, git show origin/<branch>:<path>, git diff <a> <b>; or git switch --detach origin/<branch> to read it with the file tools." };
}

/** handback@1 as an agent can copy it, for a refused payload's hint. */
const HANDBACK_EXAMPLE = `{"status": "done", "outcome": "added the Home section to the desktop page", "changed": [{"path": "site/app/page.tsx", "what": "new section"}], "checked": [{"check": "bun run typecheck", "result": "passed"}], "risks": [], "decide": []}`;

/**
 * A result's typed hand-back (ADR-026 §7): \`handback\` (JSON text or an object) under \`schema\` (default handback@1),
 * checked against the registry. A payload that doesn't fit is refused, nothing recorded, with each field to fix.
 */
function typedOf(args: Record<string, any>): Typed | undefined {
  if (args.handback === undefined && args.schema === undefined) return undefined;
  const schema = String(args.schema ?? HANDBACK);
  let value = args.handback;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { throw new RelayError("usage", "the hand-back isn't JSON: nothing was recorded", `capcomd result --handback '${HANDBACK_EXAMPLE}'`, { code: "invalid_payload" }); }
  }
  if (value === undefined) throw new RelayError("usage", `--schema ${schema} needs the payload in --handback: nothing was recorded`, `capcomd result --handback '<JSON>' --schema ${schema}`, { code: "invalid_payload" });
  const c = checkPayload(schema, value);
  if (!c.ok) {
    throw new RelayError("usage", `the hand-back doesn't fit ${schema}, so nothing was recorded: ${c.errors.join("; ")}`,
      `Fix those fields and run \`capcomd result\` again${schema === HANDBACK ? `, e.g. --handback '${HANDBACK_EXAMPLE}'` : ""}. Or hand back in prose: --summary "<your hand-back>".`, { code: "invalid_payload" });
  }
  return { schema, value: c.value };
}

/** The checks command an operator set on the caller's top-level ancestor (RPC spawns strip it). */
async function operatorChecks(c: Claims): Promise<string | undefined> {
  const all = await scopeAgents(c.run);
  const byId = new Map(all.map((a) => [a.agentId, a]));
  let a = byId.get(c.sub);
  while (a?.parent) a = byId.get(a.parent);
  const v = a?.contract?.checks;
  return typeof v === "string" ? v : undefined;
}

function redactEvent(e: any) {
  const d = { ...(e.data ?? {}) };
  if (d.result && typeof d.result === "object") {
    const r = { ...d.result };
    for (const k of ["summary", "error", "claim"]) if (typeof r[k] === "string") r[k] = fence(e.agentId, r[k]);
    if (r.typed) r.typed = fenceTyped(e.agentId, r.typed);
    d.result = r;
  }
  if (typeof d.task === "string") d.task = fence("operator-or-parent", d.task).text;
  return { ...e, data: d };
}
