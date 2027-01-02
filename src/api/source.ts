// Where the harness.v1 server reads from. The server only speaks this interface: the Rivet-backed source reads the
// scope actors (src/primitives/ops.ts); tests use memorySource so tests/api stays fast and engine-free.
import type { SentFile } from "../files/store";
import type { AskedPart } from "../../packages/agent-thread/src/ask";
import { HARNESS_MODELS } from "../config/models";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { BoardPage } from "./contract";
import type { Agent, AgentStatus, Attachment, BrainProposal, BrainProposalOutcome, BrainProposals, BrainProposalsSent, Decision, Environment, Feed, FolderActionResult, GoalPullRequestResult, GoalView, Login, Message, ProfileWork, Profiles, Project, Run, RunOptions, ServiceStatus, Skill, Span, ThreadItem, TranscriptItem } from "./contract";
import type { Principal } from "../../packages/plugin/src/shapes";
import type { QuestionFile } from "../actors/questions";
import type { FilePatch, WorkspaceFile } from "./run-files";
import type { PersonaLookup, PersonaUpdate, ProfileLookup, ProfileUpdate } from "./profiles";
import { feed, type FeedRow } from "./feed";
import { profileWork, workResult, type WorkRow } from "./profile-work";
import { dottedType, isoTs, type HarnessEvent } from "./envelope";
import { describeEvent } from "./describe";
import { runTitle } from "./run-title";
import type { ApprovalDiff, RunRepo } from "./run-files";
import type { AttachedSkill } from "../agents/skills";
import type { ListedProvider } from "../providers/registry";
import { ENV_PROVIDERS, LISTED_PROVIDERS, LOGIN_PROVIDERS } from "../providers/registry";
import { sandboxSurface, type ActionOutcome, type MachineOwner, type RecordedMachine, type ResourceDetail, type ResourcePage, type SandboxDetail, type SandboxSummary, type SettingsOutcome, type SettingsPatch, type SurfaceDeps } from "./sandboxes";
import type { VmInfo } from "../providers/sandbox";
import { memorySettingsStore, type SettingsStore } from "../providers/settings";
import { inspectProject, knownProjects, projectBranches, type KnownProject, setUpProject, type BranchLister, type ProjectBranchesQuery, type ProjectBranchesResult, type ProjectDeps, type ProjectInspection, type ProjectSetupInput, type SetupOutcome } from "./projects";
import { openFolder, type FolderOutcome } from "./folder-projects";
import { initGit, publishOptions, publishProject, type GitInitOutcome, type OptionsOutcome, type PublishInput, type PublishOutcome } from "./project-git";
import { applyTitle, normalizeTitle, shownTitle, type TitleState } from "../primitives/agent-title";
import { servedProposal, type StoredProposal } from "../actors/questions";

export type RawEvent = { seq: number; at: number; type: string; agentId: string | null; data: Record<string, unknown>;
	/** A plugin's own event (plugin.<name>.<event>) only: the entity it named and its own sentence. */
	entity?: string; text?: string };
export type PendingApproval = { approvalId: string; kind: "merge" | "question" | "profile"; status: "pending"; question: string; requestedBy: { agentId: string | null; runId: string }; subject: Record<string, unknown>; expiresAt: null; requestedAt?: string | null };
type O<T extends z.ZodType> = z.infer<T>;

/** runs.create input after validation (goal trimmed). */
export type CreateRunInput = { goal: string; /** Capability files: given with the goal. */ files?: SentFile[]; /** Skills picked for the goal, by name or id. */ skills?: string[]; repo?: string; profile?: string; targetBranch?: string; driver?: "claude" | "codex" | "fx"; effort?: string; sandbox?: ListedProvider;
	/** Capability runs.options.models: the planner's model, one of its driver's `models`. */
	model?: string;
	/** Capability runs.planner: the profile that plans the run (`capcomd run --planner`), one of run-options' `planners`. */
	planner?: string;
	/** Capability runs.goal_branch: the base the goal branch is cut from, and its name (false: no goal branch). */
	base?: string; goalBranch?: string | false;
	/** Capability runs.fork: the conversation its planner starts with (`capcomd run --fork`). */
	fork?: { runId: string; agentId?: string };
	/** Whom of the team the goal is written to (`capcomd run --tag`). */
	tag?: string[];
	/** Capability plugins.config: the run's per-run plugin settings, already checked (src/plugins/run-config.ts). */
	plugins?: Record<string, Record<string, unknown>> };
/** A run that can't be started as asked (bad repo, no repository, refused by `capcomd run`): 422 with this message,
 *  and the body field it's about when there is one (base, goalBranch). */
export class CreateRunError extends Error {
	constructor(message: string, readonly field?: string) { super(message); }
}
/** PUT/DELETE …/title (capability agents.title): Agent.title after it, or why the title was refused (422). */
export type TitleOutcome = { ok: true; title: string | null; titleSource: O<typeof Agent>["titleSource"] | null; changed: boolean } | { ok: false; message: string };
/** A goal-branch action's outcome (POST …/pull-request, …/keep-branch): the body, or a refusal with its status. */
export type GoalOutcome<T> = { ok: true; body: T } | { ok: false; status: 404 | 409 | 422; code: "not_found" | "conflict" | "stopped" | "invalid"; message: string };
/** POST …/brain-proposals/send (capability context.brain_proposals): every proposal sent, or a refusal with its status
 *  (503 with each proposal's outcome when one or more couldn't be sent). */
export type BrainSendOutcome = { ok: true; body: O<typeof BrainProposalsSent> } | { ok: false; status: 404 | 503; code: "not_found" | "unavailable"; message: string; sent?: O<typeof BrainProposalOutcome>[] };
/** What a send of a run's brain proposals answers (src/context/brain-proposals.ts `sendBrainProposals`'s list). */
export function brainSendOutcome(runId: string, actor: string, sent: O<typeof BrainProposalOutcome>[]): BrainSendOutcome {
	const failed = sent.filter((x) => !x.ok);
	if (!failed.length) return { ok: true, body: { runId, actor, sent } };
	return { ok: false, status: 503, code: "unavailable", message: `${failed.length} of ${sent.length} proposals to a brain couldn't be sent: ${failed.map((x) => `${x.id}: ${x.error ?? "failed"}`).join("; ").slice(0, 1000)}. Those sent stay sent: send again for the rest.`, sent };
}

/** A project groups runs on one repository: its id is derived from the run's repository (CAPCOMD_REPO). */
export const projectIdOf = (repo: string | null) => (repo ? `prj-${createHash("sha256").update(repo).digest("hex").slice(0, 12)}` : null);

/** A message the daemon refused for the run's or the request's state (POST …/messages). */
export class SendRefused extends Error {
	constructor(readonly status: 409 | 422, readonly code: "archived" | "conflict" | "invalid", message: string, readonly field?: string) { super(message); }
}
/** POST /v1/runs/{runId}/archive|restore. */
export type ArchiveOutcome = { ok: true; changed: boolean } | { ok: false; status: 404 | 409; code: "not_found" | "conflict"; message: string };

export interface HarnessSource {
	version: string;
	runs(): Promise<O<typeof Run>[]>;
	/** One run, without reading the others. */
	run?(runId: string): Promise<O<typeof Run> | null>;
	projects(): Promise<O<typeof Project>[]>;
	board(runId: string, since: number, next?: "decision"): Promise<O<typeof BoardPage> | null>;
	agents(runId: string): Promise<O<typeof Agent>[] | null>;
	/** Durable events of a run scope after `after` (legacy names; the server maps them to envelopes). */
	events(runId: string, after: number): Promise<RawEvent[]>;
	/**
	 * Capability events.wait's push: `onAppend` is called after the run scope appends a durable event (committed: a read
	 * then sees it), and whenever the feed (re)connects, since an append then may not have reached it. Only a "look now":
	 * the waiter still reads the log after its cursor. The answer unsubscribes; null (or no hook) when this source can't
	 * push, and the wait polls. Called only for a run that exists.
	 */
	subscribeEvents?(runId: string, onAppend: () => void): (() => void) | null;
	transcript(runId: string, agentId: string, after: number, limit: number): Promise<O<typeof TranscriptItem>[] | null>;
	attachment(runId: string, id: string): Promise<O<typeof Attachment> | null>;
	/** An agent's thread items after `after` (seq), in write order; null when the run or agent is unknown. Its
	 *  bookkeeping (items marked `internal`, ADR-026 §7) only with `internal`. */
	thread(runId: string, agentId: string, after: number, limit: number, internal?: boolean): Promise<O<typeof ThreadItem>[] | null>;
	/** An agent's items placed before `before` (an `order`; null: the newest), newest first, at most `limit`; null when
	 * the run or agent is unknown. */
	threadBefore(runId: string, agentId: string, before: number | null, limit: number, internal?: boolean): Promise<O<typeof ThreadItem>[] | null>;
	/** The whole run's thread writes after `after` (live frames). */
	threadAfter(runId: string, after: number, limit: number): Promise<O<typeof ThreadItem>[]>;
	/** The run's newest thread write (0 when none). */
	threadHead(runId: string): Promise<number>;
	/** An attachment's bytes and media type. */
	attachmentContent(runId: string, id: string): Promise<{ mime: string; bytes: Uint8Array } | null>;
	/** A file of an agent's latest work (path already normalized); null when the run or agent is unknown. */
	workspaceFile(runId: string, agentId: string, path: string): Promise<WorkspaceFile | null>;
	trace(runId: string): Promise<O<typeof Span>[]>;
	/** GET /v1/skills: with a project's folder, everything an agent there can use. */
	skills(repo?: string): Promise<O<typeof Skill>[]>;
	/**
	 * GET /v1/run-options: drivers and sandboxes a new run may use, and whether each is available now; with `repo`, for a
	 * run of that project (throws CreateRunError, a 422, when it isn't one).
	 */
	runOptions(repo?: string): Promise<O<typeof RunOptions>>;
	/** GET /v1/profiles: every agent profile a run can use; with `repo`, a run of that project (throws CreateRunError, a
	 *  422, when it isn't one). */
	profiles(repo?: string): Promise<O<typeof Profiles>>;
	/** GET /v1/profiles/{name}: one profile as rows (capability profiles.edit); `repo` as profiles(). */
	profile(name: string, repo?: string): Promise<ProfileLookup>;
	/** PUT /v1/profiles/{name}: change it in its own file; the event to record when something changed. */
	updateProfile(name: string, repo: string | undefined, body: { values: Record<string, string | null>; rev: string }): Promise<ProfileUpdate>;
	/** GET /v1/feed (capability feed): what every thread is doing or came back with. */
	feed(): Promise<O<typeof Feed>>;
	/** GET /v1/profiles/{name}/work (capability profiles.work): its newest agents, with `repo` in that project's runs
	 *  only (throws CreateRunError, a 422, when it isn't a project). */
	profileWork(name: string, repo: string | undefined, limit: number): Promise<O<typeof ProfileWork>>;
	/** GET /v1/profiles/{name}/persona (capability profiles.persona): its persona's text; `repo` as profiles(). */
	persona(name: string, repo?: string): Promise<PersonaLookup>;
	/** PUT /v1/profiles/{name}/persona: write it in the profile's own directory; the event to record when it changed. */
	updatePersona(name: string, repo: string | undefined, body: { text: string; rev: string }): Promise<PersonaUpdate>;
	/** Capability profiles.soul (src/api/souls.ts); `by`: the person's client. */
	souls: {
		get(name: string, repo?: string): ReturnType<typeof import("./souls").soulFor>;
		update(name: string, repo: string | undefined, body: { text: string; rev: string }, by: string): ReturnType<typeof import("./souls").updateSoulFor>;
		approve(name: string, repo: string | undefined, body: { rev: string }, by: string): ReturnType<typeof import("./souls").approveSoulFor>;
		reads(name: string, repo?: string): ReturnType<typeof import("./souls").readsFor>;
		plan(repo?: string): ReturnType<typeof import("./souls").soulMoveFor>;
		move(repo: string | undefined, body: { rev: string }, by: string): ReturnType<typeof import("./souls").moveSoulsFor>;
		agent(runId: string, agentId: string, repo?: string): Promise<O<typeof import("./contract").AgentSoul> | null>;
	};
	/** GET /v1/logins: claude then codex, each in docker then boxd; with `provider`, that AI's only (fx's only so).
	 *  Local state only; never a credential. */
	logins(provider?: O<typeof Login>["provider"]): Promise<O<typeof Login>[]>;
	/** GET /v1/environments: docker then boxd. */
	environments(): Promise<O<typeof Environment>[]>;
	/** GET /v1/service. */
	service(): Promise<O<typeof ServiceStatus>>;
	/** GET /v1/sandboxes: every listed place's descriptor, availability and whether it's the default. Local only. */
	sandboxes(): Promise<SandboxSummary[]>;
	/** GET /v1/sandboxes/{name}: null when it isn't a listed place. Local only. */
	sandbox(name: string): Promise<SandboxDetail | null>;
	/** PATCH /v1/sandboxes/{name}/settings: checks and stores a change (the user config); never a provider call. */
	updateSandboxSettings(name: string, patch: SettingsPatch): Promise<SettingsOutcome>;
	/** GET /v1/sandboxes/{name}/resources: one page; null when it isn't a listed place. */
	sandboxResources(name: string, page: { limit?: number; cursor?: string }): Promise<ResourcePage | null>;
	/** GET /v1/sandboxes/{name}/resources/{id}: null when capcomd doesn't list it there. */
	sandboxResource(name: string, id: string): Promise<ResourceDetail | null>;
	/** POST /v1/sandboxes/{name}/resources/{id}/actions/{action} (delete): `by` is client:<id>. */
	sandboxAction(name: string, id: string, action: string, by: string): Promise<ActionOutcome>;
	approvals(runId: string): Promise<PendingApproval[]>;
	/** Locate an approval: its run, and the decision when already decided. */
	approval(approvalId: string): Promise<{ runId: string; pending: boolean; decision?: Record<string, unknown> | null } | null>;
	/** Capability agents.ask: a question's approval is answered (`answer`, or with approve its recommendation; `reason` is the
	 *  answerer's note), and resolves with the answer as recorded. */
	decide(approvalId: string, approve: boolean, by: string, reason?: string, answer?: string): Promise<{ answer: string; recommended: boolean } | void>;
	/** Capability profiles.propose: create (Create, where `place` says, with the user's `profile` changes) or decline
	 *  (Decline, `note` for its proposer) a profile proposal. Absent: the daemon has no proposals. */
	decideProposal?(approvalId: string, o: { create: boolean; by: string; note?: string | null; place?: "project" | "user"; profile?: { name?: string; values?: Record<string, string | null>; persona?: string | null } }): Promise<ProposalOutcome>;
	/** Start a run, detached; resolves once it is started (not finished). Throws CreateRunError for a 422. */
	createRun(input: CreateRunInput): Promise<O<typeof Run>>;
	/** The run's repository and target branch (GET /v1/runs/{runId}/files); null when the run has none. */
	repo(runId: string): Promise<RunRepo | null>;
	/** One skill's SKILL.md by name (what `skills` lists); null when there is none. */
	skill(name: string, at?: { runId?: string; repo?: string }): Promise<AttachedSkill | null>;
	/**
	 * Pause, resume or cancel the run's agents (`by`: client:<id>), or with `agentId` that agent and its descendants.
	 * `noop` explains why nothing changed (→ 409 conflict).
	 */
	control(runId: string, action: RunAction, by: string, agentId?: string): Promise<ControlResult>;
	/** Send `to` a message from the operator, with skills to read with it; idempotent by `key`. ADR-026 §1: an idle agent
	 *  continues with it (`continued`); `turn` (capability agents.messages.model) is the model/effort of its next turn.
	 *  Throws SendRefused when the run is archived (409 archived) or the scope refuses the change (422 invalid). */
	/** The user wrote to people of the team in the run's planner's thread (capability agents.messages.tag). */
	writeTo?(runId: string, tag: string[], body: string, key: string, skills?: AttachedSkill[], files?: SentFile[]): Promise<{ seq: number }>;
	send(runId: string, to: string, body: string, key: string, skills?: AttachedSkill[], turn?: { provider?: string | null; model: string | null; effort: string | null }, files?: SentFile[]): Promise<{ seq: number; note: string | null; continued?: boolean }>;
	/** Capability runs.archive: archive the run (read-only until restored; refused while an agent works) or restore it. */
	archive(runId: string, by: string): Promise<ArchiveOutcome>;
	restore(runId: string, by: string): Promise<ArchiveOutcome>;
	/** GET /v1/projects/inspect (capability projects.setup): a folder's facts and what blocks setting it up. Writes nothing. */
	inspectProject(path: string): Promise<ProjectInspection>;
	/** GET /v1/projects/known (capability projects.known): capcomd's projects and their checkouts. */
	knownProjects(): Promise<KnownProject[]>;
	/** POST /v1/projects, the body's shape already checked: checks it against the folder, writes the project, lists it. */
	setUpProject(input: ProjectSetupInput): Promise<SetupOutcome>;
	/** POST /v1/projects/git-init (capability projects.git): `git init -b main` in a folder that isn't a checkout. */
	initGit(path: string): Promise<GitInitOutcome>;
	/** POST /v1/projects/folder (capability projects.folder): open a folder as a project, or make a new one by name. */
	openFolder(input: { path?: string; name?: string; parent?: string; budgetUsd?: number; allow?: string[] }): Promise<FolderOutcome>;
	/** GET /v1/projects/publish-options: accounts, a name and the first commit's files for a checkout without origin. */
	publishOptions(path: string): Promise<OptionsOutcome>;
	/** POST /v1/projects/publish, the body's shape already checked: the first commit if needed, then `gh repo create … --push`. */
	publishProject(input: PublishInput): Promise<PublishOutcome>;
	/** GET /v1/projects/branches (capability runs.goal_branch): the base menu and the suggested goal branch. */
	projectBranches(q: ProjectBranchesQuery): Promise<ProjectBranchesResult>;
	/** GET /v1/runs/{runId}/goal: null for an unknown run or one without a goal branch (404). */
	goal(runId: string): Promise<O<typeof GoalView> | null>;
	/** GET /v1/runs/{runId}/goal/patch: null for an unknown run or one without a goal branch (404). */
	goalPatch(runId: string, path: string, head?: string): Promise<FilePatch | { error: "not_found" | "unavailable"; message: string } | null>;
	/** POST /v1/runs/{runId}/pull-request (`by`: client:<id>; `stopped`: the person agreed to open one for a stopped run). */
	openPullRequest(runId: string, by: string, o?: { stopped?: boolean }): Promise<GoalOutcome<O<typeof GoalPullRequestResult>>>;
	/** POST /v1/runs/{runId}/keep-branch (`by`: client:<id>). */
	keepBranch(runId: string, by: string): Promise<GoalOutcome<{ runId: string; branch: string; base: string; kept: true; changed: boolean }>>;
	/** POST /v1/runs/{runId}/folder (`by`: client:<id>). */
	folderAction(runId: string, o: { action: "add" | "undo"; keepBoth?: boolean; by: string }): Promise<GoalOutcome<O<typeof FolderActionResult>>>;
	/** GET /v1/runs/{runId}/brain-proposals (capability context.brain_proposals): null for an unknown run (404). */
	brainProposals(runId: string): Promise<O<typeof BrainProposals> | null>;
	/** POST …/brain-proposals/send: those not sent yet (one consolidator's with `agentId`), as `by` (the caller: groundray's
	 *  actor human:<client id>). Those sent already stay as they were. */
	sendBrainProposals(runId: string, by: Principal, o?: { agentId?: string }): Promise<BrainSendOutcome>;
	/** PUT …/agents/{agentId}/title (capability agents.title): the user's title; null clears it (DELETE). `key` makes a
	 *  retry safe across restarts. null for an unknown run or agent (404). */
	setAgentTitle(runId: string, agentId: string, title: string | null, key: string): Promise<TitleOutcome | null>;
}
export type RunAction = "pause" | "resume" | "cancel";
export type ControlResult = { changed: string[]; pending: string[]; noop: string | null };

/** Legacy scope event → harness.v1 envelope. entitySeq counts per entity in seq order within what the caller saw. */
export function toEnvelope(runId: string, e: RawEvent, entitySeq: number, projectId: string | null = null): HarnessEvent {
	const type = /^[A-Z]/.test(e.type) ? dottedType(e.type) : e.type;
	return {
		v: 1, id: `evt_${runId}_${e.seq}`, scope: runId, seq: e.seq, entity: entityOf(runId, e), entitySeq, type, typeVersion: 1,
		durability: "durable", ts: isoTs(e.at), epochMs: e.at, projectId, runId, agentId: e.agentId, text: e.text ?? describeEvent(type, e.data, e.agentId), data: e.data,
	};
}
/** The envelope's entity: what a plugin's own event names, else the agent, else the run. entitySeq counts by it. */
export const entityOf = (runId: string, e: RawEvent) => e.entity || e.agentId || runId;
export function envelopes(runId: string, evs: RawEvent[], projectId: string | null = null): HarnessEvent[] {
	const n = new Map<string, number>();
	return evs.map((e) => { const k = entityOf(runId, e); const s = (n.get(k) ?? 0) + 1; n.set(k, s); return toEnvelope(runId, e, s, projectId); });
}

/** message.sent events → thread messages. */
export function messagesOf(evs: RawEvent[]): O<typeof Message>[] {
	return evs.filter((e) => e.type === "MESSAGE_SENT" || e.type === "message.sent").map((e) => ({
		seq: Number(e.data.seq), from: e.agentId ?? "operator", to: typeof e.data.to === "string" ? e.data.to : JSON.stringify(e.data.to), at: isoTs(e.at),
		text: (e.data.text as string | null) ?? null, attachment: (e.data.attachment as any) ?? null, ...(e.data.internal === true ? { internal: true as const } : {}), ...(Array.isArray(e.data.files) ? { files: e.data.files as SentFile[] } : {}), ...(Array.isArray(e.data.skills) && e.data.skills.length ? { skills: e.data.skills as string[] } : {}), ...(Array.isArray(e.data.tagged) ? { tagged: e.data.tagged as { agentId: string; name: string }[] } : {}),
	}));
}

/**
 * A parked merge's question and subject. The merge's `ref` is often just the agent's id (`capcomd_merge ref: agt-…`),
 * which made "Merge agt-mvqa… into main?": name the work as the agent's, and give the branch it pushed as the subject's ref.
 */
export function mergeApprovalText(d: { ref?: unknown; branch?: unknown; agentId?: unknown; target?: unknown; diff?: unknown; askedBy?: unknown; heldBy?: unknown }): { question: string; subject: { target: string | null; ref: string | null; askedBy?: string; heldBy?: { plugin: string; reason: string; holdId?: string } } & Partial<ApprovalDiff> } {
	const ref = typeof d.ref === "string" ? d.ref : null, branch = typeof d.branch === "string" ? d.branch : null;
	const target = typeof d.target === "string" ? d.target : null;
	const byAgent = ref !== null && /^agt-/.test(ref);
	const what = byAgent ? "this agent's work" : (ref ?? branch ?? "this work");
	// The files the branch changes, as read when the merge was parked (op data / the park event's `diff`).
	const diff = d.diff && typeof d.diff === "object" && Array.isArray((d.diff as ApprovalDiff).files) ? (d.diff as ApprovalDiff) : null;
	const files = diff ? { files: diff.files, filesTotal: diff.filesTotal, added: diff.added, removed: diff.removed } : {};
	const asker = typeof d.askedBy === "string" ? { askedBy: d.askedBy } : {};
	// A plugin held it (merge.landing): the person approving sees which plugin and why, since approving satisfies that hold.
	const h = d.heldBy as { plugin?: unknown; reason?: unknown; holdId?: unknown } | null | undefined;
	const held = h && typeof h.plugin === "string" && typeof h.reason === "string" ? { plugin: h.plugin, reason: h.reason, ...(typeof h.holdId === "string" ? { holdId: h.holdId } : {}) } : null;
	const question = `Merge ${what} into ${target ?? "the target"}?${held ? ` The ${held.plugin} plugin held it: ${held.reason}` : ""}`;
	return { question, subject: { target, ref: branch ?? ref, ...files, ...asker, ...(held ? { heldBy: held } : {}) } };
}

/** What deciding a proposal came to: the profile created (and the profile.changed event to record), or why not. */
export type ProposalOutcome =
	| { ok: true; profile: { name: string; place: "project" | "user"; edited: boolean } | null; event: { entity: string; text: string; data: Record<string, unknown> } | null }
	| { ok: false; status: 404 | 409 | 422; code: string; message: string; field?: string };

export const approvalIdFor = (runId: string, opId: string) => `apr-${Buffer.from(`${runId}\u0000${opId}`).toString("hex")}`;
/** Capability agents.ask: an approval of kind question (its id names a qst- question, not an op). */
export const isQuestionApproval = (id: string) => parseApprovalId(id)?.opId.startsWith("qst-") ?? false;
/** Capability profiles.propose: an approval of kind profile (its id names a prp- proposal). */
export const isProposalApproval = (id: string) => parseApprovalId(id)?.opId.startsWith("prp-") ?? false;
/** A profile proposal as an approval of kind profile: the question says it in words, `subject.proposal` carries it. */
export function proposalApproval(runId: string, q: { questionId: string; agentId: string; question: string; why: string | null; holds: string | null; askedAt: number; proposal: StoredProposal | null }): PendingApproval {
	return {
		approvalId: approvalIdFor(runId, q.questionId), kind: "profile", status: "pending", question: q.question,
		requestedBy: { agentId: q.agentId, runId }, subject: proposalSubject(q), expiresAt: null, requestedAt: new Date(q.askedAt).toISOString(),
	};
}
export function proposalSubject(q: { questionId: string; why: string | null; holds: string | null; proposal: StoredProposal | null }): Record<string, unknown> {
	return { questionId: q.questionId, ...(q.proposal ? { proposal: servedProposal(q.proposal, q.why, q.holds) } : {}) };
}
/**
 * A question as an approval of kind question (ADR-026 §4): the question is the asker's words; `subject` carries the
 * card: the options with the recommended one first, the reason for it, what waits on it, and who it is asked of.
 */
export function questionApproval(runId: string, q: { questionId: string; agentId: string; to: string | null; question: string; recommend: string; options: string[]; why: string | null; holds: string | null; askedAt: number; passed?: string[]; leads?: Array<string | null>; files?: QuestionFile[]; questions?: AskedPart[] }, waiting: string[] = []): PendingApproval {
	return {
		approvalId: approvalIdFor(runId, q.questionId), kind: "question", status: "pending", question: q.question,
		requestedBy: { agentId: q.agentId, runId }, subject: { ...questionSubject(q), ...(waiting.length ? { waiting } : {}) }, expiresAt: null, requestedAt: new Date(q.askedAt).toISOString(),
	};
}
export function questionSubject(q: { questionId: string; to: string | null; recommend: string; options: string[]; why: string | null; holds: string | null; passed?: string[]; leads?: Array<string | null>; files?: QuestionFile[]; questions?: AskedPart[] }): Record<string, unknown> {
	return { questionId: q.questionId, options: q.options.map((label, i) => ({ label, recommended: i === 0 && !!q.recommend, ...(q.leads?.[i] ? { leads: q.leads[i] } : {}) })), ...(q.questions?.length ? { questions: q.questions } : {}), ...(q.files?.length ? { sources: q.files } : {}), ...(q.recommend ? { recommend: q.recommend } : {}), why: q.why, holds: q.holds, to: q.to, ...(q.passed?.length ? { passedBy: q.passed } : {}) };
}
export function parseApprovalId(id: string): { runId: string; opId: string } | null {
	const m = /^apr-([0-9a-f]+)$/.exec(id);
	if (!m) return null;
	const [runId, opId] = Buffer.from(m[1]!, "hex").toString("utf8").split("\u0000");
	return runId && opId ? { runId, opId } : null;
}

/** A seeded run: its title and titleSource may be left out (the source works them out as the daemon does). */
type SeedRun = Omit<O<typeof Run>, "title" | "titleSource"> & Partial<Pick<O<typeof Run>, "title" | "titleSource">>;
/** In-memory source for tests and fixtures. */
const noPlanner = Object.fromEntries(LISTED_PROVIDERS.map((n) => [n, { available: false, reason: "No planner profile (run capcomd setup)" }]));
export function memorySource(seed: Partial<{
	runs: SeedRun[]; agents: Record<string, O<typeof Agent>[]>; events: Record<string, RawEvent[]>; approvals: Record<string, PendingApproval[]>; repos: Record<string, RunRepo>;
	/** Thread items by run (tests push more as the agent "works"). */
	items: Record<string, O<typeof ThreadItem>[]>;
	attachments: Record<string, Record<string, { mime: string; bytes: Uint8Array }>>;
	files: Record<string, Record<string, Record<string, Uint8Array>>>;
	/** Skills GET /v1/skills lists, with the SKILL.md each sends. */
	skills: Array<O<typeof Skill> & { content: string }>;
	/** What GET /v1/run-options answers (default: both drivers and sandboxes, unavailable). */
	runOptions: O<typeof RunOptions>;
	/** What GET /v1/profiles answers (default: no profiles). */
	profiles: O<typeof Profiles>;
	/** GET /v1/logins, /v1/environments, /v1/service (default: logged out everywhere, no environment, no service). */
	logins: O<typeof Login>[];
	environments: O<typeof Environment>[];
	service: O<typeof ServiceStatus>;
	/** The provider surface's inputs (GET /v1/sandboxes…): provider lists by place, capcomd's machine owners, the
	 *  environment the info rows read. Default: no machines anywhere, and logins from `logins`. */
	machines: Partial<Record<ListedProvider, VmInfo[] | (() => Promise<VmInfo[]>)>>;
	owners: MachineOwner[] | (() => Promise<MachineOwner[]>);
	/** This capcomd's machines ledger (the machines it made; null: unreadable). Default: every machine of the lists
	 *  given as arrays, as if this capcomd made them all. */
	recorded: RecordedMachine[] | null | (() => Promise<RecordedMachine[] | null>);
	surface: Partial<SurfaceDeps>;
	/** Provider settings (PATCH /v1/sandboxes/{name}/settings writes here). Default: empty, in memory. */
	settings: SettingsStore;
	/** An orphan's Delete (`provider.destroy`). Default: records it in `destroyed` and drops the machine from `machines`. */
	destroy: (name: ListedProvider, vmId: string) => Promise<void>;
	/** Project setup (GET /v1/projects/inspect, POST /v1/projects) reads and writes real folders: the environment whose
	 *  CAPCOMD_HOME holds the project list (default process.env; CAPCOMD_GH_CLI in it names the gh that publishes), whether
	 *  `gh` is logged in (default no), the logins (default `logins`). */
	projects: Partial<ProjectDeps>;
	/** GET /v1/projects/branches: how the remote is read (default: the checkout's local refs only, no network). */
	listBranches: BranchLister;
	/** Goal branches by run (GET /v1/runs/{runId}/goal). POST …/pull-request opens #1 (then returns it) when
	 *  `openPullRequest.available` and the state isn't working, and pushes run.pr_opened; …/keep-branch pushes run.branch_kept. */
	goals: Record<string, O<typeof GoalView>>;
	/** Brain proposals by run (GET …/brain-proposals). POST …/brain-proposals/send marks those not sent yet as sent by the
	 *  caller (groundray's actor) with fake://pull/1, except the ids in `brainFails`, which fail with their message. */
	brainProposals: Record<string, O<typeof BrainProposal>[]>;
	brainFails: Record<string, string>;
}> = {}): HarnessSource & {
	/** Appends to a run's log (and tells its events.wait subscribers). */
	push(runId: string, e: Omit<RawEvent, "seq">): RawEvent;
	/** Tells a run's events.wait subscribers its log grew (for a test that appends to a seeded log itself). */
	notify(runId: string): void;
	/** events.wait subscribers now listening, in all runs or in one. */
	eventListeners(runId?: string): number;
	decided: Array<{ approvalId: string; approve: boolean; by: string }>; created: CreateRunInput[];
	/** Messages as the agent would get them (skills with their content). */
	delivered: Array<{ runId: string; to: string; seq: number; body: string; skills: AttachedSkill[]; turn?: { provider?: string | null; model: string | null; effort: string | null } }>;
	/** Machines deleted at a provider (an orphan's Delete), in order. */
	destroyed: Array<{ sandbox: string; vmId: string }>;
	/** Brain proposals sent (POST …/brain-proposals/send), in order: each a draft in the brain as `actor`. */
	brainSent: Array<{ runId: string; id: string; actor: string }>;
} {
	const events = seed.events ?? {};
	const approvals = seed.approvals ?? {};
	const runs = seed.runs ?? [];
	const autoTitled = new WeakSet<SeedRun>();
	// Seeded agents without a title get the daemon's (derived from the task, or what PUT …/title set).
	const autoNamed = new WeakSet<O<typeof Agent>>();
	const titleStates = new Map<string, TitleState>();
	const nameAgents = (runId: string, list: O<typeof Agent>[]) => {
		for (const a of list) {
			if (a.title === undefined) autoNamed.add(a);
			if (autoNamed.has(a)) Object.assign(a, shownTitle(titleStates.get(`${runId}\u0000${a.id}`), a.task));
		}
		return list;
	};
	const decided: Array<{ approvalId: string; approve: boolean; by: string }> = [];
	const created: CreateRunInput[] = [];
	const sent = new Map<string, number>(); // message idempotency key → seq
	const delivered: Array<{ runId: string; to: string; seq: number; body: string; skills: AttachedSkill[]; turn?: { provider?: string | null; model: string | null; effort: string | null } }> = [];
	// Capability runs.archive (archived runs), and each continued agent's attempt (ADR-026 §1).
	const archived = new Set<string>();
	const epochs = new Map<string, number>();
	const loginsOf = async (only?: O<typeof Login>["provider"]) => (seed.logins ?? (["claude", "codex", "fx"] as const).flatMap((provider) => LOGIN_PROVIDERS.map((sandbox) => ({ provider, sandbox, loggedIn: false, how: null, detail: null, hostBound: false, boundTo: null, command: `capcomd auth login ${provider} --sandbox ${sandbox}` }))))
		.filter((l) => (only ? l.provider === only : l.provider !== "fx"));
	const driverLoginsOf = async () => (await loginsOf()).filter((l): l is O<typeof Login> & { provider: "claude" | "codex" } => l.provider !== "fx");
	const optionsOf = async () => seed.runOptions ?? {
		drivers: [
			{ provider: "claude" as const, label: "Claude Code", model: null, models: [...HARNESS_MODELS.claude], efforts: ["low", "medium", "high", "xhigh", "max"], effort: null, available: false, reason: "No planner profile (run capcomd setup)", default: false, sandboxes: noPlanner },
			{ provider: "codex" as const, label: "Codex", model: null, models: [...HARNESS_MODELS.codex], efforts: ["minimal", "low", "medium", "high"], effort: "medium", available: false, reason: "No planner profile (run capcomd setup)", default: false, sandboxes: noPlanner },
		],
		sandboxes: [{ name: "docker", label: "Isolated", available: false, reason: "Docker isn't running", default: false }, { name: "boxd", label: "Cloud", available: false, reason: "No boxd API key (run capcomd setup)", default: false }, { name: "host", label: "Local", available: true, reason: null, default: false }],
	};
	const destroyed: Array<{ sandbox: string; vmId: string }> = [];
	const brainSent: Array<{ runId: string; id: string; actor: string }> = [];
	// Set below: Delete on an agent's machine cancels it through this source's own control (agent.cancelled).
	let controlOf: HarnessSource["control"] | null = null;
	const surface = sandboxSurface({
		env: { CAPCOMD_NO_CONFIG: "1" },
		destroy: async (name, vmId) => {
			if (seed.destroy) await seed.destroy(name, vmId);
			destroyed.push({ sandbox: name, vmId });
			const m = seed.machines?.[name];
			if (Array.isArray(m)) m.splice(0, m.length, ...m.filter((v) => v.id !== vmId));
		},
		cancelAgent: async (runId, agentId, by) => ({ changed: (await controlOf!(runId, "cancel", by, agentId)).changed.includes(agentId) }),
		settings: seed.settings ?? memorySettingsStore(),
		logins: driverLoginsOf,
		availability: async (name) => {
			const o = (await optionsOf()).sandboxes.find((x) => x.name === name);
			return { available: o?.available ?? false, reason: o ? o.reason : "unknown", default: o?.default ?? false };
		},
		list: async (name) => { const m = seed.machines?.[name]; return typeof m === "function" ? m() : m ?? []; },
		owners: async () => {
			const owners = typeof seed.owners === "function" ? await seed.owners() : seed.owners ?? [];
			if (seed.recorded !== undefined) return { owners, recorded: typeof seed.recorded === "function" ? await seed.recorded() : seed.recorded };
			// Default: every machine of the lists given as arrays (a list given as a function records nothing).
			const recorded = LISTED_PROVIDERS.flatMap((n) => { const m = seed.machines?.[n]; return Array.isArray(m) ? m.map((r) => ({ sandbox: n as string, name: r.name })) : []; });
			return { owners, recorded };
		},
		...seed.surface,
	});
	// events.wait's push: subscribers by run, told after each append.
	const listeners = new Map<string, Set<() => void>>();
	const notify = (runId: string) => { for (const f of [...(listeners.get(runId) ?? [])]) f(); };
	const push = (runId: string, e: Omit<RawEvent, "seq">) => { const l = (events[runId] ??= []); const r = { ...e, seq: (l.at(-1)?.seq ?? 0) + 1 }; l.push(r); notify(runId); return r; };
	// Agent state changes as the scope actor writes them (a running agent pauses at once here: there is no runner).
	const STEP: Record<RunAction, { from: string[]; to: O<typeof AgentStatus>; type: string; data: (by: string) => Record<string, unknown>; noop: string }> = {
		pause: { from: ["pending", "running"], to: "paused", type: "AGENT_PAUSED", data: (by) => ({ result: { limit: "paused", by }, until: null }), noop: "no pending or running agent to pause" },
		resume: { from: ["paused"], to: "running", type: "AGENT_RESUMED", data: (by) => ({ epoch: 2, by }), noop: "no paused agent to resume" },
		cancel: { from: ["pending", "running", "paused"], to: "cancelled", type: "AGENT_CANCELLED", data: (by) => ({ reason: `cancelled by ${by}`, by: "run" }), noop: "nothing to cancel: every agent has ended" },
	};
	const control: HarnessSource["control"] = async (runId, action, by, agentId) => {
		const s = STEP[action];
		const out: ControlResult = { changed: [], pending: [], noop: null };
		const all = seed.agents?.[runId] ?? [];
		// With agentId: that agent and its descendants (the scope's preorder: the target first).
		const within = (a: O<typeof Agent> | undefined): boolean => !!a && (a.id === agentId || within(all.find((p) => p.id === a.parent)));
		const order = agentId ? [...all.filter((a) => a.id === agentId), ...all.filter((a) => a.id !== agentId && within(a))] : all;
		for (const a of order) {
			if (!s.from.includes(a.status)) continue;
			(action === "pause" && a.status === "running" ? out.pending : out.changed).push(a.id);
			a.status = s.to;
			push(runId, { at: Date.now(), type: s.type, agentId: a.id, data: s.data(by) });
		}
		if (!out.changed.length && !out.pending.length) out.noop = `${agentId ?? runId}: ${s.noop}`;
		return out;
	};
	controlOf = control;
	const projectDeps: ProjectDeps = { env: process.env, logins: async () => [...(await driverLoginsOf()), ...(await loginsOf("fx"))], ghReady: async () => false, ...seed.projects };
	const goals = seed.goals ?? {};
	// Run.goalBranch follows the seeded goal as it changes (a pull request opened, the branch kept).
	const syncGoal = (runId: string) => {
		const g = goals[runId], r = runs.find((x) => x.id === runId);
		if (g && r) (r as O<typeof Run>).goalBranch = { branch: g.branch, base: g.base, state: g.state, readyAt: g.readyAt, pullRequest: g.pullRequest };
	};
	for (const id of Object.keys(goals)) syncGoal(id);
	const goalRefusal = (g: O<typeof GoalView> | undefined, runId: string) =>
		!g ? { ok: false as const, status: 404 as const, code: "not_found" as const, message: `run ${runId} has no goal branch` }
		: g.state === "working" ? { ok: false as const, status: 409 as const, code: "conflict" as const, message: `the planner is still working on ${g.branch}` } : null;
	return {
		version: "test",
		decided,
		created,
		push,
		notify,
		eventListeners: (runId) => runId === undefined ? [...listeners.values()].reduce((n, l) => n + l.size, 0) : listeners.get(runId)?.size ?? 0,
		subscribeEvents: (runId, onAppend) => {
			// Each call its own subscription, even with the same function: the answer removes only it.
			const f = () => onAppend();
			const set = listeners.get(runId) ?? new Set<() => void>();
			listeners.set(runId, set.add(f));
			return () => { set.delete(f); if (!set.size && listeners.get(runId) === set) listeners.delete(runId); };
		},
		delivered,
		destroyed,
		brainSent,
		control,
		brainProposals: async (runId) => (runs.some((r) => r.id === runId) ? { runId, proposals: structuredClone(seed.brainProposals?.[runId] ?? []) } : null),
		sendBrainProposals: async (runId, by, o) => {
			if (!runs.some((r) => r.id === runId)) return { ok: false, status: 404, code: "not_found", message: `run ${runId} not found` };
			const { actorOf } = await import("../context/groundray-write");
			const actor = actorOf(by);
			const out = (seed.brainProposals?.[runId] ?? []).filter((p) => !o?.agentId || p.agentId === o.agentId).map((p) => {
				const said = { id: p.id, brain: p.brain, title: p.title };
				if (p.sent) return { ...said, ok: true, already: true, item: p.sent.item, where: p.sent.where };
				const fails = seed.brainFails?.[p.id];
				if (fails) { p.error = fails; return { ...said, ok: false, already: false, error: fails }; }
				p.sent = { actor, at: isoTs(Date.now()), item: `urn:uuid:00000000-0000-4000-8000-${String(brainSent.length + 1).padStart(12, "0")}`, where: "fake://pull/1" };
				delete p.error;
				brainSent.push({ runId, id: p.id, actor });
				return { ...said, ok: true, already: false, item: p.sent.item, where: p.sent.where };
			});
			return brainSendOutcome(runId, actor, out);
		},
		send: async (runId, to, body, key, skills = [], turn, files) => {
			const prior = sent.get(key);
			if (prior !== undefined) return { seq: prior, note: null };
			if (archived.has(runId)) throw new SendRefused(409, "archived", `run ${runId} is archived · restore to continue`);
			const seq = messagesOf(events[runId] ?? []).reduce((m, x) => Math.max(m, x.seq), 0) + 1;
			push(runId, { at: Date.now(), type: "MESSAGE_SENT", agentId: "operator", data: { to, seq, bytes: Buffer.byteLength(body), text: body, attachment: null, skills: skills.map((x) => x.name), ...(files?.length ? { files } : {}) } });
			delivered.push({ runId, to, seq, body, skills, ...(turn ? { turn } : {}), ...(files?.length ? { files } : {}) });
			sent.set(key, seq);
			// ADR-026 §1, as the scope does it: an idle agent continues with the message as its next turn.
			const a = (seed.agents?.[runId] ?? []).find((x) => x.id === to);
			if (a && ["done", "failed", "cancelled"].includes(a.status)) {
				const from = a.status;
				a.status = "running";
				const epoch = (epochs.get(`${runId}\u0000${to}`) ?? 1) + 1;
				epochs.set(`${runId}\u0000${to}`, epoch);
				push(runId, { at: Date.now(), type: "AGENT_CONTINUED", agentId: to, data: { epoch, from, by: "operator", messageSeq: seq } });
				return { seq, note: `${to} was idle: this message is its next turn (it continues the same thread, on its parked machine if it has one, else a fresh one)`, continued: true };
			}
			return { seq, note: null };
		},
		archive: async (runId, by) => {
			if (!runs.some((r) => r.id === runId)) return { ok: false, status: 404, code: "not_found", message: `run ${runId} not found` };
			if (archived.has(runId)) return { ok: true, changed: false };
			const live = (seed.agents?.[runId] ?? []).filter((a) => !["done", "failed", "cancelled", "handed-off"].includes(a.status));
			if (live.length) return { ok: false, status: 409, code: "conflict", message: `${live.length === 1 ? `agent ${live[0]!.id} is` : `${live.length} agents are`} still working: stop the run before archiving it` };
			archived.add(runId);
			push(runId, { at: Date.now(), type: "RUN_ARCHIVED", agentId: null, data: { by } });
			return { ok: true, changed: true };
		},
		restore: async (runId, by) => {
			if (!runs.some((r) => r.id === runId)) return { ok: false, status: 404, code: "not_found", message: `run ${runId} not found` };
			if (!archived.delete(runId)) return { ok: true, changed: false };
			push(runId, { at: Date.now(), type: "RUN_RESTORED", agentId: null, data: { by } });
			return { ok: true, changed: true };
		},
		// A seeded run without a title gets the daemon's, from its label, goal and agents as they are now. The list itself is
		// returned (tests add and remove runs through it).
		runs: async () => {
			for (const r of runs) {
				if (r.title === undefined) autoTitled.add(r);
				if (autoTitled.has(r)) Object.assign(r, runTitle({ label: r.label, goal: r.goal, agents: seed.agents?.[r.id] }));
				// Capability runs.archive: set only on an archived run.
				if (archived.has(r.id)) (r as O<typeof Run>).archived = true; else delete (r as O<typeof Run>).archived;
			}
			return runs as O<typeof Run>[];
		},
		projects: async () => [],
		board: async (r, since) => seed.runs?.some((x) => x.id === r) ? { tasks: [], cursor: since, more: false } : null,
		agents: async (r) => (seed.agents?.[r] ? nameAgents(r, seed.agents[r]) : seed.runs?.some((x) => x.id === r) ? [] : null),
		events: async (r, after) => (events[r] ?? []).filter((e) => e.seq > after),
		transcript: async () => [],
		attachment: async (r, id) => { const a = seed.attachments?.[r]?.[id]; return a ? { attachment: { id, bytes: a.bytes.length, sha256: "0".repeat(64), mediaType: a.mime }, text: Buffer.from(a.bytes).toString(a.mime.startsWith("text/") ? "utf8" : "base64"), encoding: a.mime.startsWith("text/") ? "utf8" as const : "base64" as const } : null; },
		thread: async (r, agentId, after, limit, internal) => {
			if (!seed.agents?.[r]?.some((a) => a.id === agentId)) return null;
			return (seed.items?.[r] ?? []).filter((i) => i.agentId === agentId && i.seq > after && (internal || !i.internal)).sort((a, b) => a.seq - b.seq).slice(0, limit);
		},
		threadBefore: async (r, agentId, before, limit, internal) => {
			if (!seed.agents?.[r]?.some((a) => a.id === agentId)) return null;
			return (seed.items?.[r] ?? []).filter((i) => i.agentId === agentId && (before === null || i.order < before) && (internal || !i.internal)).sort((a, b) => b.order - a.order).slice(0, limit);
		},
		threadAfter: async (r, after, limit) => (seed.items?.[r] ?? []).filter((i) => i.seq > after).sort((a, b) => a.seq - b.seq).slice(0, limit),
		threadHead: async (r) => Math.max(0, ...(seed.items?.[r] ?? []).map((i) => i.seq)),
		attachmentContent: async (r, id) => seed.attachments?.[r]?.[id] ?? null,
		workspaceFile: async (r, agentId, path) => {
			if (!seed.agents?.[r]?.some((a) => a.id === agentId)) return null;
			const b = seed.files?.[r]?.[agentId]?.[path];
			return b ? { bytes: b, path, sha: "0".repeat(40) } : { error: "not_found", message: `${path} is not in the agent's latest work` };
		},
		trace: async () => [],
		skills: async () => (seed.skills ?? []).map(({ content: _, ...s }) => s),
		runOptions: optionsOf,
		profiles: async () => seed.profiles ?? { file: "/nonexistent/.capcomd/agents.json", layers: [], default: null, profiles: [], warnings: [], error: null },
		profile: async (name) => ({ ok: false, status: 404, code: "not_found", message: `profile "${name}" not found` }),
		updateProfile: async (name) => ({ ok: false, status: 404, code: "not_found", message: `profile "${name}" not found` }),
		feed: async () => feed(runs.map((r) => r.id), async (runId) => (seed.agents?.[runId] ?? []).map((a): FeedRow => {
			const at = Date.parse(a.updatedAt ?? "") || 0;
			return { agentId: a.id, parent: a.parent ?? null, profile: a.profile ?? null, avatarSeed: a.avatarSeed ?? null, avatarParts: a.avatarParts ?? null, status: a.status, titleState: null, taskHead: a.task ?? "", notice: null, waiting: false, asked: !!a.asked, result: (a.result ?? null) as any, createdAt: Date.parse(a.createdAt ?? "") || at, updatedAt: at, endedAt: null };
		})),
		// Capability profiles.work over the seeded runs (`repo`: the run's repo) and agents, as the scopes answer it.
		profileWork: async (name, repo, limit) => profileWork(name, runs.filter((r) => repo === undefined || r.repo === repo).map((r) => ({ runId: r.id, repo: r.repo })), async (runId, profile, n) =>
			(seed.agents?.[runId] ?? []).filter((a) => a.profile === profile).map((a): WorkRow => {
				const at = Date.parse(a.updatedAt ?? "") || 0;
				return { agentId: a.id, status: a.status, titleState: null, taskHead: a.task ?? "", title: a.title ?? null, ...workResult(a.result), updatedAt: at, endedAt: ["done", "failed", "cancelled"].includes(a.status) ? at : null };
			}).sort((x, y) => y.updatedAt - x.updatedAt).slice(0, n), limit),
		persona: async (name) => ({ ok: false, status: 404, code: "not_found", message: `profile "${name}" not found` }),
		updatePersona: async (name) => ({ ok: false, status: 404, code: "not_found", message: `profile "${name}" not found` }),
		souls: { ...soulsFrom(), agent: async () => null },
		logins: loginsOf,
		...surface,
		environments: async () => seed.environments ?? ENV_PROVIDERS.map((sandbox) => ({ sandbox, status: "missing" as const, name: null, versions: {}, builtAt: null, command: `capcomd env build --sandbox ${sandbox}` })),
		service: async () => seed.service ?? { installed: false, loaded: false, installCommand: "capcomd service install", uninstallCommand: "capcomd service uninstall" },
		skill: async (name) => { const s = seed.skills?.find((x) => x.name === name); return s ? { name: s.name, content: s.content } : null; },
		approvals: async (r) => (approvals[r] ?? []).filter((a) => !decided.some((d) => d.approvalId === a.approvalId)),
		approval: async (id) => {
			for (const [runId, l] of Object.entries(approvals)) if (l.some((a) => a.approvalId === id)) return { runId, pending: !decided.some((d) => d.approvalId === id) };
			return null;
		},
		decide: async (approvalId, approve, by) => { decided.push({ approvalId, approve, by }); },
		createRun: async (input) => {
			created.push(input);
			const repo = input.repo ?? "/default-repo";
			const run = { id: `run-mem-${created.length}`, projectId: projectIdOf(repo), label: input.goal, state: "starting", goal: input.goal, ...runTitle({ label: input.goal, goal: input.goal, skills: input.skills }), repo, createdAt: isoTs(Date.now()) };
			runs.push(run);
			return run;
		},
		repo: async (r) => seed.repos?.[r] ?? null,
		inspectProject: (path) => inspectProject(path, projectDeps),
		knownProjects: async () => knownProjects(projectDeps),
		setUpProject: (input) => setUpProject(input, projectDeps),
		initGit: (path) => initGit(path, projectDeps),
		openFolder: (input) => openFolder(input, projectDeps, (p) => inspectProject(p, projectDeps)),
		publishOptions: (path) => publishOptions(path, projectDeps),
		publishProject: (input) => publishProject(input, projectDeps),
		projectBranches: (q) => projectBranches(q, { ...projectDeps, listBranches: seed.listBranches ?? (async (o) => ({ ...(o.local?.() ?? { defaultBranch: null, branches: [] }), source: "local" as const, note: "memory source: local refs only" })) }),
		goal: async (runId) => goals[runId] ?? null,
		goalPatch: async () => null,
		folderAction: async (runId) => goalRefusal(goals[runId], runId) ?? { ok: false, status: 409, code: "conflict", message: "this project isn't a folder" },
		openPullRequest: async (runId, by, o) => {
			const g = goals[runId];
			const no = goalRefusal(g, runId);
			if (no) return no;
			if (g!.pullRequest) return { ok: true, body: { runId, branch: g!.branch, base: g!.base, created: false, pullRequest: { ...g!.pullRequest, state: "open" } } };
			if (!g!.openPullRequest.available) return { ok: false, status: 409, code: "conflict", message: g!.openPullRequest.reason ?? "a pull request can't be opened" };
			if (g!.state === "stopped" && !o?.stopped) return { ok: false, status: 409, code: "stopped", message: g!.openPullRequest.confirm ?? `The planner stopped before it finished: open a pull request from ${g!.branch} with what landed?` };
			g!.pullRequest = { number: 1, url: g!.openPullRequest.repo ? `https://github.com/${g!.openPullRequest.repo}/pull/1` : null };
			g!.state = "pr_opened"; g!.decision = { choice: "pull_request", by, at: isoTs(Date.now()) };
			push(runId, { at: Date.now(), type: "RUN_PR_OPENED", agentId: null, data: { branch: g!.branch, base: g!.base, number: 1, url: g!.pullRequest.url, by } });
			syncGoal(runId);
			return { ok: true, body: { runId, branch: g!.branch, base: g!.base, created: true, pullRequest: { ...g!.pullRequest, state: "open" } } };
		},
		setAgentTitle: async (runId, agentId, title, _key) => {
			const a = seed.agents?.[runId]?.find((x) => x.id === agentId);
			if (!a) return null;
			let t: string | null = null;
			if (title !== null) { const n = normalizeTitle(title); if (!n.ok) return { ok: false, message: n.error }; t = n.title; }
			autoNamed.add(a);
			const k = `${runId}\u0000${agentId}`;
			const ch = applyTitle(titleStates.get(k), a.task, { title: t, by: "user", setBy: "user", now: Date.now() });
			if (ch.changed) {
				titleStates.set(k, ch.next);
				push(runId, { at: Date.now(), type: "AGENT_TITLED", agentId, data: { agentId, title: t ?? ch.title, by: t === null ? "cleared" : "user", setBy: "user", shown: ch.shown, titleSource: ch.titleSource } });
			}
			nameAgents(runId, [a]);
			return { ok: true, title: ch.title, titleSource: ch.titleSource, changed: ch.changed };
		},
		keepBranch: async (runId, by) => {
			const g = goals[runId];
			const no = goalRefusal(g, runId);
			if (no) return no;
			if (g!.pullRequest) return { ok: false, status: 409, code: "conflict", message: `a pull request (#${g!.pullRequest.number}) is open from ${g!.branch}: there's nothing to keep` };
			const changed = g!.state !== "kept";
			if (changed) {
				g!.state = "kept"; g!.decision = { choice: "keep", by, at: isoTs(Date.now()) };
				push(runId, { at: Date.now(), type: "RUN_BRANCH_KEPT", agentId: null, data: { branch: g!.branch, base: g!.base, by } });
				syncGoal(runId);
			}
			return { ok: true, body: { runId, branch: g!.branch, base: g!.base, kept: true, changed } };
		},
	};
}
export type { Decision };

/** Capability profiles.soul over the files of this machine. */
export const soulsFrom = (): Omit<HarnessSource["souls"], "agent"> => ({
	get: async (name, repo) => (await import("./souls")).soulFor(name, repo),
	update: async (name, repo, body, by) => (await import("./souls")).updateSoulFor(name, repo, body, by),
	approve: async (name, repo, body, by) => (await import("./souls")).approveSoulFor(name, repo, body, by),
	reads: async (name, repo) => (await import("./souls")).readsFor(name, repo),
	plan: async (repo) => (await import("./souls")).soulMoveFor(repo),
	move: async (repo, body, by) => (await import("./souls")).moveSoulsFor(repo, body, by),
});
