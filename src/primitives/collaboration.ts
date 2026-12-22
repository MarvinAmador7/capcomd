// Task contracts are opt-in. A lease fences edits, an outcome revision identifies the
// agreement, and a scope cursor orders observations. None can stand in for another.
import { z } from "zod";
import { claimable, fence, findCycle, MAX_LEASE_MS, DEFAULT_LEASE_MS, type BoardTask } from "./board";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const task = z.string().regex(/^wrk-[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/);
const address = z.string().regex(/^wrk-[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}\.[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const line = z.string().trim().min(1).max(2048);
const principal = z.string().regex(/^(driver|agt-[a-zA-Z0-9_-]{1,80})$/);
const members = z.array(principal).max(64);
const snapshot = z.string().regex(/^[0-9a-f]{16}$/);
const revision = z.number().int().positive();
const epoch = revision;
const leaseMs = z.number().int().min(100).max(MAX_LEASE_MS).default(DEFAULT_LEASE_MS);
const pin = z.strictObject({ output: address, revision });
const handback = z.strictObject({
  output: address, check: id,
  decisions: z.array(pin).min(1).max(8).optional().describe("Published revisions the child must have resolved."),
});
const verify = z.strictObject({
  ref: line, check: id, target: line, cases: z.boolean().default(false),
  handbacks: z.array(handback).min(1).max(16)
    .refine(xs => new Set(xs.map(x => x.output)).size === xs.length, "Duplicate handback output")
    .optional().describe("Require these accepted child outputs and checks before fresh integration verification."),
});
const binding = pin.extend({ submission: id });
const requirement = z.strictObject({
  id,
  expect: line,
  requires: z.array(address).max(64).default([]),
  verify: verify.optional(),
  publishTo: members.min(1).optional().describe("Task owners who may attach this exact decision revision. Acceptance requires a public ruling."),
});
const plan = z.strictObject({
  task,
  title: line,
  workers: members.min(1),
  peers: members.default([]),
  after: z.array(task).max(64).default([]),
  outcomes: z.array(requirement).min(1).max(32),
});
const current = { task, outcome: id, revision };
const held = { ...current, epoch };
const reply = { ...current, need: id };
const page = { since: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(50).default(20) };
export const WORK_SCAN = 150;
export const nextAction = z.enum(["decision", "respond", "accept", "reject", "submit", "claim", "resolve", "route", "withdraw", "release", "assign", "wait"]);
export type NextAction = z.infer<typeof nextAction>;
// Project-defined labels, never instructions, command lines or credentials.
const distinctLabels = z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:+/-]{0,63}$/)).max(16)
  .refine(xs => new Set(xs).size === xs.length, "Duplicate labels");
const labels = distinctLabels.default([]);
const report = z.strictObject({
  capabilities: labels.describe("Capabilities you can use now."),
  unavailable: labels.describe("Explicitly unavailable. An omitted capability is unknown."),
  capacity: z.number().int().min(0).max(1024).optional().describe("Additional tasks you can take now. Zero means busy."),
  prefer: labels.describe("Work preferences, advisory only."),
  needs: labels.describe("Resources or decisions you need. Use task need for a specific outcome."),
}).refine(r => !r.capabilities.some(x => r.unavailable.includes(x)), "A capability cannot be both present and unavailable");
const matching = {
  capabilities: distinctLabels.min(1).describe("Distinct, case-sensitive required labels. Confirm any unknowns before assigning."),
  preferred: distinctLabels.optional().describe("Distinct optional labels to favor among otherwise equal workers. Keep separate from capabilities. Missing preferences never exclude a worker."),
  limit: z.number().int().min(1).max(10).default(3),
};
const separateLabels = (q: { capabilities: string[]; preferred?: string[] }) =>
  !q.preferred?.some(label => q.capabilities.includes(label));
export const WorkCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("plan"), version: z.literal(2), tasks: z.array(plan).min(1).max(100) }),
  z.strictObject({
    action: z.literal("work"),
    task: task.optional(),
    since: page.since,
    limit: z.number().int().min(1).max(WORK_SCAN).optional().describe("Default 20, or 150 in brief mode. Follow more even on empty pages."),
    brief: z.boolean().optional().describe("Return task IDs, titles and next actions. Use show for the selected task."),
    next: nextAction.optional().describe("Use decision for pending reviews, requests, offers or declines. Otherwise filter by an exact action. Resume with the same filter. At the earliest refreshAt (Unix ms), restart with since=0."),
  }),
  z.strictObject({ action: z.literal("take"), next: z.literal("claim").default("claim"), leaseMs })
    .describe("Atomically take the oldest claimable contract and return its current detail. Use a fresh key for each attempt."),
  z.strictObject({
    action: z.literal("advertise"),
    version: z.number().int().nonnegative().default(0).describe("Previous report version, initially 0. Read task roster to refresh."),
    report: report.nullable().describe("Replace your own report, or send null to withdraw it."),
    ttlMs: z.number().int().min(1000).max(3600000).default(300000),
  }).describe("Publish current capabilities and availability for your run. Retry the same write with the same key."),
  z.strictObject({
    action: z.literal("roster"),
    agent: principal.optional().describe("Look up one worker in your subtree."),
    after: principal.optional().describe("Resume from the previous roster page's after value."),
    limit: z.number().int().min(1).max(50).default(20),
  }).refine(q => !q.agent || !q.after, "Use agent or after, not both.")
    .describe("Read live workers, pinned profile skills and current self-reports. Follow after while more is true."),
  z.strictObject({
    action: z.literal("match"),
    task: task.optional().describe("Restrict to this contract's assigned workers within your visible roster."),
    ...matching,
    agent: principal.optional().describe("Only consider this worker. Never select a substitute."),
    rotateAfter: principal.optional().describe("Break ties starting after the last worker chosen, wrapping by ID."),
    exclude: members.default([]).describe("Skip these workers, for example after a failed start."),
  }).refine(separateLabels, "Keep preferred labels separate from capabilities.")
    .describe("Read a shortlist by reported capabilities. Unknowns need confirmation. Use roster for full evidence. No claim or assignment."),
  z.strictObject({ action: z.literal("options"), task, outcome: id, ...matching })
    .refine(separateLabels, "Keep preferred labels separate from capabilities.")
    .describe("Owner only. After rejection, compare the previous worker, alternatives, scoped input and escalation. Read only. Assignment affects the whole task."),
  z.strictObject({ action: z.literal("stats"), scope: z.enum(["self", "run"]).optional() })
    .describe("Read your board effort and outcomes. Driver only: scope=run includes team totals and verification repeats."),
  z.strictObject({ action: z.literal("recover"), task, outcome: id.optional(), vfy: id.optional() })
    .refine(q => !!(q.outcome || q.vfy), "Supply outcome or vfy.")
    .meta({
      anyOf: [{ required: ["outcome"] }, { required: ["vfy"] }],
      description: "Owner only. Supply outcome for its latest check, vfy for an exact pending match, or both. On select_outcome choose an outcome explicitly.",
    }),
  z.strictObject({ action: z.literal("history"), task, ...page }),
  z.strictObject({ action: z.literal("show"), task }),
  z.strictObject({
    action: z.literal("wait"),
    task: task.optional(),
    next: nextAction.optional().describe("Wait for current availability, including decision for any pending board decision. Omit the task ID and since."),
    since: page.since,
    timeoutMs: z.number().int().min(1).max(90000).default(30000)
      .describe("Blocking default 30 seconds. An action wait with wake=true and no explicit timeout uses the configured wake horizon."),
  }).refine((v) => v.next ? !v.task && !v.since : !!v.task, "Use a task ID with since, or next alone.")
    .describe("Supply a task ID and cursor for a change, or next alone for current action availability."),
  z.strictObject({ action: z.literal("claim"), task, leaseMs }),
  z.strictObject({ action: z.literal("renew"), task, epoch, leaseMs }),
  z.strictObject({ action: z.literal("release"), task, epoch }),
  z.strictObject({
    action: z.literal("transfer"), task, to: principal, reason: line,
    page: z.strictObject({ offset: z.number().int().positive(), snapshot }).optional(),
    confirm: snapshot.optional(),
  }).refine(c => !(c.page && c.confirm), "Use next.data or confirm.data separately")
    .describe("Owner or driver: preview linked tasks with to and reason. Follow next.data, then send confirm.data to transfer ownership."),
  z.strictObject({ action: z.literal("assign"), task, version: revision, workers: members.min(1), peers: members.default([]) }),
  z.strictObject({ action: z.literal("checkpoint"), task, epoch, note: line, artifact: line.optional() }),
  z.strictObject({
    action: z.literal("need"),
    ...current,
    epoch: epoch.optional().describe("Required for ordinary needs. Only the owner can attach a published decision."),
    decision: pin.optional()
      .describe("Bind a local need to one published output revision, without to or source."),
    ask: line,
    to: principal.optional(),
    source: address.optional(),
    alternatives: z.array(line).max(8).optional(),
  }).refine(v => v.decision ? !v.to && !v.source && !v.epoch : !!v.epoch,
    "Supply epoch for a worker need, or decision without epoch, to or source for an owner."),
  z.strictObject({ action: z.literal("route"), ...reply, to: principal }),
  z.strictObject({
    action: z.literal("respond"),
    ...reply,
    text: line,
    artifact: line.optional(),
    declined: z.boolean().default(false),
  }),
  z.strictObject({ action: z.literal("resolve"), ...reply, epoch: epoch.optional(), offer: id }),
  z.strictObject({ action: z.literal("withdraw"), ...reply, reason: line }),
  z
    .strictObject({
      action: z.literal("submit"),
      ...held,
      artifact: line,
      handbacks: z.array(binding).min(1).max(16).optional()
        .describe("Only for verify.handbacks. Supply each accepted output, revision and submission as its task owner."),
      repairOf: id.optional().describe("Copy from submit.data when the owner requested evidence. Identifies the rejected submission."),
      evidenceRef: line.optional().describe("Only when required by submit.required. Reference the evidence requested in rejection.evidenceRequest. This cannot replace verification."),
      inputs: z
        .array(id)
        .max(2048)
        .optional()
        .transform((ids) => ids ?? [])
        .describe(
          "Required for dependencies. Copy submit.data.inputs from this outcome in task work or task show. Use accepted submission IDs, never output names or verification IDs.",
        ),
      commit: z
        .string()
        .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
        .optional()
        .describe("Required for verified outcomes. Supply the full candidate Git commit."),
    })
    .describe("Read submit.required for the current data fields. Complete submit.data and pass the holder's epoch separately."),
  z
    .strictObject({
      action: z.literal("accept"),
      ...current,
      submission: id,
      ruling: line.max(512).optional().describe("Only for publishTo outcomes. This text is shared. No artifact, reason or proof is forwarded."),
      vfy: id.optional().describe("Required for verified outcomes. Use the matching verification ID only at acceptance."),
      reason: line.optional().describe("Required for decision-only outcomes. Omit vfy for those outcomes."),
    })
    .describe("The owner completes accept.data using accept.required from task work or task show."),
  z.strictObject({
    action: z.literal("reject"), ...current, submission: id,
    reason: line.describe("Give the worker a sanitized failure example and expected behavior. The board retains the rejected artifact reference and commit."),
    evidenceRequest: line.optional().describe("Ask for a specific evidence reference on the next submission. Verified outcomes also need a check started after this request."),
  }),
  z.strictObject({ action: z.literal("revise"), ...current, reason: line, replacement: requirement }),
]);
export type Command = z.infer<typeof WorkCommand>;
export type Plan = Extract<Command, { action: "plan" }>["tasks"][number];
export const workActions = WorkCommand.options.map((o) => o.shape.action.value);
export function boardSchema(verb?: string) {
  const entries = WorkCommand.options.filter((o) => !verb || o.shape.action.value === verb);
  const commands = entries.map((o) => z.toJSONSchema(o, { io: "input" }));
  // Preserve the normalized schemas for existing clients. A caller asking for a
  // single verb also gets the exact JSON object to build for --data / MCP data.
  const command = commands[0];
  if (!verb || !command) return { version: 2, commands };
  const properties = { ...command.properties };
  const outsideData = [];
  for (const [field, cli] of Object.entries({ action: "verb", task: "task ID", epoch: "--epoch", leaseMs: "--lease-ms" })) {
    if (!Object.hasOwn(properties, field)) continue;
    outsideData.push({ field, cli, required: command.required?.includes(field) ?? false });
    delete properties[field];
  }
  const required = command.required?.filter((k) => Object.hasOwn(properties, k));
  const dataSchema = {
    ...command,
    description: "Use this object for --data or MCP data. " + (command.description ?? ""),
    properties, required,
  };
  return { version: 2, outsideData, dataSchema, commands };
}
export const isWorkAction = (action: string, taskId?: string) =>
  (typeof taskId === "string" && taskId.startsWith("wrk-")) ||
  (workActions.includes(action as Command["action"]) && !["claim", "show", "renew", "release"].includes(action));
export type Receipt = {
  id: string;
  ref: string;
  target: string;
  check: string;
  commit: string;
  tree: string;
  targetSha: string;
  evidence: string;
  coverage: string;
  observed: number;
  started: number;
  handbackSubmission?: string;
};
// A derived receipt is safe to share with the parent task. Never embed the
// child's candidate, verification logs, private inputs or nested receipts.
export type Handback = z.infer<typeof binding> & {
  acceptedBy: string; vfy: string; check: string; commit: string; tree: string; targetSha: string; evidence: string;
  decisions?: Array<z.infer<typeof pin> & { offer: string }>;
};
type Offer = { id: string; by: string; text: string; artifact?: string; declined: boolean };
type Need = {
  decision?: { output: string; revision: number };
  openedAt?: number;
  id: string;
  by: string;
  ask: string;
  to: string;
  alternatives?: string[];
  source?: string;
  offers: Offer[];
  resolution?: { by: string; offer?: string; reason?: string };
};
type Candidate = {
  openedAt?: number;
  id: string;
  by: string;
  epoch: number;
  artifact: string;
  commit?: string;
  repair?: { submission: string; request: string; evidenceRef: string };
  resolutions: Array<{ need: string; offer?: string; by: string }>;
  inputs: Array<{ output: string; revision: number; submission: string }>;
  handbacks?: Handback[];
};
export type Outcome = Plan["outcomes"][number] & {
  revision: number;
  since: number;
  needs: Need[];
  candidate?: Candidate;
  accepted?: { by: string; reason?: string; receipt?: Receipt; ruling?: Offer };
  rejection?: {
    by: string; reason: string; submission: string;
    evidenceRequest?: string;
    // Older tasks have only the decision. Keep one bounded reference, never logs or a reusable proof.
    previous?: Pick<Candidate, "artifact" | "commit" | "by" | "epoch">;
  };
};
export interface Work extends BoardTask {
  owner: string;
  transferId?: string;
  workers: string[];
  peers: string[];
  outcomes: Outcome[];
  version: number;
  cursor: number;
  checkpoint?: { by: string; epoch: number; note: string; artifact?: string };
}
export type Board = Map<string, Work>;
export type Fail = (code: string, message: string) => never;
export const owns = (w: Work, who: string) => who === "driver" || w.owner === who;
export const member = (w: Work, who: string) => owns(w, who) || w.workers.includes(who);
export const addressed = (w: Work, who: string) => w.outcomes.some((o) => o.needs.some((n) => !n.resolution && n.to === who));
export const visible = (w: Work, who: string) => member(w, who) || addressed(w, who);
const ref = (w: Work, o: Outcome) => w.taskId + "." + o.id;
function output(board: Board, key: string) {
  const [taskId, id] = key.split(".");
  return board.get(taskId!)?.outcomes.find((o) => o.id === id);
}

export function sources(o: Outcome) {
  return [...new Set([...o.requires, ...o.needs.flatMap((n) => (n.source && !n.resolution?.reason ? [n.source] : []))])];
}
// Decision and handback references participate in cycle checks and invalidation but never
// in membership, private artifact hydration or transfer of ownership.
function publishedInputs(o: Outcome) {
  return [
    ...o.needs.flatMap(n => n.decision && !n.resolution?.reason ? [n.decision.output] : []),
    ...(o.candidate?.handbacks ?? []).map(h => h.output),
  ];
}
export function publishers(w: Work) {
  return new Set(w.outcomes.flatMap(publishedInputs).map(key => key.split(".")[0]!));
}
function graphInputs(o: Outcome) {
  return [...sources(o), ...publishedInputs(o)];
}
export function dependencies(w: Work) {
  return new Set([...(w.after ?? []), ...w.outcomes.flatMap(sources).map((key) => key.split(".")[0]!)]);
}
// A whole-task prerequisite consumes every outcome. A named or sourced
// requirement consumes just its own input, even on the same task.
export function* dependentOutputs(task: Work, source: string, key: string) {
  const all = task.after?.includes(source);
  for (const o of task.outcomes) if (all || graphInputs(o).includes(key)) yield ref(task, o);
}
function prerequisites(board: Board, w: Work) {
  return (w.after ?? []).flatMap((t) => board.get(t)!.outcomes.map((o) => t + "." + o.id));
}
function validatePlan(board: Board, fail: Fail, keys: Iterable<string>) {
  const graph = new Map<string, string[]>();
  for (const taskId of keys) {
    const w = board.get(taskId)!;
    for (const t of w.after ?? []) if (board.get(t)?.owner !== w.owner) fail("usage", "Unknown or unauthorized prerequisite " + t);
    const all = prerequisites(board, w);
    for (const o of w.outcomes) {
      const key = ref(w, o);
      if (graph.has(key)) fail("usage", "Duplicate outcome " + key);
      const links = sources(o);
      for (const k of links) checkSource(board, w, k, fail);
      graph.set(key, [...all, ...links]);
    }
  }
  const cycle = findCycle(graph);
  if (cycle) fail("cycle", "Circular dependency " + cycle.join(" → "));
}

function pending(board: Board, o: Outcome) {
  return [...o.needs.filter((n) => !n.resolution).map((n) => n.id), ...sources(o).filter((k) => !output(board, k)?.accepted)];
}
const blocked = (board: Board, w: Work) => (w.after ?? []).filter((t) => board.get(t)?.status !== "done");

// Read and write paths must agree on the exact set, including whole-task
// prerequisites and dynamic sources. Never infer what the worker consumed.
function submissionContract(board: Board, w: Work, o: Outcome) {
  const refs = new Set([...prerequisites(board, w), ...sources(o)]);
  const inputs = [...refs].map((key) => {
    const input = output(board, key)!;
    return { output: key, revision: input.revision, accepted: input.accepted ? input.candidate : undefined };
  });
  const bindings = inputs.flatMap(({ output, revision, accepted }) =>
    accepted ? [{ output, revision, submission: accepted.id }] : [],
  );
  const verified = !!o.verify;
  const required = ["outcome", "revision", "artifact"];
  if (inputs.length) required.push("inputs");
  if (verified) required.push("commit");
  if (o.verify?.handbacks) required.push("handbacks");
  if (o.rejection?.evidenceRequest) required.push("repairOf", "evidenceRef");
  return { inputs, required, verified, bindings: bindings.length === inputs.length ? bindings : null };
}

// A blocked outcome can describe its contract but must never advertise a
// partial set of IDs as a usable submission. Epoch is a separate CLI/MCP field.
function submissionDraft(contract: ReturnType<typeof submissionContract>, o: Outcome, waiting: boolean) {
  const { bindings, required } = contract;
  const data =
    waiting || !bindings
      ? null
      : {
          outcome: o.id,
          revision: o.revision,
          ...(o.rejection?.evidenceRequest ? { repairOf: o.rejection.submission } : {}),
          ...(bindings.length ? { inputs: bindings.map((x) => x.submission) } : {}),
        };
  return { required, data, ...(o.verify?.handbacks ? { handbacks: o.verify.handbacks } : {}) };
}

// One indexed action represents each pair of alternatives. Keep the actual
// verbs on the wire: "decision" is a filter, never a write or an authority.
export const decisionActions = ["respond", "accept", "resolve", "route"] as const;
function canReply(n: Need, who: string) {
  return !n.decision && n.to === who && !n.resolution && !n.offers.length;
}
function sourceReady(board: Board, n: Need) {
  return !n.source || !!output(board, n.source)?.accepted;
}
const declined = (n: Need) => n.offers.some(a => a.declined);

// Derive routing once. Discovery and filtering stop here, before building
// submission drafts, receipts, offers or request text for unselected tasks.
export function inspectWork(board: Board, w: Work, who: string, now: number) {
  const next = new Set<NextAction>();
  if (w.outcomes.some((o) => o.needs.some((n) => canReply(n, who)))) next.add("respond");
  if (!member(w, who)) {
    if (!next.size) next.add("wait");
    return { next: [...next] };
  }
  const waits = blocked(board, w);
  const canTake = w.workers.includes(who) && !waits.length && claimable(w, now).ok;

  const holder = w.status === "claimed" && w.holder === who;
  const owner = owns(w, who);
  const outcomes = w.outcomes.map((o) => {
    const holds = pending(board, o);
    const state = o.accepted
      ? "accepted"
      : o.candidate
        ? "submitted"
        : holds.length || waits.length
          ? "waiting"
          : o.rejection
            ? "repair"
            : "ready";
    if (state === "submitted" && owner) {
      next.add("accept");
      next.add("reject");
    }
    if (state === "ready" || state === "repair") {
      if (holder) next.add("submit");
      else if (canTake) next.add("claim");
    }
    for (const n of o.needs)
      if (!n.resolution) {
        if (n.offers.some(a => !a.declined) && sourceReady(board, n)) {
          if (holder || owner) next.add("resolve");
          else if (canTake) next.add("claim");
        }
        if (owner && declined(n)) {
          next.add("route");
          next.add("withdraw");
        }
      }
    return { state, holds };
  });
  if (!next.size && w.status !== "done") {
    if (holder) next.add("release");
    if (owner && w.status === "open" && outcomes.some((o) => o.state === "ready" || o.state === "repair")) next.add("assign");
    next.add("wait");
  }
  return { next: [...next], info: { waits, canTake, owner, outcomes } };
}

// Only for selected rows. Count a need once even when it has several
// offers or several possible dispositions. A peer sees only its own requests.
export function decisionSummary(board: Board, w: Work, who: string) {
  const owner = owns(w, who);
  const holder = w.status === "claimed" && w.holder === who;
  const items: Array<{
    outcome: string; revision: number; actions: NextAction[]; openedAt: number | null;
    need?: string; offer?: string; offerCount?: number; submission?: string; required?: "vfy" | "reason"; rulingRequired?: true;
  }> = [];
  let count = 0, outcomes = 0, oldestAt: number | null = null;
  function add(item: typeof items[number]) {
    count++;
    if (item.openedAt !== null) oldestAt = Math.min(oldestAt ?? Infinity, item.openedAt);
    if (items.length < 6) items.push(item);
  }
  for (const o of w.outcomes) {
    const before = count;
    const ref = { outcome: o.id, revision: o.revision };
    if (owner && o.candidate && !o.accepted) {
      add({ ...ref, actions: ["accept", "reject"], submission: o.candidate.id,
        required: o.verify ? "vfy" : "reason", ...(o.publishTo ? { rulingRequired: true as const } : {}), openedAt: o.candidate.openedAt ?? null });
    }
    for (const n of o.needs) {
      if (n.resolution) continue;
      const actions: NextAction[] = [];
      if (canReply(n, who)) actions.push("respond");
      // Never imply a preference when several valid offers compete.
      const offers = (holder || owner) && sourceReady(board, n) ? n.offers.filter(a => !a.declined) : [];
      if (offers.length) actions.push("resolve");
      if (owner && declined(n)) actions.push("route", "withdraw");
      if (actions.length) add({
        ...ref, actions, need: n.id, openedAt: n.openedAt ?? null,
        ...(offers.length === 1 ? { offer: offers[0]!.id } : offers.length ? { offerCount: offers.length } : {}),
      });
    }
    if (count !== before) outcomes++;
  }
  return { count, outcomes, oldestAt, items, more: count > items.length };
}

export function briefWork(w: Work, inspection: ReturnType<typeof inspectWork>) {
  return {
    taskId: w.taskId,
    cursor: w.cursor,
    next: inspection.next,
    ...(inspection.info && w.transferId ? { transferId: w.transferId } : {}),
    ...(inspection.info ? { title: w.title, status: w.status, ...(w.holder ? { leaseUntil: w.leaseUntil } : {}) } : {}),
  };
}

/** Only the addressed request crosses the boundary to a peer. No sibling checkpoint,
 * private conversation, unrelated artifact or worker capability travels with it. */
export function project(board: Board, w: Work, who: string, now: number, detail = false, inspection = inspectWork(board, w, who, now)) {
  const base = { taskId: w.taskId, version: w.version, cursor: w.cursor, untrusted: true };
  const requests = w.outcomes.flatMap((o) =>
    o.needs
      .filter((n) => !n.decision && n.to === who && !n.resolution)
      .map((n) => ({
        outcome: o.id,
        revision: o.revision,
        need: n.id,
        ask: n.ask,
        alternatives: n.alternatives,
        replies: n.offers.length,
      })),
  );
  const { next, info } = inspection;
  if (!info) return { ...base, requests, next };
  const { waits, canTake, owner } = info;
  const outcomes = w.outcomes.map((o, i) => {
    const { state, holds } = info.outcomes[i]!;
    const contract = detail || !o.candidate ? submissionContract(board, w, o) : undefined;
    const inputs = detail
      ? contract?.inputs.map(({ output, revision, accepted }) => ({
          output,
          revision,
          ...(accepted ? { artifact: accepted.artifact, submission: accepted.id } : {}),
        }))
      : undefined;
    const submit = contract && !o.candidate ? submissionDraft(contract, o, state === "waiting") : undefined;
    const accept =
      owner && o.candidate && !o.accepted
        ? {
            required: ["outcome", "revision", "submission", o.verify ? "vfy" : "reason", ...(o.publishTo ? ["ruling"] : [])],
            data: { outcome: o.id, revision: o.revision, submission: o.candidate.id },
          }
        : undefined;
    return {
      id: o.id,
      revision: o.revision,
      state,
      blockers: holds,
      inputs,
      submit,
      accept,
      offers: o.needs
        .filter((n) => !n.resolution)
        .flatMap((n) => n.offers.map((a) => ({ need: n.id, offer: a.id, declined: a.declined }))),
      submission: o.candidate?.id,
      evidence: o.accepted?.receipt?.evidence,
      ...(detail ? o : {}),
    };
  });
  return {
    ...base,
    next,
    owner: w.owner,
    ...(w.transferId ? { transferId: w.transferId } : {}),
    title: w.title,
    status: w.status,
    holder: w.holder,
    epoch: w.epoch,
    leaseUntil: w.leaseUntil,
    canTake,
    blockedBy: waits,
    requests,
    outcomes,
    ...(detail ? { workers: w.workers, peers: w.peers, checkpoint: w.checkpoint, after: w.after } : {}),
  };
}

// Shared by the read-only recovery projection and the final compare-and-swap.
// Only the write also checks the observed scope cursor and the selected ID.
export function proofProblems(
  contract: NonNullable<Outcome["verify"]>, commit: string | undefined, since: number,
  proof: Pick<Receipt, "check" | "target" | "ref" | "commit" | "started" | "coverage">,
) {
  const problems: string[] = [];
  if (contract.check !== proof.check || contract.target !== proof.target || contract.ref !== proof.ref)
    problems.push("contract_mismatch");
  if (commit !== proof.commit) problems.push("commit_mismatch");
  if (proof.started <= since) problems.push("stale_verification");
  if (contract.cases && proof.coverage !== "complete") problems.push("case_coverage_unknown");
  return problems;
}

// Storage supplies missing tasks on demand. The caller holds the run transaction
// throughout the walk. Only the contract determines which outcomes are connected.
export interface BoardReader {
  load(ids: Set<string>, ancestorsOf?: Work): Promise<void>;
  // Return each matching task once across the walk, even if multiple inputs match.
  consumers(ids: Set<string>): Promise<Work[]>;
}

function checkSource(board: Board, w: Work, key: string, fail: Fail) {
  const o = output(board, key);
  if (!o || board.get(key.split(".")[0]!)?.owner !== w.owner)
    return fail("usage", "Unknown or unauthorized output " + key);
  return o;
}

// The existing graph is acyclic. Adding a need can only close a path from
// its proposed source back to the requesting outcome. A bare task ID means
// every output of an "after" prerequisite. Expand those IDs only once.
async function checkNeed(
  board: Board, reader: BoardReader, w: Work, root: string, source: string, who: string, fail: Fail,
) {
  const taskId = source.split(".")[0]!;
  await reader.load(new Set([taskId]));
  const producer = board.get(taskId);
  if (!owns(w, who) && (!producer || producer.owner !== w.owner || !member(producer, who)))
    return fail("forbidden", "Ask the owner to declare this cross-task input");

  // Only the first edge is proposed by this caller. Ancestors may include
  // another owner's private inputs. Traverse them without projecting them.
  checkSource(board, w, source, fail);
  await checkCycle(board, reader, w, root, source, who, fail);
}

async function checkCycle(board: Board, reader: BoardReader, w: Work, root: string, source: string, who: string, fail: Fail) {
  const parent = new Map([[source, root]]);
  let layer = [source];
  while (layer.length) {
    const ids = new Set(layer.map(key => key.split(".")[0]!));
    await reader.load(ids, w);
    const next: string[] = [];
    const add = (key: string, from: string) => {
      if (!parent.has(key)) {
        parent.set(key, from);
        next.push(key);
      }
    };
    for (const key of layer) {
      if (key === root) {
        const path = [root];
        for (let p = parent.get(root)!; p !== root; p = parent.get(p)!) path.push(p);
        // Access to both ends does not imply access to every task between them.
        if (path.some(k => !member(board.get(k.split(".")[0]!)!, who)))
          return fail("cycle", "Circular dependency. Ask the owner to inspect the dependency path.");
        return fail("cycle", "Circular dependency " + [root, ...path.reverse()].join(" → "));
      }
      if (!key.includes(".")) {
        const task = board.get(key);
        if (!task) return fail("usage", "Missing prerequisite");
        for (const o of task.outcomes) add(ref(task, o), parent.get(key)!);
      } else {
        const o = output(board, key);
        if (!o) return fail("usage", "Missing input");
        const task = board.get(key.split(".")[0]!)!;
        for (const input of graphInputs(o)) add(input, key);
        for (const id of task.after ?? []) add(id, key);
      }
    }
    layer = next;
  }
}

// Revisions must visit every dependent, even beyond the recovery preview.
// Index each consumer once but retain its sibling links for later layers.
// A replacement can only close a cycle by naming one of these dependents.
async function revisionImpact(reader: BoardReader, board: Board, who: string, root: string, requires: string[], fail: Fail) {
  const parent = new Map([[root, root]]);
  const expanded = new Set<string>();
  const consumers = new Map<string, Work[]>();
  let layer = [root];
  while (layer.length) {
    const tasks = new Set<string>();
    for (const key of layer) {
      const id = key.split(".")[0]!;
      if (!expanded.has(id)) tasks.add(id);
    }
    if (tasks.size) {
      for (const task of await reader.consumers(tasks)) {
        for (const input of new Set([...dependencies(task), ...publishers(task)])) {
          const list = consumers.get(input);
          if (list) list.push(task);
          else consumers.set(input, [task]);
        }
      }
      // Preserve the prior cursor order across batches, including a task
      // discovered earlier via another input of a diamond.
      for (const id of tasks) {
        consumers.get(id)?.sort((a, b) => a.cursor - b.cursor);
        expanded.add(id);
      }
    }
    const next: string[] = [];
    for (const key of layer) {
      const id = key.split(".")[0]!;
      for (const task of consumers.get(id) ?? []) {
        for (const out of dependentOutputs(task, id, key)) {
          if (parent.has(out)) continue;
          parent.set(out, key);
          next.push(out);
        }
      }
    }
    layer = next;
  }
  for (const source of requires) {
    if (!parent.has(source)) continue;
    const path = [root];
    for (let key = source; key !== root; key = parent.get(key)!) path.push(key);
    if (path.some(k => !member(board.get(k.split(".")[0]!)!, who)))
      return fail("cycle", "Circular dependency. Check the proposed inputs.");
    return fail("cycle", "Circular dependency " + [...path, root].join(" → "));
  }
  return parent;
}

// The holder explicitly exports accepted receipts from tasks it owns. An
// accepted outcome cannot depend on the still-unsubmitted parent. Later
// revisions traverse these edges without joining the two ownership groups.
async function bindHandbacks(board: Board, reader: BoardReader, o: Outcome, who: string,
  pins: z.infer<typeof binding>[] | undefined, fail: Fail): Promise<Handback[]> {
  const expected = o.verify?.handbacks;
  const supplied = new Map(pins?.map(pin => [pin.output, pin]));
  if (!expected || expected.length !== pins?.length || supplied.size !== expected.length ||
      expected.some(h => !supplied.has(h.output)))
    return fail("usage", "Supply exactly the handbacks in submit.handbacks");
  await reader.load(new Set(expected.map(h => h.output.split(".")[0]!)));
  return expected.map(h => {
    const pin = supplied.get(h.output)!;
    const child = output(board, h.output);
    const receipt = child?.accepted?.receipt;
    if (board.get(h.output.split(".")[0]!)?.owner !== who || !child?.accepted || !receipt ||
        child.revision !== pin.revision || child.candidate?.id !== pin.submission || receipt.check !== h.check)
      return fail("conflict", "Each handback must match an accepted verified output you own and its required check");
    const decisions = h.decisions?.map(d => {
      const need = child.needs.find(n => n.decision?.output === d.output && n.decision.revision === d.revision && n.resolution?.offer);
      if (!need?.resolution?.offer) return fail("conflict", "The handback lacks a required shared decision revision");
      return { ...d, offer: need.resolution.offer };
    });
    return { ...pin, acceptedBy: child.accepted.by, vfy: receipt.id, check: receipt.check, commit: receipt.commit,
      tree: receipt.tree, targetSha: receipt.targetSha, evidence: receipt.evidence, ...(decisions ? { decisions } : {}) };
  });
}

export async function applyWork(
  board: Board,
  cmd: Command,
  who: string,
  id: string,
  cursor: number,
  now: number,
  fail: Fail,
  reader: BoardReader,
  proof?: Receipt,
) {
  const dirty = new Set<string>();
  const mark = (w: Work) => {
    dirty.add(w.taskId);
  };
  const finish = () => {
    // Consumers also get an event when an input becomes usable, even if its producer
    // still has other work. One event per affected task per transaction.
    if (cmd.action === "accept") {
      const done = board.get(cmd.task)!.status === "done";
      const accepted = cmd.task + "." + cmd.outcome;
      const publication = output(board, accepted)!;
      const ruling = publication.accepted?.ruling;
      for (const w of board.values())
        for (const o of w.outcomes) {
          if (ruling) for (const n of o.needs) {
            if (n.resolution || n.decision?.output !== accepted || n.decision.revision !== publication.revision) continue;
            n.offers = [ruling];
            mark(w);
          }
          if ((done && w.after?.includes(cmd.task)) || sources(o).includes(accepted)) {
            o.since = cursor;
            mark(w);
          }
        }
    }
    for (const key of dirty) {
      const w = board.get(key)!;
      w.version++;
      // Keep space for resolving requests, reassigning and accepting submissions.
      const cap = ["plan", "need", "respond"].includes(cmd.action) ? 72 : 112;
      // Reserve room for a 512-character ruling, even after JSON escaping.
      // An oversized subscriber must never veto the publisher's acceptance.
      const pendingOffers = w.outcomes.reduce((sum, o) =>
        sum + o.needs.filter(n => n.decision && !n.resolution && !n.offers.length).length, 0);
      if (Buffer.byteLength(JSON.stringify(w)) + 3584 * pendingOffers > cap * 1024) fail("too_large", "Task state too large. Reference artifacts by ID.");
    }
    return dirty;
  };
  if (cmd.action === "plan") {
    for (const p of cmd.tasks) {
      if (board.has(p.task)) fail("conflict", "Task already exists " + p.task);
      const w: Work = {
        taskId: p.task,
        title: p.title,
        after: p.after,
        owner: who,
        workers: p.workers,
        peers: p.peers,
        version: 0,
        cursor: 0,
        holder: null,
        epoch: 0,
        leaseUntil: 0,
        status: "open",
        data: null,
        result: null,
        outcomes: p.outcomes.map((o) => ({ ...o, revision: 1, since: cursor, needs: [] })),
      };
      board.set(p.task, w);
      mark(w);
    }
    // Existing tasks cannot reference a previously absent ID. Only the new
    // subgraph can form a cycle. Its external edges still require validation.
    validatePlan(board, fail, dirty);
    return finish();
  }
  if (!("task" in cmd) || !cmd.task) return fail("usage", "A task ID is required");
  const w = board.get(cmd.task);
  if (!w || !visible(w, who)) return fail("not_found", "Unknown task " + cmd.task);
  if (!member(w, who) && cmd.action !== "respond") fail("forbidden", "Respond only to your own requests");
  const owner = owns(w, who);
  const requireOwner = () => {
    if (!owner) fail("forbidden", "Only the task owner may make this decision");
  };
  const hold = (epoch?: number) => {
    const f = fence(w, who, epoch ?? -1);
    if (!f.ok) fail(f.code, f.why);
  };
  const ready = () => {
    if (blocked(board, w).length) fail("blocked", "Task prerequisites are pending");
  };
  mark(w);
  if (cmd.action === "claim") {
    if (!w.workers.includes(who)) fail("forbidden", "This task was assigned to another worker");
    ready();
    const take = claimable(w, now);
    if (!take.ok) fail("lease_held", take.why);
    w.holder = who;
    w.epoch++;
    w.leaseUntil = now + cmd.leaseMs;
    w.status = "claimed";
  } else if (cmd.action === "renew" || cmd.action === "release") {
    hold(cmd.epoch);
    if (cmd.action === "renew") w.leaseUntil = now + cmd.leaseMs;
    else {
      w.status = "open";
      w.holder = null;
      w.leaseUntil = 0;
    }
  } else if (cmd.action === "transfer") {
    requireOwner();
    // prepareTransfer has checked the exact connected set and recipient in this transaction.
    if (!cmd.confirm) return fail("usage", "Preview the transfer first");
    const from = w.owner;
    for (const linked of board.values()) {
      if (linked.owner !== from) return fail("conflict", "Linked tasks must share one owner");
      linked.owner = cmd.to;
      linked.transferId = id;
      for (const o of linked.outcomes)
        for (const n of o.needs)
          if (!n.resolution && n.to === from) {
            // Same semantics as route. Previous offers stay in history and
            // cannot be accepted as if they came from the new responder.
            n.to = cmd.to;
            if (n.decision && !n.offers.length) delete n.decision;
            if (!n.decision) n.offers = [];
          }
      mark(linked);
    }
  } else if (cmd.action === "assign") {
    requireOwner();
    if (cmd.version !== w.version) fail("conflict", "Stale task version");
    if (w.holder && !cmd.workers.includes(w.holder)) {
      w.epoch++;
      w.holder = null;
      w.leaseUntil = 0;
      w.status = "open";
    }
    w.workers = cmd.workers;
    w.peers = cmd.peers;
    for (const o of w.outcomes)
      for (const n of o.needs)
        if (!n.resolution && n.to !== w.owner && !w.peers.includes(n.to)) {
          n.to = w.owner;
          n.offers = [];
        }
  } else if (cmd.action === "checkpoint") {
    hold(cmd.epoch);
    w.checkpoint = { note: cmd.note, artifact: cmd.artifact, by: who, epoch: w.epoch };
  } else if ("revision" in cmd && "outcome" in cmd) {
    const o = w.outcomes.find((x) => x.id === cmd.outcome);
    if (!o) return fail("not_found", "Unknown outcome");
    if (cmd.revision !== o.revision) fail("conflict", "Outcome revision changed. Read the current task.");
    if (cmd.action === "revise") {
      requireOwner();
      if (cmd.replacement.id !== o.id) fail("usage", "A revision must preserve the outcome ID");
      const { requires } = cmd.replacement;
      await reader.load(new Set(requires.map(k => k.split(".")[0]!)));
      for (const input of requires) checkSource(board, w, input, fail);
      const affected = await revisionImpact(reader, board, who, ref(w, o), requires, fail);
      for (const key of affected.keys()) {
        const task = board.get(key.split(".")[0]!)!,
          prev = output(board, key)!;
        const spec = prev === o ? cmd.replacement : prev;
        task.outcomes[task.outcomes.indexOf(prev)] = {
          id: spec.id,
          expect: spec.expect,
          requires: spec.requires,
          verify: spec.verify,
          publishTo: spec.publishTo,
          needs:
            prev === o
              ? []
              : prev.needs.map((n) => {
                  if (n.resolution?.reason) return n;
                  if (n.decision && (affected.has(n.decision.output) || !n.resolution))
                    return { ...n, decision: undefined, to: task.owner, offers: [], resolution: undefined };
                  return n.source && affected.has(n.source) ? { ...n, offers: [], resolution: undefined } : n;
                }),
          revision: prev.revision + 1,
          since: cursor,
        };
        if (task.status === "done") task.status = "open";
        mark(task);
      }
    } else {
      if (o.accepted) fail("conflict", "Outcome already accepted. Revise it first.");
      if (cmd.action === "need") {
        if (cmd.decision) requireOwner();
        else hold(cmd.epoch);
        if (o.candidate) fail("conflict", "Submission is under review");
        const to = cmd.to ?? w.owner;
        if (to !== w.owner && !w.peers.includes(to)) fail("forbidden", "Ask the owner to route this request");
        if (cmd.source) await checkNeed(board, reader, w, ref(w, o), cmd.source, who, fail);
        const offers: Offer[] = [];
        if (cmd.decision) {
          const { output: key, revision } = cmd.decision;
          await reader.load(new Set([key.split(".")[0]!]));
          const shared = output(board, key);
          if (!shared || shared.revision !== revision || !shared.publishTo?.includes(w.owner))
            return fail("forbidden", "Unknown or unauthorized decision revision");
          if (o.needs.some(n => n.decision?.output === key && !n.resolution?.reason))
            return fail("conflict", "This decision is already attached");
          await checkCycle(board, reader, w, ref(w, o), key, who, fail);
          if (shared.accepted?.ruling) offers.push(shared.accepted.ruling);
        }
        o.needs.push({ id, openedAt: now, by: who, ask: cmd.ask, alternatives: cmd.alternatives,
          source: cmd.source, decision: cmd.decision, to, offers });
      } else if ("need" in cmd) {
        const n = o.needs.find((x) => x.id === cmd.need);
        if (!n || n.resolution) return fail("conflict", "Need is absent or already resolved");
        if (n.decision && (cmd.action === "respond" || cmd.action === "route"))
          return fail("forbidden", "Only a published ruling can answer a shared decision");
        if (cmd.action === "route") {
          requireOwner();
          if (cmd.to !== w.owner && !w.peers.includes(cmd.to)) fail("forbidden", "Add this peer to the task before routing");
          if (n.to !== cmd.to) n.offers = [];
          n.to = cmd.to;
        } else if (cmd.action === "respond") {
          if (n.to !== who) fail("forbidden", "Only the addressed responder may reply");
          n.offers.push({ id, by: who, text: cmd.text, artifact: cmd.artifact, declined: cmd.declined });
        } else if (cmd.action === "withdraw") {
          requireOwner();
          o.since = cursor;
          n.resolution = { by: who, reason: cmd.reason };
        } else {
          if (!owner) hold(cmd.epoch);
          const a = n.offers.find((x) => x.id === cmd.offer);
          if (!a || a.declined || (!n.decision && a.by !== n.to)) fail("conflict", "Choose a current, positive offer");
          if (n.source && !output(board, n.source)?.accepted) fail("blocked", "The requested source is not accepted");
          o.since = cursor;
          n.resolution = { by: who, offer: cmd.offer };
        }
      } else if (cmd.action === "submit") {
        hold(cmd.epoch);
        ready();
        if (o.candidate || pending(board, o).length) fail("conflict", "This outcome has a pending submission or unresolved input");
        const { bindings: inputs, verified } = submissionContract(board, w, o);
        if (verified && !cmd.commit) fail("usage", "A verified outcome needs the full candidate commit");
        const rejection = o.rejection;
        if (rejection?.evidenceRequest) {
          if (!cmd.evidenceRef) return fail("usage", "Supply evidenceRef for this outcome's rejection.evidenceRequest.");
          if (cmd.repairOf !== rejection.submission)
            return fail("conflict", "Repair request changed or missing. Copy repairOf from the current submit.data.");
        } else if (cmd.evidenceRef || cmd.repairOf) return fail("usage", "No evidence requested for this outcome. Omit evidenceRef and repairOf.");
        const supplied = new Set(cmd.inputs);
        if (!inputs || inputs.length !== cmd.inputs.length || inputs.some((x) => !supplied.has(x.submission)))
          return fail(
            "conflict",
            "Inputs changed or missing. Read task show and copy this outcome's submit.data.inputs after checking the artifacts.",
          );
        const resolutions = o.needs.map((n) => ({ need: n.id, by: n.resolution!.by, offer: n.resolution!.offer }));
        o.candidate = { id, openedAt: now, by: who, epoch: w.epoch, artifact: cmd.artifact, commit: cmd.commit, inputs, resolutions };
        const handbacks = o.verify?.handbacks || cmd.handbacks
          ? await bindHandbacks(board, reader, o, who, cmd.handbacks, fail)
          : undefined;
        if (handbacks) {
          o.candidate.handbacks = handbacks;
          // The assembled subject needs its own check after all inputs were pinned.
          o.since = cursor;
        }
        if (rejection?.evidenceRequest && cmd.evidenceRef)
          o.candidate.repair = { submission: rejection.submission, request: rejection.evidenceRequest, evidenceRef: cmd.evidenceRef };
        delete o.rejection;
      } else if (cmd.action === "accept" || cmd.action === "reject") {
        requireOwner();
        ready();
        const c = o.candidate;
        if (!c || cmd.submission !== c.id) return fail("conflict", "The submission changed or is missing");
        if (cmd.action === "reject") {
          o.rejection = {
            submission: c.id, reason: cmd.reason, by: who,
            previous: { artifact: c.artifact, commit: c.commit, by: c.by, epoch: c.epoch },
          };
          if (cmd.evidenceRequest) {
            o.rejection.evidenceRequest = cmd.evidenceRequest;
            // A prior check cannot attest to a new evidence request, even at the same commit.
            o.since = cursor;
          }
          delete o.candidate;
        } else {
          if (o.verify) {
            if (!proof || cmd.vfy !== proof.id || proof.observed !== cursor ||
                proofProblems(o.verify, c.commit, o.since, proof).length)
              fail("conflict", "Fresh verification of the assigned subject and check is required. Use task recover with the outcome and vfy to diagnose.");
          } else if (cmd.vfy || !cmd.reason) fail("usage", "An owner decision needs a reason and no verification ID");
          if (c.handbacks && proof?.handbackSubmission !== c.id)
            fail("conflict", "Verify the accepted handbacks against this integration submission");
          if (!!o.publishTo !== !!cmd.ruling)
            fail("usage", "Supply ruling exactly when this outcome declares publishTo");
          const ruling = cmd.ruling ? { id, by: who, text: cmd.ruling, declined: false } : undefined;
          o.accepted = { by: who, reason: cmd.reason, receipt: proof, ruling };
          if (w.outcomes.every((x) => x.accepted)) {
            w.status = "done";
            w.holder = null;
            w.leaseUntil = 0;
          }
        }
      }
    }
  } else return fail("usage", "Expected a board mutation");
  return finish();
}
