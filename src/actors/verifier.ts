import type { RawAccess } from "rivetkit/db";
import { traceActions, withSpan } from "../utils/tracing-simple";
import { actor } from "rivetkit";
import { db } from "./db";
import { setupLifecycleTables, transitionLifecycle, getLifecycle } from "../utils/lifecycle";
import { mergeTask } from "../merge/service";
import type { Integration, MergeOutcome } from "../merge/types";
import type { ChecksResult } from "../merge/verify";
import type { CheckOutcome } from "../merge/check";

/** The verify/merge runs in progress in this process, by (run, op). */
const running = new Map<string, Promise<{ verifierId: string; passed: boolean; commitSha: string; outcome: MergeOutcome }>>();
/** The checks (`capcomd check`) in progress in this process, by (run, check). */
const checking = new Map<string, Promise<CheckResult>>();

/** A check's outcome and how long it waited for a machine slot. */
export interface CheckResult { outcome: CheckOutcome; slotWaitMs: number }

/** How long a check waits for a machine slot before it gives up, by default: `capcomd check`'s and a direct verify's
 *  alike (CAPCOMD_CHECK_SLOT_WAIT_MS overrides it). */
export const CHECK_SLOT_WAIT_MS = 20 * 60_000;
/** How often a waiting check asks again, by default (CAPCOMD_CHECK_SLOT_POLL_MS overrides it). */
export const CHECK_SLOT_POLL_MS = 2000;
const slotWaitMs = () => Number(process.env.CAPCOMD_CHECK_SLOT_WAIT_MS ?? CHECK_SLOT_WAIT_MS);
const slotPollMs = () => Number(process.env.CAPCOMD_CHECK_SLOT_POLL_MS ?? CHECK_SLOT_POLL_MS);

/** Agents' slots lent to their own checks now, by the slot's name: one check at a time on each. */
const lent = new Set<string>();

/** The slot `agentId` holds on `slots` now (its machine's name, or its parked machine's when it was woken), or null. */
async function slotOf(runId: string, agentId: string, slots: import("../providers/capacity").AgentSlots): Promise<string | null> {
  const a = await (await import("../core/relay")).client().scope.getOrCreate([runId]).getAgent({ agentId }).catch(() => null);
  if (!a || typeof a.epoch !== "number") return null;
  const { machineNameFor } = await import("../providers/machines");
  const { agentVmIdemKey } = await import("./agent-workflow");
  const parked = await (await import("../agents/continue")).parkedMachine(runId, agentId).catch(() => null);
  return [machineNameFor(agentVmIdemKey(runId, agentId, a.epoch)), parked?.name].find((n): n is string => !!n && slots.holds(n)) ?? null;
}

/**
 * A machine slot for a check's sandbox where the run's place has a cap (src/providers/capacity.ts: Docker's memory over
 * the per-agent budget), held while the command runs, given back after. `asker`: the agent that asked for the check (a
 * verify's or a `capcomd check`'s `askedBy`), which waits for it: when it holds a slot on that place, the check runs on
 * that slot (lent: one of its checks at a time), so an agent never waits for a slot that only it could give back. Else
 * (the operator, a driver, a plugin, an agent elsewhere or parked) the check waits its turn with the agents. Gives up after
 * CAPCOMD_CHECK_SLOT_WAIT_MS (CHECK_SLOT_WAIT_MS), and the check fails saying so.
 */
async function checkSlot(runId: string, checkId: string, source: Record<string, string | undefined>, asker?: string | null): Promise<{ waitedMs: number; release: () => void }> {
  let place: string | null = null;
  // `source` is the run's sandbox env (verify.ts runTests): its place is the run's own, else this process's.
  try { place = (await import("../providers/registry")).sandboxName(source); } catch { /* unknown: no cap */ }
  const { holdSlot, slotsFor } = await import("../providers/capacity");
  const waitMs = slotWaitMs(), pollMs = slotPollMs(), since = Date.now();
  const didnt = (e: unknown) => { throw new Error(`${(e as Error).message}, so the checks didn't run`); };
  const slots = asker ? slotsFor(place) : null;
  const own = slots && asker ? await slotOf(runId, asker, slots).catch(() => null) : null;
  if (slots && own) {
    // Its other check on that slot ends first (each is bounded by its own limits).
    while (lent.has(own)) {
      if (Date.now() - since > waitMs) didnt(new Error(`no machine slot came free on ${place} in ${Math.max(1, Math.round((Date.now() - since) / 60_000))} minute(s) (the slot of ${asker}, which asked, ran another of its checks all that time)`));
      await new Promise((r) => setTimeout(r, pollMs));
    }
    if (slots.holds(own)) {
      lent.add(own);
      return { waitedMs: Date.now() - since, release: () => { lent.delete(own); } };
    }
    // It gave its slot back meanwhile (it ended, or was parked): a free one, as anyone waits for it.
  }
  return holdSlot(place, `capcomd-check-${runId}-${checkId}`, { pollMs, waitMs: Math.max(0, waitMs - (Date.now() - since)) })
    .then((s) => ({ ...s, waitedMs: Date.now() - since }), didnt);
}

/** Who asked for the op `opId` (an agent's id, from its record's `askedBy`), or null: the operator, a driver, a plugin. */
async function askerOf(runId: string, opId: string | undefined): Promise<string | null> {
  if (!opId) return null;
  const op = await (await import("../core/relay")).client().scope.getOrCreate([runId]).getOp({ opId }).catch(() => null);
  return typeof op?.data?.askedBy === "string" ? op.data.askedBy : null;
}

export const verifierActor = actor({
  // PR mode can wait on required checks / merge queue (CAPCOMD_GITHUB_TIMEOUT_MS).
  options: { actionTimeout: 60 * 60_000 },
  db: db({
    onMigrate: async (database) => {
      await setupLifecycleTables(database);
    },
  }),

  actions: traceActions("verifier", {
    /**
     * Verify (and, unless testOnly, land) one task: tests run on the task branch merged with the
     * latest target, then PR or direct merge (src/merge). Re-entrant: a crash anywhere leaves the
     * row in `verifying`, and the next call re-runs mergeTask, which finds an already-landed change
     * in git (ancestor / trailer / patch-id / merged PR) and records it instead of merging twice.
     */
    async verify(
      c,
      params: {
        verifierId: string;
        taskId: string;
        branch: string;
        commitSha?: string;
        runId: string;
        /** Legacy runs have no scope actor and use the daemon settings. */
        scopeBacked?: false;
        target?: string;
        testOnly?: boolean;
        testCommand?: string;
        expectSha?: string;
        /** "direct": a run's goal branch (reviewed work is pushed to it, never a PR per child), whatever the repo's mode. */
        mode?: "direct";
        /** A merge after a passing verify: the commit that verify made and checked, and the target it made it on (the fast path). */
        verified?: { sha: string; targetSha: string; how?: string };
        /** A merge: what merge.landing's plugins are asked (plugin API §6.6.15). */
        gate?: import("../merge/types").MergeGate;
        /** A verify of a done agent: its pushed commit (lets the verify share a fetch that has it). */
        branchSha?: string;
      }
    ) {
      const { verifierId, taskId, branch, runId } = params;
      // A second call while one runs (a poll from another session, an await resuming an op) shares its run.
      const key = `${runId}\0${verifierId}`;
      const live = running.get(key);
      if (live) return live;
      const p = run().finally(() => running.delete(key));
      running.set(key, p);
      return p;
      async function run() {

      const existing = await getLifecycle(c.db, verifierId);
      if (existing && ["passed", "failed", "conflict"].includes(existing.state)) {
        const ctx = JSON.parse(existing.context as string);
        return { verifierId, passed: existing.state === "passed", commitSha: ctx.commitSha ?? params.commitSha ?? "", outcome: ctx.outcome as MergeOutcome };
      }

      if (!existing) {
        await c.db.transaction(async (tx: RawAccess) => {
          await transitionLifecycle(tx, verifierId, "verifier", "verifying", { taskId, branch, runId, target: params.target, testOnly: !!params.testOnly }, { type: "START_VERIFY" }, `verifier-${verifierId}-start`);
        }, { name: "startVerify" });
      }

      const outcome = await withSpan(
        params.testOnly ? "git.verify" : "git.merge",
        { "relay.run_id": runId, "git.operation": params.testOnly ? "verify" : "merge", "git.ref": branch, "git.target": params.target ?? "" },
        async () => mergeTask({ runId, taskId, branch, target: params.target ?? "main", testOnly: params.testOnly, ...(params.testCommand ? { testCommand: params.testCommand } : {}), ...(params.expectSha ? { expectSha: params.expectSha } : {}), ...(params.mode ? { mode: params.mode } : {}), ...(params.verified ? { verified: params.verified } : {}), ...(params.branchSha ? { branchSha: params.branchSha } : {}), ...(params.gate ? { gate: params.gate } : {}) },
          await (await import("../merge/run-config")).mergeConfigFor(params.scopeBacked === false ? undefined : runId))
      );

      // Held by a plugin for a person's approval: nothing landed and it isn't over (the approved merge calls again).
      if (outcome.status === "failed" && outcome.held) return { verifierId, passed: false, commitSha: "", outcome };
      const state = outcome.status === "merged" || outcome.status === "verified" ? "passed" : outcome.status === "conflict" ? "conflict" : "failed";
      const commitSha = "sha" in outcome ? outcome.sha : "";
      await c.db.transaction(async (tx: RawAccess) => {
        await transitionLifecycle(
          tx, verifierId, "verifier", state,
          { taskId, branch, runId, target: params.target, commitSha, passed: state === "passed", outcome, verifiedAt: Date.now() },
          { type: state === "passed" ? "VERIFY_PASS" : state === "conflict" ? "VERIFY_CONFLICT" : "VERIFY_FAIL" },
          `verifier-${verifierId}-${state}`
        );
      }, { name: "completeVerify" });

      return { verifierId, passed: state === "passed", commitSha, outcome };
      }
    },

    /**
     * A verification's first step, by itself (src/merge/direct.ts `integrate`): the branch on the latest target in a
     * private worktree of the run's clone, which stays for `runCheck` until `release`. The caller owes that `release`
     * for every answer that is `ok`. `verify` with testOnly is these three in one call (directVerify), and records the
     * outcome; these record nothing. Always a direct integration (nothing is pushed, no pull request is opened).
     */
    async integrate(_c, params: { runId: string; taskId: string; branch: string; target?: string; expectSha?: string; branchSha?: string; scopeBacked?: false }): Promise<Integration> {
      const { runId, taskId, branch } = params;
      const cfg = await (await import("../merge/run-config")).mergeConfigFor(params.scopeBacked === false ? undefined : runId);
      // No repository: nothing to integrate, and a verify passes saying so (src/merge/service.ts mergeTask).
      if (!cfg) return { ok: false, outcome: { status: "verified", sha: "", output: "(no repository configured)" } };
      const { integrate } = await import("../merge/direct");
      return withSpan("git.integrate", { "relay.run_id": runId, "git.operation": "integrate", "git.ref": branch, "git.target": params.target ?? "" },
        () => integrate(cfg, { runId, taskId, branch, target: params.target ?? "main", testOnly: true, ...(params.expectSha ? { expectSha: params.expectSha } : {}), ...(params.branchSha ? { branchSha: params.branchSha } : {}) }, `${runId}-merge`));
    },

    /**
     * A verification's second step: one check run in the worktree `integrate` answered with (src/merge/direct.ts
     * `runCheck`). The answer has the exit code, the stage it stopped at when it never started, whether it was stopped at
     * its time limit, and `outputFile`, a temporary file with the whole output that the caller deletes. Named `runCheck`
     * because `check` is `capcomd check`'s action, below.
     *
     * The command takes the machine slot `capcomd check` takes (checkSlot: the asking agent's own while it waits, else a
     * free one), only when it really runs (not for a reused pass, nor with no command), held while it runs and given back
     * however it ends; `slot.waitedMs` says how long it waited. No slot within CAPCOMD_CHECK_SLOT_WAIT_MS: the command never runs, and the answer is checks that couldn't
     * run (stage "setup", `slot.refused` saying why), never the branch's failure. The wait never holds the target's lock
     * (a verify takes none; a merge's own recheck, under that lock, takes no slot).
     */
    async runCheck(c, params: { worktree: string; runId: string; taskId: string; branch: string; target?: string; testCommand?: string }): Promise<ChecksResult> {
      const { runCheck } = await import("../merge/direct");
      // This actor is the verification's ([run, vfy id]): its record says which agent, if any, asked and waits.
      const key = (c as { key?: unknown }).key;
      const vfyId = Array.isArray(key) && typeof key[1] === "string" ? key[1] : undefined;
      const { basename } = await import("path");
      let waitedMs = 0;
      let refused: { reason: string; message: string; where: import("../merge/verify").ChecksMode } | null = null;
      // One name per integrate worktree (its path is unique in this engine): a red-green run's two legs take it in turn.
      const name = `verify-${basename(params.worktree)}`;
      const beforeRun = async (where: import("../merge/verify").ChecksMode, source: Record<string, string | undefined>) => {
        const t0 = Date.now();
        try { const s = await checkSlot(params.runId, name, source, await askerOf(params.runId, vfyId)); waitedMs = s.waitedMs; return s.release; }
        catch (e) {
          const message = String((e as Error)?.message ?? e);
          refused = { reason: message.replace(/, so the checks didn't run$/, ""), message, where };
          waitedMs = Date.now() - t0;
          throw e;
        }
      };
      return withSpan("git.run_check", { "relay.run_id": params.runId, "git.operation": "check", "git.ref": params.branch, "git.target": params.target ?? "" }, async (): Promise<ChecksResult> => {
        try {
          const r = await runCheck(params.worktree, { runId: params.runId, taskId: params.taskId, branch: params.branch, target: params.target ?? "main", testOnly: true, ...(params.testCommand ? { testCommand: params.testCommand } : {}) }, {}, { beforeRun });
          return waitedMs ? { ...r, slot: { waitedMs } } : r;
        } catch (e) {
          const no = refused as { reason: string; message: string; where: import("../merge/verify").ChecksMode } | null;
          if (!no) throw e;
          return { passed: false, output: no.message, stage: "setup", code: null, timedOut: false, where: no.where, slot: { waitedMs, refused: no.reason } };
        }
      });
    },

    /** The worktree `integrate` answered with, removed. Asked again, or for one that is gone: nothing. */
    async release(_c, params: { worktree: string }) {
      await (await import("../merge/direct")).releaseWorktree(params.worktree);
      return { released: true };
    },

    /**
     * `capcomd check` (plugin API §16.1): the run's checks on one commit as it is (src/merge/check.ts), merging nothing.
     * One per check id in the engine, whoever asks (the operator's CLI, a driver, an agent in its VM): a second call while
     * it runs shares that run, a call after it ended gets its recorded outcome, and one after an engine restart runs it
     * again. The command waits for a machine slot where the run's sandbox has a cap (Docker's memory), as an agent does; an
     * agent that asked runs it on its own slot while it waits (checkSlot).
     */
    async check(c, params: { checkId: string; runId: string; branch: string; sha: string; testCommand?: string }) {
      const key = `${params.runId}\0${params.checkId}`;
      const live = checking.get(key);
      if (live) return live;
      const p = run().finally(() => checking.delete(key));
      checking.set(key, p);
      return p;
      async function run(): Promise<CheckResult> {
        const existing = await getLifecycle(c.db, params.checkId);
        if (existing && ["passed", "failed"].includes(existing.state)) return JSON.parse(existing.context as string).result as CheckResult;
        if (!existing) await c.db.transaction(async (tx: RawAccess) => {
          await transitionLifecycle(tx, params.checkId, "check", "checking", { runId: params.runId, branch: params.branch, sha: params.sha }, { type: "START_CHECK" }, `check-${params.checkId}-start`);
        }, { name: "startCheck" });
        const { checkCommit } = await import("../merge/check");
        const cfg = await (await import("../merge/run-config")).mergeConfigFor(params.runId);
        let slotWaitMs = 0;
        // It couldn't run (no slot came free, the sandbox or git failed): a failed check that says why, never a crash.
        const outcome: CheckOutcome = !cfg
          ? { status: "passed", sha: params.sha, command: "", output: "(no repository configured)", where: "none", fetchMs: 0, checksMs: 0 }
          : await withSpan("git.check", { "relay.run_id": params.runId, "git.operation": "check", "git.ref": params.branch, "git.sha": params.sha, "relay.check_id": params.checkId },
            () => checkCommit(cfg, { ...params, beforeRun: async (_where, source) => { const s = await checkSlot(params.runId, params.checkId, source, await askerOf(params.runId, params.checkId)); slotWaitMs = s.waitedMs; return s.release; } }))
            .catch((e): CheckOutcome => ({ status: "error", reason: String((e as Error)?.message ?? e).slice(0, 1000), fetchMs: 0 }));
        const result: CheckResult = { outcome, slotWaitMs };
        const state = outcome.status === "passed" ? "passed" : "failed";
        await c.db.transaction(async (tx: RawAccess) => {
          await transitionLifecycle(tx, params.checkId, "check", state, { runId: params.runId, branch: params.branch, sha: params.sha, result, checkedAt: Date.now() }, { type: state === "passed" ? "CHECK_PASS" : "CHECK_FAIL" }, `check-${params.checkId}-${state}`);
        }, { name: "completeCheck" });
        return result;
      }
    },

    /**
     * A merge a plugin held, then a person denied: its row was left `verifying` for the approved re-run, which won't
     * come now. Nothing landed (a hold is decided before anything is pushed), so it ends `failed`. Only a row still in
     * flight moves; an ended one, or none, is left as it is.
     */
    async settleHeld(c, params: { verifierId: string; reason: string }) {
      const row = await getLifecycle(c.db, params.verifierId);
      if (!row || row.state !== "verifying") return { settled: false };
      const ctx = JSON.parse(row.context as string);
      const outcome: MergeOutcome = { status: "failed", reason: params.reason };
      await c.db.transaction(async (tx: RawAccess) => {
        await transitionLifecycle(tx, params.verifierId, "verifier", "failed", { ...ctx, commitSha: "", passed: false, outcome, verifiedAt: Date.now() }, { type: "VERIFY_FAIL" }, `verifier-${params.verifierId}-failed`);
      }, { name: "settleHeld" });
      return { settled: true };
    },

    /**
     * onWake hook. Deliberately does NOT decide outcomes any more: only git can say whether a
     * crashed merge landed, and that check is a remote call. The resuming client re-enters
     * verify(), which reconciles against git idempotently.
     */
    async recoverInflight(c, params: {}) {
      try {
        const stuck = await c.db.execute("SELECT entity_id FROM lifecycle WHERE machine = 'verifier' AND state = 'verifying'");
        if (stuck.length > 0) console.log(`[verifier.recoverInflight] ${stuck.length} in-flight verification(s); will reconcile against git on resume`);
      } catch (error) {
        console.error("[verifier.recoverInflight] Error:", error);
      }
    },

    async getVerifier(c, params: { verifierId: string }) {
      const rows = await c.db.execute(
        "SELECT * FROM lifecycle WHERE entity_id = ?",
        params.verifierId
      );

      if (rows.length === 0) return null;

      const row = rows[0];
      if (!row) return null;
      
      return {
        verifierId: row.entity_id as string,
        state: row.state as string,
        context: JSON.parse(row.context as string),
      };
    },

    async listEventSeqs(c, _params: Record<string, never>) {
      const rows = await c.db.execute(
        "SELECT entity_id, seq FROM lifecycle_events ORDER BY entity_id, seq"
      );
      return rows.map((row: Record<string, unknown>) => ({
        entityId: row.entity_id as string,
        seq: Number(row.seq),
      }));
    },
  }),
});
