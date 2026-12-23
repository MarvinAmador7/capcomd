// Delegate with an outcome: `spawn` with `work` declares the child's task contract in the same call. The child is the
// task's only worker and the caller its owner. One key covers the pair: the child's id comes from the spawn key, the
// plan's key is derived from it, so a retry after a lost reply or an interruption between the two converges on one
// child and one task. The plan is checked (run and rolled back on the board) before anything is spawned, the child
// is recorded but not started until its task exists, and a child whose task can't be planned is cancelled before it
// ever runs, so neither an orphan task nor a task with a missing worker is left.
import { RelayError } from "../core/errors";
import type { Command } from "./collaboration";
import { childAgentIdFor } from "./ops";
import { paramsHash, TERMINAL_AGENT } from "./policy";
import { boardCommand } from "./state";

type Plan = Extract<Command, { action: "plan" }>;
export type Spawned = { agentId: string; status: string; created?: boolean; [k: string]: unknown };

/** What the delegation does on the board and to the child (the scope's, by default; a test supplies its own). */
export interface DelegatePorts {
  check(runId: string, who: string, cmd: Plan, key: string): Promise<{ replayed?: boolean }>;
  plan(runId: string, who: string, cmd: Plan, key: string): Promise<Record<string, unknown>>;
  start(runId: string, agentId: string): Promise<void>;
  cancel(runId: string, agentId: string, reason: string): Promise<unknown>;
}

const usage = (msg: string, hint = "Pass work as one plan-v2 task: {task, title, outcomes, peers?, after?}. Read `task schema plan`."): never => {
  throw new RelayError("usage", msg, hint);
};

/** The plan for `work` with `child` as its only worker. An outcome's verify without a `ref` verifies the child. */
export function workPlan(work: unknown, child: string): Plan {
  if (!work || typeof work !== "object" || Array.isArray(work)) usage("work must be an object");
  const w = { ...(work as Record<string, unknown>) };
  if ("workers" in w) usage("work.workers is set by spawn: the child is the task's only worker", "Leave workers out. Add others later with task assign.");
  if ("version" in w || "tasks" in w) usage("work is one task of a plan, not a plan");
  if (Array.isArray(w.outcomes))
    w.outcomes = w.outcomes.map((o) => {
      const v = o && typeof o === "object" ? (o as Record<string, unknown>).verify : undefined;
      return v && typeof v === "object" && !Array.isArray(v) && (v as Record<string, unknown>).ref === undefined
        ? { ...(o as object), verify: { ref: child, ...(v as object) } }
        : o;
    });
  const cmd = boardCommand({ action: "plan", data: { version: 2, tasks: [{ ...w, workers: [child] }] } });
  return cmd as Plan;
}

/** The board key of the plan a spawn with `key` records (board keys are at most 256 characters). */
export const planKeyFor = (key: string) => `spawn:${key.length <= 200 ? key : paramsHash({ key })}`;

/** The lines the child's prompt gets: which task is its own, who owns it, and how to start on it. */
export function workPointer(taskId: string, owner: string): string {
  const who = owner === "driver" ? "the run's driver" : `your parent (${owner})`;
  return `\n\n## Your board task\nThis work is task \`${taskId}\` on the run's outcome board: ${who} owns it and you are its worker. ` +
    `Read it with \`capcomd task show ${taskId} --json\`, claim it with \`capcomd task claim ${taskId} --key claim-1 --json\` and keep the epoch. ` +
    `Checkpoint at milestones, open a scoped \`task need\` on an outcome that is blocked and keep working on the others, and submit each outcome ` +
    `from its live \`submit.data\` and \`submit.required\`; on a retry reuse the same \`--key\`. You start once the task exists; if it is ever not visible, ` +
    `arm \`capcomd task wait --next claim --wake --key wait-1\` and end your turn, or, if you can't be woken by a message (Codex in a sandbox), ` +
    `run the bounded \`capcomd task wait --next claim --timeout-ms 60000\` instead.`;
}

/** A failure that a retry with the same parameters would meet again (not the engine being away). */
const definitive = (e: unknown) => e instanceof RelayError && !e.retryable && e.code !== "engine_unreachable" && e.code !== "engine_recovering";

export async function delegate<T extends Spawned>(o: {
  runId: string;
  /** Who owns the task: the caller (an agent's id, or `driver` on the host). */
  owner: string;
  /** The child's parent (an agent), or none for the operator's own spawn. */
  parent?: string;
  /** The spawn key spawnAgent gets: the child's id and the plan's key derive from it. */
  key: string;
  work: unknown;
  task: string;
  contract?: Record<string, unknown>;
  /** The caller's authority over the plan (a sandbox: its own subtree, the child included). Throws to refuse. */
  authorize?: (cmd: Plan, child: string) => Promise<void> | void;
  spawn: (s: { task: string; contract: Record<string, unknown> }) => Promise<T>;
}, ports?: DelegatePorts): Promise<T & { work: { task: string; owner: string; worker: string; receipt: unknown } }> {
  if (typeof o.key !== "string" || !o.key.trim()) usage("spawn with work needs a non-empty key", "Pass a key and reuse it on a retry: the same key gives the same child and task.");
  const P = ports ?? (await defaultPorts());
  const child = childAgentIdFor(o.runId, o.parent, o.key);
  const cmd = workPlan(o.work, child);
  const taskId = cmd.tasks[0]!.task;
  const planKey = planKeyFor(o.key);
  await o.authorize?.(cmd, child);
  // Validate first: the board runs the plan and rolls it back. A bad plan, a taken task ID or the key reused for a
  // different plan fails here, before a child exists.
  const checked = await P.check(o.runId, o.owner, cmd, planKey);
  // The work is part of the spawn's parameters, so the same key with other work conflicts even when an earlier
  // attempt spawned the child and never planned.
  const a = await o.spawn({ task: o.task + workPointer(taskId, o.owner), contract: { ...(o.contract ?? {}), work: { task: taskId, plan: paramsHash(cmd) } } });
  if (a.agentId !== child) throw new RelayError("conflict", `the spawn gave ${a.agentId}, not ${child}`, "Retry with a new key.");
  const ended = TERMINAL_AGENT.has(a.status as never);
  if (ended && !checked.replayed)
    throw new RelayError("conflict", `the delegation with this key failed earlier: its child ${child} is ${a.status} and has no task`, "Delegate again with a new key.", { code: "delegation_failed" });
  let receipt: Record<string, unknown>;
  try {
    receipt = await P.plan(o.runId, o.owner, cmd, planKey);
  } catch (e) {
    // The child was never started (it starts below, once its task exists): cancel it rather than leave it waiting
    // for work that will not come. A transient failure keeps it for the retry.
    if (definitive(e) && !ended) await P.cancel(o.runId, child, `its board task ${taskId} could not be planned`).catch(() => {});
    throw e;
  }
  // Start a child that was never started: the first attempt, or a retry after an interruption before the start. A
  // retry of a delegation whose child already runs starts nothing (one driver per child).
  if (a.status === "pending") await P.start(o.runId, child);
  return { ...a, work: { task: taskId, owner: o.owner, worker: child, receipt: receipt.id ?? receipt } };
}

async function defaultPorts(): Promise<DelegatePorts> {
  const S = await import("./state");
  const O = await import("./ops");
  const D = await import("./drivers");
  return {
    check: (runId, who, cmd, key) => S.boardCheck(runId, who, cmd, key),
    plan: (runId, who, cmd, key) => S.boardWork(runId, who, cmd, key),
    start: (runId, agentId) => D.startDriver(runId, agentId),
    cancel: (runId, agentId, reason) => O.cancelAgents(runId, agentId, reason),
  };
}
