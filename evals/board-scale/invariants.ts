import assert from "node:assert/strict";
import type { RecoveryReport } from "./recovery";
import type { Report } from "./scenario";

/** The recovery case: nothing lost, nothing decided twice, from the board's records. */
export function recoveryInvariants(r: RecoveryReport, o: { restarted: boolean }) {
  assert.equal(r.restart.performed, o.restarted);
  assert.equal(r.lostDecisions, 0, "lost decisions");
  assert.equal(r.duplicateDecisions, 0, "duplicate decisions");
  assert.deepEqual(r.identicalAsks, { sameText: true, distinctNeeds: true, resolvedOnceByOwnOffer: 2 });
  assert.equal(r.transfer.formerOwnerDecisions, 0);
  assert(r.transfer.tasks > 0 && r.transfer.inheritedPending >= r.transfer.pendingAtTransfer && r.transfer.pendingAtTransfer > 0);
  assert.equal(r.restart.lost, 0, "decision items lost on restart");
  assert.equal(r.restart.appeared, 0);
  assert.equal(r.restart.changed, 0, "a pending delivery changed across the restart");
  assert.equal(r.restart.listedTwice, 0, "a pending delivery listed twice");
  assert.equal(r.restart.deliveredOnce, r.restart.pendingBefore, "each pending delivery arrives once, with the ruling");
  assert.equal(r.restart.resolvedByRuling, r.restart.pendingBefore, "each pending delivery is resolved once, by the ruling");
  assert(r.restart.pendingBefore >= r.consumers - 1, "the restart must happen with every delivery but one pending");
  assert.equal(r.restart.keyedRetryReplayed, true);
  assert.deepEqual(r.refusedProbes, { crossOffer: 1, formerOwner: 1 });
  assert.equal(r.consumersDone, r.consumers);
}

/** The invariants every run must hold, whatever its size. */
export function invariants(r: Report) {
  const c = r.correctness;
  assert.equal(c.staleAcceptances, 0, r.shape + ": stale acceptances");
  assert.equal(c.duplicateAcceptances, 0, r.shape + ": duplicate acceptances");
  assert.equal(c.missedWork, 0, r.shape + ": consumers that never re-accepted after the revision");
  assert.equal(c.invalidated, r.consumers, r.shape + ": every dependent acceptance is invalidated by the revision");
  assert.equal(c.keptIndependent, r.consumers, r.shape + ": independent acceptances survive the revision");
  assert.equal(c.redone, r.consumers, r.shape + ": every dependent is redone against the new revision");
  assert.equal(c.progressedDuringRevision, r.consumers, r.shape + ": independent outcomes progress while the decision is pending");
  assert.equal(c.consumersDone, r.consumers, r.shape + ": every consumer finishes");
  assert.equal(r.consumerSubmissions, 5 * r.consumers);
  assert.deepEqual(c.refusedProbes, { duplicate: r.consumers, staleRevision: r.consumers, staleSubmission: r.consumers });
}
