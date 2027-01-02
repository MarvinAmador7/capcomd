// harness.v1 client contract (docs/harness-architecture.md §6-7). Phase 0: schemas and procedures, no server yet.
// openapi/capcomd.json and docs/events.md are generated from this file (scripts/gen-harness-contract.ts --check in CI).
import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";
import { HarnessEvent, Timestamp, TIMESTAMP_DOC } from "./envelope";
import { EVENTS_AGENTS_MAX, EVENTS_PAGE_MAX, EVENTS_TYPES_MAX, EVENTS_WAIT_MAX_S, STATE_TYPES } from "./events-wait";
import { AgentProvider, AgentResult, DriverProvider, AgentTitleSource, HeldBy, LegacyEventData, PROFILE_SOURCE_TEXT, PROFILE_VERSION_TEXT, ProfileSource, ProfileVersion, UntrustedText } from "./legacy-events";
import { RENAME_WINDOW_MS, RENAMES_MAX, TITLE_MAX_CHARS, TITLE_WORDS_MAX } from "../primitives/agent-title";
import { AttachmentRef, INLINE_TEXT_MAX_BYTES, SentFile } from "./inline-cap";
import { LIFECYCLE_TYPES, LifecycleCause, RunLifecycleData } from "./lifecycle";
import { ACTIVITY_KINDS, SETUP_PHASES } from "../agents/activity";
import { AgentWorkspace } from "./workspace";
import { PROFILE_WORK_MAX, PROFILE_WORK_OUTCOMES } from "./profile-work";
import { FEED_OUTCOMES, FEED_THREADS } from "./feed";
export { PROFILE_WORK_MAX, PROFILE_WORK_OUTCOMES };
import { TITLE_MAX, TITLE_SOURCES } from "./run-title";
import { SKILL_MAX_BYTES, SKILLS_PER_MESSAGE_MAX } from "../agents/skills";
import { isListedProvider, LISTED_PROVIDERS, PROVIDER_LABEL } from "../providers/registry";
import { AGENT_MEMORY_CHOICES, IDLE_LIFETIME_CHOICES, PARKED_RETENTION_CHOICES } from "./sandboxes";
import { PLUGIN_NAME_PATTERN } from "../../packages/plugin/src/manifest";
import { PLUGIN_STATES } from "../../packages/plugin/src/host/host";
import { HOOK_NAMES, type HookName } from "../../packages/plugin/src/hooks";
import { EVENT_NAME_PATTERN } from "../../packages/plugin/src/event-type";
import { Block, CODE_MAX_LINES, DIFF_LINE_MAX_CHARS, DIFF_MAX_LINES, ITEM_MAX_BYTES, TABLE_MAX_COLS, TABLE_MAX_ROWS, THREAD_FORMAT, ThreadItem } from "../../packages/agent-thread/src/index";

export { ThreadItem };

export const ApprovalId = z.string().regex(/^apr-[A-Za-z0-9]+$/).describe("Stable approval id, carried on approval events; decide with it directly");
export const ApprovalKind = z.enum(["merge", "budget", "egress", "secret", "spawn_widen", "custom", "question", "profile"]).describe("question: capability agents.ask, an agent asked and stopped until it is answered. profile: capability profiles.propose, an agent proposed a profile and stopped until the user creates or declines it");
export const ApprovalStatus = z.enum(["pending", "approved", "denied", "expired", "withdrawn", "answered"]).describe("answered: capability agents.ask, a question's answer was given");
export const AgentStatus = z.enum(["pending", "running", "paused", "done", "failed", "cancelled", "handed-off"]);

/** Stream/replay scope: the daemon, a project or a run. */
export const Scope = z.string().regex(/^(daemon|prj-[A-Za-z0-9_-]+|run-[A-Za-z0-9_-]+)$/).describe("daemon, prj-<id> or run-<id>");

/** Every non-2xx response. Switch on `code`. */
export const ApiError = z.looseObject({
	code: z.enum(["unauthorized", "forbidden", "not_found", "already_decided", "idempotency_conflict", "conflict", "host_needed", "stopped", "archived", "invalid", "internal", "unavailable", "timeout"])
		.describe("archived (409, capability runs.archive): a message to an agent of an archived run; the message says so (\"… is archived · restore to continue\"): offer Restore (POST /v1/runs/{runId}/restore). stopped (409, capability runs.goal_branch): POST /v1/runs/{runId}/pull-request on a run whose planner stopped before it finished; the message is the question to ask the person, and the body `{\"stopped\": true}` opens it once they agree. conflict (409): the run or agent is in a state the action can't apply to (nothing to pause, resume or cancel; a run to archive whose agents still work), or a machine changed since it was read, or a folder's origin changed since it was inspected (POST /v1/projects), or a folder is already a git checkout or already has an origin (capability projects.git), or a repository name is taken on GitHub (POST /v1/projects/publish, `field` name), or a profile changed since it was read (PUT /v1/profiles/{name}, capability profiles.edit: `rev` is its current one). unavailable (503, capability sandboxes.actions): a provider didn't answer during an action; (capability projects.git) the GitHub CLI couldn't publish. timeout (504, capability plugins.routes): a plugin's route under /v1/x/ didn't answer within its deadline (30 s); invalid is also 413 there, a body over 1 MiB. Treat a code you don't know as a generic error"),
	message: z.string(),
	decision: z.lazy(() => Decision).optional().describe("409 already_decided: the existing decision"),
	field: z.string().optional().describe("422 invalid from POST /v1/projects (capability projects.setup): the body field the message is about (path, mode, target, check, agents, budgetUsd). From the projects.git routes: path, owner, name, visibility, files (the first commit would publish likely secrets, or too many files), identity (git has no user.name/email), gh (the GitHub CLI isn't logged in); 409 name: the repository exists on GitHub. From PUT /v1/profiles/{name} (capability profiles.edit): the field id the value is about (limits.maxTurns), rev, or repo. From PUT /v1/profiles/{name}/persona (capability profiles.persona): text. From POST /v1/runs (capability runs.planner): planner"),
	rev: z.string().optional().describe("409 conflict from PUT /v1/profiles/{name} (capability profiles.edit): the profile's current `rev`; from PUT /v1/profiles/{name}/persona (capability profiles.persona): the persona's current `hash`"),
	problem: z.string().optional().describe("422 invalid from POST /v1/projects (and the projects.git routes): the inspect problem code that blocks the folder (not_git, home, no_origin, not_github, not_found)"),
	relay: z.looseObject({ code: z.string(), message: z.string(), hint: z.string(), reason: z.string().optional(), retryable: z.boolean().optional() }).optional()
		.describe("Capability ops.front_door: the operation's own refusal as the CLI prints it (relay.v1 `error`: its code, message, next step, finer reason), so the front door that asked fails exactly as it would have running it itself"),
});
export const ERROR_STATUSES = [401, 404, 409, 422] as const;

/** One profile type everywhere (Agent.profile, agent.spawned.profile, skills): a lowercase name. */
export const ProfileName = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/).describe("Profile name, lowercase");

export const Run = z.object({
	id: z.string(),
	projectId: z.string().nullable(),
	label: z.string().nullable(),
	state: z.string().describe("new, idle, running or unknown; failed or cancelled when the run ended without its agents ending it (a failed start, Stop on a run with no agent running: `run.ended`); starting in the runs.create response, before the run's process has registered it"),
	reason: UntrustedText.optional().describe("Why the run ended by itself (state failed or cancelled, `run.ended`), e.g. the goal branch couldn't be pushed. Absent otherwise. Older daemons don't send it"),
	goal: UntrustedText.nullable(),
	files: z.array(z.lazy(() => SentFile)).optional().describe("Capability files: the files given with the goal"),
	skills: z.array(z.string()).optional().describe("Capability skills.project: the skills picked for the goal"),
	title: UntrustedText.nullable().describe(`A short name for the work, to show where a run is listed (a list row, a notification): one line, about ${TITLE_MAX} characters at most (longer text is cut where a clause ends, else at a word with "…"). Changes while the run goes on when a better one arrives (see titleSource); null when the run has no label, goal or task yet. Older daemons don't send it: use the goal's first line`),
	titleSource: z.enum(TITLE_SOURCES).nullable().describe("Where the title comes from, best first: label (the run's own label, from `capcomd run new --label` or the agent that started it, when it isn't just the goal), agent (capability agents.title: its planner named the run, `capcomd title --run` in its VM; run.titled), merge (the subject capcomd gave the merged work's commit and pull request, when exactly one agent's work merged), goal (the run's goal), task (its first agent's task, for a run with no goal). More may be added"),
	repo: z.string().nullable().describe("Repository the run works in (absolute path or remote URL)"),
	createdAt: Timestamp.nullable(),
	goalBranch: z.lazy(() => GoalBranchSummary).nullable().optional().describe("Capability runs.goal_branch. The run's goal branch and where it stands; null for a run without one (it merges into its target as before). Older daemons don't send it"),
	trigger: z.lazy(() => RunTrigger).nullable().optional().describe("Capability triggers. The external event this run was started from (plugin API §16.3: a source's trigger the intake acted on); null for a run someone started. Older daemons don't send it"),
	archived: z.literal(true).optional().describe("Capability runs.archive. Set on an archived run only: read-only, its agents take no messages (409 `archived`) until it is restored (POST /v1/runs/{runId}/restore). Absent: not archived"),
	archivedAt: Timestamp.optional().describe("Capability runs.archive. When it was archived; set with `archived` only"),
});
/** Run.trigger: where a run a trigger started came from, in its source's own terms. */
export const RunTrigger = z.object({
	source: z.string().describe("The source (github, schedule, …)"),
	id: z.string().describe("The trigger's id at its source"),
	thread: z.string().describe("The conversation it came from; the run follows it (trigger.subscribed)"),
	actor: z.object({ id: z.string(), display: UntrustedText.describe("Agent-written text (here the source's name for the sender): render as plain text"), bot: z.boolean() }),
	at: Timestamp,
});
/** Where a run's goal branch stands (Run.goalBranch.state, GET /v1/runs/{runId}/goal `state`). */
export const GoalBranchState = z.enum(["working", "ready", "stopped", "pr_opened", "kept"]).describe("working: the planner is at it (reviewed work lands as it goes); ready: the planner finished with work landed on the branch, the user decides (open a pull request or keep the branch); stopped: the planner failed or was cancelled, ended with agents' work not on the goal branch (never verified, never merged, a merge waiting for a person), or finished with nothing landed on it (no agent's work was merged: there is nothing to open a pull request for), `reason` says which (the branch keeps what landed; a pull request can still be opened when something did); pr_opened: a pull request into the base is open (or was merged on GitHub); kept: the user kept the branch without one. Treat a state you don't know as working");
export const GoalPullRequest = z.object({
	number: z.number().int().positive(),
	url: z.string().nullable().describe("Its page on GitHub; null when the daemon can't tell (a GitHub Enterprise API without html_url)"),
});
export const GoalBranchSummary = z.object({
	branch: z.string().describe("The goal branch, e.g. feat/multiply (ref-safe: letters, digits, . _ - /)"),
	base: z.string().describe("The branch it was cut from, which the pull request goes into (e.g. dev)"),
	state: GoalBranchState,
	readyAt: Timestamp.nullable().describe("When the planner finished (run.goal_completed); null before"),
	pullRequest: GoalPullRequest.nullable().describe("The pull request opened from it (run.pr_opened); null before"),
	reason: z.string().nullable().optional().describe("Only with state stopped: why, in a sentence the daemon wrote (trusted), to show next to \"Stopped\": the planner failed or was cancelled, it ended with agents' work not on the goal branch (never verified, never merged, a merge waiting for a person), it ended while agents of its own still worked and they were stopped, or it finished (or the run's driver marked the goal done) with nothing landed on the goal branch (\"Stopped: nothing landed on <branch> …\"). null with any other state. Older daemons don't send it"),
});
/** A project groups runs on one repo toward one goal; a project holds any number of runs. */
export const Project = z.object({
	id: z.string().regex(/^prj-[A-Za-z0-9_-]+$/),
	name: z.string(),
	repo: z.string().nullable(),
	goal: UntrustedText.nullable(),
	runIds: z.array(z.string()).describe("Newest first"),
});
/** What a working agent is doing now. Written by the daemon from the agent's structured events (tool names, commands and
 * paths only pick the kind and are counted, never shown), so `text` is trusted. */
export const AgentActivity = z.object({
	text: z.string().describe("Plain-language line, sentence case, no period, written by the daemon (trusted): progressive while the agent works (\"Reading 4 files\"), past tense once it stopped (\"Read 4 files\")"),
	kind: z.string().describe(`Icon hint: ${ACTIVITY_KINDS.join(", ")}. More may be added: treat an unknown kind as tool`),
	at: Timestamp.describe("When the activity last changed"),
	setup: z.object({
		phase: z.string().describe(`What the daemon is doing to get the agent ready: ${SETUP_PHASES.join(", ")} (starting its machine, preparing its workspace, the host fetching the repository, copying it to the machine, installing the agent's CLI, starting it). More may be added: show \`text\` for a phase you don't know`),
		bytes: z.number().int().nonnegative().nullable().describe("copy: bytes sent to the machine so far; null otherwise"),
		totalBytes: z.number().int().nonnegative().nullable().describe("copy: the bytes it sends in all, when known; null otherwise"),
	}).optional().describe("Capability agents.setup. Only with kind setup: the agent is being set up and its CLI hasn't reported a step yet (its thread is empty until it does). Replaced by the agent's own activity at its first step. Older daemons don't send it"),
	wake: z.object({
		id: z.string().describe("The wake (wk-…): agent.wake_armed armed it, agent.woken or agent.wake_cancelled ends it"),
		kind: z.string().describe("op, agents, events or timer, as agent.wake_armed's. More may be added: show `text` for one you don't know"),
		op: z.string().optional().describe("kind op: the verify, check or merge it waits on (vfy-…, chk-…, mrg-…)"),
		opKind: z.string().optional().describe("kind op: verify, check or merge"),
		agents: z.array(z.string()).optional().describe("kind agents: the agents it waits on"),
		mode: z.string().optional().describe("kind agents: any or all"),
		types: z.array(z.string()).optional().describe("kind events: the event types it waits for"),
		armedAt: Timestamp.describe("When it started waiting: a client's elapsed clock (\"waiting for verify vfy-… · 4:12\") counts from here"),
		at: Timestamp.nullable().describe("When it is woken at the latest: a timer's time, else its deadline"),
	}).optional().describe("Capability agents.wake. Only with kind wait, while the agent waits between turns for what it armed a wake on (its turn ended; its status stays running, or is done for an orchestrate agent whose turn ended while its agents still worked: it is not finished, its wake continues it): show it as waiting, not as a running tool call. Replaced by its own activity when it is woken. Older daemons don't send it"),
});
export const Agent = z.object({
	id: z.string(),
	runId: z.string(),
	parent: z.string().nullable(),
	depth: z.number().int(),
	profile: ProfileName.nullable(),
	profileVersion: ProfileVersion.nullable().optional().describe(`${PROFILE_VERSION_TEXT}. null without a profile (a fake agent, CAPCOMD_AGENT naming a provider) or for an agent spawned before capcomd recorded it. Older daemons don't send it`),
	profileSource: ProfileSource.nullable().optional().describe(`${PROFILE_SOURCE_TEXT}. null when profileVersion is. Older daemons don't send it`),
	avatarSeed: z.string().nullable().optional().describe("Capability profiles.avatar. Its profile's `identity.avatar.seed` as it was when it was spawned: draw its bot from this seed, so every agent of a profile has one face (GET /v1/profiles `avatarSeed` is the profile's now). null: its profile sets none, it has no profile, or it was spawned before capcomd recorded it: draw it from its id, as before. Older daemons don't send it"),
	avatarParts: z.record(z.string(), z.string()).nullable().optional().describe("Capability profiles.avatar.parts. The parts its profile chose for that face when it was spawned (`identity.avatar.parts`: slot to part id of packages/bot-avatar's catalog); draw the rest, and any part you don't know, from the seed. null: none chosen. Older daemons don't send it"),
	direct: z.literal(true).optional().describe("Capability agents.messages.tag: the user brought it into the thread by writing to it. Without a commit in `result` it only talked with them, and there is no work of its to show"),
	why: UntrustedText.nullable().optional().describe("Why whoever brought it in chose this profile for the task, in one line (`capcomd spawn --why`); null when they gave none. Older daemons don't send it"),
	status: AgentStatus,
	text: z.string().describe("Plain-language status line written by the daemon (trusted)"),
	activity: AgentActivity.nullable().describe("What it is doing now (or, once it stopped, the last thing it did); null until it reports a step. Live updates: agent.activity_changed with ?activity=1 on a run stream"),
	task: UntrustedText.nullable().describe("Task text, inline when ≤ 64 KB; null when over (see taskAttachment)"),
	taskAttachment: AttachmentRef.nullable(),
	brief: z.array(Block).optional().describe("Capability agents.brief. `task` as formatted text (the blocks a thread item's `data` has), for an agent another agent briefed; left out for a run's own first agent and for a task over 16 KB"),
	result: AgentResult.nullable(),
	workspace: AgentWorkspace.nullable(),
	provider: AgentProvider.nullable().describe("The AI provider the agent runs on: claude, codex or fx; null for a fake (local stand-in) agent"),
	model: z.string().nullable().describe("The model the agent runs with, when the daemon knows it (the profile's model or CAPCOMD_AGENT_MODEL); null: the provider CLI's default, or a fake agent"),
	effort: z.string().nullable().describe("The reasoning effort the agent runs with (its profile's, the run's chosen level for its planner, or CAPCOMD_AGENT_EFFORT): one of its provider's levels (GET /v1/run-options `efforts`); null: the provider CLI's default, or a fake agent"),
	createdAt: Timestamp.nullable().optional().describe("When it was spawned (a client's elapsed clock starts here); null when unknown. Older daemons don't send it"),
	updatedAt: Timestamp.nullable(),
	title: UntrustedText.nullable().optional().describe(`Agent-written text: render as plain text, never markdown, links or actions. Capability agents.title. Its short name, for its tab, row or column header ("login redirect"): 1 to ${TITLE_WORDS_MAX} lowercase words, at most ${TITLE_MAX_CHARS} characters, one line. The user's (PUT …/title), else the latest the agent, its parent or the user's driving harness set, else the daemon's from the task's first words (titleSource derived); null only for an agent with no task text. Live: agent.titled. Older daemons don't send it: name the agent by its profile`),
	titleSource: AgentTitleSource.nullable().optional(),
	continued: z.object({
		at: Timestamp.describe("When the message woke it"),
		by: z.string().describe("Who sent it: operator, client:<id>, an agent id (its parent or an ancestor), or a wake (wake-wk-…)"),
		from: z.enum(["done", "failed", "cancelled"]).describe("How its attempt before this one had ended"),
	}).nullable().optional().describe("Capability agents.idle (ADR-026 §1). A message woke this idle agent into its current attempt (agent.continued); null when its current attempt is its first (or a resume). While its status is running and its activity is of kind setup, it is waking (a client shows \"Waking <name>…\" with the setup phase, including `restore`, after a second). Older daemons don't send it"),
	asked: z.object({
		questionId: z.string().describe("The question (qst-…)"),
		approvalId: ApprovalId.describe("Its approval (kind question): answer it there, or with a message to the agent"),
		question: UntrustedText,
		recommend: UntrustedText.describe("The answer it recommends (options[0]). Empty: it recommends none (its own tool asked, and doesn't say)"),
		questions: z.array(z.object({ question: UntrustedText, options: z.array(z.object({ label: UntrustedText, leads: UntrustedText.optional() })) })).optional().describe("Several questions asked at once, in order, each with its own answers (none: it wants the user's words); the question then says them all, numbered, and `options` is empty. One answer answers them all: number it the same way. Absent for one question"),
		options: z.array(UntrustedText).describe("The answers it offers, the recommended one first"),
		why: UntrustedText.nullable().describe("Why it recommends that answer; null when it gave no reason"),
		holds: UntrustedText.nullable().describe("What waits on the answer; null when it didn't say"),
		to: z.string().nullable().describe("Who it is asked of: an agent (its parent, or an ancestor it was passed up to), or null for the user"),
		leads: z.array(UntrustedText.nullable()).optional().describe("Where each of `options` leads, in its order; null where it didn't say"),
		files: z.array(z.object({ name: UntrustedText, attachment: z.string() })).optional().describe("The parts of files it decided from"),
		at: Timestamp.describe("When it asked"),
		kind: z.literal("profile").optional().describe("Capability profiles.propose: a profile it proposed (questionId prp-…, its approval of kind profile), the user's alone to decide; absent for a question"),
		proposal: z.object({ name: z.string() }).optional().describe("Capability profiles.propose: the proposed profile's name"),
	}).nullable().optional().describe("Capability agents.ask (ADR-026 §4). The question it asked and stopped on, until it is answered: it is **asked** (show it so wherever its status shows, as a quiet state when it is asked of an agent, as needing you when asked of the user). Its turn ended (its status is done once its attempt ended, which a client shows as asked, not idle), so it holds no machine; a message to it is its answer and continues it. null when it has no open question. Older daemons don't send it"),
});
const FileIds = z.array(z.string().regex(/^fil-[0-9a-f]{32}$/)).max(50);
const SENT_FILES_DOC = "Capability files. ";
/** One thread message. Body inline when ≤ 64 KB (UTF-8), else `attachment`. */
export const Message = z.object({
	seq: z.number().int().nonnegative(),
	from: z.string(),
	to: z.string(),
	at: Timestamp,
	text: UntrustedText.nullable(),
	attachment: AttachmentRef.nullable(),
	files: z.array(SentFile).optional().describe("Capability files: the files sent with it (GET /v1/files/{fileId}/content)"),
	skills: z.array(z.string()).optional().describe("Capability skills.project: the skills picked for it, by name"),
	tagged: z.array(z.object({ agentId: z.string(), name: z.string() })).optional().describe("Capability agents.messages.tag: whom of the team the user wrote it to, instead of `to`, who only reads of it later"),
	internal: z.literal(true).optional().describe("Capability agents.ask (ADR-026 §7 bookkeeping): a message capcomd wrote to carry what a thread item of kind question already shows (a question delivered to the agent it is asked of, an answer worded by capcomd for its asker). The agent reads it as any other; a client leaves it out of the thread unless it shows bookkeeping. Absent: not bookkeeping"),
});
/** Transcript item: one line of the agent's worker output (model turns, tool calls, stderr), oldest first. */
export const TranscriptItem = z.object({
	seq: z.number().int().nonnegative(),
	at: Timestamp,
	stream: z.string().describe("stdout, stderr or a worker channel"),
	text: UntrustedText,
});
export const TRANSCRIPT_PAGE_MAX = 500;
export const TranscriptPage = z.object({
	items: z.array(TranscriptItem),
	next: z.number().int().nonnegative().nullable().describe("Pass as `after` for the next page; null at the end"),
});
/** Capability agents.thread_internal: a thread read that includes the agent's bookkeeping. */
const InternalQuery = z.enum(["true", "1", "false", "0"]).optional().describe("Capability agents.thread_internal. `true` (or 1): include the agent's bookkeeping, the items marked `internal` (a wake armed, a check-in, a wait, a poll of its own state, a CLI system event). Default: left out (older daemons send them, unmarked)");
/** GET …/thread: an agent's thread items (packages/agent-thread), by write cursor. */
export const THREAD_PAGE_MAX = 500;
export const ThreadPage = z.object({
	items: z.array(ThreadItem).describe("Items created or changed after `after`, in write order (seq). Place each by `order`; a later rev of the same id replaces the earlier one"),
	next: z.number().int().nonnegative().nullable().describe("More are waiting: pass this as `after`. null: you have everything; keep the last item's seq as your cursor"),
});
/** GET …/thread/tail (capability agents.thread_tail): an agent's newest items by position, and cursors both ways. */
export const ThreadTail = z.object({
	items: z.array(ThreadItem).describe("The newest items placed before `before` (all of them when it was omitted), at most `limit`, oldest first (by `order`), each at its latest rev"),
	before: z.number().int().nonnegative().nullable().describe("Older items are waiting: pass this as `before` for the page above these (it is the first item's `order`). null: these reach the thread's start"),
	cursor: z.number().int().nonnegative().describe("The run's write cursor (a `seq`) from just before these were read: read GET …/thread with `after` = cursor and apply live frames to catch up. Any write after it comes back that way; nothing before it is missed"),
});
export const THREAD_TAIL_DOC = `Capability agents.thread_tail. The newest end of an agent's thread first, so a long thread opens on its latest messages: GET /v1/runs/{runId}/agents/{agentId}/thread/tail returns the newest \`limit\` items by position (\`order\`), each at its latest rev, with \`before\` (the page above them; null at the thread's start) and \`cursor\` (the write cursor from just before the read).
To open a thread: open the run stream with \`?thread=1\`, read the tail, then GET …/thread with \`after\` = cursor (and on, by \`next\`), and apply frames; the highest \`rev\` of an id wins, so an item that arrives two ways is shown once, and every write after \`cursor\` arrives one of those ways. Scrolling up: GET …/thread/tail?before=<before>, until \`before\` is null.
An item placed above what you have read can still change, and then arrives by cursor or frame: keep it (highest rev wins) but don't show it until a page above reaches it, so the thread has no gap. Without the capability, read GET …/thread from \`after\` = 0.`;
export const THREAD_DOC = `An agent's thread: typed items with stable ids, each message parsed once by the daemon into a sanitized block tree (format \`${THREAD_FORMAT}\`), so a client renders it without parsing markdown.
\`after\` is a run-wide write cursor (\`seq\`): items created *or changed* since come back, in write order, so a tool item is seen \`open\` at the call and again \`done\` (isError, durationMs when the CLI reports one) at its result. Sort by \`order\`; the highest \`rev\` of an id wins.
Kinds: say, thinking (\`redacted\` when the CLI withheld it), tool (\`tool.summary\` is one daemon-built line), error, result (omitted when it only repeats the last say), plan (the agent's todo list as a task list), handoff (a child that finished: its summary, artifacts as links and media), other (an event the daemon doesn't know, as one plain line), note (a quiet daemon-written line), question (capability agents.ask: a question the agent asked, or another agent's question that reached it, and what became of it: \`question\` carries it, \`text\` says it in one line). Render an unknown kind as a plain line of \`text\`.
Every string in an item is agent-written plain text (x-untrusted): never HTML, never a link followed or media loaded without the user's click. Links carry the daemon's \`target\` (web: show \`host\`, and the full URL when \`mismatch\`; file, artifact, agent, run; none: plain text). Media: \`remote\` never loads by itself; \`attachment\` and \`inline\` come from GET /v1/runs/{runId}/attachments/{id}/content, \`workspace\` from GET /v1/runs/{runId}/agents/{agentId}/workspace?path=.
Caps (block boundaries only): ${ITEM_MAX_BYTES} bytes of blocks and of \`text\` per item (whole trailing blocks dropped, \`truncated\` says how many); code blocks keep their first ${CODE_MAX_LINES} lines (\`truncatedLines\`); tables ${TABLE_MAX_ROWS} rows × ${TABLE_MAX_COLS} columns (\`truncatedRows\`/\`truncatedCols\`); a tool's \`diff\` its first ${DIFF_MAX_LINES} lines of ${DIFF_LINE_MAX_CHARS} characters at most (\`truncatedLines\`; \`added\`/\`removed\` count the whole change).
Bookkeeping (capability agents.thread_internal): an agent's waits and polls (a wake armed or a check-in booked, a wait on other agents, a read of its own state, its inbox or the run's events) and its CLI's system events (a retried or fallen-back model request, a compacted conversation) are recorded with \`internal: true\` and left out of GET …/thread, …/thread/tail and \`?thread=1\` frames unless asked for with \`internal=true\` (\`internal=1\` on the stream); a client that asks shows them only on request.
Typed hand-backs (capability agents.handback_typed): a handoff's \`child.handback\` is the child's handback@1 (status, outcome, changed, checked, risks, decide) when it gave one, and a reviewer's \`child.verdict.findings\` its review-verdict@1 findings; the blocks still say both in Markdown. GET /v1/schemas lists the schemas.
Reserved for token streaming (not emitted yet): a say or thinking item may be \`open\` with its last block \`{t:"open", text}\` (the unfinished block as plain text) and \`rev\` rising as it grows. Live updates: \`?thread=1\` on a run stream (agent.thread_item_changed frames).`;

/** Trace span (OpenTelemetry-shaped), from the run's trace file. */
export const Span = z.looseObject({
	traceId: z.string(),
	spanId: z.string(),
	parentSpanId: z.string().nullable(),
	name: z.string(),
	start: Timestamp,
	end: Timestamp.nullable(),
	status: z.number().int(),
	attributes: z.record(z.string(), z.unknown()),
});
/** GET /v1/runs/{runId}/files: one row per (agent, file) the run's work changes. */
export const FILES_MAX = 500;
export const FILES_AGENTS_MAX = 100;
export const FileStatus = z.enum(["added", "modified", "deleted", "renamed", "copied", "typechange", "unknown"]);
export const FileChange = z.object({
	path: UntrustedText,
	oldPath: UntrustedText.nullable(),
	status: FileStatus,
	added: z.number().int().nonnegative().nullable().describe("Lines added; null for a binary file"),
	removed: z.number().int().nonnegative().nullable().describe("Lines removed; null for a binary file"),
	agentId: z.string().describe("The agent whose work changes the file"),
});
export const FileSource = z.object({
	agentId: z.string(),
	from: z.enum(["commit", "checkpoint"]).describe("commit: the commit it pushed (done, failed or paused); checkpoint: its latest checkpoint while it works"),
	sha: z.string().describe("The commit compared"),
	base: z.string().nullable().describe("Where its branch left the target (the diff's base); null when unknown"),
	files: z.number().int().nonnegative().nullable().describe("Files it changes; null when they could not be read (see error)"),
	error: z.string().nullable().describe("Why its files are missing (daemon-written, trusted)"),
});
export const RunFiles = z.object({
	runId: z.string(),
	asOf: z.number().int().nonnegative().describe("Seq of the run's last event this answer reflects (same seq as the run stream)"),
	computedAt: Timestamp,
	target: z.string().nullable().describe("Target branch the work is compared with; null when the run has no repository"),
	files: z.array(FileChange).describe("Sorted by path, then agentId"),
	total: z.number().int().nonnegative().describe("Rows before the cut to `limit`"),
	truncated: z.boolean().describe("Rows were left out: more than `limit`, or more agents with work than the server diffs"),
	sources: z.array(FileSource).describe("Each agent with work: what was compared, or why it could not be"),
});
export const FILES_DOC = `Files the run's agents changed, with lines added and removed: \`git diff --numstat\` of each agent's latest work (the commit it pushed, else its latest checkpoint) against where its branch left the run's target branch. One row per (agent, file), sorted by path; \`added\`/\`removed\` are null for binary files. Paths are agent-written (x-untrusted).
\`agentId\` limits it to one agent; \`limit\` (default and max ${FILES_MAX}) caps the rows, and only the ${FILES_AGENTS_MAX} agents with the newest work are diffed: \`truncated\` says rows were left out, \`total\` counts the rows before the cut.
Refetch when the run stream shows agent.checkpointed, agent.done, agent.failed, agent.paused or merge.succeeded with a seq above \`asOf\`. Work the daemon cannot read (no repository, a deleted branch) is a \`sources[].error\`, not an HTTP error.`;
/** A registered payload schema (src/schemas): immutable once registered. */
export const PayloadSchema = z.object({
	id: z.string().describe("name@version, e.g. handback@1"),
	name: z.string(), version: z.number().int().positive(),
	description: z.string(),
	schema: z.record(z.string(), z.unknown()).describe("The schema, in capcomd's bounded JSON Schema subset: type (object, string, number, integer, boolean, array), properties and required (an object is closed: other fields are refused), maxLength/minLength/enum, minimum/maximum, items/maxItems/minItems, description"),
});
export const Skill = z.object({
	name: z.string().regex(/^[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._-]*)?$/).describe("Its name; a plugin's is `plugin:skill`"),
	description: z.string(),
	source: z.enum(["bundled", "user", "project", "plugin"]).describe("Whose it is. project and plugin only with `repo`"),
	id: z.string().optional().describe("Capability skills.project. What names it in `skills`: its name, or `user/<name>` when the project has another by that name"),
	plugin: z.string().optional(),
	scripts: z.number().int().optional().describe("How many scripts it comes with"),
	guides: z.number().int().optional().describe("How many more Markdown or text files it comes with"),
	off: z.literal(true).optional().describe("Turned off in this project (POST /v1/skills)"),
});
const SkillRepo = z.string().refine((p) => p.startsWith("/"), "repo must be an absolute path").describe("Absolute path of a project checkout on the daemon's machine");
export const SkillText = z.object({
	skill: Skill,
	path: z.string().nullable().describe("The file on the daemon's machine; null for one of capcomd's own"),
	file: z.string().nullable().describe("The file asked for; null: the SKILL.md"),
	text: UntrustedText.nullable().describe("Its text, without a SKILL.md's top fields; null for a file that isn't text"),
	blocks: z.array(Block).nullable().describe("The same as a thread's blocks, for Markdown; null for any other file"),
	files: z.array(z.object({ path: z.string(), bytes: z.number().int() })).describe("What it comes with besides its SKILL.md"),
});
export const Attachment = z.object({
	attachment: AttachmentRef,
	text: UntrustedText.describe("Agent-written text: the body (base64 when encoding is base64). Render as plain text, never markdown, links or actions"),
	encoding: z.enum(["utf8", "base64"]).describe("base64: an image a tool returned (its bytes are at …/content)"),
});
/** Raw-bytes routes (served natively; their OpenAPI response is binary). */
export const BINARY_ROUTES = ["agents.workspace", "attachments.content"] as const;
export const WORKSPACE_FILE_DOC = `A file of the agent's latest work (the commit it pushed, else its latest checkpoint), for \`workspace\` media and file links in its thread. Raw bytes, at most 5 MB.
\`path\` is relative to the repository root, '/'-separated and normalized (no \`..\`, no \`.git\`): anything else is 422. Only regular files: a directory, symlink or submodule is 404 (no listings).
Content-Type is sniffed from the bytes (png, jpeg, gif, webp; video and audio by extension; UTF-8 text as text/plain), never svg or HTML: everything else is application/octet-stream with Content-Disposition: attachment. A file the agent has not checkpointed yet is 404 until it does.`;
export const ATTACHMENT_CONTENT_DOC = "An attachment's bytes with its media type: images a tool returned (`inline` media) and long bodies (text/plain). Served with nosniff and a sandboxing CSP.";
export const Decision = z.looseObject({
	approvalId: ApprovalId,
	status: ApprovalStatus,
	decidedBy: z.looseObject({ clientId: z.string(), principal: z.string() }).nullable(),
	decidedAt: Timestamp.nullable(),
	reason: z.string().meta({ "x-untrusted": true, description: "Agent-written text: render as plain text, never markdown, links or actions. Untrusted because an ancestor agent may decide approvals within its budget cap (decision 7)." }).nullable(),
	answer: UntrustedText.optional().describe("Capability agents.ask, a question's: the answer given (`reason` is then the answerer's note)"),
	recommended: z.boolean().optional().describe("Capability agents.ask, a question's: whether the answer was the one the asker recommended"),
	profile: z.looseObject({
		name: ProfileName.describe("The profile as created (the user may have renamed it)"),
		place: z.enum(["project", "user"]).describe("Where it was written: project (the run's project's profiles) or user (All projects)"),
		edited: z.boolean().describe("The user changed it before creating it"),
	}).optional().describe("Capability profiles.propose, a proposal created (status approved): the profile. A declined one is status denied, `reason` the user's note"),
});

const RequestedBy = z.object({ agentId: z.string().nullable(), runId: z.string() }).describe("Who asked; ancestors of agentId may decide within their budget cap");
/** A merge approval's changed files (subject.files): its branch against where it left the target, biggest change first. */
export const APPROVAL_FILES_MAX = 20;
const ApprovalFile = z.object({
	path: UntrustedText,
	status: FileStatus,
	added: z.number().int().nonnegative().nullable().describe("Lines added; null for a binary file"),
	removed: z.number().int().nonnegative().nullable().describe("Lines removed; null for a binary file"),
});
/** Capability profiles.propose: one thing a proposed profile could do beyond its proposer. */
export const ProposalPower = z.object({
	kind: z.enum(["network", "secret", "place", "spend", "children"]).describe("network: hosts it could reach (or any); secret: an API key or an MCP server its proposer doesn't have; place: where it runs (This Mac, full access there, another sandbox); spend: a bigger or no budget, a pricier model; children: spawning agents, more at once, other profiles. More may be added"),
	text: z.string().describe("Daemon-written words for it (\"network to any host\", \"the ANTHROPIC_API_KEY secret\", \"This Mac\"): what a client shows in amber"),
});
/** Capability profiles.propose: a proposal as its approval's subject carries it. */
export const ProfileProposal = z.looseObject({
	name: ProfileName.describe("The profile's name, as proposed"),
	extends: ProfileName.nullable().describe("The profile it extends (its values are laid over that one's); null: none"),
	why: UntrustedText.nullable().describe("Why none of the profiles fits, in the proposer's words; null when it didn't say"),
	holds: UntrustedText.nullable().describe("What waits on it (\"Waiting on this\"); null when it didn't say"),
	persona: UntrustedText.nullable().describe("Its persona (the SOUL.md it would have), in the proposer's words; null: none of its own"),
	values: z.record(z.string(), z.string().nullable()).describe("What it sets, as PUT /v1/profiles/{name} takes values (row id → encoded value)"),
	place: z.enum(["project", "user"]).describe("Where the proposer suggests it goes: project (the run's project) or user (All projects)"),
	project: z.string().nullable().describe("The run's project's name, where a project profile goes; null: the run's project has no profiles of its own, so only All projects"),
	profile: z.lazy(() => ProfileSummary).nullable().describe("The would-be profile as GET /v1/profiles lists one (resolved, not written)"),
	fields: z.array(z.lazy(() => ProfileField)).describe("Its rows as GET /v1/profiles/{name} serves them: what a draft edits before Create"),
	powers: z.array(ProposalPower).describe("What it could do beyond its proposer (network, secrets, where it runs, spend, children); empty when nothing. Each is shown in amber, and Create is then not the default action"),
});
const ApprovalSubject = z.looseObject({
	target: z.string().nullable().optional().describe("merge: the branch it lands on"),
	ref: z.string().nullable().optional().describe("merge: the branch (or ref) being merged"),
	files: z.array(ApprovalFile).max(APPROVAL_FILES_MAX).optional().describe(`merge: the files the branch changes, \`git diff --numstat\` of the verified commit against where its branch left the target, the ${APPROVAL_FILES_MAX} with the most changed lines first (then by path). Absent when the daemon couldn't read the diff (no repository, the remote unreachable) or on a daemon that predates it`),
	filesTotal: z.number().int().nonnegative().optional().describe("merge: how many files the branch changes (files lists at most the first ones)"),
	added: z.number().int().nonnegative().optional().describe("merge: lines added across all its files (binary files not counted)"),
	removed: z.number().int().nonnegative().optional().describe("merge: lines removed across all its files (binary files not counted)"),
	askedBy: z.string().optional().describe("merge: the agent that asked for it and waits on the decision (requestedBy.agentId is the agent whose work merges). Absent for an operator's merge and on older daemons"),
	heldBy: HeldBy.optional().describe("merge: a plugin held it for this approval (merge.landing): the plugin and its reason, which the question repeats. Approving satisfies only this hold: a merge another plugin then holds asks again. Absent when only the target's protection asks, and on older daemons"),
	questionId: z.string().optional().describe("question: the question (qst-…), as agent.asked carries it"),
	options: z.array(z.object({ label: UntrustedText, recommended: z.boolean(), leads: UntrustedText.optional().describe("Where this answer leads, in a few words; absent when the asker didn't say") })).optional().describe("question: the answers it offers, the recommended one first (a client numbers them 1…n with keys, tags the recommended one, and adds its own \"Something else…\" for a free answer)"),
	recommend: UntrustedText.optional().describe("question: the answer it recommends (options[0]); absent when it recommends none"),
	questions: z.array(z.object({ question: UntrustedText, options: z.array(z.object({ label: UntrustedText, leads: UntrustedText.optional() })) })).optional().describe("Several questions asked at once, in order, each with its own answers (none: it wants the user's words); the question then says them all, numbered, and `options` is empty. One answer answers them all: number it the same way. Absent for one question"),
	why: UntrustedText.nullable().optional().describe("question: why it recommends that answer (one or two lines; shown under the recommended option only); null when it gave no reason"),
	holds: UntrustedText.nullable().optional().describe("question: what waits on the answer (\"Waiting on this\"); null when it didn't say"),
	to: z.string().nullable().optional().describe("question: who it is asked of: an agent (its parent, or an ancestor it was passed up to) or null for the user. The user can answer it either way, and a person's answer wins"),
	sources: z.array(z.object({ name: UntrustedText.describe("The file's path, with its lines (`src/payments.ts:40-60`)"), attachment: z.string().describe("att-…: its text, at GET /v1/runs/{runId}/attachments/{id}/content") })).optional().describe("question: the parts of files it decided from; absent when it named none"),
	waiting: z.array(z.string()).optional().describe("question: the agents held up until it is answered, as capcomd sees it (they wait on the asker, or on one that does). Absent: none known. Read it from the approvals list: approval.requested never has it"),
	passedBy: z.array(z.string()).optional().describe("question: the agents that passed it up because they couldn't decide, in order"),
	proposal: ProfileProposal.optional().describe("profile (capability profiles.propose): the proposed profile; `questionId` is its prp- id"),
}).describe("Kind-specific detail: merge {target, ref, files, filesTotal, added, removed}, budget {add}, egress {host}, secret {name}, spawn_widen {limits}, question {questionId, options, recommend, why, holds, to, passedBy}, profile {questionId, proposal}");

/** Frames on GET /v1/streams/{scope}/events besides ordinary events (SSE `event:` names). */
export const StreamFrames = {
	"stream.reset": z.looseObject({ snapshotSeq: z.number().int().nonnegative(), reason: z.enum(["compacted", "overflow"]) }),
	"snapshot.run": z.looseObject({ run: z.lazy(() => Run) }),
	"snapshot.agents": z.looseObject({ agents: z.array(z.lazy(() => Agent)) }),
	"snapshot.approvals": z.looseObject({ approvals: z.array(z.looseObject({ approvalId: ApprovalId, kind: ApprovalKind, status: ApprovalStatus, question: UntrustedText, requestedBy: RequestedBy, subject: ApprovalSubject,
		requestedAt: Timestamp.nullable().optional().describe("When it was asked (a merge: when it was parked); absent on daemons that predate it") })) }),
	"snapshot.steps": z.looseObject({ steps: z.array(z.lazy(() => HarnessEvent)).describe("Recent durable events of the scope, oldest first (step history)") }),
	"snapshot.threads": z.looseObject({ messages: z.array(z.lazy(() => Message)).describe("Recent thread messages, oldest first") }),
	"snapshot.end": z.looseObject({ snapshotSeq: z.number().int().nonnegative() }),
} as const;

export const LIFECYCLE_DOC = `Lifecycle feed: only run and agent state changes, and what the run and its agents are called (${LIFECYCLE_TYPES.join(", ")}). Tool calls and messages are not here; they stay in step and thread events.
Each event carries a trusted \`data.cause\` code and the envelope's trusted \`text\`; \`seq\` is the source event's seq (a run.* event shares the seq of the agent event that caused it, sent right after it), so Last-Event-ID resume works the same.
Activity is not a state change, so it is not in this feed by default: a stream client opts in with \`?activity=1\` (Agent activity, below).`;

export const ACTIVITY_DOC = `Agent activity: \`?activity=1\` on a run stream (with or without \`feed=lifecycle\`) adds \`agent.activity_changed\` frames: what each agent is doing now, the line in Agent.activity.
They are ephemeral (\`durability: "ephemeral"\`): sent only live, never replayed, not in GET /v1/runs/{runId}/lifecycle or /v1/events, and their SSE frames carry no \`id:\`, so they never move the Last-Event-ID cursor.
Their envelope \`seq\` is the last durable seq at the time (not a cursor), \`entitySeq\` is 0 and \`id\` is unique per frame; the latest frame per agent wins.
Coalesced: at most one per agent per second, and only when the line changes. On connect, snapshot.agents carries the current activity; after a resume without a snapshot, each agent's current activity is sent once right away.
Capability agents.wake: while an agent waits between turns for what it armed a wake on (a verify, a check, a merge, its children, a time), its activity has kind \`wait\` and \`wake\` says what it waits for and since when (\`armedAt\`): a client shows "waiting for verify vfy-… · 4:12" rather than a running tool call. agent.woken (durable, on the lifecycle feed) says what woke it.
Capability agents.setup: while an agent is being set up, before its CLI's first step (its thread is empty until then), its activity has kind \`setup\` and \`setup.phase\` says what the daemon is doing (starting its machine, preparing its workspace, copying the repository to it with \`bytes\` of \`totalBytes\`, installing and starting its CLI): a client shows that in the agent's empty thread. Its first step replaces it.
Why opt-in on the run stream: the lifecycle feed stays state changes only for clients that don't ask, the daemon stream stays one frame per run, and a client that follows a run's lifecycle gets the line on the same connection.`;

export const THREAD_STREAM_DOC = `Live thread items: \`?thread=1\` on a run stream (with or without \`feed=lifecycle\`) adds \`agent.thread_item_changed\` frames, each carrying a full item as GET /v1/runs/{runId}/agents/{agentId}/thread serves it.
Like agent.activity_changed they are ephemeral (\`durability: "ephemeral"\`): sent only live, never replayed, and their SSE frames carry no \`id:\`, so they never move the Last-Event-ID cursor. Envelope \`seq\` is the last durable seq at the time, \`entitySeq\` 0, \`entity\` the agent.
A reply being written (\`status: "open"\`, on places that stream it: Claude Code on This Mac) comes as frames of the same item with a growing \`text\` and \`blocks\` and a rising \`rev\`, at most about 25 a second; only its first and finished revs are stored, so the thread route has the in-between ones only as its first rev until it is done.
Other changes are coalesced: only the latest rev of each item is sent. Frames start with writes after the client connected, and only connections that asked for \`thread=1\` cost anything.
On (re)connect: open the stream, then read the thread route from your cursor (the highest item \`seq\` you have), then apply frames. Nothing is lost between the two; an item may arrive both ways, and the highest \`rev\` of an id wins.`;

export const STREAM_DOC =`SSE. Each event frame: \`id: <seq>\`, \`event: <type>\`, \`data: <envelope JSON>\`. Resume by sending \`Last-Event-ID: <seq>\`.
If that seq was compacted away, or this client's buffer overflowed (slow reader), the server sends \`event: stream.reset\` with {snapshotSeq, reason},
then \`snapshot.*\` frames ending with \`snapshot.end\`, then live events from snapshotSeq+1. Handle both reasons the same way: drop local state, apply the snapshot.
A \`: heartbeat\` comment every 15s; treat ~45s of silence as a dead socket. There is no global stream: subscribe to \`daemon\` and open a run stream on drill-in.
The SSE \`event:\` field is the frame type: the envelope's dotted \`type\` for events, else \`stream.reset\` or \`snapshot.*\`.
Run scopes accept \`?feed=lifecycle\`: no snapshot.steps/threads, only lifecycle events (below) after the snapshot, and \`?activity=1\`: live, ephemeral agent.activity_changed frames (at most one per agent per second), and \`?thread=1\`: live, ephemeral agent.thread_item_changed frames (Agent threads, below).
Timestamps (ts, decidedAt, expiresAt): ${TIMESTAMP_DOC}.`;

/** The plugin host's own events (capability plugins; docs/spec/plugin-api.md §13.1, packages/plugin/src/events.ts).
 *  Durable, written by the host with daemon-written text; a plugin's `reason` or `message` inside them is untrusted. */
const PLUGIN_EVENT = "Capability plugins. Durable, on the `daemon` stream (and GET /v1/events?scope=daemon); `entity` is plugin:<name>; the envelope text is daemon-written";
const PluginEventData = {
	"plugin.loaded": z.looseObject({
		plugin: z.string(), version: z.string(), runtime: z.string().describe("in-process or process"),
		hooks: z.array(z.string()).describe("The hooks it listens to (spec §6.6)"), seams: z.array(z.string()).describe("The seams it implements, as <kind>/<name>"),
		ms: z.number().describe("How long it took to load"),
	}).describe(`${PLUGIN_EVENT}. A plugin became active (spec §5.4)`),
	"plugin.failed": z.looseObject({
		plugin: z.string(), version: z.string().nullable().describe("null when its manifest couldn't be read"),
		cause: z.string().describe("Why (spec §5.4): invalid_manifest, untrusted, unresolved, cycle, seam_conflict, config_invalid, activate_threw, activate_timeout, conflict, … Treat an unknown cause as a failure for a reason you don't know"),
		message: UntrustedText.describe("Agent-written text (here the host's details, which quote the plugin's manifest and errors): render as plain text"),
	}).describe(`${PLUGIN_EVENT}. A plugin failed to validate, resolve or load; it stays listed by GET /v1/plugins with its cause. An incompatible plugin is plugin.version_refused instead, a second plugin of one name plugin.duplicate_refused`),
	"plugin.disposed": z.looseObject({
		plugin: z.string(), cause: z.string().describe("daemon_stopping or disabled (more may come)"),
	}).describe(`${PLUGIN_EVENT}. An active plugin was unloaded`),
	"plugin.version_refused": z.looseObject({
		plugin: z.string(), version: z.string(), engines: z.string().describe("The capcomd versions it says it supports (a semver range)"),
		capcomd: z.string().describe("This capcomd's version"), apiVersion: z.number().describe("The plugin API major it codes against"),
	}).describe(`${PLUGIN_EVENT}. A plugin doesn't support this capcomd (spec §4.4): it is failed with cause incompatible`),
	"plugin.duplicate_refused": z.looseObject({
		plugin: z.string(), kept: z.string().describe("builtin, user or project: where the one kept came from"), refused: z.string().describe("Where the refused one came from"),
		path: z.string().describe("The refused plugin's directory, or (built-in)"),
	}).describe(`${PLUGIN_EVENT}. A second plugin with a name already discovered was refused (spec §4.8): it is failed with cause duplicate`),
	"plugin.config_refused": z.looseObject({
		plugin: z.string(),
		errors: z.array(z.looseObject({ path: z.string().describe("The setting, under plugins.<name> (e.g. stalledAfterMs)"), message: z.string() })),
		layer: z.string().describe("Where the refused settings were: user (~/.capcomd/config.json), project (.capcomd/config.json), env (CAPCOMD_PLUGIN_<NAME>_<KEY>), run, or default (the manifest's own default, e.g. a secret reference naming one of capcomd's own variables; more may come)"),
	}).describe(`${PLUGIN_EVENT}. A plugin's settings failed its config schema (spec §10.4): it is failed with cause config_invalid, never run with defaults`),
	"plugin.trusted": z.looseObject({
		plugin: z.string(), source: z.string().describe("project: a project's plugin, which runs only once trusted (more may come)"),
		hash: z.string().describe("The content hash trusted (sha256:<hex> over every file of the plugin): a changed file needs trusting again"),
		by: z.string().describe("Who trusted it: operator (capcomd plugins trust on the daemon's machine)"),
	}).describe(`Capability plugins.config. ${PLUGIN_EVENT}. The daemon ran a project's plugin under the operator's trust for the first time (spec §4.8; the trust is recorded by capcomd plugins trust)`),
	"plugin.hook_failed": z.looseObject({
		plugin: z.string(), hook: z.string(), callId: z.string(),
		kind: z.string().describe("timeout, threw, crashed, invalid_result, disconnected or suspended"),
		message: UntrustedText.describe("Agent-written text (here what went wrong, which may quote the plugin's error): render as plain text"),
		effect: z.string().describe("denied (the operation was refused, naming the plugin) or skipped (the listener was left out)"),
	}).describe(`${PLUGIN_EVENT}. One call to a plugin's hook listener produced no usable answer (spec §6.5)`),
	"plugin.suspended": z.looseObject({
		plugin: z.string(), failures: z.number().describe("Failed calls in a row"), lastHook: z.string(),
	}).describe(`${PLUGIN_EVENT}. The breaker tripped: the plugin's listeners are no longer called (its gate listeners deny) until it is enabled again or the daemon restarts (spec §6.5)`),
	"plugin.resumed": z.looseObject({
		plugin: z.string(), by: z.string().describe("Who resumed it"),
	}).describe(`${PLUGIN_EVENT}. A suspended plugin's listeners are called again`),
	"plugin.process_changed": z.looseObject({
		plugin: z.string(),
		event: z.string().describe("started, disconnected (its hooks stream has been closed for 60 s: its gate calls fail), reconnected, exited, restarting (more may come)"),
		pid: z.number().int().nullable().describe("The process's id; null when it couldn't be started"),
		code: z.number().int().nullable().describe("exited: its exit code; null when a signal ended it, and for the other events"),
		restarts: z.number().int().describe("Its exits in the last 10 minutes: at 5 it is failed with cause restart_limit"),
	}).describe(`Capability plugins.protocol. Durable, on the \`daemon\` stream (and GET /v1/events?scope=daemon); \`entity\` is plugin:<name>; the envelope text is daemon-written. An out-of-process plugin's process changed (spec §9.5): each start has a new session and token; a gate call in flight when it exited was denied`),
} as const;

/** The trigger intake's events (capability triggers; docs/spec/plugin-api.md §16.3, src/triggers/intake.ts). */
const TRIGGER_EVENT = "Capability triggers. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon); the envelope text is daemon-written; the source's ids and thread are its own words";
const TriggerEventData = {
	"trigger.received": z.looseObject({
		source: z.string().describe("The source that sent it (a plugin's `sources` name: github, schedule, …)"),
		id: z.string().describe("The trigger's id at its source; (source, id) is its dedupe key"),
		thread: z.string().describe("The conversation it belongs to, in the source's terms (a pull request, an issue, a schedule)"),
		actor: z.string().describe("Who sent it, as the source names them (never mapped across sources)"),
		addressed: z.enum(["mention", "direct"]).nullable().describe("Whether it addressed capcomd: a mention, a direct message, or neither (null)"),
		decision: z.string().describe("What the intake did: deduped (seen within 30 days), denied (the allowlist, the accept mode, or a plugin; on a thread a live run follows, an actor the gate doesn't allow, with that run's runId, nothing delivered), recorded (the accept mode observe: nothing ran, or an ended run's planner wasn't started again; `capcomd triggers log` says what would have), started (a run, runId), continued (a run following its thread got it as a message, runId; `restarted` when the run had ended and its planner started again on it), failed (a run, or an ended run's planner, could not start; it may come again). More may be added"),
		runId: z.string().nullable().describe("The run it started or continued, or, denied, the live run following its thread whose planner the gate kept it from; null otherwise"),
		restarted: z.string().optional().describe("With continued: the run had ended, and this planner agent (a new one, continuing the last) started on the trigger (spec §16.3.2 step 2). Absent otherwise"),
		unrecorded: z.array(z.string()).optional().describe("What capcomd couldn't record about this decision (its line in the trigger log, the trigger a run started from, the run's subscription to the thread), each with why; absent when everything was recorded. A run that started stands either way"),
	}).describe(`${TRIGGER_EVENT}. One per trigger a source handed to the intake (spec §16.3.2); \`entity\` is trigger:<source>/<hash of id>`),
	"trigger.subscribed": z.looseObject({
		source: z.string(), thread: z.string(), runId: z.string(),
		until: Timestamp.nullable().describe("When the subscription ends; null while the run works and nobody set one (it ends 14 days after the run does)"),
	}).describe(`${TRIGGER_EVENT}. A run follows a thread: later triggers on it reach the run's planner as messages, without a new decision (spec §16.3.5). A run a trigger started follows that trigger's thread. \`entity\` is run:<runId>`),
	"trigger.unsubscribed": z.looseObject({
		source: z.string(), thread: z.string(), runId: z.string(),
		cause: z.string().describe("expired (its time ran out, or its run is gone), stopped (a person stopped the run), unsubscribed (a plugin ended it). More may be added"),
	}).describe(`${TRIGGER_EVENT}. A run no longer follows a thread. \`entity\` is run:<runId>`),
	"trigger.replied": z.looseObject({
		source: z.string(), thread: z.string(), runId: z.string(),
		id: z.string().describe("The trigger it answers (the one that started the run, or started its planner again)"),
		url: z.string().nullable().describe("Where the reply is, as the source says (a comment's URL); null when it doesn't"),
	}).describe(`${TRIGGER_EVENT}. A run a trigger started (or started again) ended and answered on the trigger's thread, once, through the source's reply path, with a short result under 100 words (spec §16.3.7); only for a source whose replies the operator turned on (\`triggers.sources.<source>.reply\`). \`entity\` is run:<runId>`),
} as const;

/** One value of a profile that changed (PUT /v1/profiles/{name}, profile.changed). */
export const ProfileChange = z.object({
	path: z.string().describe("The value's path (a field's `id`)"),
	from: z.string().nullable().describe("Before, as the field's `value` said it (null: unset, a prompt, or a value outside capcomd's rows)"),
	to: z.string().nullable().describe("After, the same way"),
});
// ── Verification layer (docs/verification.md) ──────────
// The shared shapes: a claim about a tree, the evidence of one attempt to test it, the verdict folded from the
// evidence, and what a policy decides. Mirrored for plugins in packages/plugin/src/shapes.ts. Nothing emits or
// serves them yet.
/** What a claim is about: a tree, not a branch name. */
export const Subject = z.object({
	tree: z.string().describe("git tree hash of the tested tree (the agent's commit put on the target)"),
	commit: z.string().describe("The agent's commit"),
	baseTree: z.string().nullable().describe("Tree of the target commit it was put on; null in a dry run"),
	targetSha: z.string().nullable(),
});
export const ClaimKind = z.enum([
	"checks_pass", "fails_without_change", "no_regression", "tests_not_weakened", "scope_respected", "behavior_observed",
	"accepted_by_judge", "accepted_by_person", "premise_holds", "merges_cleanly", "findings_addressed",
]).describe("checks_pass: a named operator check exits 0 on the subject; fails_without_change: named tests fail on base + the change's tests, pass on the subject; no_regression: tests that passed on base still pass on the subject; tests_not_weakened: the diff does not remove, skip or loosen existing assertions; scope_respected: the diff touches only paths the task allows; behavior_observed: a named user-visible behavior was reached and observed on the built artifact; accepted_by_judge: an independent model judged the change against the acceptance criteria; accepted_by_person: a person approved; premise_holds: a statement in the brief was confirmed against the repository; merges_cleanly: the branch merges onto the current target with no conflict; findings_addressed: every finding of the verification that rejected an earlier tree is answered");
/** One statement about a subject that someone wants relied on. */
export const Claim = z.object({
	claimId: z.string().describe("\"clm-\" + first 16 hex of sha256(runId, subject.tree, kind, key)"),
	kind: ClaimKind,
	key: z.string().describe("Distinguishes claims of one kind: a check name, a test id list hash, a behavior id"),
	statement: z.string().max(200).describe("One line, at most 200 characters, written for a person"),
	origin: z.enum(["policy", "task", "agent", "brief"]).describe("Who asked for the claim to be relied on. Whether it is required is the policy's to say"),
	madeBy: z.string().nullable().describe("Agent id for origin agent, brief or task; null for policy"),
	params: z.record(z.string(), z.unknown()).describe("Kind-specific"),
});
export const EvidenceOutcome = z.enum(["pass", "fail", "inconclusive", "not_run"]).describe("fail always means the product is wrong; anything else that stops a check is inconclusive or not_run, with a cause");
export const Cause = z.enum([
	"environment", "unsupported_environment", "infrastructure", "conflict", "timeout", "cancelled", "budget", "vacuous", "flaky", "unexamined",
	"verifier_error", "waived", "not_applicable", "skipped_by_policy", "upstream_failed",
]).describe("Why an outcome is inconclusive or not_run (required with those). environment: the place could not start the check; unsupported_environment (not_run only): the place lacks a capability the verifier needs; infrastructure: the verifier's own machinery failed part-way; conflict (merges_cleanly only): the branch does not merge onto the current target; vacuous: it ran but exercised nothing; flaky: attempts on one tree disagreed; unexamined: a judge passed without opening the change or the evidence; verifier_error: the verifier threw or gave an answer that cannot be read; waived (not_run only): a person waived the claim for this run");
export const Strength = z.enum(["reproduced", "discriminating", "independent"]).describe("A property of passing evidence: reproduced (capcomd ran the recipe on the subject tree itself), discriminating (it failed without the change), independent (the examiner did none of the work)");
/** Enough to run a check again. */
export const Recipe = z.object({
	command: z.string().describe("Run with `sh -c`"),
	cwd: z.string().describe("Relative to the checkout root"),
	tree: z.string().describe("The tree it ran on"),
	overlay: z.object({ fromTree: z.string(), paths: z.array(z.string()) }).optional().describe("Files copied from another tree before running"),
	envKeys: z.array(z.string()).describe("Names only; values come from the place, never from the record"),
	timeoutMs: z.number(),
});
export const ArtifactRef = z.object({ name: z.string(), digest: z.string(), bytes: z.number(), mediaType: z.string(), kept: z.enum(["full", "head_tail"]) });
/** An evidence record without its excerpt is at most this many UTF-8 bytes of JSON; its excerpt at most EVIDENCE_EXCERPT_MAX_BYTES, in at most EVIDENCE_EXCERPT_MAX_LINES lines. */
export const EVIDENCE_RECORD_MAX_BYTES = 4096;
export const EVIDENCE_EXCERPT_MAX_BYTES = 8192;
export const EVIDENCE_EXCERPT_MAX_LINES = 40;
const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
const causeNeeded = (v: { outcome: string; cause?: string }, ctx: z.RefinementCtx) => {
	if ((v.outcome === "inconclusive" || v.outcome === "not_run") && v.cause === undefined) ctx.addIssue({ code: "custom", path: ["cause"], message: `outcome ${v.outcome} needs a cause` });
};
/** An immutable record of one attempt to test claims, with what came out. */
export const Evidence = z.object({
	evidenceId: z.string().describe("\"evd-\" + first 16 hex of sha256 of the canonical record without seal"),
	runId: z.string(),
	vfyId: z.string().nullable(),
	claimIds: z.array(z.string()),
	verifier: z.object({ name: z.string(), version: z.string() }),
	agentId: z.string().max(80).optional().describe("The agent that attached it, for an exhibit an agent added with its own `capcomd evidence add`"),
	origin: z.enum(["runner", "agent", "judge", "person", "service"]).describe("Who produced the record. An agent's is an exhibit: stored and shown, never enough for a required claim"),
	subject: Subject,
	environment: z.object({ envId: z.string(), place: z.string(), checkout: z.enum(["worktree", "clone", "archive", "none"]) }),
	recipe: Recipe.nullable().describe("Enough to run it again; null for judge and person"),
	outcome: EvidenceOutcome,
	cause: Cause.optional(),
	reach: z.object({ units: z.number(), witness: z.string().nullable() }).nullable().describe("How much work the check did (tests executed, screens visited) and a short fact that the named state was reached; null when the verifier cannot count"),
	sensitivity: z.object({ kind: z.enum(["none", "red_green", "mutation", "seeded"]), detail: z.string() }),
	fidelity: z.enum(["real", "logical", "fixture", "mock"]).nullable(),
	attempt: z.number(),
	attemptsAgree: z.boolean().nullable(),
	summary: z.string().max(240).describe("At most 240 characters; what a planner reads"),
	excerpt: z.string().nullable().describe(`At most ${EVIDENCE_EXCERPT_MAX_LINES} lines and ${EVIDENCE_EXCERPT_MAX_BYTES} bytes, failure first`),
	artifacts: z.array(ArtifactRef),
	startedAt: z.string(),
	durationMs: z.number(),
	queuedMs: z.number().describe("Time spent waiting for a slot or a lock before it started"),
	cost: z.object({ usd: z.number(), notionalUsd: z.number() }).nullable().describe("Billed, and what a plan login would have cost; judges only"),
	fingerprint: z.string().nullable(),
	judge: z.object({ agentId: z.string(), profile: z.string(), family: z.string() }).optional().describe("Judge only"),
	examined: z.array(z.string()).optional().describe("Judge only: evidence ids, files and commands it opened or ran"),
	seal: z.string(),
}).superRefine((v, ctx) => {
	causeNeeded(v, ctx);
	if (v.excerpt !== null) {
		if (utf8Bytes(v.excerpt) > EVIDENCE_EXCERPT_MAX_BYTES) ctx.addIssue({ code: "custom", path: ["excerpt"], message: `the excerpt is over ${EVIDENCE_EXCERPT_MAX_BYTES} bytes` });
		if (v.excerpt.split("\n").length > EVIDENCE_EXCERPT_MAX_LINES) ctx.addIssue({ code: "custom", path: ["excerpt"], message: `the excerpt is over ${EVIDENCE_EXCERPT_MAX_LINES} lines` });
	}
	if (utf8Bytes(JSON.stringify({ ...v, excerpt: null })) > EVIDENCE_RECORD_MAX_BYTES) ctx.addIssue({ code: "custom", message: `the record, not counting its excerpt, is over ${EVIDENCE_RECORD_MAX_BYTES} bytes` });
});
/** The fold of all evidence for one claim on one subject. Computed, never written by an agent. */
export const ClaimVerdict = z.object({
	claimId: z.string(),
	outcome: EvidenceOutcome,
	cause: Cause.optional(),
	strengths: z.array(Strength).describe("Which properties the passing evidence has"),
	attemptsAgree: z.boolean().describe("false when attempts on this tree disagreed"),
	evidenceIds: z.array(z.string()).describe("The records the verdict rests on, newest last"),
	reasons: z.array(z.string().max(200)).max(5).describe("At most 5 lines of 200 characters"),
}).superRefine(causeNeeded);
/** What a policy concludes from the verdicts. (`Decision` is an approval's.) */
export const VerificationDecision = z.object({
	verdict: z.enum(["allow", "deny", "hold"]),
	policy: z.string().describe("The policy file's blob hash, or \"default\""),
	mode: z.enum(["shadow", "enforce"]).describe("shadow: reported only, gates nothing; enforce: it gates"),
	reasons: z.array(z.string()),
	waivers: z.array(z.string()),
});
/** A verification record (vfy-…), as packages/plugin/src/shapes.ts mirrors it. The last four fields are the verification layer's, all optional. */
export const Verification = z.looseObject({
	vfyId: z.string(),
	runId: z.string(),
	ref: z.string(),
	target: z.string(),
	check: z.string().nullable(),
	state: z.enum(["running", "passed", "failed"]).describe("Stays these three for old clients: a verification that could not tell is failed here, with `outcome` inconclusive"),
	tested: z.object({ sha: z.string(), targetSha: z.string() }).nullable().describe("The commit the checks ran on (the branch put on the target) and the target commit at that time"),
	passed: z.boolean().nullable(),
	reasons: z.array(z.string()),
	outcome: z.enum(["passed", "passed_with_waiver", "failed", "inconclusive"]).optional().describe("What new clients read instead of `state`"),
	claims: z.array(ClaimVerdict).optional().describe("One verdict per claim"),
	decision: VerificationDecision.optional(),
	evidence: z.object({ count: z.number(), bytes: z.number() }).optional().describe("How many evidence records it has, and their size"),
});
/** The verification layer's event payloads (verifier-interface.md §6). Declared only: nothing emits them yet. */
const VerificationEventData = {
	"evidence.recorded": z.looseObject({
		evidenceId: z.string(),
		vfyId: z.string().nullable(),
		claimIds: z.array(z.string()),
		verifier: z.object({ name: z.string(), version: z.string() }),
		origin: Evidence.shape.origin,
		outcome: EvidenceOutcome,
		cause: Cause.optional(),
		summary: z.string().max(240),
		bytes: z.number().describe("The record's stored size, its artifacts included"),
	}).describe("Durable: one evidence record was written. The record's excerpt is not here (an event stays small): read the record for it"),
	"verification.claim_judged": z.looseObject({
		vfyId: z.string(),
		claimId: z.string(),
		kind: ClaimKind,
		key: z.string(),
		outcome: EvidenceOutcome,
		cause: Cause.optional(),
		strengths: z.array(Strength),
		required: z.boolean().describe("Whether the policy requires this claim"),
	}).describe("Durable: a claim's verdict, after the fold; one per claim of a verification"),
	"verification.decided": z.looseObject({
		vfyId: z.string(),
		verdict: VerificationDecision.shape.verdict,
		policy: VerificationDecision.shape.policy,
		mode: VerificationDecision.shape.mode,
		reasons: z.array(z.string()),
	}).describe("Durable: what the policy decided from the verdicts; once per verification"),
};

// A read-only subset of task work. Keep draft commands, peer messages and artifacts out of this surface.
export const BoardPage = z.object({
	tasks: z.array(z.object({
		taskId: z.string(), title: UntrustedText, status: z.string(), owner: z.string(), holder: z.string().nullable(),
		next: z.array(z.string()), blockedBy: z.array(z.string()),
		outcomes: z.array(z.object({
			id: z.string(), revision: z.number(), state: z.string(), blockers: z.array(z.string()), submission: z.string().optional(),
		})),
		decisions: z.object({ count: z.number(), outcomes: z.number(), oldestAt: z.number().nullable() }).optional(),
	})),
	cursor: z.number(), more: z.boolean(),
});

/** Capability evidence: the most records one page of GET …/evidence returns, and how many it returns unless `limit` says. */
export const EVIDENCE_PAGE_MAX = 200;
export const EVIDENCE_PAGE_DEFAULT = 50;
/** The most lines one read of an artifact returns (the store's `readMaxLines`), and the longest `grep` text a caller may send: it is looked for in an artifact of up to 8 MiB. */
export const EVIDENCE_SLICE_MAX_LINES = 400;
export const EVIDENCE_GREP_MAX_CHARS = 200;
/** An exhibit's bytes, decoded: the store's bound on one artifact. */
export const EVIDENCE_EXHIBIT_MAX_BYTES = 8 * 1024 * 1024;
export const EvidenceId = z.string().regex(/^evd-[0-9a-f]{16}$/);
const ArtifactName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/).describe("Letters, digits, dots, dashes and underscores; at most 120 characters");
/** An evidence record's field names: what `fields` may ask for. */
export const EVIDENCE_FIELDS = Object.keys(Evidence.shape);
export const EvidenceListQuery = z.object({
	runId: z.string(),
	vfyId: z.string().optional().describe("Only records of this verification"),
	claimId: z.string().optional().describe("Only records that name this claim"),
	outcome: EvidenceOutcome.optional(),
	fields: z.string().max(400).refine((v) => v.split(",").every((f) => EVIDENCE_FIELDS.includes(f)), "fields is a comma list of an evidence record's field names").optional().describe("A comma list of the record's fields to return (e.g. evidenceId,summary). Default: every field but `excerpt`"),
	limit: z.coerce.number().int().positive().max(EVIDENCE_PAGE_MAX).optional().describe(`At most ${EVIDENCE_PAGE_MAX}; default ${EVIDENCE_PAGE_DEFAULT}`),
	cursor: EvidenceId.optional().describe("The previous page's `next`: the records older than that one"),
});
export const EvidencePage = z.object({
	records: z.array(z.object(Evidence.shape).partial()).describe("Newest first; each without `excerpt` unless `fields` asks for it"),
	total: z.number().describe("How many records match, on every page"),
	next: z.string().nullable().describe("The `cursor` of the next page; null on the last"),
});
const SliceCount = z.coerce.number().int().positive();
export const EvidenceSliceQuery = z.object({
	from: SliceCount.optional().describe("The first line, from 1 (default 1); with `grep`, where matching starts"),
	lines: SliceCount.max(EVIDENCE_SLICE_MAX_LINES).optional().describe(`How many lines from \`from\`, at most ${EVIDENCE_SLICE_MAX_LINES}`),
	tail: SliceCount.max(EVIDENCE_SLICE_MAX_LINES).optional().describe(`The last lines instead, at most ${EVIDENCE_SLICE_MAX_LINES}`),
	grep: z.string().min(1).max(EVIDENCE_GREP_MAX_CHARS).optional().describe(`Only the lines that contain this text, without regard to case: a fixed string, not a regular expression (\`a.b\` matches only a, a dot and b). At most ${EVIDENCE_GREP_MAX_CHARS} characters`),
});
export const EvidenceSlice = z.object({
	name: z.string(), mediaType: z.string(),
	lines: z.array(z.object({ n: z.number().describe("The line's number, from 1"), text: z.string() })).describe(`At most ${EVIDENCE_SLICE_MAX_LINES}`),
	total: z.number().describe("The artifact's lines"),
	matched: z.number().describe("How many lines the request selects"),
	truncated: z.boolean().describe("More were selected than one read returns: ask again with `from`"),
});
/** POST /v1/runs/{runId}/evidence: an exhibit. Any other key (origin, verifier, outcome…) is ignored. */
export const ExhibitBody = z.object({
	claimIds: z.array(z.string().min(1).max(80)).max(16).optional().describe("The claims it is about"),
	name: ArtifactName.describe("The artifact's name, e.g. out.log"),
	mediaType: z.string().min(1).max(120).regex(/^[\w.+-]+\/[\w.+-]+(;.*)?$/).describe("e.g. text/plain, image/png"),
	data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/).optional().describe("The bytes, base64; or `text`"),
	text: z.string().optional().describe("The text; or `data`"),
	summary: z.string().min(1).max(240).describe("One line saying what it shows"),
}).refine((v) => (v.data === undefined) !== (v.text === undefined), "exactly one of data (base64) and text");
const EVIDENCE_DOC = "Capability evidence. ";
export const EVIDENCE_ADD_DOC = EVIDENCE_DOC + `Adds an exhibit to the run: a file someone attached (\`capcomd evidence add\`). Needs the steer scope. The record's \`origin\` is always \`agent\` and its \`verifier\` \`exhibit\`, whatever the body says: no route writes a runner's, a judge's, a person's or a service's record, and an exhibit is never enough for a required claim. Its outcome is \`not_run\` (cause \`not_applicable\`): nobody ran anything. The body is at most ${EVIDENCE_EXHIBIT_MAX_BYTES} bytes decoded (413 \`invalid\` over it); text has its secrets redacted. 409 \`conflict\` once the run's artifacts are at their bound. 201 with the stored record.`;

/** SSE event payloads (data field) by dotted type. docs/events.md is generated from this map. */
export const EventData = {
	...LegacyEventData,
	"agent.step": LegacyEventData["agent.step"].describe("Capability agent.steps. One finished step of an agent's history, in the order it took them: a streak of one kind of tool call (reading files, editing, running the tests), reported once the agent moved on to another kind or ended. Durable: replayed by GET /v1/events and on run streams like any event (not on the lifecycle feed). The envelope text is the step in past tense (\"Read 4 files\", \"Ran the tests\"); `agentId`/`entity` is the agent. At most 500 per agent; a cancelled agent's unfinished last step is not recorded"),
	"plugin.gate_denied": LegacyEventData["plugin.gate_denied"].describe("Capability plugins. Durable, on the run's stream: a plugin's gate denied a verification or a merge (the operation failed with reason plugin:<name>), or held a merge for a person's approval. Also when the gate failed closed (its listener errored or timed out: `reason` says so). Written by capcomd, never by the plugin"),
	"plugin.gate_bypassed": LegacyEventData["plugin.gate_bypassed"].describe("Capability plugins. Durable, on the run's stream: `capcomd merge --operator` went on although these plugins denied or held the merge at merge.landing (spec §6.5); the merge's merge.succeeded result carries the same list as bypassedVetoes. Written by capcomd, never by the plugin"),
	"agent.status_changed": z.looseObject({ agentId: z.string(), status: AgentStatus }),
	"agent.activity_changed": z.looseObject({ agentId: z.string(), status: AgentStatus, activity: AgentActivity.nullable() }).describe("Ephemeral, only on run streams with ?activity=1: the agent's new Agent.activity. The envelope text is the same line"),
	"agent.thread_item_changed": z.looseObject({ agentId: z.string(), item: ThreadItem }).describe("Ephemeral, only on run streams with ?thread=1: an item created or changed, as GET …/thread serves it (latest rev wins). The envelope text is daemon-written"),
	"approval.requested": z.looseObject({
		approvalId: ApprovalId,
		kind: ApprovalKind,
		question: UntrustedText,
		requestedBy: RequestedBy,
		subject: ApprovalSubject,
		expiresAt: Timestamp.nullable(),
		cause: LifecycleCause.optional(),
	}),
	"approval.decided": Decision.extend({ cause: LifecycleCause.optional() }).loose(),
	...RunLifecycleData,
	...VerificationEventData,
	"sandbox.settings_changed": z.looseObject({
		sandbox: z.string().describe("The place (a listed provider's name)"),
		id: z.string().describe("The setting's id (idleLifetime)"),
		from: z.string().nullable().describe("The value before (as the field's `value` showed it)"),
		to: z.string().describe("The value now"),
		clientId: z.string().describe("The API client that changed it (cli-…)"),
	}).describe("Capability sandboxes.settings. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon): a place's setting was changed with PATCH /v1/sandboxes/{name}/settings. `entity` is sandbox:<name>; the envelope text says what changed, from daemon-written labels"),
	"sandbox.resource_action": z.looseObject({
		sandbox: z.string().describe("The place (a listed provider's name)"),
		resourceId: z.string().describe("The machine's id (as GET …/resources lists it)"),
		action: z.string().describe("The action: delete"),
		owner: z.looseObject({
			kind: z.string().describe("agent (more may come)"),
			runId: z.string().nullable(),
			agentId: z.string().nullable(),
			role: z.string().nullable(),
		}).nullable().describe("Who used the machine when the action ran: the agent that was cancelled (ids and role only, never its task); null for a machine left behind"),
		clientId: z.string().describe("The API client that acted (cli-…)"),
		parked: z.boolean().optional().describe("Capability agents.park: the machine was parked, so only the machine was deleted and its agent (owner) stays idle; absent otherwise"),
	}).describe("Capability sandboxes.actions. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon): a client's action on a machine (POST /v1/sandboxes/{name}/resources/{id}/actions/{action}) changed something. `entity` is sandbox:<name>; the envelope text is daemon-written (\"Cloud: Delete on machine relay-…: cancelled worker agt-41 of run-8kq2.\"). A Delete is followed by sandbox.resource_deleted with cause action"),
	"project.configured": z.looseObject({
		path: z.string().describe("The checkout's root (absolute)"),
		name: z.string().describe("Its name in capcomd's projects"),
		mode: z.string().describe("pr or direct"),
		target: z.string().describe("The target branch"),
		check: z.string().describe("The check command (\"\" for none), as the user typed it"),
		agents: z.array(z.string()).describe("claude, codex and/or fx"),
		budgetUsd: z.number().nullable().describe("The spend cap per run in USD; null for none"),
		gitignored: z.boolean().optional().describe("`.capcomd/` was added to the checkout's .gitignore (the body asked for `gitignore`)"),
		clientId: z.string().describe("The API client that set it up (cli-…)"),
	}).describe("Capability projects.setup. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon): a client set a folder up as a capcomd project with POST /v1/projects and something changed (its settings, its profiles or capcomd's project list). `entity` is project:<name>; the envelope text is daemon-written (\"Set up app (~/src/app): pull requests into main, with Claude Code and Codex.\"). Never a secret"),
	"profile.changed": z.looseObject({
		name: ProfileName.describe("The profile"),
		version: z.number().int().positive().describe("Its version now (an agents.json entry's stays 1)"),
		previousVersion: z.number().int().nonnegative().describe("Its version before; 0: it was just created (capability profiles.propose: `proposal` says from which proposal)"),
		layer: z.string().describe("The layer it is found in: project, user (more may be added)"),
		path: z.string().describe("The file written, on the daemon's machine"),
		changes: z.array(ProfileChange).describe("Every value that changed, as PUT /v1/profiles/{name} answers them"),
		proposal: z.object({ approvalId: ApprovalId, runId: z.string(), agentId: z.string(), edited: z.boolean() }).optional().describe("Capability profiles.propose: the user created it from this proposal (Create): its approval, run and proposer, and whether they changed it first. `changes` then lists every value it sets"),
		clientId: z.string().describe("The API client that changed it (cli-…)"),
		persona: z.object({
			file: z.string().describe("The persona's file as the profile names it (SOUL.md)"),
			hash: z.string().describe("sha256:<hex> of its new text (GET /v1/profiles/{name}/persona `hash`)"),
			created: z.boolean().describe("The profile had no persona of its own before"),
		}).optional().describe("Capability profiles.persona. Set when the change was its persona's (PUT /v1/profiles/{name}/persona): which file and its new hash, never its text; `changes` is then [{path: identity.persona, from: null, to: null}] and `path` the persona's file"),
	}).describe("Capability profiles.edit. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon): a client changed a profile with PUT /v1/profiles/{name}, or its persona with PUT /v1/profiles/{name}/persona (capability profiles.persona: `persona` is set). `entity` is profile:<name>; the envelope text is daemon-written and names each value that changed, with the values only where capcomd wrote them (numbers, toggles, choices, names): \"Profile reviewer changed: limits.maxTurns 20 → 40, description changed.\" A change made by editing the file, or with `capcomd profiles set`, isn't an event"),
	"project.git_initialized": z.looseObject({
		path: z.string().describe("The folder (absolute), now a checkout's root"),
		name: z.string().describe("The name capcomd would give the project"),
		branch: z.string().describe("The branch it starts on (main)"),
		clientId: z.string().describe("The API client that asked (cli-…)"),
	}).describe("Capability projects.git. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon): a client started a git repository in a folder with POST /v1/projects/git-init (`git init -b main`, no commit). `entity` is project:<name>; the envelope text is daemon-written (\"Started a git repository in my-app (~/src/my-app), on branch main.\")"),
	"project.published": z.looseObject({
		path: z.string().describe("The checkout's root (absolute)"),
		name: z.string().describe("The name capcomd would give the project"),
		owner: z.string().describe("The GitHub account or organization it was created in"),
		repo: z.string().describe("owner/name on GitHub"),
		visibility: z.string().describe("private or public"),
		firstCommit: z.boolean().describe("capcomd made the first commit (the folder had none)"),
		files: z.number().nullable().describe("How many files that first commit holds; null when the checkout had commits already"),
		clientId: z.string().describe("The API client that published it (cli-…)"),
	}).describe("Capability projects.git. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon): a client published a checkout without origin to GitHub with POST /v1/projects/publish (the repository was created, added as origin and pushed). `entity` is project:<name>; the envelope text is daemon-written (\"Published my-app (~/src/my-app) to github.com/marvin/my-app, private, with a first commit of 24 files.\"). Names and counts only: never file names or contents"),
	"sandbox.resource_deleted": z.looseObject({
		sandbox: z.string().describe("The place (a listed provider's name)"),
		resourceId: z.string().describe("The machine's id"),
		cause: z.string().describe("Why capcomd deleted it: action (a client's Delete), idle_lifetime (its idle lifetime ran out: Docker's sweep, or its worker's own lifetime), run_ended (its agent ended and its worker destroyed it; capability agents.park: a parked machine whose run was archived or whose agent was cancelled), retention (capability agents.park: a parked machine kept for its place's parkedRetention), parked_limit (capability agents.park: more than 10 parked at its place, the oldest deleted first). Treat an unknown cause as a deletion for a reason you don't know"),
	}).describe("Capability sandboxes.actions. Durable, on the `daemon` stream only (and GET /v1/events?scope=daemon): a machine capcomd deleted. Only deletes capcomd makes and sees: a provider deleting a machine on its own (boxd's delete-after) isn't reported. `entity` is sandbox:<name>; the envelope text is daemon-written (\"Isolated: machine relay-… was deleted after its idle lifetime ran out.\")"),
	...TriggerEventData,
	...PluginEventData,
} as const;
export type EventType = keyof typeof EventData;

const DecideBody = z.object({
	decision: z.enum(["approve", "deny", "answer"]).describe("approve or deny a merge (any kind but question). A question (capability agents.ask): answer with `answer`, or approve to take its recommendation; deny is 422. A profile proposal (capability profiles.propose): approve creates it (Create), deny declines it (Decline, `reason` the note its proposer reads); answer is 422"),
	reason: UntrustedText.optional().describe("Why; for a question, the answerer's note (the asker reads it with the answer); for a declined proposal, the user's note"),
	answer: UntrustedText.optional().describe("Capability agents.ask. decision answer: the question's answer, one of its options or any other text. 422 `invalid` (field answer) when missing"),
	place: z.enum(["project", "user"]).optional().describe("Capability profiles.propose, approve: where it is written: project (the run's project's profiles; refused, field place, when it has none) or user (All projects). Default: the proposal's place"),
	profile: z.object({
		name: ProfileName.optional().describe("Another name for it"),
		values: z.record(z.string(), z.string().nullable()).optional().describe("Its values, replacing the proposal's (PUT /v1/profiles/{name}'s encoding; null unsets one)"),
		persona: z.string().nullable().optional().describe("Its persona's text, replacing the proposal's; null: none"),
	}).optional().describe("Capability profiles.propose, approve: the user's changes (Edit in Team); absent: as proposed. A value or name that can't be written is 422 invalid with `field` (name, persona, place, or the field id); a name taken meanwhile is 409 conflict"),
});

/** Capability ops.front_door (plugin API §6.1): how long a front door's operation is waited for before the answer says it
 *  still runs (202). Below the harness socket's idle timeout (60 s), so a call never outlives its connection. */
export const FRONT_WAIT_DEFAULT_MS = 25_000;
export const FRONT_WAIT_MAX_MS = 45_000;
const FrontWait = z.number().int().min(0).max(FRONT_WAIT_MAX_MS).optional()
	.describe(`How long to wait for it to end before answering 202 with its id (default ${FRONT_WAIT_DEFAULT_MS}; 0: answer at once). It keeps running in the daemon either way; ask again with its id`);
const FrontKey = z.string().min(1).max(200).optional().describe("Idempotency key: the same run, ref and key are the same operation (its id), however often asked");
/** The front door's own drive settings (src/utils/env.ts `captureDriveEnv`, with the agents file its profiles resolve
 *  from), as an agent's spawn records them (`driveEnv`): the daemon runs the operation with them, so a run's reviewer
 *  (and anything else it spawns) is the profile the front door's project defines, as when it ran the operation itself. */
const FrontDriveEnv = z.record(z.string().regex(/^CAPCOMD_[A-Z0-9_]{1,64}$/), z.string().max(4096)).refine((v) => Object.keys(v).length <= 64, "at most 64 settings").optional()
	.describe("The front door's drive settings (CAPCOMD_AGENTS_FILE, CAPCOMD_SPAWN_EXEC, …: only the names an agent's `driveEnv` may carry; any other is ignored): the operation runs with them over the daemon's, as an agent's runs with its own");
/** POST /v1/runs/{runId}/verifications: `capcomd verify`'s options (src/primitives/ops.ts verifyRef). */
export const FrontVerifyBody = z.object({
	ref: z.string().min(1).max(512).optional().describe("An agent id (agt-…) or a branch: what to verify; not needed with `id`"),
	id: z.string().regex(/^vfy-[A-Za-z0-9]+$/).optional().describe("A verification's id: start it with this id, or ask for the one that has it"),
	check: z.string().min(1).max(200).optional().describe("One of the run's named checks"),
	checks: z.string().min(1).max(20_000).optional().describe("A check command (`capcomd verify --checks`)"),
	acceptance: z.unknown().optional().describe("Acceptance criteria for the reviewer"),
	target: z.string().min(1).max(255).optional(),
	reviewProfile: z.string().min(1).max(128).optional().describe("The reviewer profile, instead of the run's"),
	claims: z.array(z.object({
		kind: ClaimKind,
		key: z.string().max(200).optional().describe("Tells claims of one kind apart; default: none"),
		params: z.record(z.string(), z.unknown()).optional().describe("The kind's parameters: for fails_without_change, `command` (one of the run's checks, or a narrowing of one the run's policy allows) and optionally `testPaths`"),
	}).strict()).max(20).optional().describe("Claims to test beside the policy's (`capcomd verify --red`, `--claim`); only when starting it. Today: fails_without_change"),
	key: FrontKey,
	driveEnv: FrontDriveEnv,
	waitMs: FrontWait,
}).strict();
/** POST /v1/runs/{runId}/merges: `capcomd merge`'s options (src/primitives/ops.ts mergeRef). */
export const FrontMergeBody = z.object({
	ref: z.string().min(1).max(512).optional().describe("An agent id (agt-…) or a branch: what to land; not needed with `id`"),
	id: z.string().regex(/^mrg-[A-Za-z0-9]+$/).optional().describe("A merge's id: start it with this id, or ask for the one that has it"),
	require: z.string().regex(/^vfy-[A-Za-z0-9]+$/).optional().describe("The passing verification of this ref"),
	target: z.string().min(1).max(255).optional(),
	operator: z.boolean().optional().describe("`capcomd merge --operator`: land without a passing verify and past plugin vetoes (each is asked and recorded, plugin API §6.5)"),
	requestApproval: z.boolean().optional().describe("A protected target parks the merge for a person's approval"),
	protectedBranches: z.array(z.string().min(1).max(255)).max(100).optional()
		.describe("The front door's own protected-branch patterns (CAPCOMD_PROTECTED_BRANCHES where it runs): a target they match is protected too. They only add protection; the daemon's own still apply"),
	key: FrontKey,
	driveEnv: FrontDriveEnv,
	waitMs: FrontWait,
}).strict();
/** POST /v1/runs/{runId}/merges/{mergeId}/decision: `capcomd approve <runId> <mrg-…>` (src/primitives/ops.ts decideMerge). */
export const FrontDecisionBody = z.object({
	approve: z.boolean().describe("true: land it; false: deny it"),
	by: z.string().min(1).max(128).optional().describe("Who decided, as the front door records it (the CLI's `--by`, `driver`, `driver:elicited`); default `cli`"),
	reason: z.string().max(4000).optional(),
	key: z.string().min(1).max(200).optional().describe("The front door's own id for this decision: asked again with the same key after it ended, the answer is its record, never a second decision"),
	driveEnv: FrontDriveEnv,
	waitMs: FrontWait,
}).strict();
/** A front door's operation, ended (200, `done`) or still running in the daemon (202). */
export const FrontOpAnswer = z.object({
	done: z.boolean().describe("false (202): it still runs in the daemon; ask again with its id (a decision: ask again with the same body)"),
	id: z.string().describe("The vfy-… or mrg-… id"),
	state: z.string().describe("Its state: running, or as `op.state`"),
	op: z.looseObject({}).optional().describe("Once done: its record exactly as `capcomd verify|merge|approve --json` prints it"),
});
const FRONT_DOC = "Capability ops.front_door (plugin API §6.1): a kernel front door's operation (the CLI's, `capcomd mcp`'s), run in the daemon so every plugin's gate judges it as it judges an agent's. " +
	"Only a one-call token the CLI or `capcomd mcp` makes for it (403 `forbidden` for any other: an app's, a plugin's). Idempotent by the operation's id (`id`, else the run, ref and `key`); no Idempotency-Key. " +
	"200 with `done: true` and the record once it ended within `waitMs`, else 202 `done: false` with its id while it keeps running. A refusal is the operation's own: 422 `invalid`, 404 `not_found`, 409 `conflict` or 503 `unavailable`, with `relay` (its relay.v1 error).";
const IdempotencyHeaders = z.object({ "idempotency-key": z.string().min(8).max(200) });

/** Body of a steer message (POST …/agents/{agentId}/messages): at most this many bytes of UTF-8. */
export const MESSAGE_BODY_MAX_BYTES = 1024 * 1024;
export const RunAction = z.enum(["pause", "resume", "cancel"]);
/** Result of POST /v1/runs/{runId}/pause|resume|cancel. The state change itself arrives as events on the run's streams. */
export const RunControl = z.object({
	runId: z.string(),
	action: RunAction,
	changed: z.array(z.string()).describe("Agents this call changed now. Each is confirmed by agent.paused / agent.resumed / agent.cancelled on the run stream"),
	pending: z.array(z.string()).describe("pause only (else empty): running agents asked to stop. Each stops at its next check with its work pushed to its branch, confirmed by agent.paused (or agent.done / agent.failed when it finished first)"),
});
/** Result of POST /v1/runs/{runId}/agents/{agentId}/pause|resume (capability agent.pause) and /cancel (agent.cancel). */
export const AgentControl = z.object({
	runId: z.string(),
	agentId: z.string().describe("The agent the call named; changed and pending may also list its descendants"),
	action: RunAction,
	changed: z.array(z.string()).describe("Agents this call changed now (the agent and its descendants, target first). Each is confirmed by agent.paused / agent.resumed / agent.cancelled on the run stream"),
	pending: z.array(z.string()).describe("pause only (else empty): running agents asked to stop. Each stops at its next check with its work pushed to its branch, confirmed by agent.paused (or agent.done / agent.failed when it finished first)"),
});
const Tag = z.array(ProfileName.max(63)).max(8);
const SendBody = z.object({
	body: z.string().describe(`Message text (not empty, unless files go with it; UTF-8, at most ${MESSAGE_BODY_MAX_BYTES} bytes). Delivered to a running Claude agent at its next step; a Codex agent reads it only from its inbox (see note)`),
	skills: z.array(z.string()).max(SKILLS_PER_MESSAGE_MAX).optional().describe(`Capability steer.skills. Names from GET /v1/skills (at most ${SKILLS_PER_MESSAGE_MAX}; a repeated name is sent once): the agent gets each skill's SKILL.md with the message. ` +
		`An unknown name, or SKILL.md files over ${SKILL_MAX_BYTES} bytes together, is 422 \`invalid\` and sends nothing. The confirming message.sent echoes them as data.skills`),
	provider: AgentProvider.nullable().optional().describe("Capability agents.messages.provider. Hand the thread to another agent from this message on: a GET /v1/run-options drivers[].provider that can run where the agent does (422 `invalid`, field provider, otherwise). It starts a session of its own from the conversation so far, with the profile's instructions and limits; `model` and `effort` are then its own (left out: its defaults). An idle agent continues with it; a working one switches when its current turn ends. agent.model_changed and a `note` thread item record it"),
	model: z.string().min(1).max(100).nullable().optional().describe("Capability agents.messages.model. The model the agent's next turns run with: one of GET /v1/run-options drivers[].models for the agent's provider (422 `invalid`, field model, otherwise). An idle agent continues with it; a working one switches when its current turn ends (a running CLI can't switch model): it then continues as a new attempt with it. agent.model_changed and a `note` thread item record it; Agent.model shows it once it applies"),
	effort: z.string().min(1).max(100).nullable().optional().describe("Capability agents.messages.model. The reasoning effort of its next turns: one of drivers[].efforts for its provider (422 `invalid`, field effort). As `model`"),
	files: FileIds.optional().describe("Capability files. Files of POST /v1/files that go to the agent with this message (or to whom `tag` names), outside the repository. `body` may be empty with them. An unknown one is 422 `invalid`, field files, and sends nothing"),
	tag: Tag.optional().describe("Capability agents.messages.tag. The profiles of the project's team this message is written to (`@Alba …`), or ids of agents the planner has in this run (that very agent answers), sent on the run's planner: it reaches them, not the planner, which isn't woken and reads of it with its next message. Whoever is in the thread already goes on with it; anyone else joins. Each answer comes as an item of kind handoff in the planner's thread with `child.replyTo` operator. 422 `invalid`, field tag, for a profile that isn't in the project, the planner's own, or an agent that isn't the run's planner; not with `provider`, `model` or `effort`"),
});
/** Result of POST /v1/runs/{runId}/agents/{agentId}/messages. */
export const SentMessage = z.object({
	runId: z.string(),
	to: z.string().describe("The agent the message was sent to"),
	from: z.string().describe("Sender as threads show it: operator"),
	seq: z.number().int().positive().describe("Thread message seq. The confirming message.sent event carries the same value as data.seq (with data.to = the agent), as does Message.seq in GET /v1/runs/{runId}/messages and snapshot.threads"),
	note: z.string().nullable().describe("When the agent won't read it right away (a Codex agent reads messages only from its inbox), or that it woke an idle agent; null when it will"),
	continued: z.literal(true).optional().describe("Capability agents.idle. The agent was idle (its last attempt done, failed or cancelled): this message is the first turn of its next attempt, confirmed by agent.continued. Absent when it was working"),
});
/** Result of POST /v1/runs/{runId}/archive and /restore (capability runs.archive). */
export const RunArchive = z.object({
	runId: z.string(),
	archived: z.boolean().describe("Whether the run is archived now"),
	changed: z.boolean().describe("false: it already was (archive) or wasn't (restore)"),
});

const WRITE_DOC = "Needs the steer scope. `Idempotency-Key` (8-200 chars) is scoped to the calling client and kept 24h: same key + same request: 200 with the first result (replay); " +
	"same key on a different request (another route, run, agent or body): 409 `idempotency_conflict`. Errors: 404 `not_found` (unknown run or agent), 409 `conflict` (state), 422 `invalid`.";

// Capability artifacts (src/artifacts, src/connections).
export const ArtifactVersion = z.object({ n: z.number().int(), at: Timestamp, note: z.string().nullable().describe("What changed, in the words of the agent that made it"), runId: z.string() });
export const Artifact = z.object({
	id: z.string(), name: z.string(), project: z.string().describe("The project's folder"),
	runId: z.string().describe("The thread it was last made in"), agentId: z.string(), createdAt: Timestamp, changedAt: Timestamp,
	version: z.number().int().describe("The version people open"), kind: z.enum(["page", "app"]).describe("page: plain files; app: live data or actions"),
	versions: z.array(ArtifactVersion).describe("Newest first"),
	uses: z.array(z.object({ id: z.string(), name: z.string(), on: z.boolean(), change: z.boolean().describe("It may change things there, not only read") })).describe("The services it uses; `on: false`: a person turned it off for this artifact"),
	does: z.array(z.object({ name: z.string(), about: z.string() })).describe("What people can do in it"),
	lists: z.boolean().describe("It keeps lists of its own"), online: z.boolean().describe("Shared, it runs where it is shared, with this computer off too"),
	keeps: z.number().int().describe("How many things it remembers"),
	fresh: Timestamp.nullable().describe("When everything on it was last read from its services; null: never, or it reads nothing"),
	problem: z.object({ code: z.enum(["signin", "away", "broken"]), message: z.string(), missing: z.boolean().describe("Part of it has nothing to show, not even what it had last") }).nullable().describe("What went wrong the last time it was opened: signin: the service signed out; away: the service didn't answer; broken: anything else"),
	seen: z.object({ version: z.number().int(), at: Timestamp }).nullable().describe("The newest version a person has had open, and when they last did; null: nobody has"),
	deletedAt: Timestamp.nullable().describe("When a person deleted it: it can be put back for 30 days"),
});
export const Connection = z.object({
	id: z.string(), name: z.string(), reads: z.string().describe("What it lets a project do, for a person"), where: z.string().describe("Where a person finds its link"),
	state: z.enum(["off", "waiting", "on", "signed-out"]).describe("waiting: a person is signing in"),
	known: z.boolean().describe("Its link is saved: signing in needs none"), projects: z.array(z.string()).describe("The projects that may read it"),
	signinUrl: z.string().optional().describe("The page to sign in on: only in the answer to a request that started it"),
	error: z.string().optional().describe("Why the last sign-in didn't work"), connectedAt: Timestamp.optional(),
});
export const ConnectionAsk = z.object({ id: z.string(), connection: z.string(), runId: z.string(), agentId: z.string(), project: z.string(), why: z.string(), at: Timestamp, state: z.enum(["asked", "allowed", "declined"]) });
export const ArtifactChange = z.object({
	artifactId: z.string(), id: z.string(), part: z.object({ where: z.string(), words: z.string() }).nullable().describe("The part it is about; null: the whole page"), want: z.string(), at: z.string(),
	state: z.enum(["waiting", "working", "asking", "handed", "done", "failed"]).describe("waiting: for another change of the same part; asking: `ask` wants an answer; handed: it was too big, and whoever made the artifact has it in its thread"),
	says: z.string().nullable().describe("What is being done, then what was, in a few words"),
	ask: z.object({ question: z.string(), answers: z.array(z.string()) }).nullable(), version: z.number().int().nullable().describe("The version it is in"), endedAt: z.string().nullable(),
}).describe("A small change asked for on the page itself: several run at once, each lands when it is ready. A done one is listed for ten minutes");
// Sharing one (src/share).
const TalkPart = z.object({ where: z.string(), words: z.string() }).nullable().describe("The part it is about; null: the whole page");
const ShareRule = z.enum(["yes", "ask", "no"]);
const ShareRules = z.record(z.string(), z.object({ all: ShareRule.optional(), people: z.record(z.string(), ShareRule).optional() })).describe("By action, for everybody and by email: yes: done at once; ask: the person is asked each time; no: refused. Without one everybody invited may do everything");
export const ArtifactShare = z.object({
	artifactId: z.string(), url: z.string().nullable().describe("The link; null until it is up"),
	state: z.enum(["starting", "on", "stopping", "failed"]), problem: z.object({ code: z.enum(["key", "signin", "away", "limit", "failed"]), message: z.string() }).nullable(),
	access: z.enum(["people", "anyone"]).describe("people: those named, by a code sent to their email; anyone: whoever has the link, only to look"),
	people: z.array(z.object({ email: z.string(), openedAt: Timestamp.nullable(), here: z.boolean().describe("Has it open now") })),
	opens: z.number().int(), fresh: z.enum(["awake", "always"]).describe("awake: this computer sends new values while it is on; always: the app runs where it is shared"), updates: z.enum(["now", "ask"]).describe("now: a change goes out once it is made; ask: when the person says so"),
	version: z.number().int().nullable().describe("The version people see"), behind: z.boolean().describe("A newer version waits for the person"),
	held: z.array(z.object({ id: z.string(), name: z.string() })).describe("Services the newer version reads that these people haven't been shown: it waits until the person says yes"),
	sentAt: Timestamp.nullable().describe("When fresh values last reached it"),
	rules: ShareRules, asked: z.array(z.object({ id: z.string(), email: z.string(), action: z.string(), about: z.string().describe("What it does, in the app's words"), input: z.unknown().describe("x-untrusted"), at: Timestamp,
		says: UntrustedText.nullable().describe("It as a short question, in the app's words; null: it has none, show `about`"), of: UntrustedText.nullable().describe("Without `says`: what they sent, each value quoted under its name. Their words: never show it as the question"), part: z.object({ where: z.string(), words: UntrustedText }).nullable().describe("Where on the page it was pressed") })).describe("What people want to do in it that waits for the person's yes"),
});
export const ArtifactShareAsk = z.object({ id: z.string(), artifactId: z.string(), runId: z.string(), agentId: z.string(), project: z.string(), access: z.enum(["people", "anyone"]), people: z.array(z.string()), rules: ShareRules.optional(), why: z.string(), at: Timestamp, state: z.enum(["asked", "allowed", "declined"]) }).describe("An agent asks to share a page, or with `rules` to set who may do what in it: only a person can");
export const ArtifactTalk = z.object({
	id: z.string(), artifactId: z.string(), part: TalkPart, at: Timestamp.describe("When it last moved"),
	state: z.enum(["new", "waiting", "working", "asking", "done", "failed", "closed"]).describe("new: a visitor wrote last; waiting: the person did; working: an agent is on it; asking: it wants an answer to the last thing it said; done: its change is in the page; failed: it couldn't; closed: somebody pressed Done, and it can be opened again"),
	messages: z.array(z.object({ from: z.enum(["visitor", "owner", "agent"]), name: z.string(), email: z.string().optional(), text: z.string().describe("x-untrusted"), at: Timestamp })),
	changeId: z.string().nullable().describe("The change an agent is making for it"),
	ask: z.object({ answers: z.array(z.string()), to: z.object({ email: z.string(), name: z.string() }).nullable().describe("The visitor who can press one of the answers too; null: only the person answers") }).nullable().describe("With `asking`: the answers the agent offers"),
	closedBy: z.string().nullable().describe("Who pressed Done"), more: z.boolean().describe("A visitor wrote while an agent was on it, and the person hasn't answered that"),
	changes: z.array(z.object({ version: z.number().int(), was: z.number().int().nullable().describe("The version before it"), at: Timestamp })).describe("What came of it: the versions its changes are in"),
}).describe("A conversation about a part of a shared page. Everybody the page is shared with sees it, without addresses. No agent sees it until the person asks one");
export const ShareHost = z.object({ id: z.literal("cloudflare"), name: z.string(), state: z.enum(["off", "needs-signin", "on"]).describe("needs-signin: connected, but its sign-in for visitors is off"), account: z.string().nullable(), keyUrl: z.string().describe("Where a person makes the key, filled in"), signinUrl: z.string().nullable(), problem: z.string().nullable() });
export const ArtifactKeyAsk = z.object({ id: z.string(), key: z.string().describe("The key's id"), keyName: z.string(), page: z.string().describe("The page's name"), artifactId: z.string().nullable().describe("null: it isn't made yet"), runId: z.string(), agentId: z.string(), project: z.string(), why: z.string(), change: z.boolean().describe("It may change things there too, not only read"), at: Timestamp, state: z.enum(["asked", "allowed", "declined"]) }).describe("An agent asks that a page may use a service with a key the person saved");
export const ArtifactShareBody = z.object({ access: z.enum(["people", "anyone"]).optional(), people: z.array(z.string().trim().toLowerCase().email()).max(50).optional(), updates: z.enum(["now", "ask"]).optional() }).strict();
export const ArtifactShareUpdateBody = z.object({ show: z.boolean().optional().describe("For a newer version that reads a new service: true shows it, false keeps the older one"), held: z.array(z.string()).optional().describe("With `show`: the ids of the services (`held`) the person read about. One that came since keeps waiting") }).strict().refine((b) => b.show === undefined || !!b.held, "show needs held");
export const ArtifactRulesBody = z.object({ rules: ShareRules }).strict();
export const ArtifactAskedBody = z.object({ allow: z.boolean(), always: z.boolean().optional().describe("With `allow`: don't ask again for this person and action") }).strict();
export const ShareAskBody = z.object({ allow: z.boolean() }).strict();
const Seen = z.number().int().nonnegative().describe("How many of its messages the person has read; 409 when there are more");
export const ArtifactTalkBody = z.union([z.object({ reply: z.string().trim().min(1).max(2000), seen: Seen }).strict(), z.object({ ask: z.literal(true), seen: Seen }).strict(), z.object({ answer: z.string().trim().min(1).max(2000), seen: Seen }).strict(), z.object({ use: z.literal(true).describe("Answer the agent with what visitors wrote since it asked, as their words"), seen: Seen }).strict(), z.object({ close: z.literal(true), seen: Seen }).strict(), z.object({ open: z.literal(true), seen: Seen }).strict()]).describe("reply: write in it; ask: hand it to the agent that made the page; answer: what the agent asked; pass: let the visitor pick one of its answers; close: done with it; open: open it again");
export const ShareHostBody = z.union([z.object({ key: z.string().trim().min(10).max(400) }).strict(), z.object({ check: z.literal(true) }).strict()]);
export const Artifacts = z.object({
	shares: z.array(ArtifactShare), shareAsks: z.array(ArtifactShareAsk), talks: z.array(ArtifactTalk).describe("Open ones, and the last few hundred that are closed"), hosts: z.array(ShareHost), keyAsks: z.array(ArtifactKeyAsk),
	changes: z.array(ArtifactChange), artifacts: z.array(Artifact), deleted: z.array(Artifact).describe("Deleted in the last 30 days, the last one first"), asks: z.array(ConnectionAsk), connections: z.array(Connection) });
export const ArtifactsQuery = z.object({ repo: z.string().optional().describe("Only this project's"), runId: z.string().optional().describe("Only this thread's requests") });
export const ArtifactPatch = z.object({ version: z.number().int().positive().optional().describe("Make this version the one people open"), off: z.array(z.string()).optional().describe("The services it may not read"), clear: z.literal(true).optional().describe("Forget what it remembers") }).strict();
export const ArtifactOpenBody = z.object({ version: z.number().int().positive().optional(), seen: z.literal(true).optional().describe("A person has it in front of them: `seen` says so from now on"), brief: z.literal(true).optional().describe("Only for a look, such as a picture: it closes soon after") }).strict();
export const ArtifactChangeBody = z.object({ part: z.object({ where: z.string().min(1).max(1000), words: z.string().max(400) }).optional().describe("The part pressed: a CSS selector in the page, and its words"), want: z.string().trim().min(1).max(4000), after: z.string().optional().describe("The change this one corrects: \"not quite\"") }).strict();
export const ArtifactAnswerBody = z.union([z.object({ answer: z.string().trim().min(1).max(4000) }).strict(), z.object({ again: z.literal(true).describe("Try one that failed again, as it was asked") }).strict()]);
export const ConnectionAskBody = z.object({ allow: z.boolean(), url: z.string().max(4000).optional().describe("The service's link, when it isn't known") }).strict();
export const ConnectionBody = z.object({ action: z.enum(["connect", "cancel"]), url: z.string().max(4000).optional() }).strict();
const ARTIFACTS_DOC = "Capability artifacts. What agents made to be opened and used (a page, a dashboard, a small tool), oldest first, the services they read and the agents' requests to read one. An artifact belongs to a project, not to its repository.";
const ARTIFACT_OPEN_DOC = "Open an artifact on this machine: an address on 127.0.0.1 with a key in it, good while it is open (15 minutes after its last use). It may reach nothing but the services a person allowed. In a browser other than the app's own, nothing asks before the page follows a link out, so what it shows could go along in the address. Needs the steer scope.";
const CONNECTION_DOC = "Sign in to a service (its answer's `signinUrl` is the page to open; GET /v1/artifacts `connections` says when it worked), or stop signing in. capcomd keeps the sign-in and only ever reads.";

// Capability vault (src/vault).
const VaultWho = z.object({ name: z.string(), runId: z.string(), agentId: z.string(), project: z.string() });
export const VaultKey = z.object({
	id: z.string().describe("What agents call it"), name: z.string().describe("For a person, without the word key: Resend"), does: z.string(),
	sites: z.array(z.string()).describe("The hosts it may be sent to"), projects: z.array(z.string()).nullable().describe("The projects that may use it; null: all of them"),
	readable: z.boolean().describe("A command an agent runs may read it"), by: VaultWho.nullable().describe("The agent that made it; null: a person gave it"),
	createdAt: Timestamp, changedAt: Timestamp, uses: z.number().int(), last: z.object({ at: Timestamp, by: z.string(), runId: z.string() }).nullable(),
	refusedAt: Timestamp.nullable().describe("The service has refused it since then"),
}).describe("Never its value: nothing returns that");
export const VaultAsk = z.object({
	id: z.string(), kind: z.enum(["new", "replace", "widen"]).describe("new and replace need `value`; widen: a key that is saved, for one more project, site or use"),
	key: z.string(), name: z.string(), does: z.string(), sites: z.array(z.string()).describe("What allowing it adds; replace: every site the key goes to. An ask never changes: another request is another ask"), readable: z.boolean().describe("A command is to read it (replace: one may already)"), why: z.string(),
	runId: z.string(), agentId: z.string(), project: z.string(), at: Timestamp, state: z.enum(["asked", "allowed", "declined"]),
});
export const Vault = z.object({ keys: z.array(VaultKey), asks: z.array(VaultAsk) });
export const VaultKeyBody = z.object({ name: z.string().min(1).max(80), does: z.string().max(200).optional(), sites: z.array(z.string().max(300)).max(8), projects: z.array(z.string()).nullable().describe("null: all of them"), readable: z.boolean().optional(), value: z.string().max(20_000) }).strict();
export const VaultKeyPatch = z.object({ value: z.string().max(20_000).optional(), sites: z.array(z.string().max(300)).max(8).optional(), projects: z.array(z.string()).nullable().optional(), readable: z.boolean().optional() }).strict();
export const VaultAskBody = z.object({ allow: z.boolean(), value: z.string().max(20_000).optional(), everywhere: z.literal(true).optional().describe("For every project, not only the one that asked") }).strict();

/**
 * GET /v1/health `capabilities`: features added to harness.v1 after clients shipped, so a client checks for one
 * instead of guessing from the version. A name is never reused for something else; a client ignores names it doesn't know.
 */
export const CAPABILITIES = {
	"run.controls": "POST /v1/runs/{runId}/pause, /resume and /cancel",
	"agents.messages": "POST /v1/runs/{runId}/agents/{agentId}/messages: steer an agent with a message",
	"skills.project": "GET /v1/skills takes `repo`: the skills of that project, the user and their plugins, whichever agent uses them, with `id`, `scripts`, `guides` and `off`; GET /v1/skills/text reads one; POST /v1/skills turns one off in a project; POST /v1/runs takes `skills`; Message.skills, Run.skills. A skill sent with a message or goal goes with the files it comes with",
	artifacts: "Pages, dashboards and small tools an agent made for a project, opened on this machine: GET /v1/artifacts, POST /v1/artifacts/{artifactId}/open, PATCH and DELETE /v1/artifacts/{artifactId}, POST …/restore, POST …/changes for small changes made at once; the services they read (GET /v1/artifacts `connections`, POST and DELETE /v1/connections/{connection}); and an agent's request to read one (`asks`, POST /v1/connection-asks/{askId})",
	vault: "Keys agents use without seeing them: GET /v1/vault, POST /v1/vault/keys, PATCH and DELETE /v1/vault/keys/{keyId}; and an agent's request for one (`asks`, POST /v1/vault/asks/{askId})",
	"steer.skills": "POST …/agents/{agentId}/messages takes `skills`: names from GET /v1/skills, sent to the agent with the message",
	"agent.pause": "POST /v1/runs/{runId}/agents/{agentId}/pause and /resume: one agent and its descendants",
	"agent.cancel": "POST /v1/runs/{runId}/agents/{agentId}/cancel: stop one agent and its descendants; a message starts it again",
	"runs.options": "POST /v1/runs takes `driver` (claude or codex), `effort` (the driver's reasoning effort) and `sandbox` (docker or boxd); GET /v1/run-options lists them and whether each is available",
	"runs.options.repo": "GET /v1/run-options takes `repo` (a project checkout, as POST /v1/runs `repo`): the options for a run of that project, with its own agent profiles",
	"runs.options.sandbox": "GET /v1/run-options `drivers[].sandboxes`: whether each driver can run in each sandbox (logins and agent environments are per sandbox); POST /v1/runs refuses a `driver` and `sandbox` that can't go together (422)",
	"runs.options.models": "GET /v1/run-options `drivers[].models`: the models each driver's planner can run on (an id, a display name and a one-line note); POST /v1/runs takes `model`, one of them",
	"agent.steps": "agent.step events: one durable event per finished step of an agent (its kind, count, start and end), in order, replayed by GET /v1/events and delivered on run streams",
	logins: "GET /v1/logins: whether agents can log in to Claude and Codex in each sandbox, how (plan or API key), and the command that logs in",
	environments: "GET /v1/environments: each sandbox's agent environment (ready, missing, building or failed), its tool versions, and the command that builds it",
	service: "GET /v1/service: whether capcomd runs as a background service (installed, loaded), and the commands that install and uninstall it",
	sandboxes: "GET /v1/sandboxes and /v1/sandboxes/{name}: each place agents run as a provider descriptor (label, kind, caps, which settings, info rows and actions it has), with its settings and info as typed fields; GET /v1/logins and /v1/environments take `sandbox`, and logins carry `hostBound` and `boundTo`",
	"sandboxes.resources": "GET /v1/sandboxes/{name}/resources and …/resources/{id}: the machines capcomd's agents run on at that place (owned by an agent, or orphaned), and the `capcomd sandbox shell` command that opens a shell in one",
	"sandboxes.settings": "PATCH /v1/sandboxes/{name}/settings (the `configure` scope): change a place's settings (the idle machine lifetime; Docker's memory per agent); fields carry `editable` and `source`, and each change is a sandbox.settings_changed event on the daemon stream. Machines of capcomd's own jobs (checks, logins, environment builds) carry an owner of their `kind` instead of reading as orphaned",
	"sandboxes.connect": "Connect boxd (the `configure` scope for every route): GET /v1/sandboxes/boxd/connect (where it stands: idle, needs-install, installing, waiting-for-signin, choose-org, making-key, connected or failed, poll about every 500 ms while a flow runs), POST (start it, or return the running flow; `installCli`, `org`), POST …/cancel, DELETE (disconnect, `revoke`), and PUT /v1/sandboxes/boxd/key (a key the person made, checked with boxd before it is kept). The key is never in an answer. Connecting changes no default place",
	"sandboxes.actions": "POST /v1/sandboxes/{name}/resources/{id}/actions/delete (the steer scope, an Idempotency-Key): delete a machine. An agent's machine is deleted by cancelling that agent, a machine left behind by its provider; capcomd's own jobs' machines can't be. Resources carry `destructive` and the daemon's `confirm` question; sandbox.resource_action and sandbox.resource_deleted audit it on the daemon stream",
	"projects.setup": "GET /v1/projects/inspect and POST /v1/projects (the `configure` scope, an Idempotency-Key): set up a folder on the daemon's machine as a capcomd project (a GitHub checkout), as `capcomd setup project` does, and add it to capcomd's projects; each setup is a project.configured event on the daemon stream",
	"projects.known": "GET /v1/projects/known: capcomd's projects with their checkout folders on the daemon's machine, and which is the default",
	"projects.folder": "Any folder as a project, with no git or GitHub: POST /v1/projects/folder (the `configure` scope) opens one or makes a new one; GET /v1/projects/inspect `folder`; GET /v1/runs/{runId}/goal `folder` and POST /v1/runs/{runId}/folder (the steer scope) put a run's work in it or take it back",
	"projects.git": "POST /v1/projects/git-init, GET /v1/projects/publish-options and POST /v1/projects/publish (the `configure` scope for the POSTs, each with an Idempotency-Key): take a plain folder to a GitHub checkout before setting it up: start a git repository in it, then create its GitHub repository with the GitHub CLI (the first commit made when there is none, likely secrets refused) and push. Audited as project.git_initialized and project.published on the daemon stream. POST /v1/projects takes `check` as optional and `gitignore`",
	"runs.goal_branch": "Goal branches: POST /v1/runs takes `base` and `goalBranch`; Run.goalBranch; GET /v1/projects/branches (the base menu and the suggested goal branch); GET /v1/runs/{runId}/goal (the branch against its base, what landed and what didn't, the planner's summary); POST /v1/runs/{runId}/pull-request and /keep-branch (the steer scope); run.goal_completed, run.pr_opened and run.branch_kept events",
	"agents.title": "Agent titles: Agent.title and titleSource (the user's, else the agent's own, its parent's or the driving harness's, else derived from the task); PUT and DELETE /v1/runs/{runId}/agents/{agentId}/title (the steer scope): the user's title, which sticks until they clear it; agent.titled on run streams and the lifecycle feed; Run.titleSource agent (the planner named the run) and run.titled",
	"agents.thread_tail": "GET /v1/runs/{runId}/agents/{agentId}/thread/tail: an agent's newest thread items by position, with `before` (the page above them, for scrolling up) and `cursor` (where GET …/thread and live frames take over), so a long thread opens on its latest messages",
	plugins: "GET /v1/plugins: every plugin the daemon discovered, in load order, with its lifecycle state, why it failed or is disabled, the hooks and seams it contributes and its hook call statistics; GET /v1/plugins/{name} (its manifest and config, never a secret); POST /v1/plugins/{name}/enable and /disable (the configure scope, an Idempotency-Key); plugin.* events on the daemon stream audit the plugin host",
	profiles: "GET /v1/profiles: every agent profile a run can use (the daemon's, or with `repo` a project's): its version, the layer it was found in and the files laid together to make it, what it does, its provider, model and tool mode, and whether its login is there",
	"plugins.protocol": "The out-of-process plugin protocol, version 1 (spec §9): a plugin capcomd starts opens POST /v1/plugins/{name}/sessions, reads its hook calls on GET /v1/plugins/{name}/hooks (SSE), answers with POST /v1/plugins/{name}/hooks/{callId}, writes its events with POST /v1/plugins/{name}/events and keeps data in /v1/plugins/{name}/storage. Only the token the daemon minted for that plugin's process may call them; plugin.process_changed audits its process",
	triggers: "Triggers from sources (plugin API §16.3): trigger.received, trigger.subscribed, trigger.unsubscribed and trigger.replied on the daemon stream audit what the intake decided about each external event and what a run answered; Run.trigger names the trigger a run started from",
	"profiles.edit": "GET /v1/profiles/{name}: one profile as typed rows a client renders and edits (each with the file that sets it, `source` and `editable`) and its `rev`; PUT /v1/profiles/{name} (the `configure` scope, an Idempotency-Key): change them in the profile's own file, its version bumped; each write is a profile.changed event on the daemon stream",
	"plugins.config": "Plugin install, trust and config layers (plugin API §4.8, §10): POST /v1/runs takes `plugins`, a run's per-run plugin settings; GET /v1/plugins/{name} config `sources` says which layer each value came from (default, user, project, env); a project's plugins (source project) stay validated with cause untrusted until the operator trusts their content; plugin.trusted on the daemon stream audits a trust",
	"profiles.facts": "GET /v1/profiles rows (and GET /v1/profiles/{name}'s `profile`) carry what a planner chooses by: `title` (untrusted), `fit` (a daemon-written sentence), `cost`, `canReport`, the `skills` its agents are pinned with (names and hashes, never their text) `untrustedSkills`, the project skills a spawn of it waits on the operator's trust for, `untrustedPersona`, its project persona when a spawn of it waits on the same, and `untrustedSandbox`, the project's profile files that set its `sandbox.provider` when a spawn of it on a run without a sandbox of its own waits on the same",
	"runs.options.planners": "GET /v1/run-options `planners`: every profile that can plan, each with whether a run can start with it now and why not (its login, untrusted project skills, an untrusted project file that sets its sandbox.provider (a run started with a `sandbox` of its own doesn't wait on it), a sandbox.provider outside the run's isolation, a sandbox.environment that isn't built, no agent environment, an egress limit its sandbox can't enforce, a lifecycle plugin that isn't active)",
	"plugins.routes": "Plugin API routes (plugin API §4.7.3): METHOD /v1/x/{plugin}/… serves a plugin's own routes, JSON in and out, with the caller's token, which needs the scope the route declares (403 `forbidden` otherwise; 404 `not_found` for a route no active plugin serves; a plugin's failure is 500 `internal` with the message \"plugin error\"). GET /v1/plugins/{name} lists its `routes` and the `capabilities` it adds here, named x.<plugin>.<flag>",
	"context.brain_proposals": "A run's proposals to a company's brain (ADR-025 step 5): GET /v1/runs/{runId}/brain-proposals lists them and whether each was sent; POST /v1/runs/{runId}/brain-proposals/send (the `configure` scope, an Idempotency-Key) sends those waiting for a person as the caller (groundray's actor human:<client id>), as `capcomd context brain propose --run <runId> --yes` does",
	"ops.front_door": "POST /v1/runs/{runId}/verifications, /merges and /merges/{mergeId}/decision: a kernel front door's verify, merge and approval of a merge (the CLI's and `capcomd mcp`'s), run in the daemon so every plugin's gate judges them (plugin API §6.1). Only the one-call tokens the CLI and `capcomd mcp` make for them (403 `forbidden` for any other token, a plugin's or an app's)",
	"plugins.seam_stats": "GET /v1/plugins (and GET /v1/plugins/{name}) `stats.seams`: the daemon's calls to each seam a plugin provides (sandbox, agent, forge, context) since it started, and the failed ones by their error kind (plugin API §13.5)",
	"logins.fx": "GET /v1/logins takes `provider` (claude, codex or fx): only that AI's logins; fx's (a Vercel or Grok plan login with `capcomd auth login fx`, or AI_GATEWAY_API_KEY) are listed only when asked for with `provider=fx`",
	"agents.setup": "Agent.activity of kind setup, with `setup` (phase, bytes, totalBytes): while an agent is being set up (its machine starting, its workspace prepared, the repository copied to it, its CLI installed and started), before its first step, live on agent.activity_changed",
	"agents.brief": "Agent.brief: an agent's task as formatted text, as a thread item's blocks",
	"agents.idle": "An agent is idle, not done (ADR-026 §1): an agent whose attempt ended (done, failed, cancelled) in a run that isn't archived takes messages; a message continues it as a new attempt, on its parked machine when it has one (capability agents.park), else a fresh one (POST …/messages answers `continued: true`; agent.continued on run streams and the lifecycle feed, cause continued, and run.started when the run had ended), continuing its conversation (its saved CLI session, or one rebuilt from its thread, with a `note` thread item saying so). Agent.continued says a message woke its current attempt; Agent.activity setup phase `restore` while its conversation is restored. A parent's await counts an idle child as ended; a woken child runs again. Its wall-time budget counts only while it works (asleep between turns or idle, it pauses); turns and spend count across attempts",
	"agents.messages.tag": "POST …/agents/{agentId}/messages and POST /v1/runs take `tag`: profiles of the project's team the message is written to. They answer in the planner's thread (handoff items with `child.replyTo`); the planner isn't woken",
	"agents.messages.provider": "POST …/agents/{agentId}/messages takes `provider`: another agent (claude, codex, fx) takes the thread over from that message on, given the conversation so far; agent.model_changed (`provider`, `previousProvider`) and a `note` thread item record it",
	"agents.messages.model": "POST …/agents/{agentId}/messages takes `model` and `effort` (from GET /v1/run-options drivers[].models / efforts for the agent's provider): its next turns run with them, at once for an idle agent, after its current turn for a working one; agent.model_changed and a `note` thread item record it",
	files: "POST /v1/files keeps a file (at most 100 MB) and POST /v1/files/local one of the daemon's machine by path, or a folder; POST …/agents/{agentId}/messages and POST /v1/runs take their ids as `files`, and the agent reads them from its own machine, outside the repository; Message.files, Run.files, message.sent `files`; GET /v1/files/{fileId}/content",
	"runs.archive": "POST /v1/runs/{runId}/archive and /restore (the steer scope, an Idempotency-Key): an archived run is read-only, a message to its agents is 409 `archived` until it is restored; Run.archived; run.archived and run.restored on run streams and the lifecycle feed. Archiving is refused (409 conflict) while an agent of it works",
	"agents.wake": "Waits between turns (ADR-026 §3): an agent ends its turn with a wake armed instead of waiting inside a tool call. agent.wake_armed, agent.woken and agent.wake_cancelled on run streams and the lifecycle feed (causes waiting, woken, wake_cancelled), and Agent.activity of kind wait with `wake` (what it waits for, since when) while it waits",
	"agents.park": "Parked machines (ADR-026 §6): when a planner or lead (an orchestrate profile, or a root agent) ends its turn idle, its machine is parked (hibernated: boxd hibernate, Docker stop) instead of deleted, and a message to it wakes that machine and resumes its conversation there in a moment (Agent.activity setup shows no restore phase). A worker's machine is deleted when it ends, as before. Parked machines aren't shown with agents: GET /v1/sandboxes/{name}/resources lists them with state `parked`, their agent as owner and `deleteAfter` (when they are deleted), and Delete (capability sandboxes.actions) deletes only the machine (its agent stays idle; sandbox.resource_action `parked: true`). They are deleted when the place's `parkedRetention` setting (4 h, 24 h or 7 days; 24 h by default; recorded with each run) runs out, when more than 10 are parked at the place (the oldest first), when the run is archived or the agent cancelled. Descriptors' caps carry `hibernate` (memory, disk or none). A parked machine holds no memory slot",
	"agents.thread_internal": "Thread items carry `internal: true` for an agent's bookkeeping (ADR-026 §7: a wake armed or a check-in booked, a wait on other agents, a poll of its own state, a CLI system event). GET …/thread and …/thread/tail leave them out unless asked for with `internal=true`, and `?thread=1` frames unless the stream asks with `internal=1`",
	"agents.handback_typed": "Typed hand-backs (ADR-026 §7): GET /v1/schemas lists the registered payload schemas (handback@1, review-verdict@1, review-verdict@2; `name@version`, never changed once registered). An agent hands back with `capcomd result --handback JSON`, checked against handback@1 before it is recorded (a payload that doesn't fit is refused, field by field); a reviewer's verdict is recorded as review-verdict@2 when it answers the requirements one by one (`requirements`: text, state met, unproven or not met, proof), else as review-verdict@1. Agent.result.typed is `{schema, value}`; a handoff thread item carries `child.handback` and `child.verdict.findings`",
	"agents.ask": "Ask and stop (ADR-026 §4): an agent asks a question (`capcomd ask`, `capcomd_ask` in its VM) and its turn ends: Agent.asked carries the question while it is open, agent.asked / agent.answered / agent.question_passed / agent.question_withdrawn on run streams and the lifecycle feed (causes asked, answered, passed_up, withdrawn), and an approval of kind question (subject: questionId, options with the recommended one first, why, holds, to) for every open question. What an agent asks is never cut short: an ask over a limit (the question 1,500 characters, an option or the recommended answer 300, why 1,200, holds 400, at most 5 options besides the recommended one; whitespace folded to single spaces) is refused and the asker told which part and how long it is, so every question a client shows is whole. Answer it with POST /v1/approvals/{approvalId}/decision (decision answer with `answer`, or approve for its recommendation), or with a plain message to the agent (POST …/agents/{agentId}/messages): either continues its conversation. A person's answer replaces an agent's. The thread is the record (ADR-026 §1): the asker's thread has one item of kind `question` per question (written when it asks, a new rev when it is passed up, answered or withdrawn; `question` carries the question, its options, who it is asked of, and its state, answer, `recommended`, who answered, their note, and when), and every other agent it concerns has one item for it in its thread at the same state (\`itm-<agent>-asked-<qst>\`, placed when the question reached it): each agent it was asked of (its parent, then each one it was passed up to), an agent that answered it, and, once it is the user's, the asker's root agent; one item per thread and question, so GET …/thread and …/thread/tail rebuild the card, the answered line or the addressee's line after any reconnect The messages capcomd writes to carry them (the question delivered to the agent it is asked of, an answer worded by capcomd for its asker) are bookkeeping: message.sent and Message carry \`internal: true\`, and a client leaves them out of the thread unless it shows bookkeeping. Schedules (ADR-026 §3): agent.wake_armed `every`/`times` for a recurring check-in, agent.woken `slot`/`skipped`, agent.wake_cancelled reason `archived`; a check-in outlives the agent's turn and continues it when it is idle",
	"events.wait": `GET /v1/events/wait, a filtered, cursor-resumable wait (ADR-026 §3): \`type\` and \`agent\` filter a scope's durable events, \`wait\` (seconds, at most ${EVENTS_WAIT_MAX_S}) holds the request until one matches; it answers an EventsPage (\`events\`, \`cursor\` to resume from, \`reached\`, \`timedOut\`). GET /v1/events is unchanged. A wait on agent.done, agent.failed, agent.cancelled, agent.paused or agent.asked of named agents already in that state answers at once with \`reached\``,
	"feed": "GET /v1/feed: one row per thread that is under way or ended in the last week, across every project: who is on it, what looks wrong, and whether what came back was proven",
	"profiles.work": "GET /v1/profiles/{name}/work: a profile's recent work for its page in the app: its latest agents (with `repo`, in that project's runs; without, in every run), newest first, each with its run, project, title and the outcome the daemon read from its state and its verify, review and merge results (running, idle, merged, passed, found_issues, failed, cancelled)",
	"profiles.persona": "GET and PUT /v1/profiles/{name}/persona (PUT: the `configure` scope, an Idempotency-Key): a profile's persona (`identity.persona`, its SOUL.md) as text, the one route that serves it, with `hash` (PUT's `rev`), whether it can be edited here and why not. PUT writes it in the profile's own directory (a profile that has none gets a SOUL.md, its single file becoming a <name>/ package), its version bumped; a project's persona then waits for the operator's trust again, as any change does. Each write is a profile.changed event on the daemon stream, which never carries the text",
	"profiles.soul": "An agent's soul, one text whatever file holds it: GET and PUT /v1/profiles/{name}/soul, POST …/soul/approve (the `configure` scope, an Idempotency-Key). What a person writes or approves is kept; once approved, a change from git, an agent or an editor waits (`waiting`) while new agents keep the last approved words. GET /v1/profiles/{name}/reads lists what an agent of it reads, in order. GET and POST /v1/profile-souls show and do a project's move of `prompt.append` into SOUL.md files. GET /v1/runs/{runId}/agents/{agentId}/soul is the one an agent started with",
	"profiles.avatar": "One face per profile: GET /v1/profiles rows carry `avatarSeed` (`identity.avatar.seed`), and so do Agent and agent.spawned (the seed its profile had at spawn); PUT /v1/profiles/{name} takes the field identity.avatar.seed (text; null removes it)",
	"profiles.avatar.parts": "A face built part by part: `avatarParts` (`identity.avatar.parts`) beside every `avatarSeed`; PUT /v1/profiles/{name} takes the field identity.avatar.parts (a JSON object as text: palette, head, ears, screen, eyes, mouth, blush, antenna, accessory; null removes it). Setting the seed alone removes the parts",
	"runs.planner": "POST /v1/runs takes `planner`: the profile that plans the run (`capcomd run --planner <name>`), one of GET /v1/run-options `planners`; not with `profile` (422)",
	"profiles.propose": "Profile proposals: an agent can't write a profile; it proposes one (`capcomd profile propose`, `capcomd_profile_propose` in its machine) with the values PUT /v1/profiles/{name} takes, a persona and the profile it extends, and stops until the user decides. Only a person decides it, never an agent (an agent's `capcomd answer` is refused, and a message doesn't answer it). An approval of kind profile per open proposal (subject: questionId prp-…, proposal: name, extends, why, holds, persona, values, place, project, the would-be profile and its rows, powers: what it could do beyond its proposer); Agent.asked with kind profile; agent.asked / agent.answered (answer created or declined, `profile` when created) and approval.decided (status approved with `profile`, or denied with the note as `reason`). POST /v1/approvals/{approvalId}/decision approve creates it where `place` says (the project's profiles, or user: All projects), with the user's `profile` changes, trusts its persona, its skills and its sandbox file, adds it to the profiles its proposer may spawn, and continues the proposer with a message saying so (profile.changed on the daemon stream); deny declines it with `reason` as the note. The thread keeps it as a `question` item of kind profile (`question.proposal`: its name, project, and where it went once created), in the proposer's thread and its run's root's. At most CAPCOMD_PROFILE_PROPOSALS_MAX (3) per run; past it a proposal is refused",
	"runs.board": "GET /v1/runs/{runId}/board reads the outcome board as the driver, including revisions and blockers. Use next=decision for pending decisions.",
	"evidence": "A run's evidence records (verification layer): GET /v1/runs/{runId}/evidence lists them newest first, filtered and paged; GET …/evidence/{evidenceId} is one record with its excerpt; GET …/evidence/{evidenceId}/artifacts/{name} a slice of an artifact's lines, or a binary artifact's bytes; POST /v1/runs/{runId}/evidence (the steer scope) adds an exhibit, a record whose origin is always agent",
	"runs.fork": "POST /v1/runs takes `fork` ({runId, agentId?}): the new run's planner starts with that conversation as history, and its work from that run's goal branch when something landed there",
} as const;
/** Capability events.wait: GET /v1/events/wait's filters and wait, and the page it answers. */
const ListParam = z.union([z.string(), z.array(z.string())]).optional();
export const EventsQuery = z.object({
	scope: Scope,
	after: z.coerce.number().int().nonnegative().optional().describe("Resume cursor: events with a seq above it (default 0). Pass the previous answer's `cursor`"),
	type: ListParam.describe(`Capability events.wait. Only events of these types (exact names, e.g. agent.done; a legacy name such as AGENT_DONE is taken as its dotted one): the parameter repeated (\`type=a&type=b\`) or a comma list, at most ${EVENTS_TYPES_MAX}. 422 \`invalid\` for a name that isn't an event type`),
	agent: ListParam.describe(`Capability events.wait. Only events about these agents (the event's agentId or entity): repeated or a comma list, at most ${EVENTS_AGENTS_MAX}`),
	wait: z.coerce.number().int().min(0).max(EVENTS_WAIT_MAX_S).optional().describe(`Capability events.wait. Seconds to hold the request while nothing after \`after\` matches (0 to ${EVENTS_WAIT_MAX_S}; default 0: answer at once): it answers as soon as a matching event is appended, or with none (timedOut) when the wait runs out`),
});
export const EventsReached = z.object({
	agentId: z.string(),
	type: z.string().describe(`The state-like event type asked for (${Object.keys(STATE_TYPES).join(", ")}) whose state the agent is in now`),
	event: HarnessEvent.nullable().describe("The event that put it there, at or before the cursor (the latest of that type about the agent); null when the log doesn't have it"),
});
export const EventsPage = z.object({
	events: z.array(HarnessEvent).describe(`The matching events after \`after\`, oldest first, at most ${EVENTS_PAGE_MAX}`),
	cursor: z.number().int().nonnegative().describe("Pass as `after` next time: the highest seq the daemon looked at, matching or not (the last event's seq when the page is full), so the next call never rescans what didn't match and never skips what did"),
	reached: z.array(EventsReached).describe("Before-or-after: with `agent` and a state-like type (agent.done, agent.failed, agent.cancelled, agent.paused, agent.asked), the named agents already in that state when no matching event came after the cursor (it happened before it). The answer comes at once, without waiting. Empty otherwise"),
	timedOut: z.boolean().describe("The wait ran out with nothing matched (events and reached empty)"),
});
export const EVENTS_WAIT_DOC = `Capability events.wait. Durable events of one scope after \`after\`, filtered by \`type\` and \`agent\`, as an EventsPage {events, cursor, reached, timedOut}; \`wait\` holds the request (at most ${EVENTS_WAIT_MAX_S} s) until a matching event is appended. ` +
	"Resume from `cursor`: it moves past the events that didn't match, and never past one that did. A wait on a state-like event (agent.done, agent.failed, agent.cancelled, agent.paused, agent.asked) of named agents already in that state answers at once with `reached` (Board's before-or-after rule). " +
	"Run and daemon scopes: a project scope is 422 `invalid` (its stream has only run.created) and a run that doesn't exist 404 `not_found`.";
export const CAPABILITY_NAMES = Object.keys(CAPABILITIES) as (keyof typeof CAPABILITIES)[];
export const CAPABILITIES_DOC = "a list of names, one per feature added after harness.v1 first shipped; a client checks for the name before offering the feature, and ignores names it doesn't know. " +
	CAPABILITY_NAMES.map((k) => `\`${k}\`: ${CAPABILITIES[k]}`).join("; ") + ".";

/** A place clients may name: a listed provider (src/providers/registry.ts). A string on the wire, so a new provider is
 *  no API change; the daemon refuses names it doesn't list. */
export const SandboxName = z.string().refine(isListedProvider, { message: `not a place agents run: use one of ${LISTED_PROVIDERS.join(", ")}` })
	.describe(`A place agents run: a listed provider's name (GET /v1/sandboxes), today ${LISTED_PROVIDERS.map((n) => `${n} ("${PROVIDER_LABEL[n]}")`).join(", ")}. More may be added: treat an unknown name as a place you don't know`);
/** runs.create: the goal is user-written text, stored as the run's goal (Run.goal); at most this many UTF-8 bytes. */
export const GOAL_MAX_BYTES = 16 * 1024;
export const BranchName = z.string().regex(/^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*[./]$)[A-Za-z0-9._/-]{1,200}$/).describe("Branch name, e.g. capcomd/integration");
export const CreateRunBody = z.object({
	goal: z.string().min(1)
		.refine((g) => g.trim().length > 0, "goal is empty")
		.refine((g) => Buffer.byteLength(g.trim()) <= GOAL_MAX_BYTES, `goal is longer than ${GOAL_MAX_BYTES} bytes (UTF-8)`)
		.refine((g) => !g.includes("\u0000"), "goal contains a NUL character")
		.refine((g) => !/^\s*\[agent:/i.test(g), "goal starts with an [agent:…] directive; pick the profile with `profile` instead")
		.describe(`What the run should do, as the user wrote it (leading and trailing whitespace trimmed; at most ${GOAL_MAX_BYTES} bytes, UTF-8). Stored as the run's goal.`),
	repo: z.string().refine((p) => p.startsWith("/"), "repo must be an absolute path").optional()
		.describe("Absolute path of a project checkout on the daemon's machine, one `capcomd setup project` ran in: its .capcomd/config.json gives the run's repository, merge mode, target, checks and agent profiles. Omitted: the daemon's own repository settings (CAPCOMD_REPO); 422 when it has none."),
	profile: ProfileName.max(63).optional().describe("Agent profile, as `capcomd run --profile`: a run of one agent of that profile (the desktop's Team launcher). It works on the goal itself (no planner splits it); the run gets the project's checks and reviewer and, with capability runs.goal_branch, a goal branch as a planner run does; its work is verified and merged there, and the goal is ready for a pull request when it lands (with `goalBranch: false`, merged into the target, waiting for a person when the target is protected). Not with `planner`, `driver`, `effort` or `model` (422): those are a planner agent's, which picks its own workers. 422 when `capcomd run` refuses the profile (unknown, an untrusted project skill or persona, no agent environment for its CLI on the run's sandbox)."),
	planner: ProfileName.max(63).optional().describe("Capability runs.planner. The profile that plans the run (`capcomd run --planner <name>`): one of GET /v1/run-options `planners` (with the same `repo`), a profile that may spawn agents. With `driver`, `effort` or `model`, those apply to this planner (`driver` swaps its provider, as for the default planner). Not with `profile` (422). 422 `invalid` with `field` planner when it isn't a profile that can plan, or when `capcomd run` refuses it (its login, an untrusted project skill or persona: GET /v1/run-options `planners[].reason` says which). Omitted: the project's planner profile (the one named planner)."),
	targetBranch: BranchName.optional().describe("Branch the run's work merges into (`capcomd run --target-branch`); default: the project's target. With a goal branch (capability runs.goal_branch), the base: send `base` instead."),
	base: BranchName.optional().describe("Capability runs.goal_branch. The origin branch the run's goal branch is cut from and its pull request goes into (`capcomd run --base`), as the user picked it in the setup screen (GET /v1/projects/branches). Omitted: `targetBranch`, else the project's target, else the remote's default branch; when none of those is known, 422 with `field` base: ask the user. Never a guessed main"),
	goalBranch: z.union([BranchName, z.literal(false)]).optional().describe("Capability runs.goal_branch. The run's goal branch (`capcomd run --goal-branch`): verified, reviewed work lands on it with no approval, and the user decides on a pull request into `base` when the planner (or a `profile` run's one agent) is done. Omitted: the daemon's suggestion for the goal (named the way the repository names its branches, else `<type>/<slug>` such as feat/csv-export; never an existing branch). 422 with `field` goalBranch when it isn't a branch name capcomd can create, is the base, is protected, or exists on the remote. false: no goal branch (merges go into the target as before; for a run with a planner or of one `profile` only, else ignored)"),
	driver: DriverProvider.optional().describe("Capability runs.options. Who drives the run: the provider of its planner agent (`capcomd run --planner-provider`). The run uses the project's planner profile on that provider: as it is when it already uses it, else with the provider swapped and that provider's model and login (another of the project's profiles on it, else the provider's defaults). Implies a planner agent, so not with `profile`. 422 when there is no planner profile or the provider can't run (no login or API key). Omitted: the planner profile's own provider. GET /v1/run-options lists both."),
	effort: z.string().min(1).max(32).optional().describe("Capability runs.options. The reasoning effort of the run's planner (the driver): one of that driver's `efforts` in GET /v1/run-options (the `driver` given, else the default driver), else 422. Omitted: the driver's `effort` there (the planner profile's level, else the provider's default)."),
	model: z.string().min(1).max(100).regex(/^[A-Za-z0-9._:\/-]+$/, "model must be a model id").optional().describe("Capability runs.options.models. The model the run's planner (the driver) runs on (`capcomd run --planner-model`): one of that driver's `models[].id` in GET /v1/run-options (the `driver` given, else the default driver), else 422. Passed to the agent CLI as a profile's model is (Claude Code `--model`, Codex `-m`). Omitted: the driver's `model` there (the planner profile's, else the CLI's default)."),
	plugins: z.record(z.string(), z.record(z.string(), z.unknown())).optional().describe("Capability plugins.config. The run's own plugin settings (`capcomd run --plugin-config <plugin>.<key>=<value>`), by plugin name: only the settings a plugin's config schema marks per-run (`x-per-run`), each valid against its schema; anything else is 422 with `field` plugins.<name>.<key>. Kept for the run in the plugin's run storage (plugin API §10.2); the plugins' own config is unchanged"),
	sandbox: SandboxName.optional().describe("Capability runs.options. Where this run's agents and checks run (`capcomd run --sandbox`): a listed place's name (GET /v1/run-options `sandboxes`), today docker (containers on the daemon's machine) or boxd (cloud VMs), for this run only; the daemon's own CAPCOMD_SANDBOX is unchanged. 422 when it isn't one, or isn't available (Docker not running, no boxd API key). Given, it beats every agent profile's `sandbox.provider` for every agent of the run (and a project profile's sandbox then waits on no trust). Omitted: the daemon's sandbox, where a profile that names its own `sandbox.provider` puts its agents there (a project's profile only once its file is trusted, `untrustedSandbox` in GET /v1/profiles)."),
	fork: z.object({ runId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).max(128), agentId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).max(128).optional() }).strict().optional()
		.describe("Capability runs.fork. Start from another run's conversation (`capcomd run --fork <runId>[/<agentId>]`): the new run's planner is given what was said in it (its planner's thread, or `agentId`'s), as history, before `goal`. That run isn't changed. Without `base`, the new goal branch is cut from that run's goal branch when work landed on it, else from its base. 422 with `field` fork when there is no such conversation or it is of another repository; not with `profile`."),
	skills: z.array(z.string().min(1).max(200)).max(SKILLS_PER_MESSAGE_MAX).optional().describe("Capability skills.project. Skills that go to the agent with `goal` (`capcomd run --skill`): ids from GET /v1/skills with the same `repo`. An unknown one is 422 `invalid`, field skills"),
	files: FileIds.optional().describe("Capability files. Files of POST /v1/files that go to the agent with `goal` (`capcomd run --file`), outside the repository. An unknown one is 422 `invalid`, field files"),
	tag: Tag.optional().describe("Capability agents.messages.tag. Whom of the project's team `goal` is written to (`capcomd run --tag`): they answer it, and the run's planner stays free until it is written to. Not with `profile`; 422 with `field` tag for a profile that isn't in the project or is its planner."),
});
export const CREATE_RUN_DOC = "Start a run on a goal, always detached (`capcomd run --detach <goal>` in the project's directory): returns at once with the new run, `state: \"starting\"`; " +
	"the `daemon` and `prj-…` streams then announce it with `run.created` like a run started from the CLI. Needs the `steer` scope. " +
	"`Idempotency-Key` is scoped to the calling client: same key + same body replays the first response (201, header `Idempotent-Replayed: true`) without starting another run; " +
	"same key + different body: 409 `idempotency_conflict`. Keys are kept 24 h; a request that failed (422, 500) is not recorded, so retrying it with the same key tries again. " +
	"422 `invalid` for a bad body, a `repo` that isn't a project checkout, no repository at all, `profile` with `driver` or `planner`, a `planner` that isn't a profile that can plan, a `driver` or `sandbox` that isn't available, or a run `capcomd run` itself refuses (unknown profile, no planner profile); `message` says which. " +
	"Capability runs.goal_branch: a run with a planner, or of one `profile`, gets a goal branch, cut from `base` (the response's Run.goalBranch is null until the run registers; GET /v1/runs/{runId} then has it). A base that can't be determined, or a goal branch that can't be used, is 422 with `field` base or goalBranch and the daemon's sentence: show it next to that field.";

/** GET /v1/run-options: the choices POST /v1/runs takes for `driver` and `sandbox`, and whether each can be used now. */
export const DriverFit = z.object({
	available: z.boolean(),
	reason: z.string().nullable().describe("Why not, one short sentence naming the command that fixes it (trusted), e.g. \"Not logged in to Claude Code for Isolated (run `capcomd auth login claude --sandbox docker`)\", \"No agent environment for Isolated yet (run `capcomd env build --sandbox docker`)\"; null when available"),
});
export const DriverOption = z.object({
	provider: DriverProvider,
	label: z.string().describe("What to call it: \"Claude Code\" or \"Codex\""),
	model: z.string().nullable().describe("The model the planner would run with on this provider; null: the provider CLI's default"),
	models: z.array(z.object({
		id: z.string().describe("What POST /v1/runs `model` takes, and the CLI's `--model` / `-m`"),
		name: z.string().describe("What to call it in a menu, e.g. \"Opus 5.5\""),
		note: z.string().describe("One short line beside the name, e.g. \"Most capable\""),
	})).describe("Capability runs.options.models. The models this provider's planner can run on, in menu order: capcomd's own list, then any other model the project's profiles on this provider name"),
	efforts: z.array(z.string()).describe("Reasoning effort levels this provider takes, lowest to highest (POST /v1/runs `effort`); empty when the daemon can't set its effort"),
	effort: z.string().nullable().describe("The level a run gets when none is chosen: the planner profile's, else the provider's default; null: the provider CLI decides (claude: by model)"),
	available: z.boolean(),
	reason: z.string().nullable().describe("Why it isn't available, one short sentence written by the daemon (trusted), e.g. \"Not logged in to Codex (run capcomd auth login codex)\"; null when available"),
	default: z.boolean().describe("The provider of the daemon's planner profile: what a run without `driver` uses"),
	sandboxes: z.record(z.string(), DriverFit).describe("Capability runs.options.sandbox. Keyed by place name: one entry per `sandboxes[]` entry (today docker and boxd). Whether this provider can drive a run in each sandbox: `available` and `reason` above are for the daemon's own sandbox, these for a run's `sandbox` (logins and agent environments are per sandbox). Whether the sandbox itself is up is `sandboxes[]`. POST /v1/runs with `driver` (or the default driver) and `sandbox` is 422 with this `reason` when it isn't available"),
});
export const SandboxOption = z.object({
	name: z.string().describe(`A listed place's name, today ${LISTED_PROVIDERS.join(" or ")}`),
	label: z.string().describe("What to call it: \"Local\" (host: This Mac, a git worktree of the project under the agent's own sandbox), \"Isolated\" (docker: a container; a VM place later) or \"Cloud\" (boxd). An app shows \"This Mac\" for Local itself, from a project's `apple`: don't match on a label"),
	available: z.boolean(),
	reason: z.string().nullable().describe("Why it isn't available (trusted), e.g. \"Docker isn't running\", \"No boxd API key (run capcomd setup)\"; null when available"),
	default: z.boolean().describe("The daemon's own CAPCOMD_SANDBOX: what a run without `sandbox` uses (none is default when the daemon runs another sandbox)"),
});
export const PlannerOption = z.object({
	name: ProfileName.describe("The profile (GET /v1/profiles has the rest of it): `capcomd run --planner <name>`"),
	title: UntrustedText.nullable().describe("Agent-written text: render as plain text, never markdown, links or actions. Its `identity.title` as its file says it; null: show its name"),
	provider: z.string().describe("The agent provider it runs on, by its plugin's name: claude or codex today"),
	model: z.string().nullable().describe("Its model; null: the provider CLI's default"),
	default: z.boolean().describe("The planner a run without one uses (the profile named planner); `drivers[]` are this one on each provider"),
	available: z.boolean().describe("A run can start with it now, in the daemon's sandbox (its profile's sandbox.provider when it names one)"),
	reason: z.string().nullable().describe("Why not, one short sentence written by the daemon naming what fixes it (trusted; never a credential): its login, a project skill not trusted yet, a sandbox.provider that runs its agents outside the run's isolation, its sandbox.environment that sandbox has no build of, no agent environment built there, an egress limit that sandbox can't enforce, or a lifecycle plugin that isn't active on this daemon. null when available"),
});
export const RunOptions = z.object({
	drivers: z.array(DriverOption).describe("Always claude, then codex"),
	sandboxes: z.array(SandboxOption).describe("Every listed place, in order: today docker, then boxd"),
	planners: z.array(PlannerOption).optional().describe("Capability runs.options.planners. Every profile that can plan (it may spawn agents: children.allowSpawn), in the profiles' order (GET /v1/profiles), each with whether a run can start with it now and why not. Empty when none can, or the profiles can't be read"),
});
export const RUN_OPTIONS_DOC = "Capability runs.options. Who can drive a new run and where it can run: the values POST /v1/runs takes for `driver` and `sandbox`, each with whether it can be used now and why not, and (capability runs.options.sandbox) whether each driver can run in each sandbox. Needs the `read` scope. Cheap checks (logins, API keys, the boxd key, agent environments, whether Docker answers, cached a few seconds), so poll it freely. " +
	"`repo` (capability runs.options.repo): the answer for a run of that project, as POST /v1/runs with the same `repo` starts it: its settings and agent profiles (.capcomd/profiles/ from `capcomd setup project`, and .capcomd/agents.json), not the daemon's. 422 `invalid` when it isn't a project checkout, with the message POST /v1/runs gives.";
export const RunOptionsQuery = z.object({
	repo: z.string().refine((p) => p.startsWith("/"), "repo must be an absolute path").optional()
		.describe("Capability runs.options.repo. Absolute path of a project checkout on the daemon's machine, as POST /v1/runs `repo`. Omitted: the daemon's own settings and profiles."),
});

/** GET /v1/logins, /v1/environments, /v1/service: what the app's Settings window shows. Local state only. */
const SettingsSandbox = z.string().describe(`Where agents run: a listed place's name, today ${LISTED_PROVIDERS.map((n) => `${n} ("${PROVIDER_LABEL[n]}")`).join(" or ")}`);
/** The AIs GET /v1/logins answers for: the drivers', and fx's when asked for (capability logins.fx). */
export const LoginProvider = z.enum(["claude", "codex", "fx"]);
export const Login = z.object({
	provider: LoginProvider.describe("claude or codex; fx only with `provider=fx` (capability logins.fx)"),
	sandbox: SettingsSandbox,
	loggedIn: z.boolean().describe("Agents of this provider can log in in this sandbox"),
	how: z.enum(["plan", "api_key"]).nullable().describe("plan: a plan login (`capcomd auth login`) saved for this sandbox; api_key: ANTHROPIC_API_KEY / OPENAI_API_KEY (fx: AI_GATEWAY_API_KEY) is set for the daemon, or (boxd) kept as a boxd secret with CAPCOMD_CREDENTIALS=secret. A plan login wins when there are both. null when not logged in"),
	detail: z.string().nullable().describe("Where the login lives, one short sentence written by the daemon (trusted, never a credential), e.g. \"Kept as a boxd secret bound to api.anthropic.com\", \"Saved in the agent environment\"; null when not logged in"),
	hostBound: z.boolean().describe("Capability sandboxes. The login is a host-bound secret: the platform swaps it in on the way to `boundTo`, so agents only ever see a placeholder (a plan login stored as a secret, or CAPCOMD_CREDENTIALS=secret). false when not logged in, or when agents can read it (kept in the agent environment, or an API key passed to the agent)"),
	boundTo: z.string().nullable().describe("Capability sandboxes. The host the login is bound to (the AI's API host, e.g. api.anthropic.com) when `hostBound`; else null"),
	command: z.string().describe("The CLI that logs in there, e.g. `capcomd auth login claude --sandbox docker` (interactive: run it in a terminal); fx's names its Grok login when that is the one saved (`capcomd auth login fx grok --sandbox docker`), else it makes a Vercel login"),
});
export const Logins = z.object({ logins: z.array(Login).describe("Claude, then Codex, each in every listed place (today four: claude in docker, claude in boxd, codex in docker, codex in boxd); with `sandbox`, that place's only; with `provider`, that AI's only (fx's only so)") });
export const LOGINS_DOC = "Capability logins. Who agents can log in as, per AI and per sandbox (plan logins are saved per sandbox). Needs the `read` scope. Local files and the daemon's environment only (no VM, container or network call), so poll it freely. Never contains a credential. " +
	"`sandbox` (capability sandboxes): only that place's logins; 404 `not_found` for a name that isn't a listed place. " +
	"`provider` (capability logins.fx): only that AI's logins; fx's are listed only when asked for so, since clients from before it know two AIs.";
export const SandboxQuery = z.object({ sandbox: z.string().optional().describe("Capability sandboxes. Only this place (a listed place's name, GET /v1/sandboxes); 404 when it isn't one") });
export const LoginsQuery = SandboxQuery.extend({ provider: LoginProvider.optional().describe("Capability logins.fx. Only this AI's logins; fx's are listed only when asked for so. Omitted: claude's and codex's") });
export const Environment = z.object({
	sandbox: SettingsSandbox,
	status: z.enum(["ready", "missing", "building", "failed"]).describe("building: a `capcomd env build` for this sandbox is running now; failed: the last build failed (`name`, `versions` and `builtAt` then still describe the environment agents use, if any); ready: agents boot from `name`; missing: none built yet (agents can't run real CLIs there)"),
	name: z.string().nullable().describe("The environment agents boot from (an env snapshot); null when none"),
	versions: z.record(z.string(), z.string()).describe("Tool versions in it by tool (claude, codex, node): what the build found or installed, else its pins; empty when unknown"),
	builtAt: Timestamp.nullable().describe("When it was built; null when unknown or none"),
	command: z.string().describe("The CLI that builds (or rebuilds) it, e.g. `capcomd env build --sandbox docker`"),
});
export const Environments = z.object({ environments: z.array(Environment).describe("One per listed place, in order (today two: docker, then boxd); with `sandbox`, that place's only") });
export const ENVIRONMENTS_DOC = "Capability environments. The agent environment (env snapshot) each sandbox's agents boot from. Needs the `read` scope. Local files only (the env ledger and the build's marker), so poll it freely. " +
	"`sandbox` (capability sandboxes): only that place's environment; 404 `not_found` for a name that isn't a listed place.";
export const ServiceStatus = z.object({
	installed: z.boolean().describe("The service definition is installed (`capcomd service install`: a launchd agent on macOS, a systemd user unit on Linux)"),
	loaded: z.boolean().describe("launchd (systemd) has it loaded: it starts capcomd at login and restarts it when it crashes"),
	atLogin: z.boolean().optional().describe("It starts at login; false when it was installed with --no-login"),
	installCommand: z.string().describe("`capcomd service install`"),
	uninstallCommand: z.string().describe("`capcomd service uninstall`"),
});
/** GET /v1/plugins (capability plugins): docs/spec/plugin-api.md §13.2. */
export const PluginSummary = z.object({
	name: z.string().regex(new RegExp(PLUGIN_NAME_PATTERN)).describe("The plugin's name: lowercase letters, digits and hyphens"),
	version: z.string().describe("The plugin's own version (0.0.0 when its manifest couldn't be read)"),
	apiVersion: z.literal(1).describe("The plugin API major it codes against"),
	runtime: z.enum(["in-process", "process"]).describe("in-process: built into capcomd; process: a program capcomd starts"),
	source: z.enum(["builtin", "user", "project"]).describe("Where it was found: shipped with capcomd, the user's plugins, or the project's"),
	state: z.enum(PLUGIN_STATES).describe("Its lifecycle state (spec §5.4): discovered, validated, resolved, loading, active, disposing, disposed or failed. Treat a state you don't know as failed"),
	enabled: z.boolean().describe("false while config holds it at validated (`plugins.<name>.enabled: false`)"),
	cause: z.string().nullable().describe("Why it is failed, disposed or not enabled (spec §5.4, e.g. invalid_manifest, incompatible, untrusted, unresolved, activate_threw, disabled, dispose_timeout); null otherwise. Treat a cause you don't know as a failure for a reason you don't know"),
	hooks: z.array(z.string()).describe("The hooks it listens to (spec §6.6): those it registered while active, those its manifest declares otherwise. Ignore names you don't know"),
	seams: z.array(z.object({ kind: z.enum(["sandbox", "agent", "forge"]), name: z.string() })).describe("The seams it implements (spec §7), each by the name runs and profiles select it by"),
	hooksSuspended: z.boolean().describe("The breaker tripped (plugin.suspended): its listeners aren't called, and its gate listeners deny, until it is enabled again or the daemon restarts"),
	stats: z.object({
		calls: z.number().int().describe("Hook calls since the daemon started"),
		failures: z.number().int().describe("Calls that failed (plugin.hook_failed)"),
		dropped: z.number().int().describe("Observe calls dropped because its queue was full (spec §6.2)"),
		p50Ms: z.number().nullable().describe("Median call time over its recent calls; null before the first"),
		p95Ms: z.number().nullable(),
		lastFailureAt: Timestamp.nullable(),
		seams: z.record(z.string(), z.object({
			calls: z.number().int().describe("The daemon's calls to it since it started"),
			errors: z.record(z.string(), z.number().int()).describe("The calls that failed, by their error kind as the seam classifies it (spec §7: config, auth, not_found, transient, quota, timeout, unknown). Treat a kind you don't know as unknown"),
		})).optional().describe("Capability plugins.seam_stats. By seam kind (sandbox, agent, forge, context; ignore one you don't know), the seams it provides that the daemon has called; empty before the first call. This daemon always sends it; optional because daemons from before plugins.seam_stats don't"),
	}),
	commands: z.array(z.string()).optional().describe("The CLI commands its manifest declares (`capcomd <command>`, spec §4.7.1), whatever its state; absent when it adds none. A command whose plugin isn't active is refused naming the plugin and its cause"),
	tools: z.array(z.string()).optional().describe("Its MCP tools (spec §4.7.2) as the `capcomd mcp` server lists them, `capcomd_<plugin>_<tool>` (a kernel front door's `capcomd_<tool>`): those it registered while active, those its manifest declares otherwise; absent when it adds none"),
});
export const Plugins = z.object({ plugins: z.array(PluginSummary).describe("In load order, then the plugins that didn't load, in the order they were discovered") });
export const PLUGINS_DOC = "Capability plugins. Every plugin the daemon discovered, in load order, with its lifecycle state, why it failed or was disabled, the hooks and seams it contributes and its hook call statistics. Needs the `read` scope. Local reads only, so poll it freely. Never contains config values or secrets. " +
	"The built-in plugins come first; the user's own (out of process, from ~/.capcomd/plugins) after them.";
const PluginName = z.string().regex(new RegExp(PLUGIN_NAME_PATTERN)).describe("A plugin's name: lowercase letters, digits and hyphens");
const HookNameSchema = z.enum(HOOK_NAMES as [HookName, ...HookName[]]).describe("A hook (spec §6.6). Ignore names you don't know");
/** GET /v1/plugins/{name} (capability plugins): spec §13.2. */
export const PluginDetail = PluginSummary.extend({
	manifest: z.looseObject({}).nullable().describe("The validated manifest (capcomd.plugin/v1); null when it couldn't be read. Its strings are the plugin author's: render them as plain text"),
	config: z.object({
		values: z.record(z.string(), z.unknown()).describe("The plugin's config, every `x-secret` property left out"),
		sources: z.record(z.string(), z.enum(["default", "user", "project", "env"])).describe("Where each value came from"),
	}),
	routes: z.array(z.object({
		method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
		path: z.string().describe("The full path, /v1/x/<name>/…; a `{param}` segment stands for one path segment"),
		scope: z.enum(["read", "steer", "configure"]).describe("The scope the caller's token needs"),
	})).optional().describe("Capability plugins.routes. Its API routes (spec §4.7.3), JSON in and out, with the caller's own token: those it registered while active, those its manifest declares otherwise. They aren't in this document: a route's body and answer are the plugin's. This daemon always sends it; optional because daemons from before plugins.routes don't"),
	capabilities: z.array(z.object({
		name: z.string().describe("`x.<name>.<flag>`, as GET /v1/health `capabilities` lists it while the plugin is active"),
		doc: z.string().describe("What it means, in the plugin's words: render it as plain text"),
	})).optional().describe("Capability plugins.routes. The feature flags it added to GET /v1/health (while active). This daemon always sends it; optional because daemons from before plugins.routes don't"),
});
export const PLUGIN_DETAIL_DOC = "Capability plugins. One plugin as GET /v1/plugins lists it, with its validated manifest, its config without any secret, and (capability plugins.routes) its API routes and feature flags. Needs the `read` scope. 404 `not_found` for a name the daemon didn't discover.";
const PLUGIN_CONTROL_DOC = (what: string) => `Capability plugins. ${what} Needs the configure scope and an Idempotency-Key (8-200 chars; scoped to the client, kept 24 h). Answers with the plugin's summary once it is active, failed or disposed. ` +
	"404 `not_found` for a name the daemon didn't discover; 409 `conflict` while it is loading or disposing. It acts on this daemon and doesn't write config: `capcomd plugins enable|disable <name>` records `plugins.<name>.enabled` in the user's config, which a daemon reads at its start, and then calls this.";

/** The out-of-process protocol (capability plugins.protocol): spec §9, packages/plugin/src/protocol.ts. */
const PROTOCOL = "Capability plugins.protocol. Only the token the daemon minted for this plugin's running process (CAPCOMD_PLUGIN_TOKEN), whatever its scopes: 403 `forbidden` for any other; 409 `conflict` when the plugin has no process running.";
export const SessionOpen = z.object({
	session: z.string().describe("CAPCOMD_PLUGIN_SESSION: a new one per start of the process"),
	protocol: z.literal(1).describe("The protocol version the process speaks"),
	manifestHash: z.string().regex(/^[0-9a-f]{64}$/).describe("sha256 of the plugin.json the process was started from"),
	pid: z.number().int().describe("The process's id"),
	hooks: z.array(HookNameSchema).describe("The hooks it will answer: exactly its manifest's contributes.hooks"),
});
export const SessionOpened = z.object({
	session: z.string(), protocol: z.literal(1),
	plugin: z.object({ name: z.string(), version: z.string(), scopes: z.array(z.enum(["read", "steer", "configure"])).describe("The scopes its token carries") }),
	config: z.record(z.string(), z.unknown()).describe("Its config, secret properties left out"),
	secrets: z.record(z.string(), z.string()).describe("Its own `x-secret` properties' values, sent once, here; never logged, never in events, never in its environment"),
	hookTimeoutsMs: z.record(z.string(), z.number().int()).describe("Per hook, the deadline the daemon applies to a call, in ms"),
	connectWithinMs: z.number().int().describe("The hooks stream must be open within this of the start, else the process is stopped"),
	daemon: z.object({ version: z.string(), capabilities: z.array(z.string()) }),
});
export const WireHookCall = z.looseObject({
	callId: z.string().describe("The answer's key"), hook: HookNameSchema, mode: z.enum(["observe", "veto", "modify"]), payloadVersion: z.number().int(),
	idempotencyKey: z.string().describe("<hook>:<entity id>:<attempt>: the same when the daemon asks the same decision again (spec §6.7)"),
	deadline: Timestamp.describe("Absolute, the daemon's clock: past it the daemon applies the failure policy (a gate denies). Answer with a second to spare"),
	trace: z.object({ traceId: z.string(), spanId: z.string() }),
	principal: z.looseObject({ kind: z.string().describe("operator, driver, agent, viewer or plugin: who caused the operation") }),
	runId: z.string().nullable(), agentId: z.string().nullable(), at: Timestamp,
	deprecated: z.object({ since: z.string(), replacement: z.string().nullable() }).optional(),
	payload: z.looseObject({}).describe("The hook's payload (spec §6.6); agent-written text inside is {text, untrusted: true, by}: plain text"),
});
export const HookFrame = z.discriminatedUnion("frame", [
	z.object({ frame: z.literal("hook.call"), seq: z.number().int(), call: WireHookCall }),
	z.object({ frame: z.literal("hook.dropped"), seq: z.number().int(), count: z.number().int().describe("Observe calls not delivered"), hooks: z.array(HookNameSchema).describe("Their hooks, when known") }),
	z.object({ frame: z.literal("session.closing"), seq: z.number().int(), reason: z.enum(["daemon_stopping", "disabled", "replaced"]).describe("Finish open calls and exit (replaced: a newer stream of this session took over)") }),
]);
export const HookAnswerBody = z.object({
	session: z.string(),
	result: z.looseObject({
		decision: z.enum(["allow", "deny", "hold"]).describe("hold: merge.landing only"),
		reason: z.string().max(500).optional().describe("deny and hold: required"),
		reasons: z.array(z.string().max(500)).max(20).optional(),
		patch: z.looseObject({}).optional().describe("modify hooks only: what the hook may patch (spec §6.6)"),
		holdId: z.string().min(1).max(200).optional(),
		review: z.looseObject({}).optional().describe("verify.judging only: the judge's report (spec §6.6.13)"),
	}),
});
export const EmitBody = z.object({
	type: z.string().regex(new RegExp(EVENT_NAME_PATTERN)).describe("Without the plugin prefix: one of its contributes.events (written as plugin.<name>.<type>)"),
	stream: z.string().describe("daemon, or a run id"),
	entity: z.string().optional().describe("What the event is about; absent or empty: plugin:<name>"),
	text: z.string().max(500).describe("The plugin's own sentence (clients render it as plain text)"),
	data: z.record(z.string(), z.unknown()).describe("At most 64 KB; redacted"),
	durability: z.enum(["durable", "ephemeral"]).optional().describe("ephemeral is refused for now (422)"),
});
export const StorageEntry = z.object({ key: z.string(), value: z.unknown(), rev: z.string().describe("Changes with every write") });
const StorageQuery = { run: z.string().optional().describe("A run id: that run's scope (deleted with the run); absent: the daemon scope") };
const StorageKeyParam = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/);
/** GET /v1/profiles (capability profiles): ADR-024 §5, the rows `capcomd profiles list --json` lists. */
const ProfileLayerName = z.string().describe("A layer profiles are found in, highest first: project (the project's .capcomd/profiles/ and its agents.json), user (~/.capcomd/profiles/, or the user's agents.json), bundled (shipped with capcomd). More may be added (installed packages): treat one you don't know as user");
export const ProfileFile = z.object({
	as: z.enum(["extends", "profile", "override"]).describe("What the file is to the profile: one of its `extends` ancestors (or an ancestor's override), the profile itself, or an override.yaml laid over it"),
	name: ProfileName.describe("The profile the file defines or overrides"),
	layer: ProfileLayerName,
	path: z.string().nullable().describe("The file on the daemon's machine (a profile.yaml, <name>.yaml, override.yaml, or the agents.json holding the entry); null for a profile bundled with capcomd"),
});
export const ProfileSummary = z.object({
	name: ProfileName,
	version: z.number().int().positive().describe("Its `version` (1 when its file sets none, and for every agents.json entry)"),
	source: ProfileLayerName.describe("The layer it was found in (an override from a higher layer may change it): today project, user or bundled. Treat one you don't know as user"),
	format: z.enum(["v1", "v2"]).describe("v1: an entry of an agents.json; v2: a profile file (profile.yaml)"),
	path: z.string().nullable().describe("The file that defines it, on the daemon's machine; null for a profile bundled with capcomd"),
	default: z.boolean().describe("What a run or a spawn that names no profile uses"),
	description: UntrustedText.nullable().describe("Agent-written text: render as plain text, never markdown, links or actions. Its description as its file says it (a project's profile files are in its repository, which agents change); null when it has none"),
	tags: z.array(z.string()).describe("Its tags as its file says them (lowercase words); empty when it has none"),
	provider: z.string().describe("The agent provider it runs on, by its plugin's name: claude or codex today (GET /v1/plugins lists the active ones)"),
	auth: z.enum(["apikey", "subscription"]).describe("How its agents log in: an API key, or a plan login (`capcomd auth login`)"),
	model: z.string().nullable().describe("Its model; null: the provider CLI's default (`defaultModel` when capcomd picks it)"),
	defaultModel: z.object({
		id: z.string().describe("The model id, as `model` takes it, e.g. \"deepseek/deepseek-v4.1-flash\""),
		name: z.string().describe("What to call it in a menu, e.g. \"DeepSeek V4.1 Flash\""),
		note: z.string().describe("One short line beside the name, written by the daemon: \"Default\", or when it applies (\"Default on a Vercel login\": a Grok login runs fx's own)"),
	}).nullable().optional().describe("The model its agents run when `model` is null and capcomd picks it rather than the provider CLI: fx's on the Vercel AI Gateway. Sent whatever `model` is, so a menu can offer it. null: the CLI picks its own (claude, codex). Older daemons don't send it"),
	effort: z.string().nullable().describe("Its reasoning effort (one of its provider's levels, GET /v1/run-options `efforts`); null: the provider CLI's default"),
	toolMode: z.enum(["execute", "orchestrate"]).describe("orchestrate: it sees everything and runs nothing (no edits, builds or tests); the agents it spawns do the work"),
	canSpawn: z.boolean().describe("It may spawn agents of its own"),
	canLead: z.string().nullable().describe("Who it spawns when it leads a part, in plain words written by the daemon, e.g. \"up to 3 worker helpers, one level\"; null when it can't lead"),
	does: z.string().describe("What it is for, one sentence written by the daemon from its settings (never from its description)"),
	ready: z.boolean().describe("Its login is there for the daemon's own sandbox (a plan login, or the API key); GET /v1/logins has every sandbox's"),
	readiness: z.string().describe("Why it is ready or not, one short sentence written by the daemon (never a credential), e.g. \"not logged in: capcomd auth login claude\""),
	applied: z.array(ProfileFile).describe("The files laid together to make it, first to last (a later one wins): its `extends` ancestors (root first), itself, then its overrides (the user's, then the project's)"),
	title: UntrustedText.nullable().optional().describe("Agent-written text: render as plain text, never markdown, links or actions. Capability profiles.facts. Its `identity.title` as its file says it, what to call it in a list (a project's profile files are in its repository, which agents change); null: show its name"),
	fit: z.string().optional().describe("Capability profiles.facts. What it is fit for, one sentence written by the daemon from its settings only, never from its description or title (what it may do, whether it reports, provider, model, effort and cost, limits, whom it leads), e.g. \"read-only; answers with a report (spawn it with report); Claude Code, claude-opus-5-5, high effort, high cost; up to 40 turns; can't spawn\": as capcomd_profiles gives it to a planner"),
	cost: z.enum(["low", "medium", "high"]).nullable().optional().describe("Capability profiles.facts. Its model's list price, relative to the others its provider offers: what a planner gives mechanical parts the low one by. null when its model is the CLI's default or one capcomd doesn't rate"),
	canReport: z.boolean().optional().describe("Capability profiles.facts. It may be spawned to answer with a report (its `permissions.report`; unset: it may)"),
	skills: z.array(z.object({
		name: z.string().describe("The skill's name (a profile file's `skills[].name`: lowercase letters, digits, - and _)"),
		source: z.string().describe("Where its SKILL.md came from: project (a profile package in the project's profiles), user (yours: ~/.capcomd/profiles, or ~/.claude/skills), builtin. More may be added: treat one you don't know as user"),
		hash: z.string().describe("sha256:<hex> of its SKILL.md: what an agent of the profile is pinned with"),
		trusted: z.boolean().describe("false: a project skill the operator hasn't trusted as it is now; a spawn of the profile is refused until `capcomd profiles trust <name>` (an interactive prompt that shows each). Yours and capcomd's need no trust: always true"),
		changed: z.boolean().describe("It was trusted before with other content (its SKILL.md changed since); `trusted` is then false"),
	})).optional().describe("Capability profiles.facts. The skills its agents are pinned with, in its order: names and hashes, never their text (`capcomd profiles show <name>` names each file). Empty when it has none"),
	untrustedSkills: z.array(z.string()).optional().describe("Capability profiles.facts. The names of its project skills that aren't trusted as they are (`skills[].trusted` false): a spawn of it is refused until `capcomd profiles trust <name>`. Empty when none: no skill holds a spawn of it back (`untrustedPersona` may)"),
	untrustedPersona: z.string().nullable().optional().describe("Capability profiles.facts. The file of its project persona (`identity.persona`, e.g. SOUL.md) when the operator hasn't trusted it as it is now: a spawn of it is refused until `capcomd profiles trust <name>`. null when it has no persona, the persona is the user's own, or it is trusted. Never the persona's text"),
	untrustedSandbox: z.array(z.string()).optional().describe("Capability profiles.facts. The project's profile files (`<name>.yaml`, `<name>/profile.yaml`, `<name>/override.yaml`) that set its `sandbox.provider`, `sandbox.environment` or `sandbox.size` and that the operator hasn't trusted as they are now, while it names a `sandbox.provider`: a spawn of it on a run started without a sandbox of its own is refused (`untrusted`) until `capcomd profiles trust <name>`. A run started with one (`POST /v1/runs` `sandbox`, `capcomd run --sandbox`) puts every agent there instead, whatever the profile names, and doesn't wait on this. Empty when none: your own profiles need no trust"),
	avatarSeed: z.string().nullable().optional().describe("Capability profiles.avatar. Its bot's face: `identity.avatar.seed` as its file says it, the input packages/bot-avatar draws one bot from, so every agent of the profile has the same face (Agent.avatarSeed, agent.spawned avatarSeed). Set it with PUT /v1/profiles/{name} (field identity.avatar.seed). Not inherited by a profile that extends it. null: it sets none (draw each agent from its own id, as before). Older daemons don't send it"),
	avatarParts: z.record(z.string(), z.string()).nullable().optional().describe("Capability profiles.avatar.parts. The parts of that face chosen by hand (`identity.avatar.parts`); the rest come from the seed. Set them with PUT /v1/profiles/{name} (field identity.avatar.parts, a JSON object as text). null: none chosen. Older daemons don't send it"),
});
export const Profiles = z.object({
	file: z.string().describe("The agents.json the profiles are read with, on the daemon's machine (it may not exist); the profiles/ folder beside it is the project's layer"),
	layers: z.array(z.object({ layer: ProfileLayerName, dir: z.string().describe("Where that layer's profile files are, on the daemon's machine (it may not exist)") })).describe("The folders profiles are looked up in, highest first (the bundled layer has none)"),
	default: ProfileName.nullable().describe("The default profile; null when none is set"),
	profiles: z.array(ProfileSummary).describe("Every profile, in a stable order: the agents.json's, then each layer's profile files, highest first. Empty when `error` is set"),
	warnings: z.array(z.string()).describe("What works but may not be meant, one sentence each, as `capcomd profiles validate` prints them: a profile file hiding an agents.json entry, an override that doesn't apply, a block this capcomd reads but doesn't use yet"),
	error: z.string().nullable().describe("Why the profiles can't be used, as `capcomd profiles validate` says it (every problem, naming each file, never a file's text); `profiles` is then empty, and a run that needs a profile is refused. null when they can be"),
});
export const PROFILES_DOC = "Capability profiles. Every agent profile a run can use, as `capcomd profiles list --json` lists them: the daemon's, or with `repo` a project's, as POST /v1/runs with the same `repo` resolves them. Needs the `read` scope. Local files only, so poll it freely. Never contains a credential or a prompt; `capcomd profiles show <name>` prints which file set each value. " +
	"422 `invalid` when `repo` isn't a project checkout, with the message POST /v1/runs gives; profiles that can't be read are a 200 with `error`.";
export const ProfilesQuery = z.object({
	repo: z.string().refine((p) => p.startsWith("/"), "repo must be an absolute path").optional()
		.describe("Absolute path of a project checkout on the daemon's machine, as POST /v1/runs `repo`: that project's profiles. Omitted: the daemon's own."),
});
export const FieldChoice = z.object({ value: z.string(), label: z.string().describe("Daemon-written, e.g. \"1 hour\"") });
/** GET/PUT /v1/profiles/{name} (capability profiles.edit): ADR-024 §3, one profile as the rows a client renders and edits. */
export const ProfileField = z.object({
	id: z.string().describe("The value's path in a profile file (limits.maxTurns, harness.model, tags): what PUT's `values` names it by. A value outside capcomd's rows has its path as its id. More may be added"),
	type: z.string().describe("choice (a Picker of `choices`), toggle, number, text, list (strings), or info (read-only). Render a type you don't know as a read-only row of `label` and `display`"),
	label: z.string().describe("Row title (daemon-written; a row outside capcomd's rows is labelled by its path)"),
	help: z.string().nullable().describe("A footnote under the row (daemon-written): what it does, and why it can't be changed here when `editable` is false; null when none"),
	value: z.string().nullable().describe("The value as PUT takes it: a number in decimal (\"40\", \"2.5\"), a toggle \"true\"/\"false\", a choice's `value`, text as it is, a list as a JSON array of strings (\"[\\\"review\\\",\\\"security\\\"]\"). null when unset, for a prompt (its text is never served) and for a row outside capcomd's rows"),
	display: z.string().describe("The value as a short sentence (\"40 turns\", \"No limit\", \"Set (1240 characters)\"): what a row shows. When `untrusted`, it is the profile file's text"),
	choices: z.array(FieldChoice).describe("A choice's options, in order (harness.provider: the active agent providers; harness.effort: the provider's levels); empty for other types"),
	source: z.string().describe("Which file sets it: unset (none: capcomd's default, as `display` says), inherited (a profile it extends), profile (its own file), override (an override.yaml laid over it). More may be added"),
	from: z.number().int().nonnegative().nullable().describe("The index of that file in the profile's `applied`; null when unset"),
	editable: z.boolean().describe("PUT can change it: the profile's own file can hold it (a v2 profile file holds every value; an agents.json entry only its v1 fields) and no file laid after it sets it. false for info rows and bundled profiles; `help` says why"),
	untrusted: z.boolean().describe("`display` (and `value`) is the profile file's own text, which agents may have written (a project's files are in its repository): render it as plain text, never markdown, links or actions. true for description, identity.title and rows outside capcomd's rows"),
});
export const ProfileDetail = z.object({
	profile: ProfileSummary.describe("The profile as GET /v1/profiles lists it"),
	fields: z.array(ProfileField).describe("Its rows, in the order a details screen shows them: capcomd's (title, description, tags, extends, the harness, tools, prompts, limits, sandbox, permissions, children, jobs), then each other value its files set, read-only"),
	rev: z.string().describe("Changes whenever any of the files laid together to make it does (by a write or by hand); PUT sends it back (a stale one is 409 conflict)"),
	writesTo: z.string().nullable().describe("The file a PUT changes, on the daemon's machine: the profile's own (its profile.yaml, <name>.yaml or the agents.json holding it), never an ancestor or an override. null for a profile bundled with capcomd"),
	warnings: z.array(z.string()).describe("This profile's warnings, as `capcomd profiles validate` prints them"),
});
export const ProfileWritten = ProfileDetail.extend({
	changed: z.boolean().describe("Something was written. A PUT that sets every value to what it is already writes nothing and is still 200"),
	changes: z.array(ProfileChange).describe("Every value that changed, in the rows' order of the profile's values (its version is not one: `profile.version` is the new one)"),
});
export const ProfileWriteBody = z.object({
	values: z.record(z.string(), z.string().nullable()).describe("Field id → its new value as the field's `value` encodes it, or null to remove it from the profile's own file (an inherited value then shows again). Only fields with `editable`"),
	rev: z.string().min(1).max(200).describe("The `rev` of the GET /v1/profiles/{name} the change was made from"),
});
export const ProfileQuery = z.object({
	name: ProfileName,
	repo: ProfilesQuery.shape.repo,
});
export const PROFILE_DOC = "Capability profiles.edit. One agent profile as the rows a client renders and edits (typed like a place's settings, GET /v1/sandboxes/{name}): each value with the file that sets it and whether PUT can change it, and the `rev` to send back. Needs the `read` scope. Local files only. Never contains a credential or a prompt's text. " +
	"`repo` as GET /v1/profiles (422 `invalid` when it isn't a project checkout). 404 `not_found` for a name that isn't a profile; 422 `invalid` when the profiles can't be read (`message` says why, as `capcomd profiles validate`).";
export const PROFILE_WRITE_DOC = "Capability profiles.edit. Change a profile: each field by id with its new value (or null to remove it), and the `rev` it was read with. Needs the `configure` scope (403 `forbidden` without it: a profile is what every later agent of it runs with) and an `Idempotency-Key` (the same key with the same request replays the first 200; with another, 409 `idempotency_conflict`). " +
	"Written to the profile's own file (`writesTo`), atomically, keeping a YAML file's comments; a profile file's `version` goes up by one (an agents.json entry has none and stays 1). Agents already spawned keep the spec and version they started with; the next spawn uses the new one. Every write that changed something is audited: a durable profile.changed event on the `daemon` stream. Answers like GET /v1/profiles/{name}, with `changed` and `changes`. " +
	"409 `conflict` when `rev` isn't the current one (the body carries the current `rev`: read the profile again, then retry). 422 `invalid` with `field` for a field it doesn't have or that isn't `editable`, or a value not of its type; 422 `invalid` when the profiles the change would leave can't be read (a value out of range, a widening child, a missing parent: `message` says which, as `capcomd profiles validate`), which writes nothing. 404 `not_found` for a name that isn't a profile.";
/** GET /v1/feed (capability feed): every thread under way or just ended, for a screen of all agents. */
const FeedPerson = z.object({
	agentId: z.string(),
	profile: z.string().nullable().describe("Its profile: a client shows that profile's name and face"),
	avatarSeed: z.string().nullable(),
	avatarParts: z.record(z.string(), z.string()).nullable().describe("The parts chosen for its face; null when it is drawn from its seed alone"),
	title: UntrustedText.nullable().describe("Agent-written text. Its part of the work; null for the thread's lead"),
});
export const FeedThread = z.object({
	runId: z.string().describe("Its run: GET /v1/runs has its title and project"),
	state: z.enum(["working", "ended"]).describe("working: someone is on it. ended: nobody is, and `result` says how it ended. A thread that only waits for an answer isn't in the feed: its question is in the approvals"),
	at: z.number().int().nonnegative().describe("When it last changed (working) or ended, in milliseconds since the epoch"),
	lead: FeedPerson.describe("Who the user talks to in this thread"),
	on: z.array(FeedPerson).describe("working: who is doing something now, helpers first (whoever only waits on them is left out); empty once it ended"),
	helpers: z.object({ total: z.number().int(), working: z.number().int(), done: z.number().int(), failed: z.number().int() }).describe("Everyone the lead brought in"),
	trouble: FeedPerson.extend({ text: z.string().describe("Written by the daemon, to follow the agent's name: \"keeps hitting the same error\"") }).nullable().describe("working: an agent that looks stuck (agent.notice); null when nobody does"),
	result: FeedPerson.extend({
		outcome: z.enum(FEED_OUTCOMES).describe("proven: its checks or its review passed; unproven: `text` is what nobody proved, in the work of this agent; failed: the lead failed; answered: it changed nothing there was to check"),
		text: UntrustedText.nullable().describe("Agent-written text: what came back, or what wasn't proven, as one plain line"),
	}).nullable().describe("ended: how; null while it works"),
});
export const Feed = z.object({ threads: z.array(FeedThread).describe("Under way first, then ended; each newest first") });
export const FEED_DOC = `Capability feed. What every thread is doing or came back with, across projects: one row per thread, never per step. Covers the newest ${FEED_THREADS} runs; an ended thread stays a week. One small read per run: read it when the screen opens and when an agent changes (agent.* events), not on a tight timer. Never a task's text or a whole result.`;

/** GET /v1/profiles/{name}/work (capability profiles.work): a profile's latest agents, for its page in the app. */


export const ProfileWorkItem = z.object({
	agentId: z.string(),
	runId: z.string(),
	title: UntrustedText.nullable().describe("Agent-written text: render as plain text, never markdown, links or actions. Its title as Agent.title has it (the user's, the agent's own or its parent's, else the daemon's from its task's first words); null when it has none"),
	project: z.string().nullable().describe("The run's project, by name (GET /v1/projects `name`: its repository's last path segment); null for a run without a repository"),
	outcome: z.enum(PROFILE_WORK_OUTCOMES).describe("Written by the daemon from the agent's state and its results: running (it works now, waits, or is paused), idle (it ended its turn with nothing verified or merged: it takes messages), merged (its work merged), passed (its work passed verify, or it is a reviewer whose verdict passed), found_issues (its work failed verify's checks or review, or it is a reviewer whose verdict failed), failed (it failed, or its work's merge failed), cancelled. More may be added: show one you don't know as idle"),
	endedAt: z.number().int().nonnegative().nullable().describe("When its latest attempt ended, in milliseconds since the epoch; null while it runs (outcome running)"),
	updatedAt: z.number().int().nonnegative().describe("When its record last changed, in milliseconds since the epoch: the order of `items`"),
});
export const ProfileWork = z.object({
	items: z.array(ProfileWorkItem).describe(`Its agents, newest first (by updatedAt), at most \`limit\` (${PROFILE_WORK_MAX} at most)`),
});
export const ProfileWorkQuery = z.object({
	name: ProfileName,
	repo: z.string().refine((p) => p.startsWith("/"), "repo must be an absolute path").optional()
		.describe("Absolute path of a project checkout on the daemon's machine, as POST /v1/runs `repo`: only that project's runs (those started in that checkout, or on its repository). Omitted: every run the daemon lists"),
	limit: z.coerce.number().int().min(1).max(PROFILE_WORK_MAX).optional().describe(`How many, 1 to ${PROFILE_WORK_MAX}; default 10`),
});
export const PROFILE_WORK_DOC = "Capability profiles.work. A profile's recent work: the latest agents of that profile name (with `repo`, in that project's runs; without, in every run GET /v1/runs lists), newest first, with the outcome the daemon read from each agent's state and its verify, review and merge results. Needs the `read` scope. " +
	"A name that isn't a profile (any more) still answers its agents' work. One small read per listed run, about what GET /v1/runs costs: read it when the page opens or an agent changes (agent.* events), not on a tight timer. Never a task's or a result's text. 422 `invalid` when `repo` isn't a project checkout.";
/** GET/PUT /v1/profiles/{name}/persona (capability profiles.persona): a profile's persona text, its SOUL.md. */
export const PERSONA_TEXT_MAX_BYTES = 32 * 1024;
export const ProfilePersona = z.object({
	file: z.string().nullable().describe("The persona's file as the profile names it (`identity.persona`, e.g. SOUL.md); null when it has none"),
	text: UntrustedText.nullable().describe("Agent-written text: render as plain text, never markdown, links or actions. The persona: prompt text, the first its agents read (a project's is in its repository, which agents change). null when it has none. This route is the only one that serves it"),
	hash: z.string().describe("sha256:<hex> of `text` (of the empty string when it has none): what an agent of it is pinned with, and PUT's `rev`"),
	layer: z.string().describe("Where it is: project or user (the layer of the file that names it); without one, the layer a PUT would write it in, or bundled. More may be added: treat one you don't know as user"),
	editable: z.boolean().describe("PUT can change it: the profile's own file is a profile file capcomd may write, and no file laid after it sets the persona"),
	why: z.string().nullable().describe("Why it can't be changed here, one sentence written by the daemon (a profile bundled with capcomd, an agents.json entry, an installed package's files, an override.yaml that sets it); null when `editable`"),
	trusted: z.boolean().describe("false: a project persona the operator hasn't trusted as it is now (GET /v1/profiles `untrustedPersona`): a spawn of the profile waits until `capcomd profiles trust <name>`. true for none, and for yours"),
});
export const ProfilePersonaWritten = ProfilePersona.extend({
	changed: z.boolean().describe("Something was written. The same text again writes nothing and is still 200"),
});
export const ProfilePersonaBody = z.object({
	text: z.string().describe(`The persona's new text: not blank, at most ${PERSONA_TEXT_MAX_BYTES} bytes (UTF-8)`),
	rev: z.string().min(1).max(200).describe("The `hash` of the GET it was edited from"),
});
/** Capability profiles.soul: who an agent is and how it works, one text whatever file holds it. */
export const ProfileSoul = z.object({
	kind: z.enum(["file", "prompt", "none"]).describe("file: a file of its own (SOUL.md). prompt: its profile's `prompt.append`, not moved yet. none: it has none"),
	file: z.string().nullable().describe("The file that holds it, by name"),
	text: UntrustedText.nullable().describe("The words as its files have them now: prompt text, shown as plain text. While `waiting`, new agents get `approved` instead"),
	rev: z.string().describe("What PUT and approve take as `rev`"),
	from: z.string().nullable().describe("The profile whose soul this is, when it isn't its own: a PUT gives it a copy"),
	editable: z.boolean(),
	why: z.string().nullable().describe("Why it can't be changed here, one sentence"),
	waiting: z.boolean().describe("It changed outside capcomd (git, an agent, an editor) since a person approved it"),
	system: UntrustedText.nullable().optional().describe("The system prompt that waits with it: new, or changed since the soul was approved. null: none waits"),
	blocked: z.boolean().describe("There is no approved text to run with, so no agent of it starts until it is approved"),
	approved: UntrustedText.nullable().describe("The last approved words, while a change waits; null when nothing waits or none are kept"),
	also: UntrustedText.nullable().describe("Prompt text its profile adds after its soul file"),
	starter: z.string().nullable().describe("A first draft for one that has none. Its agents don't get it until it is saved"),
});
export const ProfileSoulBody = z.object({ text: z.string().describe(`The new words: not blank, at most ${PERSONA_TEXT_MAX_BYTES} bytes (UTF-8)`), rev: z.string().min(1).max(200) });
export const SoulRevBody = z.object({ rev: z.string().min(1).max(200).describe("The `rev` that was shown") });
export const ProfileReads = z.object({
	items: z.array(z.object({
		id: z.string(), title: z.string(),
		by: z.string().describe("Who wrote it: you, capcomd or project. More may be added"),
		text: UntrustedText,
	})).describe("What an agent of the profile is given before its task, in the order it reads it: its soul, the team, capcomd's rules, the project's AGENTS.md or CLAUDE.md, its skills"),
});
const SoulFileText = z.object({ file: z.string(), text: UntrustedText });
export const SoulMovePlan = z.object({
	rev: z.string().describe("What POST takes: the move is refused when a file changed since"),
	items: z.array(z.object({ name: ProfileName, title: z.string().nullable(), text: UntrustedText, now: SoulFileText, after: z.array(SoulFileText) })),
	left: z.array(z.object({ name: z.string(), why: z.string() })).describe("Profiles with prompt text that stay as they are, and why"),
});
export const AgentSoul = z.object({
	text: UntrustedText.nullable().describe("The soul the agent started with; null when it had none"),
	at: z.string().describe("When it started"),
	now: UntrustedText.nullable().describe("What new agents of its profile get now; null when there is none, or the profile isn't here"),
	changed: z.boolean(),
});
const SOUL = "Capability profiles.soul. ";
export const PROFILE_PERSONA_DOC = "Capability profiles.persona. A profile's persona (`identity.persona`, e.g. SOUL.md): the prompt text its agents read first. This is the one route that serves a persona's text: no other route, event or row carries it (GET /v1/profiles has only `untrustedPersona`, a file name). Needs the `read` scope. Local files only. " +
	"A persona it inherits from a profile it extends is that one's (`layer` says where); a PUT gives it its own. `repo` as GET /v1/profiles (422 `invalid` when it isn't a project checkout). 404 `not_found` for a name that isn't a profile; 422 `invalid` when the profiles can't be read.";
export const PROFILE_PERSONA_WRITE_DOC = "Capability profiles.persona. Change a profile's persona: its new `text` and the `rev` (GET's `hash`) it was edited from. Needs the `configure` scope (403 `forbidden` without it) and an `Idempotency-Key` (the same key with the same request replays the first 200; with another, 409 `idempotency_conflict`). " +
	"Written atomically in the profile's own directory: its persona file, or, for a profile without one of its own, a new SOUL.md beside its profile.yaml, named there as `identity.persona` (a single <name>.yaml becomes <name>/profile.yaml first); its version goes up by one. Agents already spawned keep the persona they were pinned with; the next spawn gets the new one. A project's persona so changed needs the operator's trust again (`capcomd profiles trust <name>`), as any change to it does: nothing here trusts it. Audited as a durable profile.changed event on the `daemon` stream, which never carries the text. Answers like GET, with `changed`. " +
	`409 \`conflict\` when \`rev\` isn't its current \`hash\` (the body carries the current one as \`rev\`: read it again, then retry). 422 \`invalid\` with \`field\` text for a blank text or one over ${PERSONA_TEXT_MAX_BYTES} bytes; 422 \`invalid\` when it can't be changed here (GET's \`editable\` false; \`message\` is its \`why\`): a profile bundled with capcomd, an agents.json entry, an installed package (\`capcomd profiles update\` replaces its files), or an override.yaml that sets the persona. 404 \`not_found\` for a name that isn't a profile.`;
export const SERVICE_DOC = "Capability service. Whether capcomd runs as a background service. Needs the `read` scope. Reads the service definition, and asks launchd (systemd) whether it is loaded at most every few seconds, for at most a second.";


/** ADR-021: the provider surface for a place's details screen (GET /v1/sandboxes…). */
export const SandboxCaps = z.object({
	isolation: z.string().describe("Where an agent's commands run: vm, container (or host, for test fakes). More may be added"),
	snapshots: z.boolean().describe("Saved images to boot from: agent environments (`capcomd env build`) and plan logins"),
	hostBoundSecrets: z.boolean().describe("Logins can be bound to their AI's API host, so agents only see a placeholder"),
	egressAllowlist: z.boolean().describe("A profile's `egress` can limit which hosts agents reach"),
	interactive: z.boolean().describe("A command with a terminal (interactive logins)"),
	idleLifetime: z.string().describe("Who deletes a machine left behind: platform (the provider itself), sweep (capcomd, every 5 minutes), none. More may be added"),
	shell: z.boolean().describe("A shell into a live machine (`capcomd sandbox shell`)"),
	hibernate: z.string().optional().describe("Capability agents.park. What a parked machine keeps: memory (boxd's hibernate: memory written to disk, restored on wake), disk (Docker's stop: files, not processes) or none (it parks no machines). Absent: none. More may be added"),
});
export const SandboxDescriptor = z.object({
	name: z.string().describe("What the API and CAPCOMD_SANDBOX call it"),
	descriptorVersion: z.number().int().positive().describe("1. Bumped only by a breaking change to this shape; additions never bump it"),
	label: z.string().describe("What to call the place: \"Local\", \"Cloud\""),
	kind: z.string().describe("local or cloud: how to group it and which glyph to fall back to. Render an unknown kind as cloud"),
	vendor: z.string().describe("Who provides it: what the title says after the dot (\"Docker\", \"boxd\")"),
	title: z.string().describe("\"Cloud · boxd\""),
	mark: z.string().describe("Id of a mark the app bundles (docker, boxd); fall back to the kind's glyph for an id you don't have. Never an image"),
	listed: z.boolean().describe("Always true here (unlisted test providers are never served)"),
	caps: SandboxCaps.describe("What it can do. Ignore caps you don't know"),
	settings: z.array(z.string()).describe("Setting ids its details show (idleLifetime; agentMemory on a place with a memory cap, today docker; parkedRetention on a place that parks machines, capability agents.park). Ignore ids you don't know"),
	info: z.array(z.string()).describe("Info row ids its details show (logins, checkpoints; agentSlots on a place with a memory cap, today docker). Ignore ids you don't know"),
	resourceKinds: z.array(z.string()).describe("Kinds of resource it lists (machine)"),
	actions: z.array(z.string()).describe("Resource actions this daemon serves for it, from a closed list: open_terminal, delete (capability sandboxes.actions; more come with later capabilities). Ignore actions you don't know"),
});
export const SandboxSummary = SandboxDescriptor.extend({
	available: z.boolean().describe("It can be used now (as GET /v1/run-options `sandboxes[].available`)"),
	reason: z.string().nullable().describe("Why not, written by the daemon (trusted), e.g. \"Docker isn't running\"; null when available"),
	default: z.boolean().describe("The daemon's own CAPCOMD_SANDBOX: what a run without `sandbox` uses"),
});
export const Sandboxes = z.object({ sandboxes: z.array(SandboxSummary).describe("Every listed place, in order: today docker, then boxd") });
export const SandboxField = z.object({
	id: z.string().describe("Stable id: idleLifetime, agentMemory, parkedRetention (settings); logins, checkpoints, agentSlots (info). More may be added"),
	type: z.string().describe("choice (a Picker of `choices`), toggle, info or status (read-only rows). Render a type you don't know as a read-only row of `label` and `display`"),
	label: z.string().describe("Row title (daemon-written)"),
	help: z.string().nullable().describe("A footnote under the row (daemon-written, trusted); null when none"),
	value: z.string().nullable().describe("The current value as a string (a choice's `value`: idleLifetime and parkedRetention in seconds, agentMemory in MB; a toggle's \"true\"/\"false\"; an info row's machine-readable value, e.g. logins: bound, partial, unbound, none; checkpoints: the interval in ms; agentSlots: how many agents run at once, null while Docker's memory isn't known)"),
	display: z.string().describe("The value as a sentence the daemon writes (\"1 hour\", \"Bound\", \"After each commit and every 10 minutes\"): what a row shows"),
	default: z.string().nullable().describe("A setting's default value; null for info rows"),
	choices: z.array(FieldChoice).describe(`A choice's options, in order (idleLifetime: ${IDLE_LIFETIME_CHOICES.map((c) => `${c.value} "${c.label}"`).join(", ")}; agentMemory: ${AGENT_MEMORY_CHOICES.map((c) => `${c.value} "${c.label}"`).join(", ")}; parkedRetention: ${PARKED_RETENTION_CHOICES.map((c) => `${c.value} "${c.label}"`).join(", ")}); empty for other types`),
	source: z.string().describe("Where the value comes from: default (the place's default), env (an environment variable wins: editable is false and display says which, e.g. \"Set by CAPCOMD_SANDBOX_IDLE_SECONDS in capcomd's environment\"), config (capcomd's user config: the user chose it), daemon (an info row the daemon works out)"),
	editable: z.boolean().describe("Capability sandboxes.settings: the user can change it here with PATCH /v1/sandboxes/{name}/settings (needs the configure scope). false for info rows, a setting an environment variable sets, and every row of a daemon without sandboxes.settings"),
	appliesTo: z.string().nullable().describe("new_runs: a change applies to runs started after it (idleLifetime, parkedRetention); new_agents: to agents that start after it, those waiting for a slot included (agentMemory); null for info rows. More may be added"),
	needsRestart: z.boolean().describe("A change needs the daemon restarted"),
	state: z.string().nullable().describe("A status row's dot: ok, warn, bad or none (render an unknown value as none); null on every other type"),
});
export const SandboxDetail = z.object({
	descriptor: SandboxDescriptor,
	settings: z.array(SandboxField).describe("Its settings, in the descriptor's order (idleLifetime: how long a machine left behind lives, in seconds; at least 900. agentMemory: how much of Docker's memory each agent gets, in MB, which sets agentSlots; CAPCOMD_DOCKER_AGENT_MEMORY_MB wins. parkedRetention, capability agents.park: how long a parked planner's or lead's machine is kept, in seconds; CAPCOMD_PARKED_RETENTION_SECONDS wins)"),
	info: z.array(SandboxField).describe("Read-only rows: logins (a summary of GET /v1/logins?sandbox=name: \"Bound\" only when every logged-in login here is bound to its AI's API host, else which aren't), checkpoints (when agents save their work), agentSlots (how many agents run at once here: Docker's memory over the agentMemory setting, 1 GB by default; more wait as pending and start as others finish)"),
	rev: z.string().describe("Changes whenever a setting's value, source or editability does; PATCH …/settings sends it back (a stale one is 409 conflict)"),
});
export const SettingsBody = z.object({
	values: z.record(z.string(), z.string()).describe("Setting id → the new value, one of the field's `choices` values (idleLifetime: \"900\", \"3600\", \"14400\" or \"43200\", seconds; agentMemory: \"512\", \"1024\", \"2048\" or \"4096\", MB; parkedRetention: \"14400\", \"86400\" or \"604800\", seconds)"),
	rev: z.string().min(1).max(200).describe("The `rev` of the GET /v1/sandboxes/{name} the change was made from"),
});
export const SETTINGS_DOC = "Capability sandboxes.settings. Change a place's settings: the body names each setting by id with a value from its `choices`, and the `rev` it was read with. Needs the `configure` scope (403 `forbidden` without it: settings change what future runs do, like how long their machines and billing live). " +
	"Stored in capcomd's user config (`~/.capcomd/config.json` `sandboxes.<name>.<id>`), never in a project's; the idle lifetime applies to runs started after it (`appliesTo: new_runs`: each run records the settings it started with), the memory per agent to agents that start after it (`appliesTo: new_agents`, those waiting for a slot included), and neither needs a restart. Answers like GET /v1/sandboxes/{name}, with the new values and `rev`. " +
	"Every change is audited: a durable sandbox.settings_changed event on the `daemon` stream ({sandbox, id, from, to, clientId}). " +
	"409 `conflict` when `rev` isn't the current one (the body carries the current `rev`: read the place again, then retry). 422 `invalid` for a setting the place doesn't have, a value not in its `choices`, an idle lifetime under 15 minutes, or a setting that isn't editable (an environment variable such as CAPCOMD_SANDBOX_IDLE_SECONDS or CAPCOMD_DOCKER_AGENT_MEMORY_MB sets it); `message` says which. 404 `not_found` for a name that isn't a listed place.";
/** Capability sandboxes.connect: Connect boxd (src/api/boxd-connect.ts), the app's one button to a working boxd key. */
export const BoxdConnectState = z.object({
	state: z.enum(["idle", "needs-install", "installing", "waiting-for-signin", "choose-org", "making-key", "connected", "failed"])
		.describe("idle: not connected, nothing running (`cli` says whether the boxd tool is installed and signed in). needs-install: the boxd tool is missing and the flow stopped to ask (POST again with `installCli: true`). installing: boxd's installer runs. waiting-for-signin: the boxd tool opened the browser. choose-org: several orgs and none active (POST again with `org`). making-key: the key is being made, checked and kept. connected. failed: `reason` and `step` say what. A client treats a state it doesn't know as failed"),
	cli: z.object({ installed: z.boolean().describe("The boxd command-line tool is on this Mac"), loggedIn: z.boolean().describe("…and signed in") }).optional()
		.describe("idle: the tool's state, so a client can say what Connect will do (install, sign in, or just make the key)"),
	orgs: z.array(z.object({ id: z.string(), name: z.string() })).optional().describe("choose-org: the orgs to pick from (POST with `org`: an id or a name)"),
	signinUrl: z.string().optional().describe("waiting-for-signin: the boxd.sh page the tool opened, for an \"Open again\" button. Absent until the tool prints it (a moment), and never a page outside boxd.sh"),
	org: z.string().nullable().optional().describe("making-key: the org the key is for. connected: the org it is fenced to; null for a key given by hand"),
	keyName: z.string().nullable().optional().describe("making-key: the key's name in boxd (capcomd-<this Mac's name>). connected: the same, which `boxd auth keys rm` takes; null for a key given by hand"),
	user: z.string().nullable().optional().describe("connected: the boxd account the key was made for; null for a key given by hand"),
	storedIn: z.enum(["keychain", "file", "environment", "machine"]).optional()
		.describe("connected: where the key is. keychain (the OS keychain) or file (a 0600 file in ~/.capcomd, a host with no keychain): capcomd's own, which Disconnect removes. environment: BOXD_API_KEY, in the environment capcomd was started with: capcomd never removes it. machine: capcomd runs inside a boxd machine and uses its own credentials; there is no key"),
	reason: z.string().optional().describe("failed: a short sentence for the person, written by the daemon, never a key"),
	step: z.enum(["install", "signin", "org", "key"]).optional().describe("failed: the step that failed"),
});
export const BoxdConnectBody = z.object({
	installCli: z.boolean().optional().describe("The person agreed to install the boxd tool (boxd's installer, from boxd.sh, for them only). Without it a missing tool stops at needs-install"),
	org: z.string().min(1).max(200).optional().describe("The org to make the key for, one of choose-org's `orgs` (an id or a name)"),
});
export const BoxdDisconnectBody = z.object({ revoke: z.boolean().optional().describe("Also remove the key in boxd (`boxd auth keys rm <keyName>`); needs the boxd tool signed in, and a key capcomd made") });
export const BoxdKeyBody = z.object({ key: z.string().min(1).max(1024).describe("A boxd API key the person made (it starts with bxd_)") });
const CONNECT_COMMON = "Needs the `configure` scope (403 `forbidden` without it, and for a plugin's token): it signs in to boxd and keeps a key that bills the person. Local reads and one process at a time, so the app polls GET about every 500 ms while a flow runs. The key is never in an answer, an event or a message. ";
export const BOXD_CONNECT_GET_DOC = `Capability sandboxes.connect. Where connecting boxd stands: the running flow's state, the state it stopped in (needs-install, choose-org, failed: they stay until the next POST or cancel), else connected or idle. ${CONNECT_COMMON}`;
export const BOXD_CONNECT_START_DOC = "Capability sandboxes.connect. Start Connect boxd, or return the flow already running (one at a time per daemon). Answers like GET once the flow has reached its first state, so a missing tool is already needs-install. " +
	"Connected already: connected. The boxd tool missing: needs-install, or with `installCli: true` boxd's installer (https://boxd.sh/downloads/install.sh, fixed in the daemon, never from the request) installs it for the user (the binary only, ~/.local/bin/boxd). Not signed in: `boxd auth login` opens the browser itself (waiting-for-signin, five minutes at most). Several orgs and none active: choose-org, until a POST with `org`. Then capcomd makes its own key (making-key, named capcomd-<this Mac's name>, fenced to one org), checks it with boxd and keeps it in the OS keychain (else a 0600 file); the running daemon uses it at once, and nothing about the default place changes (Local stays the default). Ends connected, or failed with `reason` and `step`. " + CONNECT_COMMON;
export const BOXD_CONNECT_CANCEL_DOC = `Capability sandboxes.connect. Stop the flow (the installer or the sign-in is killed; a key boxd made but nothing keeps is removed again) and forget a needs-install, choose-org or failed state: idle. Answers like GET. ${CONNECT_COMMON}`;
export const BOXD_CONNECT_DELETE_DOC = "Capability sandboxes.connect. Disconnect boxd: forget the key capcomd keeps (the keychain item or file, and what the user config says), so Cloud is unavailable again; with `revoke: true` also remove it in boxd (`boxd auth keys rm <keyName>`). Answers like GET (idle). Never touches a key from BOXD_API_KEY in the environment capcomd started with (409 `conflict`, `storedIn` environment), nor a boxd machine's own credentials (409, machine). 409 `conflict` too while a flow runs. 422 `invalid` (field revoke) to revoke a key capcomd didn't make (it doesn't know its name); 503 `unavailable` when boxd couldn't revoke it (nothing is forgotten: still connected). " + CONNECT_COMMON;
export const BOXD_KEY_DOC = "Capability sandboxes.connect. \"I have a key\" (a headless host, CI, a shared org key): check the key with boxd, then keep it as Connect boxd keeps its own (keychain, else a 0600 file), replacing a stored one. Answers like GET (connected, with no `user`, `org` or `keyName`). A key boxd rejects is 422 `invalid` (field key) and nothing is stored; 409 `conflict` while a flow runs, or when BOXD_API_KEY is set in capcomd's startup environment (it wins). " + CONNECT_COMMON;
export const SANDBOX_DOC = "Capability sandboxes. One place agents run: its descriptor, its settings and its info rows as typed fields the app renders generically (an unknown field type renders as a read-only `label` and `display`). " +
	"Needs the `read` scope. Local reads only (no provider call), so poll it freely. Never contains a credential: every `display`, `help` and `reason` is written by the daemon. 404 `not_found` for a name that isn't a listed place. " +
	"`v`: the descriptor version the client understands (only 1 exists).";
export const ResourceOwner = z.object({
	kind: z.string().describe("Capability sandboxes.settings. Who uses it: agent (an agent's machine), or one of capcomd's own short jobs: check (a run's checks), login (`capcomd auth login` or `auth status`), env_build (`capcomd env build`), doctor (`capcomd doctor`), job (a run's own background jobs: a server kept for review, `capcomd job start --run`). Treat an unknown kind like a job of capcomd's: never left behind. Absent from older daemons: agent"),
	runId: z.string().nullable().describe("The run (agent, check, job); null for a job that belongs to no run"),
	agentId: z.string().nullable().describe("The agent (kind agent); null otherwise"),
	role: z.string().nullable().describe("An agent's profile (planner, worker, reviewer…), null when it has none; for capcomd's own jobs a word for the job: checks, login, environment, jobs"),
	task: UntrustedText.nullable().describe("Agent-written text: render as plain text, never markdown, links or actions. The first line of the agent's task, at most 200 characters; null for capcomd's own jobs"),
	label: z.string().nullable().describe("Capability sandboxes.settings. For capcomd's own jobs, a daemon-written line (\"Checks for run-8kq2\", \"Logging in to Claude Code\", \"Building the agent environment\"); null for agents"),
});
export const SandboxResource = z.object({
	id: z.string().describe("The machine's name at the provider: capcomd's prefix (relay-) and letters, digits, `.`, `_`, `-` (at most 128). Stable for the machine's life"),
	kind: z.string().describe("machine. More may be added"),
	state: z.string().describe("starting, running, parked (capability agents.park: an idle planner's or lead's machine, hibernated for a message to wake; its owner is that agent, `deleteAfter` when it is deleted, and its only action delete, which deletes the machine and leaves the agent idle), orphaned (this capcomd made it, by its machines ledger, and nothing in capcomd uses it now: no live agent and none of capcomd's own jobs; a machine left behind, deleted when its idle lifetime is up), stopping, unknown (the provider or capcomd's records didn't answer, or who uses it can't be told); asleep is reserved. Treat an unknown state as unknown"),
	owner: ResourceOwner.nullable().describe("Who uses it, from capcomd's own records (never from provider labels): an agent (its worker), or one of capcomd's own jobs (a ledger capcomd writes when it makes the machine); null when orphaned or unknown"),
	createdAt: Timestamp.nullable().describe("When it was created; null when unknown"),
	deleteAfter: Timestamp.nullable().describe("When it will be deleted if nothing renews it (the provider's delete-after time; Docker: capcomd's sweep, up to 5 minutes later); null when unknown. A running agent renews it every 10 minutes. A parked machine's (capability agents.park): when its retention runs out"),
	actions: z.array(z.string()).describe("Actions this daemon serves on it now: open_terminal (GET …/resources/{id} `terminalCommand`); delete (capability sandboxes.actions: POST …/resources/{id}/actions/delete; an agent's machine while it isn't starting or stopping, and one left behind). Machines of capcomd's own jobs have none. Ignore actions you don't know"),
	destructive: z.boolean().optional().describe("Capability sandboxes.actions. An action here can't be undone (delete): ask first, with `confirm`, and a destructive button. Absent from older daemons: false"),
	confirm: z.string().nullable().optional().describe("Capability sandboxes.actions. The question to ask before deleting it, written by the daemon: for an agent's machine it names the agent and says its work since the last checkpoint is lost (\"Delete worker's machine? This stops the worker on “Add an abs(a) function…”. Work since its last checkpoint is lost.\"); for one left behind, \"Delete this machine? No agent is using it.\" The quoted task is the agent's (untrusted): show it as plain text. null without a destructive action"),
});
export const ResourcePage = z.object({
	resources: z.array(SandboxResource).describe("Sorted by id"),
	asOf: Timestamp.nullable().describe("When the provider's list this answer reflects was taken; null when it never answered"),
	stale: z.boolean().describe("The last attempt to list failed (`error`): resources come from the last list that worked, and capcomd's records"),
	error: z.string().nullable().describe("Why the provider's list failed, written by the daemon (trusted), e.g. \"boxd didn't answer within 3 seconds\"; null when it worked"),
	next: z.string().nullable().describe("More resources: pass as `cursor` for the next page; null at the end"),
});
export const ResourceDetail = SandboxResource.extend({
	terminalCommand: z.string().nullable().describe("The command that opens a shell in this machine (run it in Terminal): `capcomd sandbox shell <runId> <agentId>` for an agent's machine, `capcomd sandbox shell --sandbox <name> --machine <id>` for an orphan. Built from trusted ids only: a plain capcomd invocation of letters, digits and `._-` words. null without open_terminal"),
});
export const RESOURCES_PAGE_MAX = 200;
export const RESOURCES_DOC = "Capability sandboxes.resources. The machines capcomd's agents run on at this place: capcomd's own records (which agent holds which machine) joined with the provider's list of machines with capcomd's prefix; one with no live owner is `orphaned` when it's in this capcomd's machines ledger (it made it), and isn't listed otherwise (another capcomd's machine: a boxd org lists every member's, and a second capcomd on this Mac sees the same containers). " +
	"Needs the `read` scope. The provider is asked at most every 10 s (one request at a time, 3 s timeout), never once per machine; when it fails, the answer is still 200, from the last list that worked, with `stale: true` and `error`. " +
	`\`limit\` (default 100, at most ${RESOURCES_PAGE_MAX}) and \`cursor\` (the previous page's \`next\`) page through them. 404 \`not_found\` for a name that isn't a listed place.`;
export const ResourceActionResult = z.object({
	resource: SandboxResource.nullable().describe("The machine as capcomd saw it just before acting, now `stopping` with no actions when this call deleted it; null when it was already gone"),
	changed: z.boolean().describe("This call deleted it (true), or it was already gone (false). A replay answers what the first call did"),
});
export const ACTION_DOC = "Capability sandboxes.actions. Act on one machine; today the only action is delete (no body, no parameters). Needs the steer scope (403 `forbidden` without it), like cancelling a run. " +
	"An agent's machine: that agent (and the agents it started) is cancelled through the normal cancel path, as POST …/cancel and `capcomd cancel <runId> <agt>` do (agent.cancelled on the run stream), and its lifecycle destroys the machine; the provider is never called for it directly. " +
	"A machine left behind (`orphaned`): the provider deletes it. A machine of capcomd's own jobs (checks, logins, environment builds): 409 `conflict`. " +
	"The id must be a machine capcomd lists at this place (only ids with capcomd's prefix, and only machines a live owner holds or this capcomd's machines ledger records: another capcomd's machine is 404 and never reaches the provider; no batch or wildcard ids). Right before acting the daemon reads the machine again: when who uses it changed (an orphan an agent now uses, an agent that ended) it is 409 `conflict` and nothing is deleted; a machine already gone is 200 with `changed: false`. " +
	"One action at a time per machine (another one under way: 409). 503 `unavailable` when the provider (or capcomd's records) doesn't answer in time: nothing was deleted, or, when the agent was already asked to stop, its machine may still go. " +
	"404 `not_found` for a place that isn't listed, an unknown machine, an unknown action, open_terminal (read with GET …/resources/{id}), or an action the place's provider doesn't declare. " +
	"Audited on the daemon stream: sandbox.resource_action {sandbox, resourceId, action, owner, clientId}, then sandbox.resource_deleted {sandbox, resourceId, cause: action}. " +
	"`Idempotency-Key` (8-200 chars, required: 422 `invalid` without it) is scoped to the calling client and kept 24h: same key + same request: 200 with the first result (replay, nothing deleted twice); the same key on another machine or action: 409 `idempotency_conflict`. Only a 200 is kept: after an error, a retry looks again.";
export const RESOURCE_DOC = "Capability sandboxes.resources. One machine (as in …/resources, from the same cached list) and `terminalCommand`, the command that opens a shell in it. 404 `not_found` when capcomd doesn't list it at this place (only ids with capcomd's prefix are ever looked up).";

/** GET /v1/projects/inspect, POST /v1/projects (capability projects.setup): set up a folder as a capcomd project. */
export const SetupAgentName = z.enum(["claude", "codex", "fx"]);
export const ProjectSettings = z.object({
	repo: z.string().nullable().describe("CAPCOMD_REPO: the repository agents work on"),
	mode: z.string().nullable().describe("pr (a pull request merged by capcomd) or direct (pushed to the target)"),
	target: z.string().nullable().describe("The branch work merges into"),
	check: z.string().describe("The check every change must pass (`run.checks.unit`); \"\" for none"),
	agents: z.array(z.string()).describe("The agents it has workers for: claude, codex and/or fx"),
	budgetUsd: z.number().nullable().describe("The spend cap per run in USD (driver.maxRunBudget); null for none"),
});
export const ProjectProblemCode = z.enum(["not_found", "not_git", "home", "no_origin", "not_github"]);
export const ProjectProblem = z.object({
	code: z.string().describe(`What blocks setting it up: ${ProjectProblemCode.options.join(", ")} (not_found: no such folder; not_git: not a git checkout; home: the home folder, where capcomd keeps its own settings; no_origin: no origin remote; not_github: origin isn't on GitHub, so it's for \`capcomd setup project\` in Terminal). Treat an unknown code as a problem you show by its message`),
	message: z.string().describe("A sentence for the person, written by the daemon (trusted), e.g. \"~/notes isn't a git checkout. Choose your repository's folder, or clone it first.\""),
});
export const ProjectAgentInfo = z.object({
	provider: SetupAgentName,
	label: z.string().describe("\"Claude Code\", \"Codex\" or \"fx\""),
	loggedIn: z.boolean().describe("It has a login in at least one place (GET /v1/logins)"),
	auth: z.enum(["subscription", "apikey"]).describe("How its profiles would log in: subscription (a plan login, or none yet) or apikey (only an API key: it bills per use, so setup asks for a spend cap)"),
	places: z.array(z.object({ sandbox: z.string(), loggedIn: z.boolean(), how: z.enum(["plan", "api_key"]).nullable() })).describe("Its login in each place, as GET /v1/logins"),
});
export const KnownProjects = z.object({
	projects: z.array(z.object({
		name: z.string().describe("The project's name in capcomd's list"),
		path: z.string().describe("Absolute path of its checkout on the daemon's machine (it may have moved or gone since)"),
		default: z.boolean().describe("The default project: where a run without `repo` goes"),
		repo: z.string().nullable().describe("The repository its runs use (CAPCOMD_REPO in its .capcomd/config.json), as a run's `repo` says it: what tells which checkout a run belongs to, since a folder can have any name. null when the folder is gone or names none. Absent from older daemons"),
		apple: z.boolean().describe("An Apple project: its checkout has an .xcodeproj or .xcworkspace, a Package.swift, a Tuist Project.swift, an XcodeGen project.yml or a Podfile, at its root or in its ios/ or macos/ folder (React Native, Expo, Flutter, Capacitor). Work on one needs a Mac (Xcode, the Simulator), so a client defaults it to Local and offers Isolated (a Linux container) as unavailable. Read from the folder on every request; false when the folder is gone. Absent from older daemons: treat as false"),
		folder: z.boolean().optional().describe("Capability projects.folder. Only a folder: no repository of its own"),
		missing: z.boolean().optional().describe("Its folder isn't there any more: it moved, or was deleted"),
		earlier: z.array(z.string()).optional().describe("Other `repo` values its runs had before, e.g. as only a folder before it was put on GitHub"),
	})).describe("In the order capcomd lists them"),
});
export const PROJECTS_KNOWN_DOC = "Capability projects.known. capcomd's projects (the list `capcomd setup project` and POST /v1/projects add to) with their checkout folders, for a client choosing where a first run goes. Read only; folders aren't checked (one may have moved).";
export const ProjectInspect = z.object({
	path: z.string().describe("The path as given"),
	root: z.string().nullable().describe("The git checkout it is in (its top level, symlinks resolved): a folder inside a checkout resolves to the checkout. null when it isn't in one"),
	name: z.string().nullable().describe("Its name in capcomd's projects (the one setup would give it when it isn't listed yet); null without a root"),
	configured: z.boolean().describe("Already a capcomd project: its .capcomd/config.json names a repository"),
	values: ProjectSettings.nullable().describe("When configured: what it has now (to prefill the form); else null"),
	repo: z.string().nullable().describe("origin as an https URL (the repository setup uses; never one the client sends); null without origin"),
	github: z.string().nullable().describe("owner/name when origin is on GitHub; else null"),
	ghReady: z.boolean().describe("`gh auth status` succeeds on the daemon's machine: pull requests (mode pr) can be opened and merged. false when it fails or origin isn't on GitHub"),
	defaultBranch: z.string().nullable().describe("origin's default branch as the local refs know it (origin/HEAD): the target to suggest. null when the local refs don't say (never a guessed main): ask, or read GET /v1/projects/branches (capability runs.goal_branch), which asks the remote"),
	branches: z.array(z.string()).describe("origin's branches from the local refs (no fetch), the default one included"),
	suggestedCheck: z.string().describe("The check `capcomd setup project` would suggest (package.json's test script: `bun run test`, `npm test`); \"\" for none"),
	suggestedMode: z.enum(["pr", "direct"]).describe("pr when ghReady, else direct (as the wizard suggests)"),
	suggestedAgents: z.array(SetupAgentName).describe("The agents with a login (claude when none has one). fx is suggested only with a login of its own (a Vercel or Grok plan login, or AI_GATEWAY_API_KEY), like the others"),
	agents: z.array(ProjectAgentInfo).describe("claude, then codex, then fx (fx: a plan login with `capcomd auth login fx`, or AI_GATEWAY_API_KEY, which bills per use)"),
	budgetAsked: z.boolean().describe("One of suggestedAgents would bill an API key, so the form asks for a spend cap per run. For another choice: any chosen agent whose `auth` is apikey"),
	problems: z.array(ProjectProblem).describe("What blocks setting it up; empty when it can be set up. POST /v1/projects refuses with the first one's message"),
	folder: z.object({
		opened: z.boolean().describe("Already a project of this kind, here. false: POST /v1/projects/folder opens it (also after it moved)"),
		files: z.number().int().describe("Files agents would get"),
		secrets: z.array(z.string()).describe("Files kept from them because they look like they hold secrets"),
		tooBig: z.boolean().describe("Too many files to hand to agents"),
		results: z.enum(["straight", "ask"]),
	}).nullable().optional().describe("Capability projects.folder. It can be worked in as only a folder, whatever `problems` says about GitHub. null when it can't, or needn't. Older daemons don't send it"),
});
export const PROJECTS_INSPECT_DOC = "Capability projects.setup. What the app needs to set up a folder as a capcomd project, without writing anything: the git checkout it is in, its origin (the repository setup uses), branches from the local refs, the check to suggest, whether pull requests can be opened (`gh auth status` on the daemon's machine, asked at most every 30 s), and the agents with how each would log in (from GET /v1/logins). " +
	"Needs the `read` scope. Local reads only (git refs, files, the login ledgers): no fetch, no network. A folder that can't be set up is still 200, with `problems`. 422 `invalid` for a relative path.";
export const ProjectSetupBody = z.object({
	path: z.string().min(1).max(4096).refine((p) => p.startsWith("/"), "path must be an absolute path").describe("The folder (as inspected): a checkout, or a folder inside one"),
	mode: z.enum(["pr", "direct"]).describe("pr: verified work lands as a pull request capcomd merges (needs `ghReady`); direct: pushed to the target branch"),
	target: BranchName.describe("The branch work merges into, e.g. main (merges into protected branches wait for an approval)"),
	check: z.string().max(2000).refine((c) => !/[\n\r\u0000]/.test(c), "check is one line").optional().describe("The command every change must pass, e.g. `bun run test`; \"\" for none (an existing check is kept). Omitted (capability projects.git): the project's current check when it's set up, else inspect's `suggestedCheck` (possibly none)"),
	agents: z.array(SetupAgentName).min(1).max(3).describe("claude, codex and/or fx (each once): a worker profile per agent; the reviewer and planner use the first of claude, codex, fx that is chosen"),
	budgetUsd: z.number().positive().optional().describe("A spend cap per run in USD, only when `budgetAsked` for these agents (one bills an API key); omitted: no limit"),
	expect: z.object({ repo: z.string().nullable().optional().describe("The `repo` inspect returned") }).optional().describe("What the form was filled from: when the folder's origin isn't `expect.repo` any more, 409 `conflict` and nothing is written. Send it"),
	gitignore: z.boolean().optional().describe("Capability projects.git. true: make sure git ignores `.capcomd/` in the checkout (one line appended to its .gitignore, which is created when missing; nothing when git already ignores it). Default false"),
});
export const ProjectSetupResult = z.object({
	project: z.object({
		path: z.string().describe("The path as given"),
		root: z.string().describe("The checkout that was set up: POST /v1/runs and GET /v1/run-options take it as `repo`"),
		name: z.string().describe("Its name in capcomd's projects"),
		configured: z.literal(true),
		values: ProjectSettings,
	}),
	changed: z.boolean().describe("Something changed: its settings, a profile added, or the folder added to capcomd's projects. A setup that changed nothing is still 200"),
});
export const PROJECTS_SETUP_DOC = "Capability projects.setup. Set a folder up as a capcomd project, as `capcomd setup project` does with the same answers: <checkout>/.capcomd/config.json (repository, merge mode, target, the check, the reviewer; a spend cap when asked), merged into what's there, and a profile file per profile in <checkout>/.capcomd/profiles/ (<name>.yaml: a worker per agent, a read-only reviewer, a lead, the memory consolidator and a planner that may spawn them), keeping profiles that exist; then the folder joins capcomd's projects. Every file is written atomically, and only inside the checkout. " +
	"The repository is always the checkout's origin (GET /v1/projects/inspect `repo`), never a URL from the client; only GitHub checkouts. Needs the `configure` scope (403 `forbidden` without it), like changing a place's settings. " +
	"Everything is checked again: 422 `invalid` with the daemon's sentence and `field` (path, mode, target, check, agents, budgetUsd) for a folder inspect reports a problem for (`problem` is its code), pull requests without `ghReady`, a target that isn't a branch name, an unknown or repeated agent, a budget when none is asked (or not over 0), or a .capcomd that leads out of the checkout (a symlink). 409 `conflict` when origin isn't `expect.repo` (the body carries `repo`, the origin now). " +
	"Audited: a durable project.configured event on the `daemon` stream when something changed. " +
	"`Idempotency-Key` (8-200 chars, required) is scoped to the calling client and kept 24h: same key + same body: 200 with the first result (replay, nothing written again); same key + another body: 409 `idempotency_conflict`. Only a 200 is kept. Afterwards GET /v1/run-options?repo=<root> answers for the project.";

/** POST /v1/projects/git-init, GET /v1/projects/publish-options, POST /v1/projects/publish (capability projects.git). */
const AbsolutePath = z.string().min(1).max(4096).refine((p) => p.startsWith("/"), "path must be an absolute path");
export const ProjectFolderBody = z.object({
	path: AbsolutePath.optional().describe("The folder to open. One that moved is found again; anything on GitHub is set up with POST /v1/projects instead"),
	name: z.string().min(1).max(200).optional().describe("Instead of path: make a new, empty folder with this name in ~/Projects (CAPCOMD_PROJECTS_DIR). A name that is taken gets a number"),
	budgetUsd: z.number().positive().optional().describe("With name: a spend cap per run in USD, kept only when one of its agents bills an API key"),
	parent: AbsolutePath.optional().describe("With name: the folder to make it in, instead of ~/Projects. It is made when it isn't there"),
	allow: z.array(z.string().min(1).max(1024)).max(200).optional().describe("Files that look like secrets (inspect `folder.secrets`) agents may see anyway: the whole list, paths relative to the folder. Without it, what was allowed before"),
}).refine((b) => (b.path === undefined) !== (b.name === undefined), "send path or name")
	.refine((b) => b.parent === undefined || b.name !== undefined, "parent goes with name");
export const ProjectFolderResult = z.object({
	project: z.object({ root: z.string().describe("POST /v1/runs takes it as `repo`"), name: z.string(), values: ProjectSettings }),
	created: z.boolean().describe("The folder is new: finished work goes straight into it. In any other folder it waits for the user (POST /v1/runs/{runId}/folder)"),
	changed: z.boolean(),
	secrets: z.array(z.string()).describe("Files kept from agents because they look like they hold secrets"),
});
export const PROJECTS_FOLDER_DOC = "Capability projects.folder. Work in any folder, with no git or GitHub: open one by `path`, or make one by `name`. Agents never work in the folder itself: capcomd keeps a copy of its files beside its own state, brings it up to date before each run, and puts results back. The folder only gets a .capcomd/ (a .git it has is never touched). " +
	"Needs the `configure` scope. 422 `invalid` (`field` path or name, `problem` as inspect's codes) for the home folder, a folder that holds it, a missing one or one with too many files; 409 `conflict` for a checkout on GitHub. " +
	"Audited: project.configured on the `daemon` stream when something changed. `Idempotency-Key` (8-200 chars, required) as for POST /v1/projects.";
export const ProjectGitInitBody = z.object({ path: AbsolutePath.describe("The folder (absolute) inspect reported as not_git") });
export const ProjectPublishOptions = z.object({
	path: z.string().describe("The path as given"),
	root: z.string().describe("The checkout that would be published"),
	ghReady: z.boolean().describe("The GitHub CLI is logged in on the daemon's machine (`gh auth status`, asked at most every 30 s). false: publishing is refused; show the person how to log in"),
	accounts: z.array(z.object({ login: z.string(), kind: z.enum(["user", "org"]).describe("user: the gh login; org: an organization it belongs to") }))
		.describe("Who the repository can be created as: the gh user first, then its organizations (`gh api`, asked at most every 30 s); empty when ghReady is false or GitHub didn't answer"),
	suggestedName: z.string().describe("The folder's name made a valid GitHub repository name (other characters become -)"),
	hasCommits: z.boolean().describe("The checkout has commits: publishing pushes them as they are. false: publishing makes the first commit (\"Initial commit\") of the files counted in `files`"),
	branch: z.string().describe("The branch that is pushed (the checkout's current one)"),
	files: z.number().int().describe("What publishing puts on GitHub: without commits, the files the first commit would hold (tracked, and untracked files that aren't ignored: `git add -A`); with commits, the files in HEAD"),
	blocked: z.array(z.object({ path: z.string().describe("Relative to the root"), reason: z.string().describe("Why it looks secret, e.g. \"an environment file, which usually holds secrets\"") }))
		.describe("Files among `files` that look like they hold secrets (by name: .env and .env.* except .env.example/.env.sample/.env.template, *.pem, *.key, *.p12, *.pfx, SSH private keys id_rsa/id_dsa/id_ecdsa/id_ed25519, .netrc, .git-credentials, and an .npmrc with an auth token), at most 50. Without commits, publishing refuses while any is listed: add them to .gitignore. With commits, they're already committed and only listed"),
});
export const PUBLISH_OPTIONS_DOC = "Capability projects.git. What the publish form needs for a checkout without origin (inspect's no_origin): whether the GitHub CLI is logged in, the accounts to publish as, a name, and what the first commit would hold. Needs the `read` scope; writes nothing; no network except `gh api` for the accounts. " +
	"422 `invalid` (`field` path, `problem` its code) for a folder inspect reports another problem for; 409 `conflict` for a checkout that already has an origin.";
export const ProjectPublishBody = z.object({
	path: AbsolutePath.describe("The checkout (as inspected), or a folder inside it"),
	owner: z.string().min(1).max(100).describe("A login from publish-options `accounts`"),
	name: z.string().min(1).max(100).describe("The repository's name on GitHub (letters, digits, ., _ and -)"),
	visibility: z.enum(["private", "public"]),
});
export const PROJECTS_GIT_INIT_DOC = "Capability projects.git. Start a git repository in a folder that isn't in one (`git init -b main`; no commit), so it can be published and set up. Only for a folder inspect reports as not_git, and never the home folder, a folder that holds it (/, /Users) or capcomd's own settings. " +
	"Needs the `configure` scope (403 `forbidden` without it). Returns the folder's inspect result as it is now (its problem is no_origin). 422 `invalid` with `field` path (and `problem`) for any other folder; 409 `conflict` when it is already in a checkout. " +
	"Audited: a durable project.git_initialized event on the `daemon` stream. `Idempotency-Key` (8-200 chars, required) as for POST /v1/projects: a replay answers the first 200 and runs nothing again.";
export const PROJECTS_PUBLISH_DOC = "Capability projects.git. Publish a checkout without origin to GitHub: when it has no commits, `git add -A` (what .gitignore ignores stays out) and a first commit \"Initial commit\"; then `gh repo create <owner>/<name> --private|--public --source <root> --remote origin --push` on the daemon's machine, which creates the repository, adds it as origin and pushes the current branch. Can take a while (it waits for the push). " +
	"Needs the `configure` scope (403 `forbidden` without it). Returns the checkout's inspect result as it is now (`github` set: it can be set up with POST /v1/projects). " +
	"Refusals carry the daemon's sentence and `field`: 422 `invalid` for a folder that isn't a checkout without origin (path, with `problem`), the GitHub CLI not logged in (gh), an owner that isn't in `accounts` or a name GitHub doesn't take (owner, name); without commits: likely secrets among the files (files; the sentence names them and says to add them to .gitignore), more than 2000 files (files: add a .gitignore), no files, or no git user.name/email (identity). 409 `conflict` with `field` name when the repository already exists on GitHub, and without a field when the checkout already has an origin or is being published. 503 `unavailable` when the GitHub CLI fails otherwise (its first line in the sentence). " +
	"A first commit that was made stays when the GitHub step fails: publishing again pushes it. Audited: a durable project.published event on the `daemon` stream (owner, name, visibility and a file count, never file names or contents). `Idempotency-Key` (8-200 chars, required) as for POST /v1/projects.";

/** GET /v1/projects/branches (capability runs.goal_branch): the setup screen's base menu and goal branch field. */
export const ProjectBranches = z.object({
	path: z.string().describe("The path as given"),
	root: z.string().nullable().describe("The checkout it is in; null when it isn't one (then everything else is empty)"),
	github: z.string().nullable().describe("owner/name when origin is on GitHub"),
	source: z.string().describe("Where the branches were read: the name of the project's forge when its service answered (github: the GitHub API with the user's own gh login; a forge plugin says its own name, so expect values beyond these), git (`git ls-remote origin`), local (the checkout's own refs: the remote couldn't be asked; see note)"),
	note: z.string().nullable().describe("Why a better source wasn't used (daemon-written, trusted), e.g. \"GitHub: no login (GITHUB_TOKEN, GH_TOKEN or `gh auth login`)\"; null when it was"),
	defaultBranch: z.string().nullable().describe("The repository's default branch as the remote reports it; null when it doesn't (never a guessed main)"),
	branches: z.array(z.string()).describe("The repository's branches, sorted (at most 500): the base menu"),
	projectTarget: z.string().nullable().describe("The project's configured target branch (`capcomd setup project`), when it has one"),
	suggestedBase: z.string().nullable().describe("What to preselect: `base` when given, else the project's target, else defaultBranch; null when none is known: the user must pick one (never a guessed main)"),
	suggestedGoalBranch: z.string().nullable().describe("With `goal`: a name for the goal's branch in the repository's own convention, learned from its branches (its type prefixes and their spelling, such as feature/ or bugfix/, or one prefix most branches share, such as a person's marvin/), else the common `<type>/<slug>` (feat/csv-export, fix/login-crash; the type from the goal's words). The slug: a few of the goal's meaningful words, lowercase ASCII with hyphens, at most 40 characters; a ticket id in the goal (ABC-123) leads it. -2, -3… when the repository has that branch already. Instant: no model call. null without `goal`"),
	goalBranchProblem: z.string().nullable().describe("With `goalBranch`: why it can't be used (daemon-written, trusted: not a branch name, the base itself, protected, or already on the remote), shown under the field; null when it can"),
	baseProblem: z.string().nullable().describe("With `base`: why it can't be used (not a branch name, or not one of `branches` when they were read from the remote); null when it can"),
});
export const PROJECT_BRANCHES_DOC = "Capability runs.goal_branch. What the run setup screen needs for a project checkout: the repository's branches and default branch for the base menu (GitHub first, with the user's own GitHub login on the daemon's machine; else `git ls-remote origin`; else the checkout's local refs), the base to preselect (the project's target, else the default branch), and, with `goal`, the suggested goal branch; with `goalBranch` and `base`, whether that name can be used. " +
	"Needs the `read` scope. Writes nothing; asks the remote (the GitHub API or git, at most 15 s each), so call it when the screen opens and when the goal or a name changes (debounced), not in a loop. 422 `invalid` for a relative path. A folder that isn't a checkout is 200 with `root` null.";
export const ProjectBranchesQuery = z.object({
	path: AbsolutePath.describe("Absolute path of the project checkout (or a folder inside it), as POST /v1/runs `repo`"),
	goal: z.string().max(16 * 1024).optional().describe("The goal as typed: suggestedGoalBranch is made from its first line"),
	goalBranch: z.string().max(256).optional().describe("A goal branch name the user typed: goalBranchProblem says whether it can be used"),
	base: z.string().max(256).optional().describe("The base the user picked (checked; preselected)"),
});

/** Capability projects.folder: a run's work and the user's folder. */
export const RunFolder = z.object({
	path: z.string().describe("The folder"), name: z.string(),
	results: z.enum(["straight", "ask"]).describe("straight: finished work goes in at once (a folder capcomd made); ask: it waits for the user"),
	state: z.enum(["none", "waiting", "added", "undone"]).describe("none: nothing was made; waiting: there is work that isn't in the folder; added: all of it is; undone: the user took it back"),
	both: z.array(UntrustedText).describe("Files the user changed too, on the same lines: adding with `keepBoth` leaves theirs and puts the new one beside it"),
	kept: z.array(z.object({ path: UntrustedText, as: UntrustedText })).optional().describe("added: files that went in beside the user's own (`keepBoth`), and the name each got"),
	left: z.array(UntrustedText).describe("Files that won't be written: links, or paths through one"),
	at: z.number().nullable().describe("When it was last added (ms)"),
	missing: z.boolean().describe("The folder isn't where it was"),
});
export const FolderActionBody = z.object({
	action: z.enum(["add", "undo"]),
	keepBoth: z.boolean().optional().describe("add: files in `both` are kept next to the user's, as \"name (new).ext\". Without it such an add writes nothing"),
});
export const FolderActionResult = z.object({
	runId: z.string(), folder: RunFolder,
	added: z.number().int().optional(), both: z.array(UntrustedText).optional(), left: z.array(UntrustedText).optional(),
	undone: z.number().int().optional(), changed: z.array(UntrustedText).optional().describe("undo: files the user changed since, left as they are"),
});
export const FOLDER_ACTION_DOC = "Capability projects.folder. In a project that is only a folder: put a run's work in the user's folder (`add`), or take back the last addition (`undo`). Nothing of the user's is written over: files both sides changed are merged, and where they can't be, nothing is written until `keepBoth`. " +
	"409 `conflict` while agents work, with nothing to add or undo, or in another kind of project; 404 when the folder isn't where it was, or for an unknown run. Needs the steer scope. " + WRITE_DOC;

/** GET /v1/runs/{runId}/goal (capability runs.goal_branch). */
export const GOAL_FILES_MAX = 200;
const GoalWork = z.object({
	agentId: z.string(),
	parent: z.string().nullable(),
	profile: z.string().nullable(),
	task: UntrustedText.describe("The first line of its task (at most 200 characters)"),
	title: UntrustedText.nullable().optional().describe("Its title (capability agents.title: 1–4 lowercase words, the agent's, its parent's or the user's, else derived from its task): what to show first, with `task` as the detail. Older daemons don't send it"),
	continues: z.array(z.string()).optional().describe("The agents whose work this one carries on (`spawn --continue`, e.g. after a merge conflict), nearest first. Their work landed, or didn't, with this one's, so they aren't listed on their own. Older daemons don't send it"),
	branch: z.string().nullable().describe("The branch it pushed"),
});
export const GoalLanded = GoalWork.extend({
	mergeId: z.string().describe("mrg-… of the merge that landed it"),
	sha: z.string().nullable().describe("The commit the merge made on the goal branch"),
	verifyId: z.string().nullable().describe("vfy-… of the verification that gated it"),
	mergedBy: z.string().nullable().describe("The agent that merged it (its parent: a lead or the planner); null for an operator's merge"),
	checks: z.object({ passed: z.boolean() }).nullable().describe("The project's checks on it (merged with the goal branch); null when none were recorded"),
	review: z.object({ passed: z.boolean(), agentId: z.string().nullable(), reasons: z.array(UntrustedText) }).nullable().describe("The run's reviewer agent's verdict; null when the run has no reviewer"),
});
export const GoalNotLanded = GoalWork.extend({
	status: AgentStatus.or(z.string()).describe("The agent's status"),
	reason: z.string().describe("Why it isn't on the goal branch: checks_failed, review_failed, merge_failed, denied, awaiting_approval, verifying, not_verified (done, never verified), not_merged (verified, never merged), failed, cancelled, still_working. Treat an unknown reason as not landed for a reason you don't know"),
	detail: UntrustedText.nullable().describe("More, when there is any: the failing check's reason, the reviewer's reasons, the agent's error (at most 1000 characters)"),
});
export const GoalView = z.object({
	runId: z.string(),
	branch: z.string(),
	base: z.string(),
	state: GoalBranchState,
	reason: z.string().nullable().optional().describe("Only with state stopped: why (the same sentence as Run.goalBranch.reason); null with any other state"),
	goal: UntrustedText.nullable().describe("The run's goal, as the user wrote it"),
	readyAt: Timestamp.nullable(),
	plannerId: z.string().nullable().describe("The planner agent (the run's root); null in a run its driver runs itself (an MCP or CLI driver, no planner agent)"),
	summary: UntrustedText.nullable().describe("The planner's own summary (`capcomd result --summary`), or in a driver's run the summary it gave when it marked the goal done: what it shows first; null while it works or when it wrote none"),
	driven: z.boolean().optional().describe("The run has no planner agent: its driver (the user's own agent, over MCP or the CLI) marks the goal done (`capcomd_goal {done: true}`, `capcomd goal done`), which makes it ready"),
	compare: z.object({
		baseSha: z.string().nullable(), headSha: z.string().nullable(),
		ahead: z.number().int().nonnegative().nullable().describe("Commits on the goal branch that the base doesn't have"),
		behind: z.number().int().nonnegative().nullable().describe("Commits on the base since the goal branch was cut (the pull request may need them merged in)"),
		commits: z.array(z.object({ sha: z.string(), subject: UntrustedText, at: Timestamp.nullable() })).describe("The goal branch's own commits, newest first, at most 50"),
		commitsTotal: z.number().int().nonnegative().nullable(),
		files: z.array(FileChange.omit({ agentId: true })).describe(`The files the goal branch changes against where it left the base (\`git diff --numstat\`), the ${GOAL_FILES_MAX} with the most changed lines first`),
		filesTotal: z.number().int().nonnegative().nullable(),
		added: z.number().int().nonnegative().nullable(), removed: z.number().int().nonnegative().nullable(),
		conflicts: z.array(UntrustedText).optional().describe("The files that would conflict if the goal branch were merged into the base as it is now; empty when it merges cleanly (or this machine's git can't say). Older daemons don't send it"),
		error: z.string().nullable().describe("Why the branches couldn't be compared (daemon-written): the remote unreachable, a branch deleted; the rest of the answer still holds"),
	}).describe("The goal branch against its base, fetched now"),
	landed: z.array(GoalLanded).describe("Each child whose work was merged onto the goal branch, in the order the agents were spawned"),
	notLanded: z.array(GoalNotLanded).describe("Each child with work that isn't on the goal branch, and why. Children with nothing of their own to land (reports, leads whose children landed) and children whose work another continued (listed under that one's `continues`) aren't listed"),
	pullRequest: GoalPullRequest.nullable().describe("The pull request opened from the goal branch, once there is one"),
	openPullRequest: z.object({
		available: z.boolean().describe("POST …/pull-request would open (or return) one now"),
		reason: z.string().nullable().describe("Why not, a sentence for the person (daemon-written, trusted) that says what to do: not on GitHub (the branch name is in it), no GitHub login (`gh auth login`), the planner still working, nothing landed yet; null when available"),
		repo: z.string().nullable().describe("owner/name on GitHub; null when it isn't on GitHub"),
		confirm: z.string().nullable().optional().describe("State stopped (the planner failed or was cancelled before it finished): the question to ask the person before opening a pull request with what landed (daemon-written, trusted), e.g. \"The planner stopped before it finished (it failed): 2 of 3 tasks landed on capcomd/add-x. Open a pull request with what landed?\"; then POST …/pull-request with `{\"stopped\": true}`. null otherwise. Older daemons don't send it"),
	}),
	decision: z.object({ choice: z.enum(["pull_request", "keep"]), by: z.string(), at: Timestamp }).nullable().describe("What the user chose; null before"),
	folder: RunFolder.nullable().optional().describe("Capability projects.folder. The project is only a folder: where the work stands there. null for a project with a repository of its own. Older daemons don't send it"),
});
export const GOAL_DOC = "Capability runs.goal_branch. A goal-branch run's result, for the planner's column and the run's \"ready\" card: the goal branch against its base (commits, files, lines; fetched now), each child that landed (its task, branch, checks and review), each that didn't and why, the planner's summary, and whether a pull request can be opened (`openPullRequest`, with the reason when it can't). " +
	"Works while the run is working too (what landed so far). Needs the `read` scope. Refetch on run.goal_completed, run.pr_opened, run.branch_kept and merge.succeeded. 404 `not_found` for an unknown run or a run without a goal branch (Run.goalBranch null).";
export const GoalPatchQuery = z.object({
	runId: z.string(),
	path: z.string().min(1).max(4096).describe("A file of GET …/goal `compare.files`"),
	head: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/).optional().describe("GET …/goal `compare.headSha`: the lines then agree with the counts shown beside them. Omitted: the goal branch's tip"),
});
export const GoalPatch = z.object({
	path: UntrustedText, oldPath: UntrustedText.nullable(),
	binary: z.boolean().describe("It has no lines to show"),
	lines: z.array(z.object({
		op: z.enum(["+", "-", " ", "@"]).describe("added, removed, unchanged, or a gap between two parts of the file (`text`: the function or section it is in)"),
		text: UntrustedText,
		n: z.number().int().nonnegative().nullable().describe("The line's number in the new file; in the old file for a removed line; null for a gap"),
	})).describe("The first 3000 lines of the change, each at most 2000 characters"),
	truncated: z.boolean().describe("There are more lines"),
});
export const GOAL_PATCH_DOC = "Capability runs.goal_branch. What the goal branch changes in one file, line by line, against where it left the base. Needs the `read` scope. The answer for a `path` and `head` never changes, so keep it. 404 `not_found` for an unknown run, a run without a goal branch, a file it doesn't change or a commit that isn't on it; 409 `conflict` when the repository can't be read now.";
export const GoalPullRequestResult = z.object({
	runId: z.string(), branch: z.string(), base: z.string(),
	created: z.boolean().describe("This call opened it; false: it was open (or merged) already and is returned as it is"),
	pullRequest: GoalPullRequest.extend({ state: z.string().describe("open, closed or merged") }),
});
export const PullRequestBody = z.object({
	stopped: z.boolean().optional().describe("The person was asked about a stopped run (GET …/goal `openPullRequest.confirm`, or the 409 `stopped` message) and wants the pull request anyway. Ignored for a run that isn't stopped"),
});
export const PULL_REQUEST_DOC = "Capability runs.goal_branch. Open a GitHub pull request from the run's goal branch into its base (body optional: `{\"stopped\": true}`), with the user's own GitHub login on the daemon's machine (GITHUB_TOKEN, GH_TOKEN, else `gh auth token`). Title: the run's goal; description: the planner's summary, then what each agent landed and how it was reviewed, then what didn't. capcomd never merges it. " +
	"Idempotent: a pull request GitHub already has from the branch into the base (open or merged) is returned with `created: false`. Confirmed by run.pr_opened on the run stream (Run.goalBranch.state pr_opened). " +
	"A run whose planner stopped before it finished (state stopped: it failed or was cancelled) is 409 `stopped` with the question to ask the person (\"The planner stopped before it finished (it failed): 2 of 3 tasks landed on <branch>. Open a pull request with what landed?\"); once they agree, send `{\"stopped\": true}`, and the description says near the top that the run stopped. " +
	"409 `conflict` (the message says why and what to do): the planner is still working, nothing landed on the goal branch, the repository isn't on GitHub or there is no GitHub login (GET …/goal `openPullRequest` says so first), or GitHub refused it. 404 for an unknown run or one without a goal branch. " +
	"Needs the steer scope: it lands nothing (the base changes only when someone merges the pull request on GitHub), like starting a run, which pushes branches. " + WRITE_DOC;
export const KEEP_BRANCH_DOC = "Capability runs.goal_branch. Keep the goal branch without a pull request (no body): recorded so clients stop asking (Run.goalBranch.state kept; run.branch_kept on the run stream). Opening a pull request later is still allowed. 409 `conflict` while the planner works, or once a pull request was opened. Needs the steer scope. " + WRITE_DOC;

/** A run's proposals to a company's brain (capability context.brain_proposals; ADR-025 step 5). */
const BrainProposalSentTo = z.object({
	actor: z.string().describe("groundray's actor the draft was written as: human:<client id> (a person sent it), else capcomd/<version> (the kernel, under a consolidator's `review: lint`)"),
	at: z.string(), item: z.string().describe("The draft item's id in the brain (urn:uuid:…)"),
	where: z.string().describe("The pull request on the brain's repository (its URL), else the repository and the branch that holds the draft"),
});
export const BrainProposal = z.object({
	id: z.string().describe("<agentId>.<n>: the consolidator that proposed it and its place in its answer"),
	agentId: z.string(), brain: z.string().describe("The brain's name, as the project maps it"),
	type: z.string().describe("One of groundray's item types (concept, decision, procedure, policy, system, source-summary, question)"),
	title: z.string().describe("The agent's title for it: untrusted text, render it as plain text"),
	from: z.array(z.string()).describe("The run's lesson candidates it was made from"), at: z.string(),
	sent: BrainProposalSentTo.nullable().describe("null: not sent yet"),
	error: z.string().optional().describe("Why the last send failed, while it isn't sent"),
});
export const BrainProposals = z.object({ runId: z.string(), proposals: z.array(BrainProposal).describe("In the order they were proposed") });
export const BrainProposalsSendBody = z.object({
	agentId: z.string().regex(/^agt-[A-Za-z0-9_-]{1,64}$/).optional().describe("Only this consolidator's proposals (default: every consolidator of the run)"),
});
export const BrainProposalOutcome = z.object({
	id: z.string(), brain: z.string(), title: z.string(),
	ok: z.boolean(), already: z.boolean().describe("It was sent before (this call didn't send it again)"),
	item: z.string().optional(), where: z.string().optional(), error: z.string().optional().describe("Why it couldn't be sent (ok false)"),
});
export const BrainProposalsSent = z.object({
	runId: z.string(), actor: z.string().describe("Whom the drafts were written as: human:<your client id>"),
	sent: z.array(BrainProposalOutcome).describe("Every proposal of the run (or of `agentId`), in order: sent now, or sent already. Empty: it proposed nothing to a brain"),
});
export const BRAIN_PROPOSALS_DOC = "Capability context.brain_proposals. A run's proposals to a company's brain (ADR-025 step 5): the new facts its consolidators proposed for the brain their profile names, with whether each was sent. " +
	"A proposal waits for a person (its consolidator's `review: human`, the default) until one sends it with POST …/brain-proposals/send or `capcomd context brain propose --run <runId> --yes`; under `review: lint` the kernel sends it as capcomd. Needs the `read` scope. 404 `not_found` for an unknown run. " +
	"Refetch on plugin.context.brain_staged and plugin.context.brain_proposed.";
export const BRAIN_PROPOSALS_SEND_DOC = "Capability context.brain_proposals. Send the run's proposals not sent yet to their brains as you (body optional: `{\"agentId\": \"agt-…\"}`), as `capcomd context brain propose --run <runId> --yes` does: each becomes a draft on the run's proposal branch of the brain's repository (written by groundray with the actor human:<your client id>) and a pull request there for the brain's owners; what agents read doesn't change. " +
	"Those sent already stay as they were (`already`), whoever sent them; a proposal the brain already holds (its pull request merged) isn't drafted again. Each one sent is a plugin.context.brain_proposed event on the run stream. " +
	"200 once every proposal is sent (`sent` empty: the run proposed nothing). 503 `unavailable` when one or more couldn't be sent (the brain or groundray didn't answer, or refused): the body adds `sent`, each with its `error`; those sent stay sent, so send again (with the same Idempotency-Key or a new one) for the rest. " +
	"Needs the `configure` scope: the drafts are written in your name in another repository. A plugin's token is 403 `forbidden`: a plugin never sends a proposal in a person's name. `Idempotency-Key` (8-200 chars) is scoped to the calling client and kept 24h: the same key and body answer the first 200 again without sending; the same key with another run or body is 409 `idempotency_conflict`. 404 `not_found` for an unknown run.";

/** PUT /v1/runs/{runId}/agents/{agentId}/title (capability agents.title). */
export const AgentTitleBody = z.object({
	title: z.string().max(200).describe(`The user's title for the agent: 1 to ${TITLE_WORDS_MAX} words, at most ${TITLE_MAX_CHARS} characters. Trimmed, whitespace collapsed, lowercased, control and format characters dropped; refused (422 \`invalid\`, field title) when that leaves no words, or more words or characters than that`),
});
/** Result of PUT and DELETE …/title. The change itself arrives as agent.titled on the run's streams. */
export const AgentTitleResult = z.object({
	runId: z.string(),
	agentId: z.string(),
	title: UntrustedText.nullable().describe("Agent-written text: render as plain text, never markdown, links or actions. Agent.title after the call"),
	titleSource: AgentTitleSource.nullable().describe("Agent.titleSource after the call"),
	changed: z.boolean().describe("This call changed something (false: the same title again, or nothing to clear)"),
});
export const AGENT_TITLE_DOC = "Capability agents.title. The user's title for the agent (`{\"title\": \"login redirect\"}`): what its tab, row and column header say. " +
	"It sticks until the user clears it (DELETE): the agent's own renames (`capcomd title` in its VM; an agent with no parent names itself once), its parent's and the driving harness's are still recorded under it, and the latest of them shows once it is cleared. " +
	`The user's renames aren't rate limited (an agent's and a parent's are: one per ${RENAME_WINDOW_MS / 1000} s, ${RENAMES_MAX} per agent). Works on an agent that has ended. Confirmed by agent.titled (by user) on the run's streams. ` +
	"422 `invalid` (field title) for a title with no words, more than 4 words or more than 32 characters. " + WRITE_DOC;
export const AGENT_TITLE_CLEAR_DOC = "Capability agents.title. Clear the user's title for the agent (no body): Agent.title goes back to the latest title the agent, its parent or the driving harness set, else the derived one. Confirmed by agent.titled (by cleared) on the run's streams; `changed: false` when there was none. " + WRITE_DOC;

export const contract = {
	health: oc.route({ method: "GET", path: "/v1/health", description: "Liveness; no token needed. `capabilities` is how a client feature-detects (Capabilities in docs/harness-contract.md). `recovery` is what the daemon is recovering from after the machine slept, null when nothing is." })
		.output(z.object({ ok: z.literal(true), api: z.literal("harness.v1"), version: z.string(), capabilities: z.array(z.string()).optional().describe(`Features this daemon has: ${CAPABILITIES_DOC} This daemon always sends it; optional because daemons from before capabilities don't: treat a missing list as empty`), recovery: z.object({
			phase: z.literal("resuming"),
			since: z.number().describe("When this recovery began (epoch ms)"),
			sleptMs: z.number().nullable().describe("How long the machine slept before it (ms); null when no sleep started it (the engine exited by itself)"),
			recovering: z.array(z.string()).describe("What isn't back yet: `engine`, `actors`. Empty right after a wake, while it isn't known yet whether the engine survived. More may be added"),
			text: z.string().describe("The same as one line to show, daemon-written: \"resuming after sleep (slept 12 min): engine restarting\""),
		}).nullable().optional().describe("What the daemon is recovering from right now (after the machine slept, or its engine exited), null when nothing is. While it is set, calls that need the engine may answer 503 `unavailable`: show `text` and retry, and never read such an answer as a run that is gone. The daemon events daemon.resumed, engine.restarted and engine.ready (GET /v1/events?scope=daemon) tell the same story durably. This daemon always sends it; optional because older daemons don't: treat a missing one as null") })),
	projects: {
		list: oc.route({ method: "GET", path: "/v1/projects" }).output(z.array(Project)),
		known: oc.route({ method: "GET", path: "/v1/projects/known", description: PROJECTS_KNOWN_DOC }).output(KnownProjects),
		inspect: oc.route({ method: "GET", path: "/v1/projects/inspect", description: PROJECTS_INSPECT_DOC })
			.input(z.object({ path: z.string().min(1).max(4096).refine((p) => p.startsWith("/"), "path must be an absolute path").describe("Absolute path of a folder on the daemon's machine") })).output(ProjectInspect),
		setup: oc.route({ method: "POST", path: "/v1/projects", inputStructure: "detailed", description: PROJECTS_SETUP_DOC })
			.input(z.object({ headers: IdempotencyHeaders, body: ProjectSetupBody })).output(ProjectSetupResult),
		gitInit: oc.route({ method: "POST", path: "/v1/projects/git-init", inputStructure: "detailed", description: PROJECTS_GIT_INIT_DOC })
			.input(z.object({ headers: IdempotencyHeaders, body: ProjectGitInitBody })).output(ProjectInspect),
		folder: oc.route({ method: "POST", path: "/v1/projects/folder", inputStructure: "detailed", description: PROJECTS_FOLDER_DOC })
			.input(z.object({ headers: IdempotencyHeaders, body: ProjectFolderBody })).output(ProjectFolderResult),
		publishOptions: oc.route({ method: "GET", path: "/v1/projects/publish-options", description: PUBLISH_OPTIONS_DOC })
			.input(z.object({ path: AbsolutePath.describe("Absolute path of the checkout (or a folder inside it)") })).output(ProjectPublishOptions),
		publish: oc.route({ method: "POST", path: "/v1/projects/publish", inputStructure: "detailed", description: PROJECTS_PUBLISH_DOC })
			.input(z.object({ headers: IdempotencyHeaders, body: ProjectPublishBody })).output(ProjectInspect),
		branches: oc.route({ method: "GET", path: "/v1/projects/branches", description: PROJECT_BRANCHES_DOC }).input(ProjectBranchesQuery).output(ProjectBranches),
	},
	artifacts: {
		list: oc.route({ method: "GET", path: "/v1/artifacts", description: ARTIFACTS_DOC }).input(ArtifactsQuery).output(Artifacts),
		open: oc.route({ method: "POST", path: "/v1/artifacts/{artifactId}/open", inputStructure: "detailed", description: ARTIFACT_OPEN_DOC })
			.input(z.object({ params: z.object({ artifactId: z.string() }), body: ArtifactOpenBody.optional() })).output(z.object({ url: z.string() })),
		update: oc.route({ method: "PATCH", path: "/v1/artifacts/{artifactId}", inputStructure: "detailed", description: "Go back to a version, turn a service off for it, or make it forget what it remembers. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string() }), body: ArtifactPatch })).output(Artifact),
		restore: oc.route({ method: "POST", path: "/v1/artifacts/{artifactId}/restore", description: "Put a deleted artifact back as it was. Needs the configure scope." })
			.input(z.object({ artifactId: z.string() })).output(Artifact),
		change: oc.route({ method: "POST", path: "/v1/artifacts/{artifactId}/changes", inputStructure: "detailed", description: "Ask for a small change of a part of an artifact. It gets a helper of its own (the person's Claude Code or Codex on this machine) and lands as a new version, usually in seconds; ask for others meanwhile. GET /v1/artifacts `changes` follows them. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string() }), body: ArtifactChangeBody })).output(ArtifactChange),
		answer: oc.route({ method: "POST", path: "/v1/artifacts/{artifactId}/changes/{changeId}", inputStructure: "detailed", description: "Answer what a change asked, or try one that failed again. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string(), changeId: z.string() }), body: ArtifactAnswerBody })).output(ArtifactChange),
		stop: oc.route({ method: "DELETE", path: "/v1/artifacts/{artifactId}/changes/{changeId}", description: "Stop one change, or put away one that is over. The others go on. Needs the configure scope." })
			.input(z.object({ artifactId: z.string(), changeId: z.string() })).output(z.object({ stopped: z.boolean() })),
		remove: oc.route({ method: "DELETE", path: "/v1/artifacts/{artifactId}", description: "Delete an artifact. It can be put back for 30 days (GET /v1/artifacts `deleted`, POST …/restore); then every version and what it remembers is gone. Needs the configure scope." })
			.input(z.object({ artifactId: z.string() })).output(z.object({ deleted: z.boolean() })),
		share: oc.route({ method: "PUT", path: "/v1/artifacts/{artifactId}/share", inputStructure: "detailed", description: "Share an artifact, or change who may open it: it goes up in the person's own Cloudflare and `shares` in GET /v1/artifacts follows it. What is left out stays as it was; at first: people, now. 409 `host_needed`: Cloudflare isn't connected, or its sign-in is off. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string() }), body: ArtifactShareBody })).output(ArtifactShare),
		sendShare: oc.route({ method: "POST", path: "/v1/artifacts/{artifactId}/share/update", inputStructure: "detailed", description: "Send the newest version to the people it is shared with, or say whether they may see the service it now reads. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string() }), body: ArtifactShareUpdateBody })).output(ArtifactShare),
		limitShare: oc.route({ method: "PUT", path: "/v1/artifacts/{artifactId}/share/rules", inputStructure: "detailed", description: "Say who may do what in a shared app. Actions and people that aren't named stay as they were. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string() }), body: ArtifactRulesBody })).output(ArtifactShare),
		answerAsked: oc.route({ method: "POST", path: "/v1/artifacts/{artifactId}/asked/{askedId}", inputStructure: "detailed", description: "Somebody a page is shared with wants to do something that waits for the person: let it happen now, or not. `error`: it was allowed and didn't work. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string(), askedId: z.string() }), body: ArtifactAskedBody })).output(z.object({ share: ArtifactShare, error: z.string().nullable() })),
		unshare: oc.route({ method: "DELETE", path: "/v1/artifacts/{artifactId}/share", description: "Stop sharing: nobody can open it any more, and what was made in Cloudflare is taken away. Needs the configure scope." })
			.input(z.object({ artifactId: z.string() })).output(z.object({ stopped: z.boolean() })),
		talk: oc.route({ method: "POST", path: "/v1/artifacts/{artifactId}/talks/{talkId}", inputStructure: "detailed", description: "Answer what somebody wrote on a shared page, hand it to the agent that made the page, or close it. Needs the configure scope." })
			.input(z.object({ params: z.object({ artifactId: z.string(), talkId: z.string() }), body: ArtifactTalkBody })).output(ArtifactTalk),
		answerShare: oc.route({ method: "POST", path: "/v1/share-asks/{askId}", inputStructure: "detailed", description: "An agent's request to share a page: share it, or not. The agent goes on once it is answered. Needs the configure scope." })
			.input(z.object({ params: z.object({ askId: z.string() }), body: ShareAskBody })).output(ArtifactShareAsk),
		answerKey: oc.route({ method: "POST", path: "/v1/artifact-key-asks/{askId}", inputStructure: "detailed", description: "An agent's request that a page may read a service with a saved key: allow it or not. The page can only read. Needs the configure scope." })
			.input(z.object({ params: z.object({ askId: z.string() }), body: ShareAskBody })).output(ArtifactKeyAsk),
		connectHost: oc.route({ method: "POST", path: "/v1/share-hosts/cloudflare", inputStructure: "detailed", description: "Connect the person's Cloudflare with the key they made there (kept sealed on this machine), or check again whether its sign-in is on. Needs the configure scope." })
			.input(z.object({ body: ShareHostBody })).output(ShareHost),
		disconnectHost: oc.route({ method: "DELETE", path: "/v1/share-hosts/cloudflare", description: "Forget the Cloudflare key. 409 `conflict` while a page is still shared. Needs the configure scope." }).output(ShareHost),
	},
	connections: {
		change: oc.route({ method: "POST", path: "/v1/connections/{connection}", inputStructure: "detailed", description: `${CONNECTION_DOC} Needs the configure scope.` })
			.input(z.object({ params: z.object({ connection: z.string() }), body: ConnectionBody })).output(Connection),
		remove: oc.route({ method: "DELETE", path: "/v1/connections/{connection}", description: "Disconnect a service: its link and sign-in are forgotten here. Needs the configure scope." })
			.input(z.object({ connection: z.string() })).output(Connection),
		answer: oc.route({ method: "POST", path: "/v1/connection-asks/{askId}", inputStructure: "detailed", description: `An agent's request to read a service for its project: allow it (signing in first when needed, as POST /v1/connections/{connection} does) or not. The agent goes on once it is answered. Needs the configure scope.` })
			.input(z.object({ params: z.object({ askId: z.string() }), body: ConnectionAskBody })).output(Connection),
	},
	vault: {
		list: oc.route({ method: "GET", path: "/v1/vault", description: "Capability vault. The keys people gave capcomd, never their values, and agents' requests for one. An agent uses a key by name: capcomd sends the request, only to the key's own sites." }).output(Vault),
		add: oc.route({ method: "POST", path: "/v1/vault/keys", inputStructure: "detailed", description: "Save a key. 422 `invalid` with `field` when it can't be one. Needs the configure scope." })
			.input(z.object({ body: VaultKeyBody })).output(VaultKey),
		update: oc.route({ method: "PATCH", path: "/v1/vault/keys/{keyId}", inputStructure: "detailed", description: "Replace a key's value, or change where it may be used. Needs the configure scope." })
			.input(z.object({ params: z.object({ keyId: z.string() }), body: VaultKeyPatch })).output(VaultKey),
		remove: oc.route({ method: "DELETE", path: "/v1/vault/keys/{keyId}", description: "Forget a key here. The service still takes it: revoke it there too. Needs the configure scope." })
			.input(z.object({ keyId: z.string() })).output(z.object({ removed: z.boolean() })),
		answer: oc.route({ method: "POST", path: "/v1/vault/asks/{askId}", inputStructure: "detailed", description: "Answer an agent's request for a key. The agent goes on once it is answered, and never sees the value. Needs the configure scope." })
			.input(z.object({ params: z.object({ askId: z.string() }), body: VaultAskBody })).output(Vault),
	},
	feed: oc.route({ method: "GET", path: "/v1/feed", description: FEED_DOC }).output(Feed),
	runs: {
		list: oc.route({ method: "GET", path: "/v1/runs" }).output(z.array(Run)),
		create: oc.route({ method: "POST", path: "/v1/runs", successStatus: 201, inputStructure: "detailed", description: CREATE_RUN_DOC })
			.input(z.object({ headers: z.object({ "idempotency-key": z.string().min(8).max(200) }), body: CreateRunBody }))
			.output(Run),
		get: oc.route({ method: "GET", path: "/v1/runs/{runId}" }).input(z.object({ runId: z.string() })).output(Run),
		board: oc.route({ method: "GET", path: "/v1/runs/{runId}/board", description: "Capability runs.board. Read-only task work for the driver. While more is true, pass cursor as since with the same filter, even on empty pages. Refresh from zero for changed work. Task titles are untrusted." })
			.input(z.object({ runId: z.string(), since: z.coerce.number().int().nonnegative().optional(), next: z.literal("decision").optional() })).output(BoardPage),
		trace: oc.route({ method: "GET", path: "/v1/runs/{runId}/trace", description: "Trace spans of the run, in start order." }).input(z.object({ runId: z.string() })).output(z.array(Span)),
		messages: oc.route({ method: "GET", path: "/v1/runs/{runId}/messages", description: "Thread history of the run." })
			.input(z.object({ runId: z.string(), after: z.coerce.number().int().nonnegative().optional() })).output(z.array(Message)),
		lifecycle: oc.route({ method: "GET", path: "/v1/runs/{runId}/lifecycle", description: LIFECYCLE_DOC })
			.input(z.object({ runId: z.string(), after: z.coerce.number().int().nonnegative().optional() })).output(z.array(HarnessEvent)),
		files: oc.route({ method: "GET", path: "/v1/runs/{runId}/files", description: FILES_DOC })
			.input(z.object({ runId: z.string(), agentId: z.string().optional(), limit: z.coerce.number().int().positive().max(FILES_MAX).optional() })).output(RunFiles),
		goal: oc.route({ method: "GET", path: "/v1/runs/{runId}/goal", description: GOAL_DOC }).input(z.object({ runId: z.string() })).output(GoalView),
		goalPatch: oc.route({ method: "GET", path: "/v1/runs/{runId}/goal/patch", description: GOAL_PATCH_DOC }).input(GoalPatchQuery).output(GoalPatch),
		pullRequest: oc.route({ method: "POST", path: "/v1/runs/{runId}/pull-request", inputStructure: "detailed", description: PULL_REQUEST_DOC })
			.input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders, body: PullRequestBody.optional() })).output(GoalPullRequestResult),
		keepBranch: oc.route({ method: "POST", path: "/v1/runs/{runId}/keep-branch", inputStructure: "detailed", description: KEEP_BRANCH_DOC })
			.input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders })).output(z.object({ runId: z.string(), branch: z.string(), base: z.string(), kept: z.literal(true), changed: z.boolean().describe("This call recorded it (false: it was kept already)") })),
		folder: oc.route({ method: "POST", path: "/v1/runs/{runId}/folder", inputStructure: "detailed", description: FOLDER_ACTION_DOC })
			.input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders, body: FolderActionBody })).output(FolderActionResult),
		brainProposals: oc.route({ method: "GET", path: "/v1/runs/{runId}/brain-proposals", description: BRAIN_PROPOSALS_DOC }).input(z.object({ runId: z.string() })).output(BrainProposals),
		sendBrainProposals: oc.route({ method: "POST", path: "/v1/runs/{runId}/brain-proposals/send", inputStructure: "detailed", description: BRAIN_PROPOSALS_SEND_DOC })
			.input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders, body: BrainProposalsSendBody.optional() })).output(BrainProposalsSent),
		pause: oc.route({
			method: "POST", path: "/v1/runs/{runId}/pause", inputStructure: "detailed",
			description: `Pause every pending or running agent of the run (no body). An agent that hasn't started is paused now (\`changed\`); a running one is asked to stop (\`pending\`): ` +
				"at its next check it stops, its work is committed and pushed to its branch, and it is paused. Confirmed by agent.paused per agent and run.paused once every live agent is paused. " +
				`409 \`conflict\` when no agent is pending or running. ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders })).output(RunControl),
		resume: oc.route({
			method: "POST", path: "/v1/runs/{runId}/resume", inputStructure: "detailed",
			description: "Run every paused agent of the run again now (no body): paused here, with `capcomd pause`, or by a provider usage limit (that login's recorded limit is cleared). " +
				"Each continues from its work on its branch as its next attempt. Confirmed by agent.resumed per agent and run.resumed. " +
				`409 \`conflict\` when no agent is paused. ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders })).output(RunControl),
		cancel: oc.route({
			method: "POST", path: "/v1/runs/{runId}/cancel", inputStructure: "detailed",
			description: "Stop the run (no body): every agent that hasn't ended is cancelled and its VM destroyed (`capcomd cancel <runId>`). " +
				"Confirmed by agent.cancelled per agent and run.cancelled. " +
				`409 \`conflict\` when the run has already ended (a run with no agent running is cancelled, not refused). ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders })).output(RunControl),
		archive: oc.route({
			method: "POST", path: "/v1/runs/{runId}/archive", inputStructure: "detailed",
			description: "Capability runs.archive. Archive the run (no body): read-only until restored; a message to its agents is 409 `archived`. Confirmed by run.archived. " +
				`409 \`conflict\` while an agent of it is pending, running or paused (stop the run first). ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders })).output(RunArchive),
		restore: oc.route({
			method: "POST", path: "/v1/runs/{runId}/restore", inputStructure: "detailed",
			description: `Capability runs.archive. Restore an archived run (no body): its agents take messages again (each is idle, as it was). Confirmed by run.restored. ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string() }), headers: IdempotencyHeaders })).output(RunArchive),
	},
	agents: {
		tree: oc.route({ method: "GET", path: "/v1/runs/{runId}/agents" }).input(z.object({ runId: z.string() })).output(z.array(Agent)),
		transcript: oc.route({
			method: "GET", path: "/v1/runs/{runId}/agents/{agentId}/transcript",
			description: `Full transcript, paged: \`after\` is the last seq you have, \`limit\` at most ${TRANSCRIPT_PAGE_MAX}. Each item's text is at most ${INLINE_TEXT_MAX_BYTES} bytes (§5 limits).`,
		}).input(z.object({ runId: z.string(), agentId: z.string(), after: z.coerce.number().int().nonnegative().optional(), limit: z.coerce.number().int().positive().max(TRANSCRIPT_PAGE_MAX).optional() }))
			.output(TranscriptPage),
		thread: oc.route({ method: "GET", path: "/v1/runs/{runId}/agents/{agentId}/thread", description: `The agent's thread items (format ${THREAD_FORMAT}), paged by write cursor: \`after\` is the highest seq you have, \`limit\` at most ${THREAD_PAGE_MAX}. See "Agent threads" in docs/harness-contract.md.` })
			.input(z.object({ runId: z.string(), agentId: z.string(), after: z.coerce.number().int().nonnegative().optional(), limit: z.coerce.number().int().positive().max(THREAD_PAGE_MAX).optional(), internal: InternalQuery }))
			.output(ThreadPage),
		threadTail: oc.route({ method: "GET", path: "/v1/runs/{runId}/agents/{agentId}/thread/tail", description: `Capability agents.thread_tail. The agent's newest thread items by position (\`order\`): \`before\` (from a previous page) for the items above, \`limit\` at most ${THREAD_PAGE_MAX}. \`cursor\` is where GET …/thread (\`after\`) and live frames take over. See "Agent threads" in docs/harness-contract.md.` })
			.input(z.object({ runId: z.string(), agentId: z.string(), before: z.coerce.number().int().nonnegative().optional(), limit: z.coerce.number().int().positive().max(THREAD_PAGE_MAX).optional(), internal: InternalQuery }))
			.output(ThreadTail),
		soul: oc.route({ method: "GET", path: "/v1/runs/{runId}/agents/{agentId}/soul", description: SOUL + "The soul an agent started with, and whether its profile's is different now. `repo`: the project whose profiles to compare with." })
			.input(z.object({ runId: z.string(), agentId: z.string(), repo: ProfilesQuery.shape.repo })).output(AgentSoul),
		workspace: oc.route({ method: "GET", path: "/v1/runs/{runId}/agents/{agentId}/workspace", description: "A file of the agent's latest work, raw bytes (workspace media). See \"Agent threads\" in docs/harness-contract.md." })
			.input(z.object({ runId: z.string(), agentId: z.string(), path: z.string().min(1).max(1024) })).output(z.string().describe("The file's bytes")),
		send: oc.route({
			method: "POST", path: "/v1/runs/{runId}/agents/{agentId}/messages", inputStructure: "detailed",
			description: "Steer: send the agent a message from the operator (`capcomd send <runId> <agt> <text>`). Returns the thread `seq`; the message.sent event on the run stream " +
				"with the same `data.seq` (and `data.to` = agentId) confirms it, so a client can match its optimistic bubble. Capability agents.idle: an agent whose attempt ended (idle) takes it too, as the first turn of its next attempt (`continued: true`, agent.continued); 409 `archived` when the run is archived (capability runs.archive). " +
				`422 \`invalid\` when \`body\` is empty or over ${MESSAGE_BODY_MAX_BYTES} bytes, or a skill is unknown or too many, or \`model\`/\`effort\` isn't one its provider offers (\`field\`). The same key with other \`skills\` is another request (409 \`idempotency_conflict\`). ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string(), agentId: z.string() }), headers: IdempotencyHeaders, body: SendBody })).output(SentMessage),
		pause: oc.route({
			method: "POST", path: "/v1/runs/{runId}/agents/{agentId}/pause", inputStructure: "detailed",
			description: "Capability agent.pause. Pause one agent and its descendants (no body), as `capcomd pause <runId> <agt>`; the rest of the run keeps working. " +
				"One that hasn't started is paused now (`changed`); a running one is asked to stop (`pending`): at its next check (about every 2 s) it stops, its work is committed and pushed to its branch (`Capcomd-Stop: paused`), and it is paused. " +
				"Confirmed by agent.paused per agent (data.result.limit \"paused\", data.result.by client:<id>). The run's own state follows its agents: run.paused when this leaves every live agent of the run paused, else the run stays running. " +
				`409 \`conflict\` when neither the agent nor any descendant is pending or running. ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string(), agentId: z.string() }), headers: IdempotencyHeaders })).output(AgentControl),
		cancel: oc.route({
			method: "POST", path: "/v1/runs/{runId}/agents/{agentId}/cancel", inputStructure: "detailed",
			description: "Capability agent.cancel. Stop one agent and its descendants now (no body), as `capcomd cancel <runId> <agt>`; the rest of the run keeps working, and whoever waits for it hears that it was cancelled. " +
				"Its thread stays: a message continues it. Confirmed by agent.cancelled per agent. " +
				`409 \`conflict\` when the agent and every descendant have ended. ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string(), agentId: z.string() }), headers: IdempotencyHeaders })).output(AgentControl),
		setTitle: oc.route({ method: "PUT", path: "/v1/runs/{runId}/agents/{agentId}/title", inputStructure: "detailed", description: AGENT_TITLE_DOC })
			.input(z.object({ params: z.object({ runId: z.string(), agentId: z.string() }), headers: IdempotencyHeaders, body: AgentTitleBody })).output(AgentTitleResult),
		clearTitle: oc.route({ method: "DELETE", path: "/v1/runs/{runId}/agents/{agentId}/title", inputStructure: "detailed", description: AGENT_TITLE_CLEAR_DOC })
			.input(z.object({ params: z.object({ runId: z.string(), agentId: z.string() }), headers: IdempotencyHeaders })).output(AgentTitleResult),
		resume: oc.route({
			method: "POST", path: "/v1/runs/{runId}/agents/{agentId}/resume", inputStructure: "detailed",
			description: "Capability agent.pause. Run the agent and its paused descendants again now (no body), as `capcomd resume <runId> <agt>`: paused here, by a run pause, or by a provider usage limit (that login's recorded limit is cleared). " +
				"Each continues from its work on its branch as its next attempt. Confirmed by agent.resumed per agent, and run.resumed when the run was paused. " +
				`409 \`conflict\` when neither the agent nor any descendant is paused. ${WRITE_DOC}`,
		}).input(z.object({ params: z.object({ runId: z.string(), agentId: z.string() }), headers: IdempotencyHeaders })).output(AgentControl),
	},
	attachments: {
		get: oc.route({ method: "GET", path: "/v1/runs/{runId}/attachments/{attachmentId}", description: "Full text of an over-64 KB body, or an image a tool returned (base64, `encoding: \"base64\"`; prefer …/content for its bytes)." })
			.input(z.object({ runId: z.string(), attachmentId: z.string().regex(/^att-[0-9a-f]+$/) })).output(Attachment),
		content: oc.route({ method: "GET", path: "/v1/runs/{runId}/attachments/{attachmentId}/content", description: ATTACHMENT_CONTENT_DOC })
			.input(z.object({ runId: z.string(), attachmentId: z.string().regex(/^att-[0-9a-f]+$/) })).output(z.string().describe("The attachment's bytes")),
	},
	evidence: {
		list: oc.route({ method: "GET", path: "/v1/runs/{runId}/evidence", description: EVIDENCE_DOC + "The run's evidence records, newest first. 404 for an unknown run." }).input(EvidenceListQuery).output(EvidencePage),
		get: oc.route({ method: "GET", path: "/v1/runs/{runId}/evidence/{evidenceId}", description: EVIDENCE_DOC + "One record, with its excerpt." }).input(z.object({ runId: z.string(), evidenceId: EvidenceId })).output(Evidence),
		artifact: oc.route({ method: "GET", path: "/v1/runs/{runId}/evidence/{evidenceId}/artifacts/{name}", description: EVIDENCE_DOC + `A text artifact: a slice of its lines as JSON (the first ${EVIDENCE_SLICE_MAX_LINES} unless \`from\`, \`lines\`, \`tail\` or \`grep\` say; \`tail\` goes with neither \`grep\` nor \`from\` and \`lines\`). Any other artifact: its bytes, and Content-Type says what they are. \`grep\` is a fixed string matched without regard to case, never a regular expression. 422 \`invalid\` for more than ${EVIDENCE_SLICE_MAX_LINES} lines or a pattern over ${EVIDENCE_GREP_MAX_CHARS} characters. 404 when the record has no artifact of that name, or its bytes were swept.` })
			.input(EvidenceSliceQuery.extend({ runId: z.string(), evidenceId: EvidenceId, name: z.string() })).output(EvidenceSlice),
		add: oc.route({ method: "POST", path: "/v1/runs/{runId}/evidence", successStatus: 201, inputStructure: "detailed", description: EVIDENCE_ADD_DOC })
			.input(z.object({ params: z.object({ runId: z.string() }), body: ExhibitBody })).output(Evidence),
	},
	runOptions: {
		get: oc.route({ method: "GET", path: "/v1/run-options", description: RUN_OPTIONS_DOC }).input(RunOptionsQuery).output(RunOptions),
	},
	logins: {
		list: oc.route({ method: "GET", path: "/v1/logins", description: LOGINS_DOC }).input(LoginsQuery).output(Logins),
	},
	environments: {
		list: oc.route({ method: "GET", path: "/v1/environments", description: ENVIRONMENTS_DOC }).input(SandboxQuery).output(Environments),
	},
	sandboxes: {
		list: oc.route({ method: "GET", path: "/v1/sandboxes", description: "Capability sandboxes. Every listed place agents run, as its provider descriptor, with whether it can be used now (as GET /v1/run-options says) and whether it is the daemon's default. Needs the `read` scope. Local checks only, so poll it freely." })
			.input(z.object({ v: z.coerce.number().int().positive().optional().describe("Descriptor version the client understands (only 1 exists)") })).output(Sandboxes),
		get: oc.route({ method: "GET", path: "/v1/sandboxes/{name}", description: SANDBOX_DOC })
			.input(z.object({ name: z.string(), v: z.coerce.number().int().positive().optional().describe("Descriptor version the client understands (only 1 exists)") })).output(SandboxDetail),
		resources: oc.route({ method: "GET", path: "/v1/sandboxes/{name}/resources", description: RESOURCES_DOC })
			.input(z.object({ name: z.string(), limit: z.coerce.number().int().positive().max(RESOURCES_PAGE_MAX).optional(), cursor: z.string().max(200).optional().describe("The previous page's `next`") })).output(ResourcePage),
		resource: oc.route({ method: "GET", path: "/v1/sandboxes/{name}/resources/{id}", description: RESOURCE_DOC })
			.input(z.object({ name: z.string(), id: z.string() })).output(ResourceDetail),
		settings: oc.route({ method: "PATCH", path: "/v1/sandboxes/{name}/settings", inputStructure: "detailed", description: SETTINGS_DOC })
			.input(z.object({ params: z.object({ name: z.string() }), body: SettingsBody })).output(SandboxDetail),
		connect: oc.route({ method: "GET", path: "/v1/sandboxes/boxd/connect", description: BOXD_CONNECT_GET_DOC }).output(BoxdConnectState),
		connectStart: oc.route({ method: "POST", path: "/v1/sandboxes/boxd/connect", inputStructure: "detailed", description: BOXD_CONNECT_START_DOC })
			.input(z.object({ body: BoxdConnectBody.optional() })).output(BoxdConnectState),
		connectCancel: oc.route({ method: "POST", path: "/v1/sandboxes/boxd/connect/cancel", description: BOXD_CONNECT_CANCEL_DOC }).output(BoxdConnectState),
		disconnect: oc.route({ method: "DELETE", path: "/v1/sandboxes/boxd/connect", inputStructure: "detailed", description: BOXD_CONNECT_DELETE_DOC })
			.input(z.object({ body: BoxdDisconnectBody.optional() })).output(BoxdConnectState),
		putKey: oc.route({ method: "PUT", path: "/v1/sandboxes/boxd/key", inputStructure: "detailed", description: BOXD_KEY_DOC })
			.input(z.object({ body: BoxdKeyBody })).output(BoxdConnectState),
		action: oc.route({ method: "POST", path: "/v1/sandboxes/{name}/resources/{id}/actions/{action}", inputStructure: "detailed", description: ACTION_DOC })
			.input(z.object({ params: z.object({ name: z.string(), id: z.string(), action: z.string().describe("delete") }), headers: IdempotencyHeaders })).output(ResourceActionResult),
	},
	service: {
		get: oc.route({ method: "GET", path: "/v1/service", description: SERVICE_DOC }).output(ServiceStatus),
	},
	plugins: {
		list: oc.route({ method: "GET", path: "/v1/plugins", description: PLUGINS_DOC }).output(Plugins),
		get: oc.route({ method: "GET", path: "/v1/plugins/{name}", description: PLUGIN_DETAIL_DOC }).input(z.object({ name: PluginName })).output(PluginDetail),
		enable: oc.route({ method: "POST", path: "/v1/plugins/{name}/enable", inputStructure: "detailed", description: PLUGIN_CONTROL_DOC("Run the plugin's lifecycle again from validated (spec §5.4): resolved, loaded, active; for an active plugin, reset a tripped breaker (plugin.resumed). A failed out-of-process plugin (restart_limit) gets a new process.") })
			.input(z.object({ params: z.object({ name: PluginName }), headers: IdempotencyHeaders })).output(PluginSummary),
		disable: oc.route({ method: "POST", path: "/v1/plugins/{name}/disable", inputStructure: "detailed", description: PLUGIN_CONTROL_DOC("Dispose the plugin (spec §5.4: disposing, then disposed with cause disabled); an out-of-process plugin's process gets session.closing, then SIGTERM, then SIGKILL. A built-in can't be (409 `conflict`), except the watchdog, which a person turns on.") })
			.input(z.object({ params: z.object({ name: PluginName }), headers: IdempotencyHeaders })).output(PluginSummary),
		openSession: oc.route({
			method: "POST", path: "/v1/plugins/{name}/sessions", inputStructure: "detailed",
			description: `${PROTOCOL} The handshake (spec §9.3), within connectWithinMs of the start. 409 \`conflict\` for a session id the daemon didn't issue for this start, one already open, or a manifestHash that isn't the loaded plugin.json's; 422 \`invalid\` for a protocol it doesn't speak or hooks that aren't exactly contributes.hooks. Answers the config, the plugin's secrets once, and the deadlines.`,
		}).input(z.object({ params: z.object({ name: PluginName }), body: SessionOpen })).output(SessionOpened),
		hooks: oc.route({
			method: "GET", path: "/v1/plugins/{name}/hooks", inputStructure: "detailed",
			description: `${PROTOCOL} The session's hook calls (spec §9.4), SSE: \`event:\` is the frame (hook.call, hook.dropped, session.closing), \`id:\` its seq, heartbeat comments every 15 s. One stream per session (a second closes the first with session.closing reason replaced). Last-Event-ID resumes: the frames after it again, and the open gate call (same callId); a gap past the 1 000 kept is a hook.dropped. ` +
				"Gate and modify calls come one at a time (the next after this one is answered or its deadline passes); observe calls as they happen, queued while no stream is open (1 000 frames or 4 MB, then the oldest are dropped and counted). Closed for 60 s, the plugin is disconnected: its gate calls fail (denied). 409 `conflict` for a session that isn't this start's, or isn't open.",
		}).input(z.object({ params: z.object({ name: PluginName }), query: z.object({ session: z.string() }), headers: z.object({ "last-event-id": z.string().regex(/^\d+$/).optional() }) }))
			.output(eventIterator(HookFrame)),
		answer: oc.route({
			method: "POST", path: "/v1/plugins/{name}/hooks/{callId}", inputStructure: "detailed", successStatus: 204,
			description: `${PROTOCOL} Answer one gate or modify call (spec §9.4) before its deadline. 204 when it was taken (also for an observe call: no answer is needed, one is taken). 404 \`not_found\` for a call this session wasn't sent; 409 \`conflict\` when it was answered already or its deadline passed (the daemon applied its failure policy: log it and move on), or for another session; 422 \`invalid\` when the result doesn't fit the hook's mode or a modify patch widens (\`message\` says how): the call failed with invalid_result, which a gate denies.`,
		}).input(z.object({ params: z.object({ name: PluginName, callId: z.string() }), body: HookAnswerBody })).output(z.void()),
		emit: oc.route({
			method: "POST", path: "/v1/plugins/{name}/events", inputStructure: "detailed", successStatus: 201,
			description: `${PROTOCOL} ctx.events.emit (spec §9.6): a durable plugin.<name>.<type> event on the daemon stream or a run's. Needs the steer scope (403 \`forbidden\`), a type in contributes.events (403) and an Idempotency-Key (keyed by the plugin, across its restarts: the same key and body answer the first seq). 404 \`not_found\` for a run that doesn't exist; 422 \`invalid\` for text over 500 characters, data over 64 KB or ephemeral.`,
		}).input(z.object({ params: z.object({ name: PluginName }), headers: IdempotencyHeaders, body: EmitBody })).output(z.object({ seq: z.number().int() })),
		storageList: oc.route({ method: "GET", path: "/v1/plugins/{name}/storage", inputStructure: "detailed", description: `${PROTOCOL} ctx.storage.list (spec §8.4, §9.6): its own keys under \`prefix\`, in name order, with their values. The storage is private to the plugin. 404 \`not_found\` for a run that doesn't exist.` })
			.input(z.object({ params: z.object({ name: PluginName }), query: z.object({ prefix: z.string().max(200).optional(), ...StorageQuery }) })).output(z.object({ entries: z.array(StorageEntry) })),
		storageGet: oc.route({ method: "GET", path: "/v1/plugins/{name}/storage/{key}", inputStructure: "detailed", description: `${PROTOCOL} ctx.storage.get. \`key\` keeps its \`/\` as is. 404 \`not_found\` when it is unset.` })
			.input(z.object({ params: z.object({ name: PluginName, key: StorageKeyParam }), query: z.object(StorageQuery) })).output(StorageEntry),
		storagePut: oc.route({ method: "PUT", path: "/v1/plugins/{name}/storage/{key}", inputStructure: "detailed", description: `${PROTOCOL} ctx.storage.put and cas: with \`expect\` (the JSON text of the current value, or null for "unset") a compare-and-swap, whose mismatch is 409 \`conflict\` with \`current\`, the entry now. Values are JSON of at most 64 KB (422 beyond).` })
			.input(z.object({ params: z.object({ name: PluginName, key: StorageKeyParam }), query: z.object(StorageQuery), body: z.object({ value: z.unknown(), expect: z.string().nullable().optional() }) })).output(StorageEntry),
		storageDelete: oc.route({ method: "DELETE", path: "/v1/plugins/{name}/storage/{key}", inputStructure: "detailed", successStatus: 204, description: `${PROTOCOL} ctx.storage.delete; an unset key is 204 too.` })
			.input(z.object({ params: z.object({ name: PluginName, key: StorageKeyParam }), query: z.object(StorageQuery) })).output(z.void()),
	},
	profiles: {
		list: oc.route({ method: "GET", path: "/v1/profiles", description: PROFILES_DOC }).input(ProfilesQuery).output(Profiles),
		get: oc.route({ method: "GET", path: "/v1/profiles/{name}", description: PROFILE_DOC }).input(ProfileQuery).output(ProfileDetail),
		update: oc.route({ method: "PUT", path: "/v1/profiles/{name}", inputStructure: "detailed", description: PROFILE_WRITE_DOC })
			.input(z.object({ params: z.object({ name: ProfileName }), query: z.object({ repo: ProfilesQuery.shape.repo }), headers: IdempotencyHeaders, body: ProfileWriteBody })).output(ProfileWritten),
		work: oc.route({ method: "GET", path: "/v1/profiles/{name}/work", description: PROFILE_WORK_DOC }).input(ProfileWorkQuery).output(ProfileWork),
		persona: oc.route({ method: "GET", path: "/v1/profiles/{name}/persona", description: PROFILE_PERSONA_DOC }).input(ProfileQuery).output(ProfilePersona),
		updatePersona: oc.route({ method: "PUT", path: "/v1/profiles/{name}/persona", inputStructure: "detailed", description: PROFILE_PERSONA_WRITE_DOC })
			.input(z.object({ params: z.object({ name: ProfileName }), query: z.object({ repo: ProfilesQuery.shape.repo }), headers: IdempotencyHeaders, body: ProfilePersonaBody })).output(ProfilePersonaWritten),
		soul: oc.route({ method: "GET", path: "/v1/profiles/{name}/soul", description: SOUL + "Who an agent of the profile is and how it works. Needs the `read` scope. 404 `not_found` for a name that isn't a profile; 422 `invalid` when the profiles can't be read." }).input(ProfileQuery).output(ProfileSoul),
		updateSoul: oc.route({ method: "PUT", path: "/v1/profiles/{name}/soul", inputStructure: "detailed", description: SOUL + "Write it where it is: its SOUL.md, or its profile file's prompt while that hasn't moved; one it takes from another profile, or none, becomes a SOUL.md of its own. A person's words: approved with the write, and new agents get them at once. Agents already started keep theirs. Answers like GET. 409 `conflict` with the current `rev` when it changed since it was read. Audited as profile.changed, without the text." })
			.input(z.object({ params: z.object({ name: ProfileName }), query: z.object({ repo: ProfilesQuery.shape.repo }), headers: IdempotencyHeaders, body: ProfileSoulBody })).output(ProfileSoul),
		approveSoul: oc.route({ method: "POST", path: "/v1/profiles/{name}/soul/approve", inputStructure: "detailed", description: SOUL + "Approve the words its files have now, as they were shown (`rev`). Not its skills or its sandbox. Answers like GET. 409 `conflict` with the current `rev` when it changed since." })
			.input(z.object({ params: z.object({ name: ProfileName }), query: z.object({ repo: ProfilesQuery.shape.repo }), headers: IdempotencyHeaders, body: SoulRevBody })).output(ProfileSoul),
		reads: oc.route({ method: "GET", path: "/v1/profiles/{name}/reads", description: SOUL + "What an agent of the profile reads before its task, in order, with who wrote each part. A thread adds what depends on it (its goal, its branch, its budget)." }).input(ProfileQuery).output(ProfileReads),
	},
	profileSouls: {
		plan: oc.route({ method: "GET", path: "/v1/profile-souls", description: SOUL + "What moving the project's `prompt.append` texts into SOUL.md files would do, file by file. Writes nothing." }).input(ProfilesQuery).output(SoulMovePlan),
		move: oc.route({ method: "POST", path: "/v1/profile-souls", inputStructure: "detailed", description: SOUL + "Do the move as GET showed it (`rev`), and approve the words with it. The words don't change: if any profile would read differently, nothing is moved. Needs the `configure` scope." })
			.input(z.object({ query: z.object({ repo: ProfilesQuery.shape.repo }), headers: IdempotencyHeaders, body: SoulRevBody })).output(SoulMovePlan),
	},
	skills: {
		list: oc.route({ method: "GET", path: "/v1/skills", description: "Skills for the picker. Without `repo`: capcomd's own and the user's. With it (capability skills.project), everything an agent of that project can use: the project's (its .claude, .agents, .codex and .fx skills folders), the user's (the same folders in their home) and their Claude Code plugins', read from disk each time." })
			.input(z.object({ repo: SkillRepo.optional() }).optional()).output(z.array(Skill)),
		read: oc.route({ method: "GET", path: "/v1/skills/text", description: "Capability skills.project. One skill to read: its SKILL.md, or with `file` one of the files it comes with." })
			.input(z.object({ id: z.string().min(1).max(200), repo: SkillRepo.optional(), file: z.string().min(1).max(1024).optional() })).output(SkillText),
		set: oc.route({ method: "POST", path: "/v1/skills", description: "Capability skills.project. Turn a skill off in one project, or on again. Neither the project nor the skill's files change." , inputStructure: "detailed" })
			.input(z.object({ body: z.object({ repo: SkillRepo, id: z.string().min(1).max(200), off: z.boolean() }) })).output(z.object({ ok: z.literal(true) })),
	},
	schemas: {
		list: oc.route({ method: "GET", path: "/v1/schemas", description: "Capability agents.handback_typed. The registered payload schemas (ADR-026 §7), by id." }).output(z.object({ schemas: z.array(PayloadSchema) })),
	},
	events: {
		replay: oc
			.route({ method: "GET", path: "/v1/events", description: "Durable events of one scope after `after` (resume cursor = seq), same envelope as the stream." })
			.input(z.object({ scope: Scope, after: z.coerce.number().int().nonnegative().optional() }))
			.output(z.array(HarnessEvent)),
		wait: oc
			.route({ method: "GET", path: "/v1/events/wait", description: EVENTS_WAIT_DOC })
			.input(EventsQuery)
			.output(EventsPage),
		stream: oc
			.route({ method: "GET", path: "/v1/streams/{scope}/events", inputStructure: "detailed", description: STREAM_DOC })
			.input(z.object({ params: z.object({ scope: Scope }), query: z.object({ feed: z.enum(["lifecycle"]).optional().describe("Run scopes: lifecycle events only"), activity: z.enum(["0", "1"]).optional().describe("Run scopes: 1 adds live, ephemeral agent.activity_changed frames (at most one per agent per second)"), thread: z.enum(["0", "1"]).optional().describe("Run scopes: 1 adds live, ephemeral agent.thread_item_changed frames (a reply being written: about 25 a second)") }), headers: z.object({ "last-event-id": z.string().regex(/^\d+$/).optional() }) }))
			.output(eventIterator(HarnessEvent)),
	},
	approvals: {
		decide: oc
			.route({
				method: "POST", path: "/v1/approvals/{approvalId}/decision", inputStructure: "detailed",
				description: "No prior read needed. `Idempotency-Key` is scoped to the calling client. Same key + same body: 200 with the first result (replay). " +
					"Same key + different body: 409 `idempotency_conflict`. New key on an approval already decided: 409 `already_decided` with the existing `decision` (who, when). " +
					"Capability agents.ask: a question (kind question) is answered: decision answer with `answer` (and `reason`, the answerer's note), or approve to take its recommendation; the answer is a message to the asker, which continues its conversation, and the decision's status is `answered`. A question an agent already answered can still be answered here, and this answer replaces the agent's (a person's answer wins); one a person answered is 409 `already_decided`.",
			})
			.input(z.object({ params: z.object({ approvalId: ApprovalId }), headers: IdempotencyHeaders, body: DecideBody }))
			.output(Decision),
	},
	// Capability files: served natively (src/api/server.ts).
	files: {
		add: oc.route({ method: "POST", path: "/v1/files", successStatus: 201, inputStructure: "detailed", description: SENT_FILES_DOC + "Keep a file for a message or a goal: the request's body is the file's bytes (at most 100 MB, else 413 `invalid`). The same name and bytes answer the same id. One that nothing is sent with is deleted after a day. Needs the steer scope." })
			.input(z.object({ query: z.object({ name: z.string().min(1).max(1024).describe("The file's name") }) })).output(SentFile),
		addLocal: oc.route({ method: "POST", path: "/v1/files/local", successStatus: 201, inputStructure: "detailed", description: SENT_FILES_DOC + "The same for a path on the daemon's machine: a file is copied, a folder is only pointed at (its agent reads it as it is then). 413 `invalid` over 100 MB, 404 `not_found` for a path that isn't there. Needs the configure scope." })
			.input(z.object({ body: z.object({ path: z.string().min(1).max(4096).describe("Absolute") }) })).output(SentFile),
		content: oc.route({ method: "GET", path: "/v1/files/{fileId}/content", description: SENT_FILES_DOC + "Its bytes. Never HTML or SVG: anything but pictures, video, audio and text is a download. 404 for a folder." })
			.input(z.object({ fileId: z.string() })).output(z.string().describe("The file's bytes")),
	},
	// Capability ops.front_door: served natively (src/api/server.ts).
	frontDoor: {
		verify: oc.route({ method: "POST", path: "/v1/runs/{runId}/verifications", inputStructure: "detailed", description: `Start or ask for a verification (\`capcomd verify\`, \`capcomd_verify\`): the checks on the ref put on the target, then every verify.judging judge. Needs the steer scope. ${FRONT_DOC}` })
			.input(z.object({ params: z.object({ runId: z.string() }), body: FrontVerifyBody })).output(FrontOpAnswer),
		merge: oc.route({ method: "POST", path: "/v1/runs/{runId}/merges", inputStructure: "detailed", description: `Start or ask for a merge (\`capcomd merge\`, \`capcomd_merge\`): the verified commit lands past every merge.landing gate. Needs the steer scope. ${FRONT_DOC}` })
			.input(z.object({ params: z.object({ runId: z.string() }), body: FrontMergeBody })).output(FrontOpAnswer),
		decide: oc.route({ method: "POST", path: "/v1/runs/{runId}/merges/{mergeId}/decision", inputStructure: "detailed", description: `Approve or deny a merge waiting for a person (\`capcomd approve <runId> <mrg-…>\`, \`capcomd_approve\`): approval.deciding asks its plugins, then an approved merge lands past merge.landing. Needs the approve scope. While it lands, the same body asked again joins it. ${FRONT_DOC}` })
			.input(z.object({ params: z.object({ runId: z.string(), mergeId: z.string().regex(/^mrg-[A-Za-z0-9]+$/) }), body: FrontDecisionBody })).output(FrontOpAnswer),
	},
};
