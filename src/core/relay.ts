// Data-returning operations shared by the CLI (`--json` and human output) and `capcomd mcp`.
import { preflightNeeded, runPreflight } from "./preflight";
import { parseAgentDirective } from "../profiles";
import { sandboxAuthError } from "../plugins/sandboxes";
import { createClient } from "rivetkit/client";
import type { Registry } from "../registry";
import { RelayError, SCHEMA, engineRecovering, isEngineRecovering, toRelayError } from "./errors";
import { currentRecovery } from "../utils/recovery";
import { withSpan } from "../utils/tracing-simple";
import { isProtectedBranch } from "../utils/protected";
import { env } from "../utils/env";
import { loadMergeConfig, taskBranch } from "../merge/config";
import type { MergeOutcome } from "../merge/types";
import { isoTs } from "../api/envelope";
import { retryingClient } from "./engine-retry";

export function endpoint(): string {
  return env("ENDPOINT") ?? "http://127.0.0.1:6420";
}

/** The engine's client. Its actor handles wait out the engine's "overloaded, retry after N ms" (src/core/engine-retry.ts). */
export function client() {
  return retryingClient(createClient<Registry>({ endpoint: endpoint() }));
}

/** The engine's "no such actor" (a `get` on a key it never had). */
export const isActorNotFound = (e: unknown): boolean => {
  const x = e as { group?: unknown; code?: unknown } | null;
  return x?.group === "actor" && x?.code === "not_found";
};
type ActorKind = "scope" | "run" | "worker" | "verifier";
type Client = ReturnType<typeof client>;
/** Actors this process has seen exist, by engine (capcomd never destroys a scope, run or worker): looked up once each. */
const actorsSeen = new Set<string>();
/**
 * An actor's handle only when it already exists, else null; it never creates one. Reads go through this: the runs
 * index can list runs this engine never had (another engine's), and a read with getOrCreate left an empty actor behind
 * for each (the menu bar's daemon stream lists every run twice a second). The check is one engine lookup: the calls of
 * a plain `get` handle retry not_found for ~2.4 s, logging every retry. An overloaded engine is asked again as it says
 * (client()); throws when the engine still can't say.
 */
export async function existingActor<K extends ActorKind>(kind: K, key: string[]): Promise<ReturnType<Client[K]["getOrCreate"]> | null> {
  const handle = (client()[kind] as any).get(key);
  const id = [endpoint(), kind, ...key].join("\u0000");
  if (!actorsSeen.has(id)) {
    try { await handle.resolve(); } catch (e) { if (isActorNotFound(e)) return null; throw e; }
    actorsSeen.add(id);
  }
  return handle;
}

export async function assertEngine(): Promise<void> {
  try {
    await fetch(endpoint() + "/", { signal: AbortSignal.timeout(2000) });
  } catch (error) {
    const said = `Rivet engine not reachable at ${endpoint()}`;
    // The daemon is starting its engine again (after the machine slept): the same code, for callers that match on it,
    // but it says so, in the words `doctor` prints, and never "start the engine": a second daemon would fight this one
    // over the ports.
    const recovery = currentRecovery() ?? (await (await import("../cli/daemon")).daemonRecovery().catch(() => null));
    if (recovery) throw new RelayError(
      "engine_unreachable",
      `${said}: the daemon is ${recovery.text}${recovery.recovering.length ? ` (recovering: ${recovery.recovering.join(", ")})` : ""}`,
      "Retry in a few seconds: the daemon brings its engine and agents back by itself, and nothing was lost. Don't start another daemon.",
      { retryable: true, recovery }
    );
    throw new RelayError(
      "engine_unreachable",
      said,
      "Start the engine with `capcomd serve` (or set CAPCOMD_ENDPOINT) and retry."
    );
  }
}

export function generateRunId(): string {
  return `run-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

export interface RelayEvent {
  schema: typeof SCHEMA;
  type: string;
  runId: string;
  ts: string;
  [key: string]: unknown;
}

export type Emit = (type: string, data: Record<string, unknown>, human: string) => void;

const TERMINAL_TASK = new Set(["merged", "failed", "cancelled"]);

function taskIdsFromPlanner(context: { tasks?: Array<{ id: string } | string> }): string[] {
  return (context.tasks ?? []).map((task) => (typeof task === "string" ? task : task.id));
}

/** Destroy the run's sandbox VM(s). Called on completion, failure and cancel; idempotent. */
export async function teardownRun(c: ReturnType<typeof client>, runId: string): Promise<void> {
  const workerId = `${runId}-worker-1`;
  const handle = c.worker.getOrCreate([runId, workerId]);
  const worker = await handle.getWorker({ workerId });
  if (worker && worker.state !== "destroyed") await handle.drainWorker({ workerId });
}

const TERMINAL_RUN = new Set(["completed", "failed", "cancelled"]);

/**
 * Idempotent reap for one run: destroy the sandbox when the run is terminal,
 * when every task is terminal, or when the worker is past its TTL.
 */
export async function reapSandboxes(c: ReturnType<typeof client>, runId: string): Promise<{ reaped: boolean; reason?: string }> {
  // getOrCreate, not get: `get` on a run that was never created makes the client
  // retry actor_not_found for ~30s, which stalls every recovery of an early crash.
  const run = await c.run.getOrCreate([runId]).getRun({ runId }).catch(() => null);
  if (!run) return { reaped: false };
  let terminal = TERMINAL_RUN.has(run.state);
  const ids: string[] = run.context?.plan?.tasks ?? [];
  if (!terminal && ids.length) {
    const board = c.taskBoard.getOrCreate([runId]);
    const states = await Promise.all(ids.map((taskId) => board.getTask({ taskId }).then((t: any) => t?.state)));
    terminal = states.every((st) => st && TERMINAL_TASK.has(st));
  }
  const workerId = `${runId}-worker-1`;
  const handle = c.worker.getOrCreate([runId, workerId]);
  const worker = await handle.getWorker({ workerId });
  if (!worker || worker.state === "destroyed") return { reaped: false };
  return handle.reap({ workerId, terminal });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RunOptions {
  goal: string;
  runId?: string;
  /** Branch tasks merge into. Protected targets wait for `capcomd approve`. */
  targetBranch?: string;
  approvalPollMs?: number;
  approvalTimeoutMs?: number;
  /** How long to wait for a task's agent before failing the attempt (default 6 h); a wait that ends while it is paused on a quota waits again. */
  agentWaitMs?: number;
  /** The run's own sandbox (`capcomd run --sandbox`); recorded at `run new` (planner and recipe runs). */
  sandbox?: string;
  /** The run's plugin config (`capcomd run --plugin-config`, plugin API §10.2 layer 5); recorded at `run new`. */
  pluginConfig?: Record<string, Record<string, unknown>>;
  emit: Emit;
}

export interface RunResult {
  runId: string;
  state: string;
  ok: boolean;
  feedback?: string;
}

/**
 * Drive a run to a terminal state. Every step is idempotent, so calling this
 * again with the same runId resumes a crashed run.
 */
export async function executeRun(opts: RunOptions): Promise<RunResult> {
  const runId = opts.runId ?? generateRunId();
  // Recovery reap: a crashed earlier attempt may have left a sandbox behind.
  // Real sandbox: validate credentials before creating the run (fail fast, never print keys).
  if (preflightNeeded()) {
    const bad = (await runPreflight(process.env, {}, parseAgentDirective(opts.goal).agent)).filter((x) => !x.ok);
    if (bad.length) throw new RelayError("config", `Preflight failed: ${bad.map((x) => x.detail).join("; ")}`, "Fix the credentials above, then rerun. (CAPCOMD_SKIP_PREFLIGHT=1 skips this check.)");
  }
  await reapSandboxes(client(), runId).catch(() => {});
  let result: RunResult;
  try {
    result = await executeRunInner({ ...opts, runId });
  } catch (error) {
    // A rejected sandbox credential (the sandbox plugin's classifyError says `auth`) is a non-retryable config error:
    // fail the run with the plugin's hint as the reason.
    const auth = sandboxAuthError(error);
    if (!auth) throw error;
    const reason = auth.hint;
    await client().run.getOrCreate([runId]).configFail({ runId, reason });
    opts.emit("run.failed", { state: "failed", reason, kind: "config", retryable: false }, `\n✗ Run failed (config): ${reason}`);
    result = { runId, state: "failed", ok: false, feedback: reason };
  }
  if (["completed", "failed", "cancelled"].includes(result.state)) {
    await teardownRun(client(), runId);
    opts.emit("worker.destroyed", { workerId: `${runId}-worker-1` }, `✓ Sandbox destroyed`);
  }
  return result;
}

/** The goal's `[agent:NAME]` profile as resolved here, for the planner actor (null: none, or it doesn't resolve here). */
function pinnedDirective(goal: string): { agentSpec?: Record<string, unknown> } {
  const { parseAgentDirective, pinSpec, resolveAgent } = require("../profiles") as typeof import("../profiles");
  const d = parseAgentDirective(goal);
  if (!d.agent) return {};
  try { return { agentSpec: pinSpec(resolveAgent(d.agent)) }; } catch { return {}; } // the planner reports it
}

async function executeRunInner(opts: RunOptions): Promise<RunResult> {
  const runId = opts.runId ?? generateRunId();
  const emit = opts.emit;
  const c = client();
  return withSpan("cli.run", { "relay.run_id": runId, "relay.goal": opts.goal }, async (cliSpan) => {
    emit("run.started", { goal: opts.goal, targetBranch: opts.targetBranch ?? null }, `Starting run: ${runId}\nGoal: ${opts.goal}\n`);

    const runHandle = c.run.getOrCreate([runId]);
    let current = await runHandle.getRun({ runId });

    if (!current) {
      const createResult = await runHandle.createRun({ runId, goal: opts.goal, maxCost: 10.0 });
      emit("run.created", { state: createResult.state }, `✓ Run created (${createResult.state})`);
      current = await runHandle.getRun({ runId });
    } else {
      emit("run.resumed", { state: current.state }, `✓ Run resumed (${current.state})`);
    }
    if (!current) throw new Error(`Run ${runId} missing after create`);

    if (current.state === "completed") {
      emit("run.completed", { state: "completed" }, `\n✓ Run completed successfully\n\nRun ID: ${runId}`);
      return { runId, state: "completed", ok: true };
    }
    if (current.state === "failed" || current.state === "cancelled") {
      throw new RelayError("run_failed", `Run ${runId} is ${current.state}`, "Start a new run; terminal runs cannot resume.");
    }

    let tasks: string[] | undefined = current.context?.plan?.tasks;
    const plannerHandle = c.planner.getOrCreate([runId, "root"]);
    const plannerId = `${runId}-planner`;

    if (!tasks) {
      const planner = await plannerHandle.getPlanner({ plannerId });
      if (planner?.context?.tasks) {
        tasks = taskIdsFromPlanner(planner.context);
        emit("plan.restored", { tasks }, `✓ Plan restored: ${tasks.length} tasks`);
      } else {
        emit("plan.started", {}, "\n→ Planning...");
        const planResult = await plannerHandle.createPlan({ plannerId, runId, goal: opts.goal, ...pinnedDirective(opts.goal) });
        tasks = planResult.tasks;
        emit("plan.ready", { tasks, cost: planResult.cost }, `✓ Plan created: ${tasks!.length} tasks`);
        await runHandle.chargeBudget({ runId, chargeId: `${runId}-plan`, amount: planResult.cost });
      }

      current = await runHandle.getRun({ runId });
      if (current?.state === "planning") {
        if (planner?.context?.tasks) {
          const stored = await plannerHandle.getPlanner({ plannerId });
          await runHandle.chargeBudget({ runId, chargeId: `${runId}-plan`, amount: stored?.context?.cost ?? 0 });
        }
        const pctx = (await plannerHandle.getPlanner({ plannerId }))?.context;
        const agents: Record<string, unknown> = {};
        for (const t of (pctx?.tasks ?? []) as any[]) if (t && typeof t === "object" && t.agentSpec) agents[t.id] = t.agentSpec;
        await runHandle.planReady({ runId, tasks: tasks!, ...(Object.keys(agents).length ? { agents } : {}) });
      }
    }

    if (!tasks || tasks.length === 0) throw new Error(`Run ${runId} has no tasks`);

    // Per-task goals from the plan (claude-code: the single task's goal is the run goal).
    const plannerCtx = (await plannerHandle.getPlanner({ plannerId }))?.context;
    const goalOf = (taskId: string): string => {
      const t = (plannerCtx?.tasks ?? []).find((x: any) => typeof x === "object" && x.id === taskId) as { goal?: string } | undefined;
      return t?.goal ?? `Task ${taskId}`;
    };
    // Agent profile per task (planner, from a `[agent:NAME]` goal directive / `capcomd run --agent`), with the spec it
    // resolved to here (the engine resolves the worker from it, not from its own agents file).
    const agentOf = (taskId: string): { agent: string; agentSpec?: Record<string, unknown> } | undefined => {
      const t = (plannerCtx?.tasks ?? []).find((x: any) => typeof x === "object" && x.id === taskId) as { agent?: string; spec?: Record<string, unknown> } | undefined;
      return t?.agent ? { agent: t.agent, ...(t.spec ? { agentSpec: t.spec } : {}) } : undefined;
    };
    for (const t of (plannerCtx?.tasks ?? []) as any[]) {
      if (t && typeof t === "object" && t.agentSpec) emit("agent.resolved", { taskId: t.id, agent: t.agentSpec }, `  agent for ${t.id}: ${t.agentSpec.name ?? t.agentSpec.kind}${t.agentSpec.overridden ? " (overridden)" : ""}`);
    }
    emit("tasks.creating", {}, "\n→ Creating tasks...");
    const taskBoardHandle = c.taskBoard.getOrCreate([runId]);
    for (const taskId of tasks) {
      const existing = await taskBoardHandle.getTask({ taskId });
      if (!existing) {
        await taskBoardHandle.createTask({
          taskId,
          goal: goalOf(taskId),
          runId,
          maxRetries: 3,
          ...(opts.targetBranch ? { targetBranch: opts.targetBranch } : {}),
        });
        emit("task.created", { taskId }, `  ✓ ${taskId}`);
      }
    }

    for (const taskId of tasks) {
      const task = await taskBoardHandle.getTask({ taskId });
      if (task && task.state === "pending") await taskBoardHandle.expireLease({ taskId });
    }

    emit("worker.provisioning", {}, "\n→ Provisioning worker...");
    const workerId = `${runId}-worker-1`;
    const workerHandle = c.worker.getOrCreate([runId, workerId]);
    let worker = await workerHandle.getWorker({ workerId });
    if (!worker || worker.state === "provisioning" || worker.state === "failed") {
      const firstAgent = agentOf(tasks[0]!);
      await workerHandle.provisionWorker({ workerId, runId, epoch: 1, scopeBacked: false, ...(firstAgent ?? {}) });
      worker = await workerHandle.getWorker({ workerId });
    }
    emit("worker.ready", { workerId, state: worker?.state ?? "unknown" }, `✓ Worker ${workerId} ready (${worker?.state ?? "unknown"})`);

    await runHandle.chargeBudget({ runId, chargeId: `${runId}-worker`, amount: 0.01 });

    emit("tasks.executing", {}, "\n→ Executing tasks...");
    const mergeCfg = loadMergeConfig();
    const releaseWorker = async () => {
      worker = await workerHandle.getWorker({ workerId });
      if (worker?.state === "busy") await workerHandle.taskDone({ workerId });
    };
    for (const taskId of tasks) {
      const runNow = await runHandle.getRun({ runId });
      if (runNow?.state === "cancelled") {
        emit("run.cancelled", { state: "cancelled" }, `\n✗ Run cancelled`);
        return { runId, state: "cancelled", ok: false };
      }
      let task = await taskBoardHandle.getTask({ taskId });
      if (!task) throw new Error(`Task ${taskId} not found`);
      if (TERMINAL_TASK.has(task.state)) {
        emit("task.skipped", { taskId, state: task.state }, `  ✓ ${taskId} already ${task.state}`);
        continue;
      }
      // Effective merge target: the run's --target-branch, else the repo default (no repo: none).
      const target: string | undefined = task.context.targetBranch ?? mergeCfg?.target;
      const branch = mergeCfg ? taskBranch(runId, taskId) : `task/${taskId}`;

      // Each pass advances one state; a merge conflict sends the task back to pending (new epoch).
      for (let step = 0; step < 64 && task && !TERMINAL_TASK.has(task.state); step++) {
        if (task.state === "pending") {
          const lease = await taskBoardHandle.grantLease({ taskId, workerId });
          emit("task.leased", { taskId, epoch: lease.epoch, workerId }, `  → ${taskId} (epoch ${lease.epoch})`);
        } else if (task.state === "leased") {
          await taskBoardHandle.workerStarted({ taskId, epoch: Number(task.context.epoch) });
        } else if (task.state === "running") {
          const epoch = Number(task.context.epoch);
          worker = await workerHandle.getWorker({ workerId });
          if (worker?.state === "idle") {
            await workerHandle.assignTask({ workerId, taskId, epoch });
          } else if (worker?.state === "busy" && worker.context.taskId !== taskId) {
            throw new Error(`Worker ${workerId} is busy on ${worker.context.taskId}, expected ${taskId}`);
          }
          const pushed = await workerHandle.pushBranch({
            workerId, taskId, epoch, branch, runId, target, scopeBacked: false, rework: !!task.context.conflict,
            goal: String(task.context.goal ?? goalOf(taskId)), conflictFiles: task.context.conflict?.files,
            ...(agentOf(taskId) ?? {}),
          });
          const agentCost = Number((pushed as any).costUsd ?? 0);
          if (agentCost > 0) await runHandle.chargeBudget({ runId, chargeId: `${runId}-${taskId}-e${epoch}-agent`, amount: agentCost });
          await taskBoardHandle.handoffTask({ taskId, epoch, branch, commitSha: (pushed as any).sha || undefined });
        } else if (task.state === "handed_off") {
          await taskBoardHandle.startVerify({ taskId });
        } else if (task.state === "verifying" || task.state === "approved") {
          const epoch = Number(task.context.epoch);
          const approved = task.state === "approved";
          // Protected targets: verify only, park for approval, merge after `capcomd approve`.
          const testOnly = !approved && isProtectedBranch(target);
          // No merge.landing gate here: a branch that changes the project's memory is refused before it is verified
          // (so no one is asked to approve it) and before it is merged (ADR-025 §5.3), and the verifier lands the commit
          // that was read or nothing (`expectSha`). Read with this process's repository settings, as the branch is named
          // (a legacy run records none of its own, so mergeConfigFor would only wait for a scope that isn't there).
          const { landUnlessMemory } = await import("../plugins/recipe-hierarchical");
          const outcome = await landUnlessMemory(mergeCfg, { branch, target }, async (judged) => (await c.verifier.getOrCreate([runId, taskId]).verify({
            verifierId: `${taskId}-${approved ? "merge" : "verify"}-e${epoch}`,
            taskId, branch, runId, target, testOnly, scopeBacked: false, ...(judged ? { expectSha: judged } : {}),
          })).outcome as MergeOutcome);
          if (outcome.status === "conflict") {
            await taskBoardHandle.mergeConflict({ taskId, files: outcome.files, targetSha: outcome.targetSha, epoch });
            await releaseWorker();
            const after = await taskBoardHandle.getTask({ taskId });
            const escalated = after?.state === "failed";
            emit(
              escalated ? "task.conflict_escalated" : "task.conflict",
              { taskId, files: outcome.files, epoch },
              `  ⚠ ${taskId} merge conflict in ${outcome.files.join(", ") || "(see PR)"}${escalated ? "; retries exhausted, escalated" : "; back to worker"}`
            );
          } else if (outcome.status === "failed") {
            if (approved) throw new RelayError("run_failed", `Merge of ${taskId} failed: ${outcome.reason}`, `Fix the cause, then resume with \`capcomd run --run-id ${runId} <goal>\`.`);
            await taskBoardHandle.verifyComplete({ taskId, passed: false, target });
            await releaseWorker();
            emit("task.verify_failed", { taskId, reason: outcome.reason }, `  ✗ ${taskId} verification failed: ${outcome.reason}`);
          } else if (outcome.status === "verified") {
            await taskBoardHandle.verifyComplete({ taskId, passed: true, commitSha: outcome.sha, target });
          } else {
            const merge = { sha: outcome.sha, mode: outcome.mode, strategy: outcome.strategy, how: outcome.how, already: outcome.already, target, ...(outcome.pr ? { pr: outcome.pr } : {}) };
            if (approved) await taskBoardHandle.mergeComplete({ taskId, merge });
            else await taskBoardHandle.verifyComplete({ taskId, passed: true, commitSha: outcome.sha, target, merge });
            await releaseWorker();
            emit(
              approved ? "task.approved" : "task.merged",
              { taskId, commitSha: outcome.sha, merge, approvedBy: task.context.approval?.approvedBy ?? null },
              approved ? `  ✓ ${taskId} approved and merged${outcome.sha ? ` (${outcome.sha.slice(0, 12)})` : ""}` : `  ✓ ${taskId} verified and merged${outcome.sha ? ` (${outcome.sha.slice(0, 12)})` : ""}`
            );
          }
        } else if (task.state === "awaiting_approval") {
          emit(
            "task.awaiting_approval",
            { taskId, targetBranch: target },
            `  ⏸ ${taskId} verified; merge into protected branch ${target} awaits approval (capcomd approve ${runId} ${taskId})`
          );
          const deadline = Date.now() + (opts.approvalTimeoutMs ?? 24 * 3600_000);
          while (task?.state === "awaiting_approval") {
            if (Date.now() > deadline) {
              throw new RelayError("run_failed", `Approval for ${taskId} timed out`, `Run \`capcomd approve ${runId} ${taskId}\` then resume with \`capcomd run --run-id ${runId} <goal>\`.`);
            }
            await sleep(opts.approvalPollMs ?? 1000);
            task = await taskBoardHandle.getTask({ taskId });
          }
          if (task?.state === "cancelled") {
            await releaseWorker();
            emit("task.cancelled", { taskId, state: task.state }, `  ✗ ${taskId} cancelled`);
          }
          continue;
        } else {
          throw new Error(`Task ${taskId} in unexpected state ${task.state}`);
        }
        task = await taskBoardHandle.getTask({ taskId });
      }
      if (task && !TERMINAL_TASK.has(task.state)) throw new Error(`Task ${taskId} did not settle (state ${task.state})`);
    }

    current = await runHandle.getRun({ runId });
    if (current?.state === "cancelled") {
      emit("run.cancelled", { state: "cancelled" }, `\n✗ Run cancelled`);
      return { runId, state: "cancelled", ok: false };
    }
    if (current?.state === "executing") {
      emit("run.judging", {}, "\n→ All tasks complete, judging...");
      await runHandle.allTasksTerminal({ runId });
      current = await runHandle.getRun({ runId });
    }

    if (current?.state !== "judging" && current?.state !== "completed") {
      throw new Error(`Run ${runId} is ${current?.state ?? "missing"} after tasks; expected judging`);
    }

    if (current.state === "judging") {
      const judgeId = `${runId}-judge`;
      const judgeHandle = c.judge.getOrCreate([runId, "final"]);
      const existingJudge = await judgeHandle.getJudge({ judgeId });
      const judgeResult = existingJudge
        ? {
            passed: existingJudge.context.passed !== false,
            feedback: existingJudge.context.feedback ?? "Goal achieved",
            cost: existingJudge.context.cost ?? 0,
          }
        : await judgeHandle.judge({ judgeId, runId, goal: opts.goal, completedTasks: await mergedTaskIds(c, runId, tasks), noop: isNoopGoal(opts.goal) });

      await runHandle.chargeBudget({ runId, chargeId: `${runId}-judge`, amount: judgeResult.cost });

      if (judgeResult.passed) {
        await runHandle.judgePass({ runId });
        emit("run.completed", { state: "completed", feedback: judgeResult.feedback }, `\n✓ Run completed successfully\n  ${judgeResult.feedback}\n\nRun ID: ${runId}`);
        return { runId, state: "completed", ok: true, feedback: judgeResult.feedback };
      }
      await runHandle.judgeFail({ runId, reason: judgeResult.feedback });
      cliSpan.attributes["relay.outcome"] = "judge_failed";
      emit("run.failed", { state: "failed", feedback: judgeResult.feedback }, `\n✗ Run failed\n  ${judgeResult.feedback}`);
      return { runId, state: "failed", ok: false, feedback: judgeResult.feedback };
    }
    emit("run.completed", { state: "completed" }, `\n✓ Run completed successfully\n\nRun ID: ${runId}`);
    return { runId, state: "completed", ok: true };
  });
}

async function getRunOrThrow(runId: string) {
  await assertEngine();
  const c = client();
  let run: any;
  try {
    run = await c.run.get([runId]).getRun({ runId });
  } catch (error) {
    // Only the engine's own "no such actor" means the run doesn't exist. An engine that is up but not answering (after
    // the machine slept) is recovering: say so, with what the daemon reports, and never "not found".
    if (isActorNotFound(error)) throw new RelayError("not_found", `Run ${runId} not found`, "List your run ids from `capcomd run --json` output, or start one with `capcomd run <goal>`.");
    if (isEngineRecovering(error)) throw engineRecovering(error, (currentRecovery() ?? (await (await import("../cli/daemon")).daemonRecovery().catch(() => null)))?.text);
    throw toRelayError(error);
  }
  if (!run) throw new RelayError("not_found", `Run ${runId} not found`, "Start one with `capcomd run <goal>`.");
  return { c, run };
}

export interface RunStatus {
  runId: string;
  state: string;
  goal: string;
  budget: { spent: number; maxCost: number };
  tasks: Array<{ taskId: string; state: string; targetBranch: string | null }>;
  /** Legacy alias of pendingApprovals[].taskId. */
  awaitingApproval: string[];
  /** TUI contract: merges parked for a human (`capcomd approve <runId> <taskId>`). */
  pendingApprovals: Array<{ taskId: string; kind: "merge"; targetBranch: string | null; since: string | null; ref?: string }>;
  /** ISO-8601 UTC of the run's first event (null if none yet); startedAtMs is the same in ms. */
  startedAt: string | null;
  startedAtMs: number | null;
  /** Primitives scope runs (`capcomd run new`, an MCP driver's): agent counts and a derived state
   *  (running|done|failed|cancelled), the run's label and goal, its budget and what its agents spent (`usd`: billed to
   *  an API key; `notionalUsd`: what agents on plan logins would have cost), and its own event count. */
  scope: { state: string; agents: number; byStatus: Record<string, number>; label?: string | null; goal?: string | null; budget?: Record<string, number>; spent?: Record<string, number>; notionalUsd?: number; events?: number } | null;
  /** Every event of the run (`capcomd events`): the run's, its tasks' and its scope's. */
  events: number;
  /** Capability agents.ask: the questions (and profile proposals) its agents asked that wait on an answer, oldest first
   *  (`capcomd answer <runId> <qst-…> <answer>`); an answered or withdrawn one isn't listed. */
  openQuestions?: import("../primitives/ops").OpenQuestion[];
}

/** Tasks that actually landed (merged on the board). The judge sees only these. */
export async function mergedTaskIds(c: ReturnType<typeof client>, runId: string, ids: string[]): Promise<string[]> {
  const board = c.taskBoard.getOrCreate([runId]);
  const out: string[] = [];
  for (const taskId of ids) if ((await board.getTask({ taskId }))?.state === "merged") out.push(taskId);
  return out;
}

/** A goal tagged `[noop]` declares that landing nothing is a valid outcome (judge then may pass with 0 merged). */
export function isNoopGoal(goal: string): boolean {
  return /\[noop\]/i.test(goal);
}

export async function getStatus(runId: string): Promise<RunStatus> {
  const { c, run } = await getRunOrThrow(runId);
  const tasks: RunStatus["tasks"] = [];
  const ids: string[] = run.context.plan?.tasks ?? [];
  if (ids.length) {
    const board = c.taskBoard.getOrCreate([runId]);
    for (const taskId of ids) {
      const t = await board.getTask({ taskId });
      if (t) tasks.push({ taskId, state: t.state, targetBranch: t.context.targetBranch ?? null });
    }
  }
  const runEvents: any[] = await c.run.get([runId]).getEvents({ runId }).catch(() => []);
  const firstAt: number | null = runEvents.length ? Math.min(...runEvents.map((e) => Number(e.at))) : null;
  const pending = [] as RunStatus["pendingApprovals"];
  for (const t of tasks.filter((t) => t.state === "awaiting_approval")) {
    const evs: any[] = await c.taskBoard.getOrCreate([runId]).getTaskEvents({ taskId: t.taskId }).catch(() => []);
    const at = evs.filter((e) => /approval/i.test(String(e.event?.type ?? ""))).map((e) => Number(e.at)).pop();
    pending.push({ taskId: t.taskId, kind: "merge", targetBranch: t.targetBranch, since: at ? new Date(at).toISOString() : null });
  }
  // Agents' merges into protected targets (mrg-…), parked for `capcomd approve`; their questions, waiting on an answer.
  const { pendingMerges, openQuestions } = await import("../primitives/ops");
  pending.push(...(await pendingMerges(runId).catch(() => [])));
  const questions = await openQuestions(runId).catch(() => []);
  let scope: RunStatus["scope"] = null;
  let events = runEvents.length || run.seq;
  for (const t of tasks) events += ((await c.taskBoard.getOrCreate([runId]).getTaskEvents({ taskId: t.taskId }).catch(() => [])) as any[]).length;
  const sc = c.scope.getOrCreate([runId]);
  const agents: any[] | null = await sc.listAgents({}).catch(() => null);
  if (agents && agents.length) {
    const byStatus: Record<string, number> = {};
    for (const a of agents) byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;
    const live = agents.some((a) => !["done", "failed", "cancelled"].includes(a.status));
    const roots = agents.filter((a) => !a.parent);
    // Ended: done when every root finished its work; cancelled when the run (or its roots) was cancelled; else failed.
    const state = live ? "running" : run.state === "cancelled" ? "cancelled" : roots.every((a) => a.status === "done") ? "done"
      : roots.some((a) => a.status === "failed") ? "failed" : "cancelled";
    const meta: any = await sc.getScope({}).catch(() => null);
    const scopeEvents = ((await sc.getEvents({}).catch(() => [])) as any[]).length;
    events += scopeEvents;
    const notionalUsd = Math.round(agents.reduce((x, a) => x + (Number(a.result?.notionalCostUsd) || 0), 0) * 1e6) / 1e6;
    scope = { state, agents: agents.length, byStatus, label: meta?.label ?? null, goal: meta?.goal ?? null, budget: meta?.budget ?? {}, spent: meta?.spent ?? {}, notionalUsd, events: scopeEvents };
  }
  return {
    runId: run.runId,
    state: run.state,
    goal: run.context.goal,
    startedAt: firstAt ? new Date(firstAt).toISOString() : null,
    startedAtMs: firstAt,
    pendingApprovals: pending,
    scope,
    budget: { spent: run.context.budget?.spent ?? 0, maxCost: run.context.budget?.maxCost ?? 0 },
    tasks,
    awaitingApproval: tasks.filter((t) => t.state === "awaiting_approval").map((t) => t.taskId),
    events,
    openQuestions: questions,
  };
}

export async function cancelRun(runId: string): Promise<{ runId: string; state: string; changed: boolean }> {
  const { c, run } = await getRunOrThrow(runId);
  const before = run.state;
  await c.run.get([runId]).cancel({ runId });
  // Also cancel tasks parked for approval so a waiting `capcomd run` exits.
  const ids: string[] = run.context.plan?.tasks ?? [];
  const after = await c.run.get([runId]).getRun({ runId });
  if (ids.length) {
    const board = c.taskBoard.getOrCreate([runId]);
    for (const taskId of ids) {
      const t = await board.getTask({ taskId });
      if (t?.state === "awaiting_approval") await board.cancelTask({ taskId });
    }
  }
  if ((after?.state ?? before) === "cancelled") await teardownRun(c, runId);
  return { runId, state: after?.state ?? before, changed: (after?.state ?? before) !== before };
}

/**
 * One event in a run's merged log (output contract, docs/output-contract.md#events).
 * seq: 1-based position in the merged, time-ordered log: resume with --since-seq.
 * entitySeq: the per-entity counter (what `seq` meant before; kept for back-compat dedupe).
 * ts: ISO-8601 UTC; epochMs: same instant in ms (`at` is the legacy alias of epochMs).
 * agentId: the scope agent the event is about, or null (run/task events); always present.
 */
export interface EventRecord {
  seq: number;
  entitySeq: number;
  ts: string;
  epochMs: number;
  at: number;
  agentId: string | null;
  entity: string;
  type: string;
  event: unknown;
}
type RawEvent = { entity: string; seq: number; at: number; type: string; agentId: string | null; event: unknown };

export async function listEvents(runId: string): Promise<EventRecord[]> {
  const { c, run } = await getRunOrThrow(runId);
  const out: RawEvent[] = [];
  for (const ev of await c.run.get([runId]).getEvents({ runId })) {
    out.push({ entity: "run", seq: ev.seq, at: ev.at, type: ev.event?.type ?? "unknown", agentId: ev.event?.agentId ?? null, event: ev.event });
  }
  const ids: string[] = run.context.plan?.tasks ?? [];
  if (ids.length) {
    const board = c.taskBoard.getOrCreate([runId]);
    for (const taskId of ids) {
      for (const ev of await board.getTaskEvents({ taskId })) {
        out.push({ entity: taskId, seq: ev.seq, at: ev.at, type: ev.event?.type ?? "unknown", agentId: ev.event?.agentId ?? null, event: ev.event });
      }
    }
  }
  // Primitive scope events (spawn/start/done/cancel), when the run is a `capcomd run new` scope.
  const scopeEvents = await c.scope.getOrCreate([runId]).getEvents({}).catch(() => [] as any[]);
  for (const ev of scopeEvents) out.push({ entity: ev.agentId ? `scope:${ev.agentId}` : "scope", seq: ev.seq, at: ev.at, type: ev.type, agentId: ev.agentId ?? null, event: { type: ev.type, ...ev.data } });
  out.sort((a, b) => a.at - b.at || a.entity.localeCompare(b.entity) || a.seq - b.seq);
  return out.map((e, i) => ({ seq: i + 1, entitySeq: e.seq, ts: isoTs(e.at), epochMs: e.at, at: e.at, agentId: e.agentId, entity: e.entity, type: e.type, event: e.event }));
}

export function paginate<T>(items: T[], cursor: string | undefined, limit: number) {
  const start = cursor ? Number.parseInt(cursor, 10) : 0;
  if (!Number.isFinite(start) || start < 0) {
    throw new RelayError("usage", `Invalid cursor: ${cursor}`, "Pass the nextCursor value from the previous page, or omit it.");
  }
  const page = items.slice(start, start + limit);
  const next = start + page.length;
  return { items: page, nextCursor: next < items.length ? String(next) : null, total: items.length };
}

export async function approveTask(runId: string, taskId: string, approvedBy = "cli") {
  const { c } = await getRunOrThrow(runId);
  const res = await c.taskBoard.getOrCreate([runId]).approveTask({ taskId, approvedBy });
  if (!res.ok && res.error === "not_found") {
    throw new RelayError("not_found", `Task ${taskId} not found in run ${runId}`, `Check task ids with \`capcomd status ${runId}\`.`);
  }
  if (!res.ok) {
    throw new RelayError("conflict", `Task ${taskId} is ${res.state}, not awaiting_approval`, `Only tasks in awaiting_approval can be approved; see \`capcomd status ${runId}\`.`);
  }
  return { runId, taskId, state: res.state, already: res.already };
}

export { isProtectedBranch };
