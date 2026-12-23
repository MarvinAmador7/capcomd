import assert from "node:assert/strict";
import { Refused, type Daemon } from "./daemon";

// One publisher outcome (a shared decision with publishTo) consumed by N
// consumer tasks that pin it with `task need ... decision`. Every consumer has
// three outcomes:
//   use   depends on the decision (pinned), accepted once per decision revision
//   own   independent, its first submission is rejected once, then accepted
//   docs  independent, submitted and accepted while the decision is being revised
// That is 5 submissions per consumer (100 for 20 consumers). The decision is
// revised after it was accepted and used, so every `use` loses its acceptance
// and is redone, while `own` keeps its acceptance and `docs` progresses.
//
// Every call is a real board call by a named principal on a private daemon.
// The review policy above is fixed in this script: no model, no simulated
// agent output. It measures the board, never a live team.

export type Shape = "flat" | "delegated";
export type Options = { shape: Shape; consumers: number; leads?: number };
type Item = { outcome: string; revision: number; actions: string[]; need?: string; offer?: string; submission?: string };
type Page = { tasks: { taskId: string; decisions?: { items: Item[]; more: boolean } }[]; cursor: number; more: boolean };
type HistoryEvent = { id: string; cursor: number; by?: string; action: string; data: Record<string, any> };

const POLICY = "wrk-policy", OUTPUT = POLICY + ".rule", PUBLISHER = "agt-pub";
const LEASE = 3_600_000;
const pad = (i: number) => String(i + 1).padStart(2, "0");

export async function scenario(d: Daemon, o: Options) {
  const n = o.consumers, leads = o.shape === "flat" ? 1 : o.leads ?? 4;
  assert(Number.isInteger(n) && n >= 1 && n <= 60, "Use 1 to 60 consumers");
  assert(Number.isInteger(leads) && leads >= 1 && leads <= n, "Use 1 to N leads");
  const run = await d.newRun(`board-scale-${o.shape}-${n}-${Date.now()}`);
  const owners = o.shape === "flat" ? ["agt-owner"] : Array.from({ length: leads }, (_, i) => "agt-lead-" + (i + 1));
  const consumers = Array.from({ length: n }, (_, i) => ({
    task: "wrk-c-" + pad(i), worker: "agt-w-" + pad(i),
    // Delegated: contiguous blocks of consumer tasks per lead (4 x 5 for 20).
    owner: owners[Math.floor(i * owners.length / n)]!, epoch: 0,
  }));
  const calls = new Map<string, number>(); // client-side tally per action, checked against task stats
  const refusals: Record<string, number> = {};
  let key = 0;
  async function call(who: string, action: string, task?: string, data: object = {}) {
    const result = await d.call(run, who, action, task, data, `${who}-${action}-${++key}`);
    calls.set(action, (calls.get(action) ?? 0) + 1);
    return result;
  }
  /** An attempt the board must refuse. Refused calls count in no effort metric. */
  async function refused(name: string, who: string, action: string, task: string, data: object) {
    try { await d.call(run, who, action, task, data, `${who}-probe-${++key}`); } catch (e) {
      if (!(e instanceof Refused)) throw e;
      refusals[name] = (refusals[name] ?? 0) + 1;
      return e.code;
    }
    throw new Error(`The board accepted a ${name} probe on ${task}`);
  }

  let publisherRevision = 1;
  const pins = new Map<string, number>(); // need ID -> decision revision it pins
  const rejectedOnce = new Set<string>();
  const acceptedHere = new Map<string, string>(); // task.outcome@revision -> submission this script accepted

  // Owner round: one decision queue, from zero, page by page, acting on each item.
  async function drain(owner: string) {
    let since = 0, more = true;
    while (more) {
      const page = await call(owner, "work", undefined, { next: "decision", brief: true, since }) as unknown as Page;
      for (const t of page.tasks) {
        assert(!t.decisions?.more, "A consumer task never has more than six pending decisions here");
        for (const item of t.decisions?.items ?? []) await decide(owner, t.taskId, item);
      }
      since = page.cursor;
      more = page.more;
    }
  }
  async function decide(owner: string, task: string, item: Item) {
    const at = { outcome: item.outcome, revision: item.revision };
    if (item.submission && item.actions.includes("accept")) {
      if (item.outcome === "own" && !rejectedOnce.has(task)) {
        rejectedOnce.add(task);
        await call(owner, "reject", task, { ...at, submission: item.submission, reason: "Fixture policy: the first own draft is sent back" });
      } else {
        await call(owner, "accept", task, { ...at, submission: item.submission, reason: "Fixture policy: reviewed" });
        acceptedHere.set(`${task}.${item.outcome}@${item.revision}`, item.submission);
      }
    } else if (item.need && item.offer && item.actions.includes("resolve")) {
      await call(owner, "resolve", task, { ...at, need: item.need, offer: item.offer });
    } else if (item.need && pins.has(item.need) && pins.get(item.need) !== publisherRevision) {
      // A revision turned the old pin into a local question addressed to this owner (the queue offers
      // only "respond" for it). Withdraw it, as documented, and pin the new revision.
      await call(owner, "withdraw", task, { ...at, need: item.need, reason: "The shared decision was revised" });
      await pin(owner, task, item.revision);
    } else throw new Error(`Unexpected decision on ${task}: ${JSON.stringify(item)}`);
  }
  async function pin(owner: string, task: string, revision: number) {
    const { need } = await call(owner, "need", task, {
      outcome: "use", revision, ask: "Which rule should this consumer apply?",
      decision: { output: OUTPUT, revision: publisherRevision },
    });
    pins.set(need, publisherRevision);
  }
  // Worker round: one read of its own submit drafts, then each ready submission.
  async function work(c: (typeof consumers)[number], hold: Set<string>) {
    const page = await call(c.worker, "work", undefined, { next: "submit" });
    for (const t of page.tasks as { taskId: string; outcomes: { id: string; revision: number; submit?: { data: Record<string, unknown> | null } }[] }[]) {
      assert.equal(t.taskId, c.task);
      for (const out of t.outcomes) {
        if (!out.submit?.data || hold.has(out.id)) continue;
        await call(c.worker, "submit", c.task, { ...out.submit.data, epoch: c.epoch, artifact: `${out.id}-r${out.revision}-${c.worker}.md` });
      }
    }
  }
  const all = <T>(xs: T[], f: (x: T) => Promise<unknown>) => Promise.all(xs.map(f));
  const ownersRound = () => all(owners, drain);
  const workersRound = (hold = new Set<string>()) => all(consumers, c => work(c, hold));
  async function publish(text: string) {
    const lease = await call(PUBLISHER, "take", undefined, { leaseMs: LEASE });
    assert.equal(lease.taskId, POLICY);
    await call(PUBLISHER, "submit", POLICY, { outcome: "rule", revision: publisherRevision, epoch: lease.epoch, artifact: `rule-r${publisherRevision}.md` });
    const page = await call("driver", "work", undefined, { next: "decision", brief: true }) as unknown as Page;
    const item = page.tasks.find(t => t.taskId === POLICY)!.decisions!.items[0]!;
    await call("driver", "accept", POLICY, { outcome: "rule", revision: item.revision, submission: item.submission, reason: "Fixture policy: reviewed", ruling: text });
  }
  // State snapshots for the audit. They are board reads too: their cost is measured as a
  // task stats delta and taken out of the protocol's cost, and their time out of wallMs.
  const audit = { calls: 0, boardBytes: 0, ms: 0 };
  const effortNow = async () => (await d.call(run, "driver", "stats", undefined, { scope: "run" })).effort as Record<string, number>;
  async function shows() {
    const t = performance.now(), was = await effortNow();
    const snapshot = new Map(await Promise.all(consumers.map(async c =>
      [c.task, (await d.call(run, "driver", "show", c.task)).task.outcomes as { id: string; revision: number; state: string }[]] as const)));
    const now = await effortNow();
    audit.calls += now.calls! - was.calls!;
    audit.boardBytes += now.boardBytes! - was.boardBytes!;
    audit.ms += performance.now() - t;
    mark += performance.now() - t;
    return snapshot;
  }

  const started = performance.now();
  const phases: Record<string, number> = {};
  let mark = started;
  const phase = (name: string) => { const now = performance.now(); phases[name] = Math.round(now - mark); mark = now; };
  let probeMs = 0;

  // 1. Plans: the driver owns the publisher; each owner plans and pins its own consumer tasks.
  await call("driver", "plan", undefined, { version: 2, tasks: [{ task: POLICY, title: "Shared rule", workers: [PUBLISHER],
    outcomes: [{ id: "rule", expect: "Pick the rule every consumer applies", publishTo: owners }] }] });
  await all(owners, owner => call(owner, "plan", undefined, { version: 2, tasks: consumers.filter(c => c.owner === owner).map(c => ({
    task: c.task, title: "Consumer " + c.task, workers: [c.worker], outcomes: [
      { id: "use", expect: "Apply the shared rule" }, { id: "own", expect: "Independent change" }, { id: "docs", expect: "Independent notes" },
    ] })) }));
  await all(consumers, c => pin(c.owner, c.task, 1));
  await all(consumers, async c => {
    const lease = await call(c.worker, "take", undefined, { leaseMs: LEASE });
    assert.equal(lease.taskId, c.task);
    c.epoch = lease.epoch;
  });
  phase("plan");

  // 2. The decision is proposed, accepted with a ruling and delivered to every pin.
  await publish("Rule r1: group by event time in UTC");
  await ownersRound(); // resolve the delivered ruling
  phase("publish");

  // 3. Use and own: submit, review (own is sent back once), repair, accept.
  // Docs is held back until the revision, so each task and its lease stay live.
  const held = new Set(["docs"]);
  await workersRound(held);
  await ownersRound(); // accept use, reject own
  await workersRound(held); // repair own
  await ownersRound(); // accept own
  phase("consume");
  const before = await shows();

  // 4. Revise the accepted decision.
  await call("driver", "revise", POLICY, { outcome: "rule", revision: 1, reason: "The rule changed after review",
    replacement: { id: "rule", expect: "Pick the rule every consumer applies, revised", publishTo: owners } });
  publisherRevision = 2;
  phase("revise");
  const after = await shows();
  {
    const t = performance.now();
    // The obsolete acceptance can never be recorded again: neither at the old revision nor carried to the new one.
    await all(consumers, async c => {
      const old = acceptedHere.get(c.task + ".use@1")!;
      await refused("staleRevision", c.owner, "accept", c.task, { outcome: "use", revision: 1, submission: old, reason: "stale" });
      await refused("staleSubmission", c.owner, "accept", c.task, { outcome: "use", revision: 2, submission: old, reason: "stale" });
    });
    probeMs += performance.now() - t;
    mark += performance.now() - t;
  }

  // 5. While the new revision is pending, independent outcomes progress and owners re-pin.
  await workersRound(); // docs
  await ownersRound(); // accept docs, withdraw stale questions, pin revision 2
  phase("independent");

  // 6. The new revision is accepted and delivered; dependents are redone.
  await publish("Rule r2: group by event time in UTC, keep ingestion time separately");
  await ownersRound(); // resolve
  await workersRound(); // use r2
  await ownersRound(); // accept
  phase("redo");
  const wallMs = Math.round(performance.now() - started - probeMs - audit.ms);
  {
    const t = performance.now();
    await all(consumers, async c => {
      const submission = acceptedHere.get(c.task + ".use@2")!;
      await refused("duplicate", c.owner, "accept", c.task, { outcome: "use", revision: 2, submission, reason: "again" });
    });
    probeMs += performance.now() - t;
    mark += performance.now() - t;
  }

  const final = await shows();
  // Measurements. The history audit below reads after them and adds nothing to them.
  const stats = await d.call(run, "driver", "stats", undefined, { scope: "run" });
  const perPrincipal = Object.fromEntries(await Promise.all([...new Set(["driver", PUBLISHER, ...owners, ...consumers.map(c => c.worker)])]
    .map(async who => [who, (await d.call(run, who, "stats", undefined, {})).effort as Record<string, number>] as const)));
  const log = await d.events(run);

  // Audit from the board's own records.
  const records = await correctness();

  const eventsByType: Record<string, number> = {}, changes: Record<string, number> = {};
  for (const e of log) {
    eventsByType[e.type] = (eventsByType[e.type] ?? 0) + 1;
    if (e.type === "TASK_CHANGED") changes[String(e.data.action)] = (changes[String(e.data.action)] ?? 0) + 1;
  }
  const total = stats.effort as Record<string, number>;
  const effort: Record<string, number> = { ...total, calls: total.calls! - audit.calls, boardBytes: total.boardBytes! - audit.boardBytes };
  const tally = [...calls.values()].reduce((a, b) => a + b, 0);
  assert.equal(effort.calls, tally, "task stats must count exactly the successful board calls this script made");
  const useful = (changes.accept ?? 0) + (changes.reject ?? 0) + (changes.resolve ?? 0);
  const busiest = owners.map(who => ({ who, calls: perPrincipal[who]!.calls!, boardBytes: perPrincipal[who]!.boardBytes! }))
    .sort((a, b) => b.calls - a.calls)[0]!;
  const consumerSubmissions = consumers.reduce((sum, c) => sum + records.submissions.get(c.task)!, 0);

  const invalidated = consumers.filter(c => {
    const was = before.get(c.task)!, now = after.get(c.task)!;
    const use0 = was.find(x => x.id === "use")!, use1 = now.find(x => x.id === "use")!;
    return use0.state === "accepted" && use1.state !== "accepted" && use1.revision === use0.revision + 1;
  }).length;
  const keptIndependent = consumers.filter(c => {
    const was = before.get(c.task)!.find(x => x.id === "own")!, now = after.get(c.task)!.find(x => x.id === "own")!;
    return was.state === "accepted" && now.state === "accepted" && was.revision === now.revision;
  }).length;
  const done = consumers.filter(c => final.get(c.task)!.every(x => x.state === "accepted")).length;

  return {
    shape: o.shape, consumers: n, owners: owners.length, consumerSubmissions,
    publisherSubmissions: records.publisherSubmissions,
    correctness: {
      staleAcceptances: records.stale, duplicateAcceptances: records.duplicates, missedWork: records.missed,
      invalidated, keptIndependent, redone: records.redone, progressedDuringRevision: records.progressed,
      consumersDone: done, refusedProbes: refusals,
    },
    cost: {
      boardCalls: effort.calls, boardBytes: effort.boardBytes, auditReads: { calls: audit.calls, boardBytes: audit.boardBytes }, wallMs, probeMs: Math.round(probeMs), phasesMs: phases,
      callsByAction: Object.fromEntries([...calls].sort()),
      perAccepted: { calls: round(effort.calls! / effort.accepted!), boardBytes: round(effort.boardBytes! / effort.accepted!) },
      perConsumerSubmission: { calls: round(effort.calls! / consumerSubmissions), boardBytes: round(effort.boardBytes! / consumerSubmissions) },
      busiestOwner: { who: busiest.who, calls: busiest.calls, boardBytes: busiest.boardBytes },
    },
    decisions: {
      useful, usefulPerCall: round(useful / effort.calls!), accepted: effort.accepted, rejections: effort.rejections,
      submissions: effort.submissions, closedNeeds: effort.closedNeeds,
    },
    events: { total: log.length, byType: sortKeys(eventsByType), taskChangedByAction: sortKeys(changes) },
  };

  async function history(who: string, task: string) {
    const out: HistoryEvent[] = [];
    let since = 0, more = true;
    while (more) {
      const page = await d.call(run, who, "history", task, { since, limit: 50 });
      out.push(...page.events as HistoryEvent[]);
      since = page.cursor;
      more = page.more;
    }
    return out;
  }
  async function correctness() {
    // Publisher revisions over the scope's sequence, and which revision each ruling (offer) answered.
    const pub = await history("driver", POLICY);
    const revisedAt = pub.filter(e => e.action === "revise").map(e => e.cursor);
    const revisionAt = (cursor: number) => 1 + revisedAt.filter(at => at < cursor).length;
    const rulingRevision = new Map(pub.filter(e => e.action === "accept").map(e => [e.id, Number(e.data.revision)]));
    const finalRevision = 1 + revisedAt.length;
    let stale = 0, duplicates = 0, missed = 0, redone = 0, progressed = 0;
    const submissions = new Map<string, number>();
    const publishedAt = pub.filter(e => e.action === "accept").map(e => e.cursor);
    for (const c of consumers) {
      const h = await history(c.owner, c.task);
      submissions.set(c.task, h.filter(e => e.action === "submit").length);
      const seen = new Map<string, number>();
      const resolved = new Map<number, number | null>(); // use revision -> decision revision its pin resolved
      const usedBy = new Map<string, number | null>(); // use submission -> decision revision it was made under
      const accepts: { revision: number; cursor: number }[] = [];
      for (const e of h) {
        const out = e.data.outcome;
        if (e.action === "resolve" && out === "use") resolved.set(e.data.revision, rulingRevision.get(e.data.offer) ?? null);
        if (e.action === "submit" && out === "use") usedBy.set(e.id, resolved.get(e.data.revision) ?? null);
        if (e.action !== "accept") continue;
        const k = out + "@" + e.data.revision;
        seen.set(k, (seen.get(k) ?? 0) + 1);
        if (out === "use") {
          const used = usedBy.get(e.data.submission);
          if (used === undefined || used === null || used !== revisionAt(e.cursor)) stale++;
          accepts.push({ revision: used ?? 0, cursor: e.cursor });
        }
        if (out === "docs" && e.cursor > revisedAt[0]! && e.cursor < publishedAt.at(-1)!) progressed++;
      }
      for (const count of seen.values()) duplicates += count - 1;
      const last = accepts.at(-1);
      if (!last || last.revision !== finalRevision) missed++;
      if (accepts.some(a => a.revision === 1) && last?.revision === finalRevision && finalRevision > 1) redone++;
    }
    return { stale, duplicates, missed, redone, progressed, submissions, publisherSubmissions: pub.filter(e => e.action === "submit").length };
  }
}
const round = (x: number) => Math.round(x * 100) / 100;
const sortKeys = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
export type Report = Awaited<ReturnType<typeof scenario>>;
