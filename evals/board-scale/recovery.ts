import assert from "node:assert/strict";
import { Refused, type Daemon } from "./daemon";

// The recovery case, separate from the scale workload (scenario.ts) so that one
// stays comparable. Delegated: two leads, three consumer tasks each, the same
// shared decision. On that board:
//   1. two unrelated needs carry the identical ask text and the identical
//      idempotency key (from two different workers) and must stay distinct;
//   2. one lead is replaced mid-run by a real agent record (spawn --no-start)
//      through `task transfer`, with reviews, a pin and a peer question pending;
//   3. the daemon is killed and restarted while the published ruling is
//      delivered but not yet resolved by any consumer, and one resolve is
//      retried with its key after the restart.
// Lost and duplicate decisions are then counted from task history.

type Item = { outcome: string; revision: number; actions: string[]; need?: string; offer?: string; offerCount?: number; submission?: string };
type Page = { tasks: { taskId: string; decisions?: { items: Item[]; more: boolean } }[]; cursor: number; more: boolean };
type HistoryEvent = { id: string; cursor: number; by?: string; action: string; data: Record<string, any> };

const POLICY = "wrk-policy", OUTPUT = POLICY + ".rule", PUBLISHER = "agt-pub", PEER = "agt-peer";
const ASK = "Which port should the service listen on?";
const LEASE = 3_600_000;

export async function recovery(d: Daemon, o: { perLead?: number; crash?: boolean; restart?: boolean } = {}) {
  const perLead = o.perLead ?? 3;
  const run = await d.newRun(`board-scale-recovery-${Date.now()}`);
  const successor = await d.spawnPending(run, "Replacement lead");
  const leads = ["agt-lead-1", "agt-lead-2"], gone = leads[1]!;
  const consumers = Array.from({ length: 2 * perLead }, (_, i) => ({
    task: "wrk-c-" + String(i + 1).padStart(2, "0"), worker: "agt-w-" + String(i + 1).padStart(2, "0"),
    owner: leads[Math.floor(i / perLead)]!, epoch: 0,
  }));
  // The two unrelated questions: the first task of each lead.
  const asking = [consumers[0]!, consumers[perLead]!];
  const owner = new Map(consumers.map(c => [c.task, c.owner]));
  const pins = new Map<string, number>();
  const refusals: Record<string, number> = {};
  let key = 0;
  const call = (who: string, action: string, task?: string, data: object = {}, k = `${who}-${action}-${++key}`) =>
    d.call(run, who, action, task, data, k);
  async function refused(name: string, who: string, action: string, task: string, data: object) {
    try { await call(who, action, task, data); } catch (e) {
      if (!(e instanceof Refused)) throw e;
      refusals[name] = (refusals[name] ?? 0) + 1;
      return;
    }
    throw new Error(`The board accepted a ${name} probe on ${task}`);
  }
  async function pin(who: string, task: string, revision = 1) {
    const { need } = await call(who, "need", task, { outcome: "use", revision, ask: "Which rule applies?", decision: { output: OUTPUT, revision: 1 } });
    pins.set(need, 1);
  }
  async function queue(who: string) {
    const items: { task: string; item: Item }[] = [];
    let since = 0, more = true;
    while (more) {
      const page = await call(who, "work", undefined, { next: "decision", brief: true, since }) as unknown as Page;
      for (const t of page.tasks) for (const item of t.decisions?.items ?? []) items.push({ task: t.taskId, item });
      since = page.cursor;
      more = page.more;
    }
    return items;
  }
  /** One owner round: review every submission, resolve delivered rulings, re-pin what a transfer unpinned. */
  async function drain(who: string, skip = new Set<string>()) {
    for (const { task, item } of await queue(who)) {
      const at = { outcome: item.outcome, revision: item.revision };
      if (item.submission && item.actions.includes("accept"))
        await call(who, "accept", task, { ...at, submission: item.submission, reason: "Fixture policy: reviewed" });
      else if (item.need && item.offer && item.actions.includes("resolve")) {
        if (!skip.has(item.need)) await call(who, "resolve", task, { ...at, need: item.need, offer: item.offer });
      } else if (item.need && pins.has(item.need)) {
        // The handoff turned the pending subscription into a local question. Subscribe again as the new owner.
        await call(who, "withdraw", task, { ...at, need: item.need, reason: "Owner changed: subscribe again" });
        pins.delete(item.need);
        await pin(who, task, item.revision);
      } else if (item.need && item.actions.includes("route")) {
        continue; // a peer question: the peer answers, the holder resolves
      } else throw new Error(`Unexpected decision on ${task}: ${JSON.stringify(item)}`);
    }
  }
  async function submitReady(c: (typeof consumers)[number], only?: string) {
    const page = await call(c.worker, "work", undefined, { next: "submit" });
    for (const t of page.tasks as any[]) for (const out of t.outcomes) {
      if (!out.submit?.data || (only && out.id !== only)) continue;
      await call(c.worker, "submit", c.task, { ...out.submit.data, epoch: c.epoch, artifact: `${out.id}-${c.worker}.md` });
    }
  }
  const all = <T>(xs: T[], f: (x: T) => Promise<unknown>) => Promise.all(xs.map(f));

  // Plans, pins and leases. The successor is named in publishTo from the start: a
  // shared decision never grants a new owner access by itself.
  await call("driver", "plan", undefined, { version: 2, tasks: [{ task: POLICY, title: "Shared rule", workers: [PUBLISHER],
    outcomes: [{ id: "rule", expect: "Pick the rule", publishTo: [...leads, successor] }] }] });
  for (const lead of leads) await call(lead, "plan", undefined, { version: 2, tasks: consumers.filter(c => c.owner === lead).map(c => ({
    task: c.task, title: "Consumer " + c.task, workers: [c.worker], peers: [PEER],
    outcomes: [{ id: "use", expect: "Apply the rule" }, { id: "own", expect: "Independent change" },
      ...(asking.includes(c) ? [{ id: "port", expect: "Listen on the agreed port" }] : [])],
  })) });
  await all(consumers, c => pin(c.owner, c.task));
  await all(consumers, async c => { c.epoch = (await call(c.worker, "take", undefined, { leaseMs: LEASE })).epoch; });

  // 1. Identical questions from two unrelated tasks, sent with the same key by two workers.
  const asked = await Promise.all(asking.map(c => call(c.worker, "need", c.task,
    { outcome: "port", revision: 1, epoch: c.epoch, ask: ASK, to: PEER }, "same-key")));
  assert.notEqual(asked[0]!.need, asked[1]!.need, "identical asks must open distinct needs");
  const offers = await Promise.all(asking.map((c, i) => call(PEER, "respond", c.task,
    { outcome: "port", revision: 1, need: asked[i]!.need, text: `Port ${8080 + i}` }, "answer-" + i)));
  assert.notEqual(offers[0]!.offer, offers[1]!.offer);
  // Neither need takes the other's offer.
  await refused("crossOffer", asking[0]!.worker, "resolve", asking[0]!.task,
    { outcome: "port", revision: 1, epoch: asking[0]!.epoch, need: asked[0]!.need, offer: offers[1]!.offer });

  // Work pending at the handoff: every own submission waits for review.
  await all(consumers, c => submitReady(c, "own"));
  const publisher = await call(PUBLISHER, "take", undefined, { leaseMs: LEASE });
  const proposal = await call(PUBLISHER, "submit", POLICY, { outcome: "rule", revision: 1, epoch: publisher.epoch, artifact: "rule.md" });

  // 2. Replace lead-2 with the real successor, one linked group at a time, driven by the planner.
  const pendingAtTransfer = (await queue(gone)).length;
  const transferred: string[] = [];
  for (const c of consumers.filter(c => c.owner === gone)) {
    let data: Record<string, unknown> = { to: successor, reason: "Lead replaced mid-run" };
    for (;;) {
      const step = await call("driver", "transfer", c.task, data);
      if (step.preview && step.next) { data = step.next.data; continue; }
      if (step.preview && step.confirm) { data = step.confirm.data; continue; }
      assert.equal(step.to, successor);
      transferred.push(c.task);
      break;
    }
    owner.set(c.task, successor);
    c.owner = successor;
  }
  const inherited = (await queue(successor)).length;
  await refused("formerOwner", gone, "accept", consumers[perLead]!.task, { outcome: "own", revision: 1, submission: "act-none", reason: "gone" });
  // The successor reviews what it inherited and re-subscribes.
  await drain(successor);
  await drain(leads[0]!);

  // 3. The ruling is accepted and delivered to every pin. Only lead-1 reads its queue (to resolve one pin
  // with a key); every other delivery is still unread and unresolved when the daemon is killed.
  const ruling = (await call("driver", "accept", POLICY, { outcome: "rule", revision: 1, submission: proposal.submission,
    reason: "Fixture policy: reviewed", ruling: "Rule r1" })).id as string;
  const retried = (await queue(leads[0]!)).find(x => x.item.offer)!;
  const retryArgs = { outcome: "use", revision: 1, need: retried.item.need, offer: retried.item.offer };
  const first = await call(leads[0]!, "resolve", retried.task, retryArgs, "resolve-before-restart");
  const beforeRestart = await pendingDeliveries();
  // A restart on existing data takes ~35-40 s on the loaded development Mac (a cold start ~10 s), so
  // the fast unit test skips it (restart: false); the eval run always does it.
  const restarted = o.restart === false ? null : await d.restart(o.crash ?? true);
  const afterRestart = await pendingDeliveries();
  // The owners' first read after the restart: each pending pin appears once, carrying exactly the ruling.
  const seen = new Map<string, number>();
  let deliveredOnce = 0;
  for (const who of new Set(owner.values())) for (const { item } of await queue(who)) {
    if (!item.need || !beforeRestart.has(item.need)) continue;
    seen.set(item.need, (seen.get(item.need) ?? 0) + 1);
    if (item.offer === ruling && item.offerCount === undefined) deliveredOnce++;
  }
  const listedTwice = [...seen.values()].filter(n => n > 1).length;
  const replay = await call(leads[0]!, "resolve", retried.task, retryArgs, "resolve-before-restart");
  const lostOnRestart = [...beforeRestart.keys()].filter(id => !afterRestart.has(id)).length;
  const appearedOnRestart = [...afterRestart.keys()].filter(id => !beforeRestart.has(id)).length;
  const changedOnRestart = [...beforeRestart].filter(([id, offers]) => afterRestart.get(id) !== offers).length;

  // Everyone finishes: resolve the ruling, submit, review.
  await all([leads[0]!, successor], who => drain(who));
  await all(consumers, c => submitReady(c));
  await all([leads[0]!, successor], who => drain(who));
  // The successor's board work was all done in its name: its agent record never started (and survived the restart).
  assert.equal((await d.agent(run, successor))?.status, "pending", "the replacement lead's record started or is gone");

  // Records.
  const histories = new Map(await Promise.all([POLICY, ...consumers.map(c => c.task)].map(async t => [t, await history(t)] as const)));
  let duplicateDecisions = 0, lostDecisions = 0, formerOwnerDecisions = 0;
  const lost: string[] = [];
  const transferAt = new Map<string, number>();
  for (const [task, h] of histories) {
    const decided = new Map<string, number>();
    const opened = new Map<string, string>(), closed = new Set<string>();
    for (const e of h) {
      if (e.action === "transfer") transferAt.set(task, e.cursor);
      if (e.action === "need") opened.set(e.id, `${task} need ${e.data.outcome}@${e.data.revision}`);
      if (e.action === "resolve" || e.action === "withdraw") {
        decided.set("need:" + e.data.need, (decided.get("need:" + e.data.need) ?? 0) + 1);
        closed.add(e.data.need);
      }
      if (e.action === "submit") opened.set(e.id, `${task} submit ${e.data.outcome}@${e.data.revision}`);
      if (e.action === "accept" || e.action === "reject") {
        decided.set("sub:" + e.data.submission, (decided.get("sub:" + e.data.submission) ?? 0) + 1);
        closed.add(e.data.submission);
        if (transferAt.has(task) && e.cursor > transferAt.get(task)! && e.by === gone) formerOwnerDecisions++;
      }
    }
    for (const n of decided.values()) duplicateDecisions += n - 1;
    for (const [id, what] of opened) if (!closed.has(id)) { lostDecisions++; lost.push(what); }
  }
  const identical = asking.map((c, i) => {
    const h = histories.get(c.task)!;
    const need = h.find(e => e.id === asked[i]!.need)!;
    const resolves = h.filter(e => e.action === "resolve" && e.data.need === asked[i]!.need);
    return { ask: need.data.ask as string, need: need.id, resolves: resolves.length, ownOffer: resolves.every(r => r.data.offer === offers[i]!.offer) };
  });
  const done = await Promise.all(consumers.map(async c => (await call("driver", "show", c.task)).task.status === "done"));
  return {
    consumers: consumers.length, leads: leads.length,
    identicalAsks: {
      sameText: identical[0]!.ask === identical[1]!.ask, distinctNeeds: identical[0]!.need !== identical[1]!.need,
      resolvedOnceByOwnOffer: identical.filter(x => x.resolves === 1 && x.ownOffer).length,
    },
    transfer: { tasks: transferred.length, pendingAtTransfer, inheritedPending: inherited, formerOwnerDecisions },
    restart: {
      pendingBefore: beforeRestart.size, pendingAfter: afterRestart.size, lost: lostOnRestart, appeared: appearedOnRestart,
      changed: changedOnRestart, deliveredOnce, listedTwice, resolvedByRuling: resolvedByRuling(),
      performed: !!restarted, crash: restarted?.crash ?? null,
      keyedRetryReplayed: replay.id === first.id, downMs: restarted?.downMs ?? null, upMs: restarted?.upMs ?? null,
    },
    lostDecisions, lost, duplicateDecisions, refusedProbes: refusals,
    consumersDone: done.filter(Boolean).length,
  };

  /** Pinned needs holding a delivered, unresolved ruling, read as stored (driver show, not an owner's queue): need -> offer IDs. */
  async function pendingDeliveries() {
    const pending = new Map<string, string>();
    for (const c of consumers) for (const out of (await call("driver", "show", c.task)).task.outcomes)
      for (const n of out.needs ?? []) if (n.decision && n.offers?.length && !n.resolution)
        pending.set(n.id, n.offers.map((x: { id: string }) => x.id).join(","));
    return pending;
  }
  /** Pins pending at the restart that history shows resolved exactly once, by the ruling. */
  function resolvedByRuling() {
    let n = 0;
    for (const need of beforeRestart.keys()) {
      const resolves = [...histories.values()].flat().filter(e => e.action === "resolve" && e.data.need === need);
      if (resolves.length === 1 && resolves[0]!.data.offer === ruling) n++;
    }
    return n;
  }
  async function history(task: string) {
    const out: HistoryEvent[] = [];
    let since = 0, more = true;
    while (more) {
      const page = await call("driver", "history", task, { since, limit: 50 });
      out.push(...page.events as HistoryEvent[]);
      since = page.cursor;
      more = page.more;
    }
    return out;
  }
}
export type RecoveryReport = Awaited<ReturnType<typeof recovery>>;
