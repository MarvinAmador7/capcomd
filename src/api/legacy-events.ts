// Payloads of today's scope events (src/actors/scope.ts addEvent), keyed by their harness.v1 dotted name.
// Two views of one shape table:
//  - LegacyEventData (published in openapi/docs): loose, so older clients tolerate new fields (§6.2: new fields don't bump the version).
//  - strictEventData (daemon side): the daemon validates what it emits, so an undeclared field fails in tests.
// SCOPE_EVENT_TYPES is the closed list scope.ts may emit (addEvent's `type` is typed by it), and
// tests/api/legacy-events.test.ts fails when a type has no schema.
import { z } from "zod";
import { AttachmentRef, SentFile } from "./inline-cap";
import { AgentWorkspace } from "./workspace";
import { ACTIVITY_KINDS } from "../../packages/agent-thread/src/kinds";
import { AGENT_TITLE_SOURCES, TITLE_MAX_CHARS, TITLE_WORDS_MAX } from "../primitives/agent-title";

/** Text written by an agent or worker. Render as plain text only: never as markdown, links or actions. */
export const UntrustedText = z.string().meta({ "x-untrusted": true, description: "Agent-written text: render as plain text, never markdown, links or actions" });

const S = z.string(), N = z.number(), nS = z.string().nullable(), U = z.unknown(), T = UntrustedText, nT = UntrustedText.nullable();
const task = { taskId: S, holder: S, epoch: N };
/** A parked merge's diff: at most 20 files, biggest change first; totals count every file (binaries have null counts). */
export const MergeDiff = z.object({
	files: z.array(z.object({ path: T, status: S, added: N.nullable(), removed: N.nullable() })),
	filesTotal: N, added: N, removed: N,
});
/** A merge a plugin held for a person's approval (merge.landing `hold`): the plugin and its reason, which the approver
 *  sees; approving it satisfies only this hold. */
export const HeldBy = z.object({
	plugin: S.describe("The plugin that held the merge"),
	reason: T.describe("Agent-written text (here the plugin's own words): render as plain text"),
	holdId: T.optional().describe("The plugin's own name for this hold, when it gave one: approving satisfies a later hold of this plugin with the same holdId, whatever its reason says then; absent when the plugin named none (the reason identifies the hold). Plugin-written: render as plain text"),
}).describe("Set when a plugin held the merge for a person's approval (merge.landing): who held it and why. Approving it satisfies only this hold; absent when the target is protected and no plugin held it");
const budget = { add: U, budget: U, by: U };
/** agent.done / agent.failed `result`. Every text field is agent-written. Unknown fields may appear (the agent's declared result bag). */
export const AgentResult = z.looseObject({
	summary: nT.optional(),
	report: nT.optional(),
	error: nT.optional(),
	data: U.optional(),
	verdict: U.optional(),
	typed: z.object({ schema: S, value: z.record(z.string(), z.unknown()) }).optional().describe("Capability agents.handback_typed: its typed hand-back, checked against its schema (GET /v1/schemas) when it was recorded: handback@1 {status, outcome, changed, checked, risks, decide}, or a reviewer's review-verdict@1 {passed, findings}. Every string in value is agent-written"),
	branch: nS.optional(),
	commit: nS.optional(),
	costUsd: N.optional(),
	notionalCostUsd: N.optional(),
	turns: N.optional(),
	wallSeconds: N.optional(),
	billing: S.optional(),
	handoffTo: S.optional(),
	exitCode: N.optional(),
	adopted: z.boolean().optional(),
	limit: U.optional(),
	verification: U.optional().describe("Set by `capcomd verify` of its work: {id, pass, commit, checks: {passed, status, kind?, fix?, reason?, excerpt?}, review?}. When the checks failed, `reason` says how and `excerpt` holds the last lines of the check output that name the failure (at most 3 lines, untrusted). `kind: \"environment\"` (absent otherwise): the checks couldn't start (their sandbox lacks a tool, or its setup failed), so nothing of the work was tested and it isn't the agent's failure; `fix` is then the command that sets the sandbox right, when one is known"),
	merge: U.optional().describe("Set when its work was merged, or the merge failed or was denied: {id, target, state: merged | failed | denied, sha?, pr?, status?}"),
}).meta({ "x-untrusted": true, description: "Agent-written text: the agent's declared result. Render every string as plain text, never markdown, links or actions" });
const finish = { result: AgentResult, spent: U, budget: U };
/** Which AI provider an agent runs on (harness.v1 Agent.provider, agent.spawned agent.provider). */
export const AgentProvider = z.enum(["claude", "codex", "fx"]);
/** The providers a run can be driven by (harness.v1 `DriverOption.provider`, POST /v1/runs `driver`): Claude Code,
 *  Codex and fx. */
export const DriverProvider = z.enum(["claude", "codex", "fx"]);
/** Where an agent's profile came from (harness.v1 Agent.profileSource, agent.spawned profileSource; ADR-024 §2.3): the
 *  layer its name was found in. Same values as `src/profiles/load.ts` ProfileLayer. */
export const ProfileSource = z.enum(["project", "user", "bundled"]);
/** Agent.profileVersion, agent.spawned profileVersion (ADR-024 §2.4). */
export const ProfileVersion = z.number().int().positive();
/** The descriptions both carry (a description on the nullable field replaces the inner one in the published schema). */
export const PROFILE_VERSION_TEXT = "The version of its profile the agent was spawned with: the profile's `version`, else 1 (an agents.json profile is 1). Fixed at spawn, so it says what the agent runs with whatever the profile says now";
export const PROFILE_SOURCE_TEXT = "The layer its profile was found in at spawn: project (the project's .capcomd/profiles/ or .capcomd/agents.json), user (~/.capcomd/profiles/ or the user's agents.json) or bundled (shipped with capcomd). More may be added: show an unknown one as it is";
/** agent.spawned `agent`: the agent's profile as resolved at spawn (provider, auth, limits, …) plus the runner the daemon
 * chose. Open: other profile fields come along, and may be added. */
export const SpawnedAgent = z.looseObject({
	kind: z.enum(["fake", "claude-code", "codex", "fx"]).optional().describe("The runner: claude-code, codex, fx, or fake (a local stand-in with no AI provider)"),
	provider: AgentProvider.optional().describe("The profile's provider; absent when the agent was chosen by CAPCOMD_AGENT without a profile (then see kind)"),
	model: z.string().nullable().optional().describe("The model it runs with (CAPCOMD_AGENT_MODEL, else the profile's); absent or null: the provider CLI's default"),
	effort: z.string().nullable().optional().describe("The reasoning effort it runs with (CAPCOMD_AGENT_EFFORT, else the profile's or the run's chosen level); absent or null: the provider CLI's default"),
}).describe("The agent's resolved profile and runner; null on events from daemons that recorded none");
/** Set on lifecycle-feed copies of state-change events (GET /v1/runs/{runId}/lifecycle, ?feed=lifecycle): trusted reason code. */
const cause = { cause: S.optional().describe("Lifecycle feed only: why the state changed (trusted code, see LifecycleCause)") };
const kv = { k: S, version: N, writer: S.optional() };
/** Agent.titleSource / agent.titled titleSource: who named the agent (derived: the daemon, from its task). */
export const AgentTitleSource = z.enum(AGENT_TITLE_SOURCES).describe("Where Agent.title comes from: user (renamed in an app or with PUT …/title; it sticks until they clear it), self (the agent named itself: `capcomd title` in its VM), parent (its parent named it: `spawn --title`, `capcomd title <child>`), driver (the user's driving harness: capcomd_title, `capcomd title <runId> <agt>`), derived (nobody did: the daemon's, from the task's first words). More may be added: show the title whatever its source");
const AgentTitleText = UntrustedText.describe(`Agent-written text: render as plain text, never markdown, links or actions. 1 to ${TITLE_WORDS_MAX} lowercase words, at most ${TITLE_MAX_CHARS} characters, one line`);

/** Every type scope.ts emits. Adding one here without a schema fails the guard test; emitting one not listed fails typecheck. */
export const SCOPE_EVENT_TYPES = [
	"RUN_NEW", "RUN_GRANTED", "RUN_ENDED", "RUN_GOAL_COMPLETED", "RUN_PR_OPENED", "RUN_BRANCH_KEPT", "RUN_TITLED", "RUN_ARCHIVED", "RUN_RESTORED",
	"AGENT_SPAWNED", "AGENT_STARTED", "AGENT_TITLED", "AGENT_DONE", "AGENT_FAILED", "AGENT_CHECKPOINT", "AGENT_NOTICE", "AGENT_NOTICE_CLEARED", "AGENT_STEP",
	"AGENT_PAUSED", "AGENT_RESUMED", "AGENT_GRANTED", "AGENT_ADOPTED", "AGENT_REAPED", "AGENT_CANCELLED",
	"AGENT_WAKE_ARMED", "AGENT_WOKEN", "AGENT_WAKE_CANCELLED", "AGENT_CONTINUED", "AGENT_MODEL_CHANGED",
	"AGENT_ASKED", "AGENT_ANSWERED", "AGENT_QUESTION_PASSED", "AGENT_QUESTION_WITHDRAWN",
	"DEADLOCK_DETECTED", "DRIVE_FAILED", "TOKEN_REVOKED", "MESSAGE_SENT",
	"VERIFY_STARTED", "VERIFY_PASSED", "VERIFY_FAILED", "MERGE_STARTED", "MERGED", "MERGE_FAILED",
	"MERGE_AWAITING_APPROVAL", "MERGE_APPROVED", "MERGE_DENIED",
	"CHECK_STARTED", "CHECK_PASSED", "CHECK_FAILED",
	"JOB_STARTED", "JOB_ENDED",
	"PLUGIN_GATE_DENIED", "PLUGIN_GATE_BYPASSED",
	"TASK_CHANGED", "TASK_ADDED", "TASK_CLAIMED", "TASK_LEASE_EXPIRED", "TASK_DONE", "TASK_RELEASED",
	"KV_PUT", "KV_DELETE", "KV_CAS",
	// The verification layer's (ADR-030): listed, nothing emits them yet. Their payloads are in contract.ts (EventData).
	"EVIDENCE_RECORDED", "VERIFICATION_CLAIM_JUDGED", "VERIFICATION_DECIDED",
] as const;
export type ScopeEventType = (typeof SCOPE_EVENT_TYPES)[number];

/** Op events carry the op's own data/result bag after `id`; those stay open even on the daemon side. */
const OPEN = new Set(["verify.started", "merge.started", "verify.passed", "verify.failed", "merge.succeeded", "merge.failed", "check.started", "check.passed", "check.failed"]);
/** A check (`capcomd check <ref>`, chk-…): the run's checks on one commit of a branch as it is; it merges nothing. */
const checkStart = {
	id: S.describe("The check (chk-…)"),
	ref: S.describe("What was asked for: an agent id (its pushed branch) or a branch name"),
	branch: S.describe("The branch checked"),
	sha: S.describe("The commit checked: the branch's tip when the check was asked for"),
	agentId: nS.describe("The agent whose branch it is, when ref named one"),
	askedBy: S.optional().describe("The agent that asked for it (an in-VM `capcomd check`); absent for the operator's and the driver's"),
};
const checkEnd = {
	id: S.describe("The check (chk-…)"),
	pass: z.boolean().describe("Whether the checks passed on that commit"),
	branch: S.describe("The branch checked"),
	commit: S.describe("The commit checked"),
	checks: z.looseObject({
		passed: z.boolean(), status: S.describe("passed, failed, or missing (the branch or commit isn't on the repository)"),
		where: S.optional().describe("Where they ran: vm (a fresh sandbox), host, reused (this tree already passed this command in the run), none (no check command)"),
		reason: S.optional().describe("Why they didn't pass, when they didn't"),
	}).describe("How the checks went. Their output is on the check's record (`capcomd check <runId> --id <chk>`), not on the event"),
};

export const LegacyEventShapes = {
	"run.created": { budget: U, label: nS, goal: nT.optional(), ...cause },
	"run.granted": budget,
	"run.ended": { state: z.enum(["failed", "cancelled"]).describe("How the run itself ended, when its agents didn't end it: failed (it couldn't start its first agent) or cancelled (stopped before any agent of it had run, or with none left to stop)"), reason: nT.describe("Why: the error that stopped it, or the cancel's reason"), by: nS.describe("Who ended it: operator, client:<id>, or null for capcomd itself"), ...cause },
	"run.goal_completed": { branch: S.describe("The run's goal branch"), base: S.describe("The branch it was cut from, which a pull request goes into"), plannerId: nS.describe("The planner agent whose finish made the run ready; null when the run's driver marked it done (a run with no planner agent)"), by: S.optional().describe("Who marked it done (driver, operator), in a run with no planner agent"), ...cause },
	"run.pr_opened": { branch: S, base: S, number: N.describe("The pull request's number on GitHub"), url: nS.describe("Its page on GitHub"), by: S.describe("Who opened it: client:<id>, operator or driver"), ...cause },
	"run.branch_kept": { branch: S, base: S, by: S.describe("Who chose to keep it: client:<id>, operator or driver"), ...cause },
	"run.titled": { title: AgentTitleText.describe(`Agent-written text: render as plain text, never markdown, links or actions. The run's new title from its planner (\`capcomd title --run\`): Run.title with titleSource agent, unless the run has a label of its own. 1 to ${TITLE_WORDS_MAX} lowercase words`), setBy: S.describe("The agent that named the run (its planner)"), ...cause },
	"agent.spawned": { parent: nS, depth: N, profile: nS.describe("Profile name, lowercase (same type as Agent.profile)"),
		profileVersion: ProfileVersion.nullable().optional().describe(`${PROFILE_VERSION_TEXT} (Agent.profileVersion). null without a profile (a fake agent, or CAPCOMD_AGENT naming a provider). Absent from older daemons`),
		profileSource: ProfileSource.nullable().optional().describe(`${PROFILE_SOURCE_TEXT} (Agent.profileSource). null without a profile. Absent from older daemons`),
		avatarSeed: nS.optional().describe("Capability profiles.avatar. Its profile's `identity.avatar.seed` (Agent.avatarSeed): draw its bot from this seed, so every agent of a profile has one face. null when its profile sets none (draw it from its id). Absent from older daemons"),
		avatarParts: z.record(z.string(), z.string()).nullable().optional().describe("Capability profiles.avatar.parts. The parts chosen for that face (Agent.avatarParts); null when none are. Absent from older daemons"),
		budget: U, limits: U, agent: SpawnedAgent.nullable(), task: nT.describe("Task text, inline when ≤ 64 KB (UTF-8); null when stored as `taskAttachment`"), taskAttachment: AttachmentRef.nullable().optional(), key: nS, operator: z.boolean(), review: z.boolean().optional(), grant: U.optional(), workspace: AgentWorkspace.nullable().optional(),
		title: AgentTitleText.optional().describe("Agent-written text: render as plain text, never markdown, links or actions. Capability agents.title: its title at spawn (Agent.title): its spawner's (`spawn --title`; agent.titled follows), else derived from the task. Absent when it has none, and from older daemons"),
		titleSource: AgentTitleSource.optional(), by: S.optional().describe("Who asked for it when that is a plugin (plugin:<name>, its ctx.agents.spawn); absent for a parent's spawn (parent) and the operator's or driver's"), ...cause },
	"agent.started": { ...cause },
	"agent.titled": {
		agentId: S,
		title: AgentTitleText.nullable().describe("Agent-written text: render as plain text, never markdown, links or actions. The title this change set; with by cleared, the title shown now (the latest agent-set one, else the derived one; null when there is none)"),
		by: z.enum(["self", "parent", "driver", "user", "cleared"]).describe("Who set it (see Agent.titleSource), or cleared: the user cleared theirs (DELETE …/title)"),
		setBy: S.describe("The agent that set it (by self or parent), driver, or user"),
		shown: z.boolean().describe("This title is Agent.title now. false: a user title holds the tab (this one is kept and shows once the user clears theirs). A client sets Agent.title and titleSource from this event only when shown"),
		titleSource: AgentTitleSource.nullable().describe("Agent.titleSource after the change"),
		...cause,
	},
	"agent.done": { ...finish, ...cause },
	"agent.failed": { ...finish, ...cause },
	"agent.checkpointed": { ref: S, sha: S, at: N, reason: T, files: N },
	"agent.notice_raised": { kind: S, detail: T, at: N },
	"agent.notice_cleared": { kind: nS },
	"agent.step": {
		kind: S.describe(`What the agent did (icon hint): ${ACTIVITY_KINDS.filter((k) => k !== "think").join(", ")}. More may be added: treat an unknown kind as tool. Never think`),
		n: z.number().int().min(1).describe("How many distinct things it acted on (files, commands, sub-agents); 1 or more"),
		startedAt: z.number().int().describe("When the step began (epoch ms): its first tool call"),
		endedAt: z.number().int().describe("When it ended (epoch ms, ≥ startedAt): when the agent's next step began, or when it ended"),
	},
	"agent.paused": { result: U.describe("Why: limit \"quota\" (a provider usage limit; resetAt, login) or \"paused\" (the operator: `by` is operator or client:<id>); branch/commit: the work it kept"), until: U.describe("When it resumes by itself (epoch ms); null when it waits for a resume"), ...cause },
	"agent.resumed": { epoch: N, by: nS, ...cause },
	"agent.granted": budget,
	"agent.adopted": { from: S, to: S },
	"agent.reaped": { orphanOf: S, parentStatus: S, ...cause },
	"agent.cancelled": { reason: nT, by: S, ...cause },
	"deadlock.detected": { cycle: z.array(S) },
	"drive.failed": { kind: S, error_kind: S, message: T, attempt: N, driver: U, consecutive: N },
	"token.revoked": { jti: S, reason: nT },
	"message.sent": { to: U, seq: N, bytes: N, text: nT.describe("Message body, inline when ≤ 64 KB (UTF-8); null when stored as `attachment`"), attachment: AttachmentRef.nullable().describe("Set when the body is over 64 KB: the full body is stored as this attachment"), files: z.array(SentFile).optional().describe("Capability files: the files sent with it"), tagged: z.array(z.object({ agentId: S, name: S })).optional().describe("Capability agents.messages.tag: whom of the team the user wrote it to; `to` only reads of it later"), skills: z.array(S).optional().describe("Names of the skills sent with the message (POST …/messages `skills`, `capcomd send --skill`); the agent got each one's SKILL.md with it. Empty when none; absent on events from before skill attach"), internal: z.literal(true).optional().describe("Capability agents.ask (ADR-026 §7 bookkeeping): capcomd wrote it to carry what a `question` thread item already shows (a question delivered, an answer worded by capcomd); clients leave it out of the thread unless they show bookkeeping. Absent: not bookkeeping") },
	"verify.started": { id: S },
	"verify.passed": { id: S },
	"verify.failed": { id: S },
	"merge.started": { id: S },
	"merge.succeeded": { id: S },
	"merge.failed": { id: S },
	"merge.approval_requested": { id: S, target: U, ref: U, branch: S.nullable().optional(), reason: T.nullable().optional(), diff: MergeDiff.optional().describe("The files the branch changes against where it left the target, read when the merge was parked (the approval's subject.files); absent when the diff couldn't be read"), askedBy: S.optional().describe("The agent that asked for the merge and waits on the decision (in-VM merges); absent for an operator's merge"), heldBy: HeldBy.optional() },
	"merge.approved": { id: S, by: U },
	"merge.denied": { id: S, merged: z.boolean().optional(), status: S.optional(), by: U.optional(), reason: T.optional() },
	"check.started": checkStart,
	"check.passed": checkEnd,
	"check.failed": checkEnd,
	// Capability agents.wake (ADR-026 §3): an agent ended its turn to be woken by what it waits for, instead of waiting
	// inside a tool call. Daemon-written, except `note` (the agent's own words).
	"agent.wake_armed": {
		wakeId: S.describe("The wake (wk-…)"),
		kind: z.enum(["op", "agents", "events", "timer", "job"]).describe("What it waits for: op (a verify, check or merge to settle), agents (agents to end), events (event types after a point), timer (only its time: a check-in), job (one of its own background jobs to end; at is its fallback deadline). More may be added: show an unknown kind as waiting"),
		op: S.optional().describe("kind op: the verify, check or merge (vfy-…, chk-…, mrg-…)"),
		opKind: z.enum(["verify", "check", "merge"]).optional().describe("kind op: which kind of op it is"),
		agents: z.array(S).optional().describe("kind agents: the agents it waits on"),
		mode: z.enum(["any", "all"]).optional().describe("kind agents: woken when any of them ends, or when all have"),
		types: z.array(S).optional().describe("kind events: the event types (dotted names) it waits for"),
		agent: S.optional().describe("kind events: only events about this agent"),
		job: S.optional().describe("kind job: the background job (job-…) whose end it waits for"),
		every: N.optional().describe("kind timer, a recurring schedule (`capcomd wake --every`): its interval in ms; at is its first check-in"),
		times: N.nullable().optional().describe("kind timer with every: how many check-ins it books; null until it is cancelled (its agent cancelled, its run archived)"),
		at: N.nullable().describe("When it fires at the latest (epoch ms): a timer's time, else its deadline (by default 6 hours ahead, at most that); null when it has none"),
		note: nT.describe("Agent-written text: render as plain text. What the agent will do when woken, in its own words; null when it gave none"),
	},
	"agent.woken": {
		wakeId: S.describe("The wake (wk-…) agent.wake_armed armed"),
		kind: z.enum(["op", "agents", "events", "timer", "job"]).describe("As agent.wake_armed's"),
		by: z.enum(["event", "time", "deadline"]).describe("What fired it: event (what it waited for happened, or had already), time (a timer's time came), deadline (its deadline passed first)"),
		text: S.describe("Daemon-written (trusted): what happened, in a few words (\"verify vfy-… passed\", \"agt-… ended: done\", \"its check-in time came\")"),
		causeSeq: N.nullable().describe("The seq of the event that fired it, on this run's stream; null when its time did, or it had happened before it was armed and the event isn't known"),
		messageSeq: N.describe("The message it put in the agent's mailbox (Message.seq): the agent reads it as its next turn"),
		armedAt: N.describe("When it was armed (epoch ms)"),
		slot: N.optional().describe("A recurring schedule's check-in that fired (0 first): its message's id is derived from (schedule, slot). Absent for a one-time wake"),
		skipped: N.optional().describe("A recurring schedule: earlier check-ins that came and went while nothing ran (the daemon was down), skipped rather than delivered late"),
	},
	// Capability agents.idle (ADR-026 §1): an agent whose turn ended (done, failed, cancelled) is idle, not gone: a message
	// to it starts its next attempt (epoch), on a fresh machine, continuing its conversation.
	"agent.continued": {
		epoch: N.describe("Its new attempt (Agent epoch): what runs now continues the same thread"),
		from: z.enum(["done", "failed", "cancelled"]).describe("How its last attempt had ended (it stays on that attempt's agent.done / agent.failed / agent.cancelled)"),
		by: S.describe("Who sent the message that woke it: operator, client:<id>, an agent id (its parent, an ancestor), or capcomd (a message that came while its last attempt was ending)"),
		messageSeq: N.describe("The message (Message.seq) its new attempt starts with"),
		...cause,
	},
	// Capability agents.messages.model: a message changed the model or effort the agent's next turns run with.
	"agent.model_changed": {
		model: nS.describe("The model its next turns run with; null: unchanged"),
		effort: nS.describe("The reasoning effort its next turns run with; null: unchanged"),
		provider: AgentProvider.optional().describe("Capability agents.messages.provider. The agent that takes the thread over; absent: the same one"),
		previousProvider: AgentProvider.nullable().optional().describe("With provider: the one that had it"),
		previous: z.object({ model: nS, effort: nS }).describe("What it ran with before"),
		by: S.describe("Who asked for it (operator, client:<id>, an agent id)"),
		messageSeq: N.describe("The message that carried the change"),
		applied: z.boolean().describe("true: its next attempt starts with it now (the agent was idle); false: queued until its current turn ends (a running CLI can't switch model), then it continues as a new attempt with it"),
	},
	// Capability runs.archive: an archived run is read-only (its agents take no messages) until it is restored.
	"run.archived": { by: S.describe("Who archived it: operator or client:<id>"), ...cause },
	"run.restored": { by: S.describe("Who restored it: operator or client:<id>"), ...cause },
	"agent.wake_cancelled": {
		wakeId: S.describe("The wake (wk-…)"),
		reason: z.enum(["agent", "ended", "archived", "job"]).describe("agent: the agent took it back (`capcomd wake --cancel`); ended: the agent ended before it fired (nothing would read its wake-up; a check-in only when the agent was cancelled); archived: its run was archived (a schedule of an idle agent); job: the job a job wake waited on ended with no message for it (its agent stopped it, or ended). More may be added"),
	},
	// ADR-026 §4 (capability agents.ask): an agent asked a question and stopped until it is answered. Agent-written:
	// question, recommend, options, why, holds, answer, note.
	"agent.asked": {
		questionId: S.describe("The question (qst-…). Its approval (kind question) carries it as subject.questionId"),
		to: nS.describe("Who it is asked of: its parent agent, or null for the user (a root agent's)"),
		question: T.describe("Agent-written text: render as plain text. The question"),
		recommend: T.describe("Agent-written text: render as plain text. The answer it recommends (options[0]). Empty: it recommends none (its own tool asked, and doesn't say)"),
		questions: z.array(z.object({ question: T, options: z.array(z.object({ label: T, leads: T.optional() })) })).optional().describe("Agent-written text: several questions asked at once, each with its own answers; `question` then says them all, numbered. Absent for one"),
		options: z.array(T).describe("Agent-written text: render as plain text. The answers it offers, the recommended one first"),
		leads: z.array(T.nullable()).optional().describe("Agent-written text: where each option leads, in the order of options; null where it didn't say. Absent: it said none"),
		files: z.array(z.object({ name: T, attachment: z.string() })).optional().describe("The parts of files it decided from: the path (with its lines) and the attachment that holds the text"),
		why: nT.describe("Agent-written text: render as plain text. Why it recommends that answer, in one or two lines; null when it gave no reason"),
		holds: nT.describe("Agent-written text: render as plain text. What waits on the answer (what it can't do until then); null when it didn't say"),
		kind: z.literal("profile").optional().describe("Capability profiles.propose: a profile it proposed (questionId prp-…), the user's alone; absent for a question"),
		proposal: z.looseObject({ name: S }).optional().describe("Capability profiles.propose: the proposal, as its approval's subject.proposal carries it"),
	},
	"agent.answered": {
		questionId: S.describe("The question (qst-…)"),
		by: S.describe("Who answered: an agent id (its parent or an ancestor), operator, client:<id> or driver (a person)"),
		answer: T.describe("Agent-written text (or a person's): render as plain text. The answer, as given"),
		recommended: z.boolean().describe("Whether the answer was the one it recommended"),
		note: nT.describe("Render as plain text. The answerer's note (why), when they gave one"),
		messageSeq: N.describe("The message (Message.seq) that carried the answer to the asker: it continues the same conversation"),
		replaces: nS.describe("A person's answer replacing an agent's (the user's answer wins): who answered before; null otherwise"),
		kind: z.literal("profile").optional().describe("Capability profiles.propose: the user decided a profile proposal: answer is created or declined (note: their note)"),
		profile: z.looseObject({ name: S, place: z.enum(["project", "user"]), edited: z.boolean() }).optional().describe("Capability profiles.propose, created: the profile, where it was written (project, or user: All projects), and whether the user changed it"),
	},
	"agent.question_passed": {
		questionId: S.describe("The question (qst-…)"),
		from: S.describe("The agent it was asked of, which couldn't decide (`capcomd answer --up`)"),
		to: nS.describe("Who it is asked of now: that agent's parent, or null for the user"),
	},
	"agent.question_withdrawn": {
		questionId: S.describe("The question (qst-…)"),
		reason: z.enum(["cancelled"]).describe("cancelled: the agent that asked was cancelled. More may be added"),
		kind: z.literal("profile").optional().describe("Capability profiles.propose: a profile proposal was withdrawn"),
	},
	"job.started": {
		jobId: S.describe("The job (job-…): background work an agent or a plugin started (`capcomd job start`, plugin API §16.2)"),
		kind: z.enum(["exec", "timer"]).describe("exec: a command in its owner's machine; timer: a clock that fires. More may be added"),
		owner: S.describe("Whose it is: an agent id (agt-…; it ends with that agent), run, or plugin"),
		label: T.describe("Agent-written text: render as plain text. What it is, in its starter's words (for exec, the command by default)"),
		plugin: nS.describe("The plugin that started it; null when an agent did"),
	},
	"job.ended": {
		jobId: S.describe("The job (job-…)"),
		state: z.enum(["done", "failed", "killed", "lost"]).describe("done: it exited 0 (a timer: it fired its last time); failed: a non-zero exit; killed: stopped (`capcomd job kill`, its timeout, or its agent ended); lost: its process or machine went away with no exit code. More may be added"),
		code: N.nullable().describe("Its exit code (exec); null for a timer or a job that was lost"),
		reason: nT.describe("Why it was killed or lost, in capcomd's words; null when it ended by itself"),
		ms: N.describe("How long it ran, in milliseconds"),
	},
	"plugin.gate_denied": {
		plugin: S.describe("The plugin that denied or held it"), hook: S.describe("The gate: verify.starting, verify.judging, merge.landing, approval.deciding or trigger.admitting"),
		entity: S.describe("What it was about: the verification (vfy-…) or merge (mrg-…) id"), decision: z.enum(["deny", "hold"]).describe("deny refused it; hold parked a merge for a person's approval"),
		reason: T.describe("Agent-written text (here the plugin's own words): render as plain text"),
	},
	"plugin.gate_bypassed": {
		hook: z.literal("merge.landing"), entity: S.describe("The merge (mrg-…)"), by: S.describe("Who bypassed them: operator (`capcomd merge --operator`)"),
		plugins: z.array(z.object({ plugin: S, reason: T.describe("Agent-written text (here the plugin's own words): render as plain text") })).describe("Every plugin that denied or held the merge, in the order they were asked"),
	},
	"task.changed": { taskId: S, action: S, version: N },
	"task.added": { taskId: S, title: T, after: z.array(S).optional() },
	"task.claimed": { ...task, leaseUntil: N, takeoverFrom: S.optional() },
	"task.lease_expired": task,
	"task.done": { ...task, result: U.optional() },
	"task.released": task,
	"kv.put": kv,
	"kv.deleted": kv,
	"kv.swapped": kv,
} as const satisfies Record<string, z.ZodRawShape>;

export const LegacyEventData = Object.fromEntries(
	Object.entries(LegacyEventShapes).map(([t, shape]) => [t, z.looseObject(shape)]),
) as { [K in keyof typeof LegacyEventShapes]: z.ZodObject<(typeof LegacyEventShapes)[K], z.core.$loose> };

const verificationOutcome = z.enum(["pass", "fail", "inconclusive", "not_run"]);
/** The verification layer's events (ADR-030; verifier-interface.md §6): what the daemon may emit of them. Their
 *  published payloads, with the claim kinds and causes spelled out, are contract.ts's (EventData, which this file cannot
 *  import); these are the same fields, closed. */
const VerificationEventShapes = {
	"evidence.recorded": {
		evidenceId: S, vfyId: nS, claimIds: z.array(S), verifier: z.strictObject({ name: S, version: S }), origin: z.enum(["runner", "agent", "judge", "person", "service"]),
		outcome: verificationOutcome, cause: S.optional(), summary: z.string().max(240), bytes: N,
	},
	"verification.claim_judged": { vfyId: S, claimId: S, kind: S, key: S, outcome: verificationOutcome, cause: S.optional(), strengths: z.array(z.enum(["reproduced", "discriminating", "independent"])), required: z.boolean() },
	"verification.decided": { vfyId: S, verdict: z.enum(["allow", "deny", "hold"]), policy: S, mode: z.enum(["shadow", "enforce"]), reasons: z.array(S) },
} satisfies Record<string, z.ZodRawShape>;

const STRICT: Record<string, z.ZodType> = Object.fromEntries(
	Object.entries({ ...LegacyEventShapes, ...VerificationEventShapes }).map(([t, shape]) => [t, OPEN.has(t) ? z.looseObject(shape) : z.strictObject(shape)]),
);

/** Daemon-side check of an outgoing payload: unknown fields and wrong types are errors. */
export function strictEventData(dotted: string, data: unknown): { ok: true } | { ok: false; error: string } {
	const s = STRICT[dotted];
	if (!s) return { ok: false, error: `no schema for ${dotted}` };
	const r = s.safeParse(data);
	return r.success ? { ok: true } : { ok: false, error: z.prettifyError(r.error) };
}
