// harness.v1 shapes the hooks and primitives carry (spec §3). These mirror the daemon's zod schemas in
// src/api/contract.ts (Run, Agent, Approval) and the primitives' option types in src/primitives/ops.ts; the kernel's
// schemas stay the source of truth and test/shapes.test.ts asserts the mirrors are assignable from them.
import type { ContextSpec } from "./context-layer";

/** RFC 3339 UTC with exactly three millisecond digits (`src/api/envelope.ts` Timestamp). */
export type Timestamp = string;

/** Agent-written text. Clients and plugins render it as plain text; never derive an action from it (§11.5). */
export interface Untrusted { text: string; untrusted: true; by: string }

/** Who acts (ADR-018 §4 plus `viewer` and `plugin`, §3). */
export type Principal =
  | { kind: "operator"; clientId: string | null }
  | { kind: "driver"; clientId: string | null }
  | { kind: "agent"; agentId: string; runId: string }
  | { kind: "viewer"; clientId: string }
  | { kind: "plugin"; name: string; scopes: readonly ("read" | "steer" | "configure")[] };

export type Budget = Partial<Record<"usd" | "turns" | "wallSeconds", number>>;

export interface Run {
  id: string;
  projectId: string | null;
  label: string | null;
  state: string;
  goal: string | null;
  title: string | null;
  repo: string | null;
  createdAt: Timestamp | null;
}

export type AgentStatus = "pending" | "running" | "paused" | "done" | "failed" | "cancelled" | "handed-off";

export interface Agent {
  id: string;
  runId: string;
  parent: string | null;
  depth: number;
  profile: string | null;
  /** The version of its profile it was spawned with (ADR-024 §2.4), fixed at spawn; null without a profile. */
  profileVersion?: number | null;
  /** The layer its profile was found in at spawn; null without a profile. */
  profileSource?: "project" | "user" | "bundled" | "installed" | null;
  status: AgentStatus;
  text: string;
  task: string | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
  createdAt?: Timestamp | null;
  updatedAt: Timestamp | null;
}

/** The flat, validated agent spec pinned on an agent at spawn (`src/profiles/` AgentSpec, `pinSpec`). v2
 *  blocks (ADR-024) resolve to the same flat shape plus `profile`. */
export interface PinnedSpec {
  provider: string;
  auth: "apikey" | "subscription";
  model?: string;
  effort?: string;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
  egress?: string[];
  maxTurns?: number;
  maxBudgetUsd?: number;
  timeoutMs?: number;
  idleAfterMs?: number;
  stuckRepeats?: number;
  noChangeAfterMs?: number;
  checkpointEveryMs?: number;
  children?: { allowSpawn?: boolean; maxDepth?: number; maxChildren?: number; maxTotalDescendants?: number; allowedChildProfiles?: string[]; budgetShare?: number };
  /** ADR-024 `tools.mode` (§16.1): `orchestrate` agents route, plan, spawn and decide; they never edit files, run work
   *  commands or push a branch. The agent provider turns it into its CLI's tool lists; the kernel refuses a verify or
   *  merge of such an agent's own ref. Default `execute`. */
  toolMode?: "execute" | "orchestrate";
  /** ADR-024 `jobs` block (§16.2): the agent's background-job limits. */
  jobs?: { foregroundMs?: number; max?: number; afterTurnMs?: number };
  /** ADR-024 `tools.mcp` (its §7 step 8): MCP servers the agent's CLI starts in its sandbox, beside capcomd's own;
   *  `trusted` ones have their tools approved up front. */
  mcp?: Array<{ name: string; command: string[]; trust: "trusted" | "untrusted" }>;
  /** ADR-024 `sandbox.provider`: the sandbox its machine is made on, instead of the run's (or the daemon's). */
  sandboxProvider?: string;
  /** ADR-024 `sandbox.environment`: what its machine boots from there (`default`, `image`, or a build's name). */
  environment?: string;
  /** ADR-024 `sandbox.size`: its machine's size (`VmSpec.size`). */
  size?: { vcpu: 1 | 2 | 4 | 8 };
  /** ADR-024 `lifecycle.onStart|onEnd`: plugins that must be active for it; its `agent.changed` carries them (§6.6.8). */
  lifecycle?: { onStart: string[]; onEnd: string[] };
  /** ADR-025 §10 (ADR-024's `memory`, read as it): the context providers the router briefs the agent from, and their
   *  budgets. */
  context?: ContextSpec;
  profile?: { name: string; version: number; source: "project" | "user" | "bundled" | "installed" };
  /** ADR-024 `skills` (§7 step 5): the profile's skills, pinned at spawn by the sha256 of each SKILL.md; agent.preparing
   *  (§6.6.7) has their text in `prompt.skills`. */
  skills?: Array<Pick<AttachedSkill, "name" | "hash" | "source">>;
  /** ADR-024 `identity.persona`: the profile's persona, pinned at spawn by the sha256 of its text; agent.preparing
   *  (§6.6.7) has the text in `prompt.persona`. */
  persona?: Pick<AttachedPersona, "hash" | "source">;
  /** ADR-024 `harness.cliVersion`: the semver range its environment's agent CLI satisfied when it was spawned. */
  cliVersion?: string;
}

/** `question`: an agent asked and stopped until it is answered (capability agents.ask); its status becomes `answered`.
 *  `profile`: an agent proposed a profile (capability profiles.propose); approved is created, denied declined. */
export type ApprovalKind = "merge" | "budget" | "egress" | "secret" | "spawn_widen" | "custom" | "question" | "profile";
export type ApprovalStatus = "pending" | "approved" | "denied" | "expired" | "withdrawn" | "answered";

export interface Approval {
  approvalId: string;
  runId: string;
  agentId: string | null;
  kind: ApprovalKind;
  question: string;
  subject: Record<string, unknown>;
  status: ApprovalStatus;
  requestedAt: Timestamp;
  expiresAt: Timestamp | null;
}

/** harness.v1 Decision (`src/api/contract.ts`): `decidedBy` and `decidedAt` are null while pending. */
export interface Decision {
  approvalId: string;
  status: ApprovalStatus;
  decidedBy: { clientId: string; principal: string } | null;
  decidedAt: Timestamp | null;
  reason: string | null;
  /** A question's (capability agents.ask): the answer given, and whether it was the one the asker recommended. */
  answer?: string;
  recommended?: boolean;
  /** A created profile proposal's (capability profiles.propose): the profile, where it was written, whether the user changed it. */
  profile?: { name: string; place: "project" | "user"; edited: boolean };
}

/** A verification record (`vfy-…`; `src/primitives/ops.ts` VerifyOpts, finishedVerify). */
export interface Verification {
  vfyId: string;
  runId: string;
  ref: string;
  target: string;
  check: string | null;
  state: "running" | "passed" | "failed";
  /** The commit the checks ran on (the branch put on the target) and the target commit at that time. */
  tested: { sha: string; targetSha: string } | null;
  passed: boolean | null;
  reasons: string[];
  /** The verification layer's (ADR-030), all optional. `state` keeps its three values for old clients: a
   *  verification that could not tell is `failed` there and `inconclusive` here. */
  outcome?: "passed" | "passed_with_waiver" | "failed" | "inconclusive";
  /** One verdict per claim. */
  claims?: ClaimVerdict[];
  decision?: VerificationDecision;
  /** How many evidence records it has, and their size. */
  evidence?: { count: number; bytes: number };
}

// ── Verification layer (ADR-030): claims, evidence, verdicts. Mirrors of the zod schemas in `src/api/contract.ts`. ──

/** What a claim is about: a tree, not a branch name. */
export interface Subject {
  /** git tree hash of the tested tree (the agent's commit put on the target). */
  tree: string;
  /** The agent's commit. */
  commit: string;
  /** Tree of the target commit it was put on; null in a dry run. */
  baseTree: string | null;
  targetSha: string | null;
}

export type ClaimKind =
  | "checks_pass"            // a named operator check exits 0 on the subject
  | "fails_without_change"   // named tests fail on base + the change's tests, pass on the subject
  | "no_regression"          // tests that passed on base still pass on the subject
  | "tests_not_weakened"     // the diff does not remove, skip or loosen existing assertions
  | "scope_respected"        // the diff touches only paths the task allows
  | "behavior_observed"      // a named user-visible behavior was reached and observed on the built artifact
  | "accepted_by_judge"      // an independent model judged the change against the acceptance criteria
  | "accepted_by_person"     // a person approved
  | "premise_holds"          // a statement in the brief was confirmed against the repository
  | "merges_cleanly"         // the branch merges onto the current target with no conflict
  | "findings_addressed";    // every finding of the verification that rejected an earlier tree is answered

/** One statement about a subject that someone wants relied on. */
export interface Claim {
  /** "clm-" + first 16 hex of sha256(runId, subject.tree, kind, key). */
  claimId: string;
  kind: ClaimKind;
  /** Distinguishes claims of one kind: a check name, a test id list hash, a behavior id. */
  key: string;
  /** One line, at most 200 characters, written for a person. */
  statement: string;
  /** Who asked for the claim to be relied on; whether it is required is the policy's to say. */
  origin: "policy" | "task" | "agent" | "brief";
  /** Agent id for origin agent, brief or task; null for policy. */
  madeBy: string | null;
  /** Kind-specific. */
  params: Record<string, unknown>;
}

/** An evidence record's or a claim verdict's outcome. `fail` always means the product is wrong. (`Outcome` is the
 *  context layer's.) */
export type EvidenceOutcome = "pass" | "fail" | "inconclusive" | "not_run";

/** Why an outcome is `inconclusive` or `not_run`: required with those. */
export type Cause =
  | "environment"  // the place could not start the check (missing tool, deps did not install, load over the limit)
  | "unsupported_environment" // not_run only: the place lacks a capability the verifier needs
  | "infrastructure" // the verifier's own machinery failed part-way
  | "conflict"     // merges_cleanly only: the branch does not merge onto the current target
  | "timeout" | "cancelled" | "budget"
  | "vacuous"      // it ran but exercised nothing (0 tests, state not reached)
  | "flaky"        // attempts on one tree disagreed
  | "unexamined"   // a judge passed without opening the change or the evidence
  | "verifier_error" // the verifier threw or gave an answer that cannot be read
  | "waived"       // not_run only: a person waived the claim for this run
  | "not_applicable" | "skipped_by_policy" | "upstream_failed";

/** A property of passing evidence; a policy names the ones it needs. */
export type Strength = "reproduced" | "discriminating" | "independent";

/** Enough to run a check again. */
export interface Recipe {
  /** Run with `sh -c`. */
  command: string;
  /** Relative to the checkout root. */
  cwd: string;
  /** The tree it ran on. */
  tree: string;
  /** Files copied from another tree before running. */
  overlay?: { fromTree: string; paths: string[] };
  /** Names only; values come from the place, never from the record. */
  envKeys: string[];
  timeoutMs: number;
}

export interface ArtifactRef { name: string; digest: string; bytes: number; mediaType: string; kept: "full" | "head_tail" }

/** An immutable record of one attempt to test claims, with what came out. Without its `excerpt` it is at most 4 KB. */
export interface Evidence {
  /** "evd-" + first 16 hex of sha256 of the canonical record without seal. */
  evidenceId: string;
  runId: string; vfyId: string | null;
  claimIds: string[];
  verifier: { name: string; version: string };
  /** Who produced it. An agent's is an exhibit: stored and shown, never enough for a required claim. */
  origin: "runner" | "agent" | "judge" | "person" | "service";
  subject: Subject;
  environment: { envId: string; place: string; checkout: "worktree" | "clone" | "archive" | "none" };
  /** Enough to run it again; null for judge and person. */
  recipe: Recipe | null;
  outcome: EvidenceOutcome; cause?: Cause;
  reach: { units: number; witness: string | null } | null;
  sensitivity: { kind: "none" | "red_green" | "mutation" | "seeded"; detail: string };
  fidelity: "real" | "logical" | "fixture" | "mock" | null;
  attempt: number; attemptsAgree: boolean | null;
  /** At most 240 characters; what a planner reads. */
  summary: string;
  /** At most 40 lines and 8 KB, failure first. */
  excerpt: string | null;
  artifacts: ArtifactRef[];
  startedAt: string; durationMs: number;
  /** Time spent waiting for a slot or a lock before it started. */
  queuedMs: number;
  /** Billed, and what a plan login would have cost; judges only. */
  cost: { usd: number; notionalUsd: number } | null;
  fingerprint: string | null;
  /** Judge only. */
  judge?: { agentId: string; profile: string; family: string };
  /** Judge only: evidence ids, files and commands it opened or ran. */
  examined?: string[];
  seal: string;
}

/** The fold of all evidence for one claim on one subject. Computed, never written by an agent. */
export interface ClaimVerdict {
  claimId: string;
  outcome: EvidenceOutcome; cause?: Cause;
  /** Which properties the passing evidence has. */
  strengths: Strength[];
  /** false when attempts on this tree disagreed. */
  attemptsAgree: boolean;
  /** The records the verdict rests on, newest last. */
  evidenceIds: string[];
  /** At most 5 lines of 200 characters. */
  reasons: string[];
}

/** What a policy concludes from the verdicts. `policy` is the policy file's blob hash, or "default". (`Decision` is
 *  an approval's.) */
export interface VerificationDecision { verdict: "allow" | "deny" | "hold"; policy: string; mode: "shadow" | "enforce"; reasons: string[]; waivers: string[] }

/** A merge record (`mrg-…`; `src/primitives/ops.ts` MergeOpts, `src/merge/types.ts` MergeOutcome). */
export interface Merge {
  mrgId: string;
  runId: string;
  ref: string;
  target: string;
  state: "running" | "merged" | "failed" | "parked";
  sha: string | null;
  pr: number | null;
  reason: string | null;
}

/** A sandbox machine (`src/providers/sandbox.ts` VmSpec). `isolated` is always true: a profile cannot ask for a
 *  machine that shares anything with the host. */
export interface VmSpec {
  idemKey: string;
  fromSnapshot?: string;
  forkOf?: string;
  size?: { vcpu: 1 | 2 | 4 | 8 };
  egressAllow: string[];
  isolated: true;
  ttlSeconds: number;
  labels: Record<string, string>;
}

/** One item of an agent's thread, as `packages/agent-thread` produces it and GET …/thread serves it (harness.v1
 *  ThreadItem). Opaque here: a plugin reads it through the agent-thread types. */
export interface ThreadItem {
  id: string;
  agentId: string;
  rev: number;
  kind: "message" | "tool_call" | "tool_result" | "reasoning" | "error" | "system";
  at: Timestamp;
  body: Record<string, unknown>;
  untrusted: true;
}

/** `stalled` is raised by a watchdog plugin through `ctx.agents.notice` (§8.4, §16.4); the kernel raises the others. */
export type AgentNotice = { kind: "idle" | "spinning" | "failing" | "quota" | "stalled"; detail: Untrusted; at: Timestamp };
export type AgentStep = { kind: string; n: number; startedAt: Timestamp; endedAt: Timestamp };
export type AgentResult = { ok: boolean; summary: Untrusted | null; claim: Untrusted | null; data: unknown; spent: Budget };

/** A skill attached to an agent's prompt or a message (`src/agents/skills.ts` AttachedSkill), pinned by hash. */
export interface AttachedSkill { name: string; hash: string; source: "builtin" | "user" | "project" | "plugin"; text: string }
/** A profile's persona (ADR-024 `identity.persona`) as an agent gets it: the layer its file is in, the sha256 (hex) of
 *  its text, and the text. */
export interface AttachedPersona { hash: string; source: "project" | "user"; text: string }

/** A background job (§16.2): work that outlives the call that started it and reports back as events. `exec` runs argv
 *  in a sandbox machine (the owner agent's, or a run-owned job machine); `timer` fires at a time or on an interval. */
export type JobSpec =
  | { kind: "exec"; runId: string; owner: { agentId: string } | { run: true }; cmd: string[]; cwd?: string; env?: Record<string, string>; label: string; foregroundMs?: number; timeoutMs?: number }
  | { kind: "timer"; runId: string | null; owner: { agentId: string } | { run: true } | { plugin: true }; label: string; at?: Timestamp; everyMs?: number; until?: Timestamp };

export type JobState = "running" | "stopping" | "done" | "failed" | "killed" | "lost";
export interface Job {
  jobId: string;
  plugin: string | null;
  spec: JobSpec;
  state: JobState;
  startedAt: Timestamp;
  endedAt: Timestamp | null;
  /** exec: exit code and the tail of its output (≤ 64 KB, redacted); timer: how many times it fired. */
  result: { code: number; stdout: string; stderr: string; truncated: boolean } | { fired: number } | null;
  reason: string | null;
}

/** An external event a source plugin received (§16.3). Immutable; `(source, id)` is the dedupe key. */
export interface Trigger {
  source: string;
  id: string;
  /** The conversation it belongs to, in the source's own terms (a PR, an issue, a chat); the unit a run subscribes to. */
  thread: string;
  at: Timestamp;
  /** The sender's identity in the source's own terms (never mapped across sources). */
  actor: { id: string; display: string; bot: boolean };
  /** Whether the message addresses the agent: a mention or a direct message, or neither. */
  addressed: "mention" | "direct" | null;
  text: Untrusted;
  /** Where a reply goes, in the source's terms. */
  replyTo: string | null;
  /** Structured facts the source extracted (a CI result, a label), never used for authorization. */
  data: Record<string, unknown>;
}

/** What the kernel's intake decided about a trigger (§16.3). */
export type TriggerDecision =
  | { kind: "deduped"; first: Timestamp }
  /** `wouldHave`/`runId`: the trigger was for a live run following its thread, and the gate kept it from the run's
   *  planner (§16.3.2 step 2). */
  | { kind: "denied"; by: "allowlist" | "mode" | "plugin"; reason: string; wouldHave?: "continue"; runId?: string }
  | { kind: "recorded"; wouldHave: "start" | "continue"; runId: string | null }
  | { kind: "started"; runId: string }
  /** A run following the thread got it as a message (`seq`, in its planner's inbox). `restarted`: the run had ended and
   *  its planner was started again on it (the new planner's agent id, §16.3.2 step 2). */
  | { kind: "continued"; runId: string; seq: number; restarted?: string };

/** What a source's reply path is handed (§16.3.7): a short result for the person who asked, to post where they asked.
 *  The source marks what it posts as capcomd's own, so its next read drops it (§16.3.1). */
export interface TriggerReply {
  source: string;
  /** The thread the request came from, in the source's terms. */
  thread: string;
  /** The request's own `replyTo` (a comment's URL, a message's id), or null. */
  replyTo: string | null;
  /** The trigger it answers. */
  triggerId: string;
  runId: string;
  /** The words, redacted and short (under 100 words: §16.5); the daemon's, from the run's result. */
  text: string;
  /** The same for every attempt at this reply (a source that can dedupe uses it). */
  key: string;
}

/** A run that follows a thread (§16.3.5). `until`: when it ends; null while its run works and nobody set one (it then
 *  ends 14 days after the run does, or at once when a person stops the run). */
export interface TriggerSubscription { runId: string; source: string; thread: string; until: Timestamp | null }
