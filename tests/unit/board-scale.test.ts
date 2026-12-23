import { afterAll, beforeAll, expect, test } from "bun:test";
import { startDaemon, type Daemon } from "../../evals/board-scale/daemon";
import { invariants, recoveryInvariants } from "../../evals/board-scale/invariants";
import { recovery } from "../../evals/board-scale/recovery";
import { scenario } from "../../evals/board-scale/scenario";

// A reduced board-scale run on a private daemon (evals/board-scale/README.md).
// Each case uses its own run; the daemon is this file's own and is stopped in teardown.
let d: Daemon;
beforeAll(async () => { d = await startDaemon("board-scale-test"); }, 90_000);
afterAll(async () => { await d?.stop(); }, 60_000);

test("a revised shared decision invalidates only its dependents, flat and delegated", async () => {
  for (const shape of ["flat", "delegated"] as const) {
    const r = await scenario(d, { shape, consumers: 4, leads: 2 });
    invariants(r);
    expect(r.correctness).toMatchObject({ staleAcceptances: 0, duplicateAcceptances: 0, missedWork: 0, invalidated: 4, keptIndependent: 4 });
    expect(r.consumerSubmissions).toBe(20);
    expect(r.cost.boardCalls).toBe(Object.values(r.cost.callsByAction).reduce((a, b) => a + b, 0));
    expect(r.events.taskChangedByAction.revise).toBe(1);
  }
}, 60_000);

test("identical asks stay distinct and a replaced lead loses no pending decision", async () => {
  // The daemon restart leg runs in `bun evals/board-scale/run.ts --check` (a restart takes ~40 s here).
  const r = await recovery(d, { perLead: 2, restart: false });
  recoveryInvariants(r, { restarted: false });
  expect(r).toMatchObject({ lostDecisions: 0, duplicateDecisions: 0, transfer: { formerOwnerDecisions: 0 } });
}, 60_000);
