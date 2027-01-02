import { goalState } from "../core/goal-state";
// lifecycle_events (decided Oct 25, 2026; docs/harness-architecture.md §13): the feed of ONLY run and agent state changes
// plus approval requested/decided, and agent and run titles (agent.titled, run.titled). Tool calls and messages stay in
// step and thread events.
// Persistence: a deterministic projection of the run's durable scope_events log (written in the same transaction as each
// state change), so every lifecycle event has a stable `seq` (the source event's seq) and survives daemon restarts. Run-level
// states are folded from the agent states in seq order: run.started on the first agent start, run.paused when every live agent
// is paused, run.resumed when one resumes, and run.completed / run.failed / run.cancelled when the last live agent ends
// (always run.cancelled when a run-wide cancel ended it). An agent that asked a question and stopped is waiting, not ended:
// the run doesn't end while its question is open.
import { z } from "zod";
import { approvalIdFor, mergeApprovalText, questionSubject, toEnvelope, type RawEvent } from "./source";
import { dottedType, type HarnessEvent } from "./envelope";
import { UntrustedText } from "./legacy-events";

/** Trusted, machine-readable reason for a state change. Agent-written detail (cancel reason, error) stays in its own untrusted field. */
export const LifecycleCause = z.enum([
	"created", "spawned", "started", "resumed", "paused", "usage_limit", "finished", "error", "cancelled", "parent_ended",
	"all_agents_done", "agent_failed", "all_agents_cancelled", "all_agents_paused", "approval_needed", "approved", "denied", "deleted",
	"planner_done", "pull_request_opened", "branch_kept", "titled", "waiting", "woken", "wake_cancelled",
	"continued", "archived", "restored", "asked", "answered", "passed_up", "withdrawn",
]).describe("Why the state changed (trusted, machine-readable). Treat a cause you don't know as a change for a reason you don't know");
export type LifecycleCause = z.infer<typeof LifecycleCause>;

/** Every lifecycle type. Agent and approval names reuse the existing harness.v1 names (decision 9). */
export const LIFECYCLE_TYPES = [
	"run.created", "run.started", "run.paused", "run.resumed", "run.completed", "run.failed", "run.cancelled", "run.deleted",
	"run.goal_completed", "run.pr_opened", "run.branch_kept", "run.titled", "run.archived", "run.restored",
	"agent.spawned", "agent.titled", "agent.started", "agent.paused", "agent.resumed", "agent.done", "agent.failed", "agent.cancelled", "agent.reaped",
	"agent.wake_armed", "agent.woken", "agent.wake_cancelled", "agent.continued",
	"agent.asked", "agent.answered", "agent.question_passed", "agent.question_withdrawn",
	"approval.requested", "approval.decided",
	// The verification layer's (ADR-030): listed, nothing emits them yet.
	"evidence.recorded", "verification.claim_judged", "verification.decided",
] as const;
export type LifecycleType = (typeof LIFECYCLE_TYPES)[number];

const runData = z.looseObject({ cause: LifecycleCause, agentId: z.string().nullable().describe("Agent whose change moved the run, if any"),
	reason: UntrustedText.nullable().optional().describe("run.failed / run.cancelled of a run that ended by itself (run.ended, no agent moved it): why, e.g. the error that kept its first agent from starting") });
/** New run.* payloads (agent/approval payloads are the existing ones plus `cause`). */
export const RunLifecycleData = {
	"run.started": runData, "run.paused": runData, "run.resumed": runData,
	"run.completed": runData, "run.failed": runData, "run.cancelled": runData, "run.deleted": runData,
} as const;

const AGENT_CAUSE: Record<string, LifecycleCause> = {
	AGENT_SPAWNED: "spawned", AGENT_STARTED: "started", AGENT_RESUMED: "resumed", AGENT_DONE: "finished",
	AGENT_FAILED: "error", AGENT_CANCELLED: "cancelled", AGENT_REAPED: "parent_ended",
	// ADR-026 §1: a message woke an idle agent into its next attempt: it runs again (the run with it).
	AGENT_CONTINUED: "continued",
};
const GOAL_CAUSE: Record<string, LifecycleCause> = { RUN_GOAL_COMPLETED: "planner_done", RUN_PR_OPENED: "pull_request_opened", RUN_BRANCH_KEPT: "branch_kept",
	// Capability runs.archive: read-only until restored. They don't move the run's state.
	RUN_ARCHIVED: "archived", RUN_RESTORED: "restored" };
// Titles (capability agents.title): what a tab or a project is called is part of how a client shows the run's state.
const TITLE_CAUSE: Record<string, LifecycleCause> = { AGENT_TITLED: "titled", RUN_TITLED: "titled" };
// Capability agents.wake (ADR-026 §3): an agent waiting between turns (a wake armed), woken, or no longer waiting. Its
// status stays running throughout; these say what it waits for. They don't move the run's state.
const WAKE_CAUSE: Record<string, LifecycleCause> = { AGENT_WAKE_ARMED: "waiting", AGENT_WOKEN: "woken", AGENT_WAKE_CANCELLED: "wake_cancelled" };
// Capability agents.ask (ADR-026 §4): an agent asked and stopped, was answered, its question passed up or withdrawn. Each
// also moves its approval (kind question): requested, then decided (answered, or withdrawn). An open question holds the
// run: an asker whose attempt ended (done or failed) waits for its answer, so the run isn't over until the question is
// answered (the answer continues the asker, whose next end counts) or withdrawn (the run was stopped while it waited).
const ASK_CAUSE: Record<string, LifecycleCause> = { AGENT_ASKED: "asked", AGENT_ANSWERED: "answered", AGENT_QUESTION_PASSED: "passed_up", AGENT_QUESTION_WITHDRAWN: "withdrawn" };
/** run.* lifecycle events that don't move the run's own state. */
const GOAL_TYPES = new Set(["run.goal_completed", "run.pr_opened", "run.branch_kept", "run.titled", "run.archived", "run.restored"]);
const TERMINAL = new Set(["AGENT_DONE", "AGENT_FAILED", "AGENT_CANCELLED", "AGENT_REAPED"]);

const RUN_TEXT: Record<string, string> = {
	"run.started": "The run started.", "run.paused": "The run is paused: every working agent is paused.", "run.resumed": "The run resumed.",
	"run.completed": "The run finished: all agents are done.", "run.failed": "The run ended with a failed agent.", "run.cancelled": "The run was cancelled.", "run.deleted": "The run was deleted.",
};
const AGENT_TEXT_CAUSE: Partial<Record<LifecycleCause, string>> = { usage_limit: " (usage limit reached)", parent_ended: " (its parent ended)" };

/** Project a run's durable scope events (all of them, from seq 1) onto lifecycle envelopes. */
export function lifecycleEvents(runId: string, evs: RawEvent[], projectId: string | null = null): HarnessEvent[] {
	const out: HarnessEvent[] = [];
	const n = new Map<string, number>();
	const next = (k: string) => { const s = (n.get(k) ?? 0) + 1; n.set(k, s); return s; };
	const status = new Map<string, "pending" | "running" | "paused" | "done" | "failed" | "cancelled">();
	let run: "new" | "running" | "paused" | "ended" = "new";
	// runCancel: a run-wide cancel (agent.cancelled with by "run", the operator's Stop) ended the run, whatever ended before.
	const parents = new Map<string, string | null>();
	let runCancel = false, hadResult = false;
	// reaped: agents stopped because their parent ended while they still worked (agent.reaped); armed: the wakes an agent
	// waits on that outlive its attempt (wake id → agent).
	let reaped = 0;
	const armed = new Map<string, string>();
	// asked: the open questions (question id → asker): asked, not yet answered or withdrawn.
	const asked = new Map<string, string>();
	// Whether `id` still counts: it works, or its attempt ended with a wake kept armed or with its question open.
	const isLive = (id: string, s: string) => s === "pending" || s === "running" || s === "paused" || (s === "done" && [...armed.values()].includes(id))
		|| ((s === "done" || s === "failed") && [...asked.values()].includes(id));
	const runEvt = (e: RawEvent, type: keyof typeof RunLifecycleData, cause: LifecycleCause) => {
		const env = toEnvelope(runId, { ...e, type, agentId: null, data: { cause, agentId: e.agentId } }, next(runId), projectId);
		env.agentId = e.agentId; env.entity = runId; env.id = `evt_${runId}_${e.seq}_${type}`; env.text = RUN_TEXT[type]!;
		out.push(env);
	};
	for (const e of evs) {
		const t = /^[A-Z]/.test(e.type) ? e.type : e.type;
		const k = e.agentId ?? runId;
		if (t === "RUN_NEW" || t === "run.created") {
			const env = toEnvelope(runId, { ...e, type: "RUN_NEW", data: { ...e.data, cause: "created" } }, next(runId), projectId);
			out.push(env); continue;
		}
		if (t === "RUN_DELETED" || t === "run.deleted") { runEvt({ ...e, agentId: null }, "run.deleted", "deleted"); run = "ended"; continue; }
		// The run ended by itself (scope.endRun): it couldn't start its first agent, or it was stopped before any agent ran.
		if (t === "RUN_ENDED" || t === "run.ended") {
			if (run === "ended") continue;
			const d = e.data as { state?: string; reason?: string | null; by?: string | null };
			const failed = d.state === "failed";
			runEvt({ ...e, agentId: null }, failed ? "run.failed" : "run.cancelled", failed ? "error" : "cancelled");
			const env = out.at(-1)!;
			env.data = { ...env.data, reason: d.reason ?? null, ...(d.by ? { by: d.by } : {}) };
			if (failed) env.text = "The run could not start.";
			run = "ended"; runCancel = false; hadResult = false;
			continue;
		}
		// The goal branch (capability runs.goal_branch): ready when the planner finished, then the user's choice. Its own
		// events, passed through with a cause; they don't move the run's state above (its agents do).
		if (t in GOAL_CAUSE) { out.push(toEnvelope(runId, { ...e, data: { ...e.data, cause: GOAL_CAUSE[t]! } }, next(k), projectId)); continue; }
		if (t in TITLE_CAUSE) { out.push(toEnvelope(runId, { ...e, data: { ...e.data, cause: TITLE_CAUSE[t]! } }, next(k), projectId)); continue; }
		if (t in WAKE_CAUSE) {
			if (e.agentId) {
				// An agent that ended its turn with a wake kept armed (an orchestrate agent whose agents still worked) hasn't
				// finished: it counts as live until the wake fires or is cancelled (its own check-ins don't hold anything).
				const d = e.data as { wakeId?: string; kind?: string };
				if (t === "AGENT_WAKE_ARMED" && d.kind !== "timer" && d.wakeId) armed.set(d.wakeId, e.agentId);
				else if ((t === "AGENT_WOKEN" || t === "AGENT_WAKE_CANCELLED") && d.wakeId && d.kind !== "timer") armed.delete(d.wakeId);
				out.push(toEnvelope(runId, { ...e, data: { ...e.data, cause: WAKE_CAUSE[t]! } }, next(k), projectId));
			}
			continue;
		}
		if (t in ASK_CAUSE) {
			if (!e.agentId) continue;
			out.push(toEnvelope(runId, { ...e, data: { ...e.data, cause: ASK_CAUSE[t]! } }, next(k), projectId));
			const d = e.data as any, approvalId = approvalIdFor(runId, String(d.questionId));
			if (t === "AGENT_ASKED") asked.set(String(d.questionId), e.agentId);
			else if (t === "AGENT_ANSWERED" || t === "AGENT_QUESTION_WITHDRAWN") asked.delete(String(d.questionId));
			// The question of an agent that waited for its answer was withdrawn (the run was stopped: an idle asker isn't
			// cancelled, its question is) and nothing else works: the run ends here, cancelled. Said after the approval below.
			const st = status.get(e.agentId);
			const over = t === "AGENT_QUESTION_WITHDRAWN" && (st === "done" || st === "failed") && (run === "running" || run === "paused") && ![...status].some(([id, s]) => isLive(id, s));
			const end = () => { if (!over) return; runEvt(e, "run.cancelled", "cancelled"); run = "ended"; runCancel = false; hadResult = false; reaped = 0; };
			const also = (type: "approval.requested" | "approval.decided", data: Record<string, unknown>) => {
				const env = toEnvelope(runId, { ...e, type, data }, next(k), projectId);
				env.id = `evt_${runId}_${e.seq}_${type}`;
				out.push(env);
			};
			// Capability profiles.propose: a proposal is an approval of kind profile, decided approved (created) or denied.
			if (d.kind === "profile") {
				if (t === "AGENT_ASKED") also("approval.requested", { approvalId, kind: "profile", question: String(d.question ?? ""), requestedBy: { agentId: e.agentId, runId },
					subject: { questionId: String(d.questionId), ...(d.proposal && typeof d.proposal === "object" ? { proposal: d.proposal } : {}) }, expiresAt: null, cause: "approval_needed" });
				else if (t === "AGENT_ANSWERED") {
					const created = d.answer === "created";
					also("approval.decided", { approvalId, status: created ? "approved" : "denied", decidedBy: { clientId: String(d.by), principal: String(d.by) }, decidedAt: new Date(e.at).toISOString(),
						reason: typeof d.note === "string" ? d.note : null, ...(created && d.profile ? { profile: d.profile } : {}), cause: created ? "approved" : "denied" });
				} else if (t === "AGENT_QUESTION_WITHDRAWN") also("approval.decided", { approvalId, status: "withdrawn", decidedBy: null, decidedAt: new Date(e.at).toISOString(), reason: null, cause: "withdrawn" });
				end();
				continue;
			}
			if (t === "AGENT_ASKED") also("approval.requested", { approvalId, kind: "question", question: String(d.question ?? ""), requestedBy: { agentId: e.agentId, runId },
				subject: questionSubject({ questionId: String(d.questionId), to: d.to ?? null, recommend: String(d.recommend ?? ""), options: Array.isArray(d.options) ? d.options : [], why: d.why ?? null, holds: d.holds ?? null, ...(Array.isArray(d.leads) ? { leads: d.leads } : {}), ...(Array.isArray(d.questions) ? { questions: d.questions } : {}), ...(Array.isArray(d.files) ? { files: d.files } : {}) }), expiresAt: null, cause: "approval_needed" });
			else if (t === "AGENT_ANSWERED") also("approval.decided", { approvalId, status: "answered", decidedBy: { clientId: String(d.by), principal: String(d.by) }, decidedAt: new Date(e.at).toISOString(),
				reason: typeof d.note === "string" ? d.note : null, answer: String(d.answer ?? ""), recommended: d.recommended === true, cause: "answered" });
			else if (t === "AGENT_QUESTION_WITHDRAWN") also("approval.decided", { approvalId, status: "withdrawn", decidedBy: null, decidedAt: new Date(e.at).toISOString(), reason: null, cause: "withdrawn" });
			end();
			continue;
		}
		if (t === "MERGE_AWAITING_APPROVAL") {
			const d = e.data as any, text = mergeApprovalText(d);
			const env = toEnvelope(runId, { ...e, type: "approval.requested", data: {
				approvalId: approvalIdFor(runId, String(d.id)), kind: "merge", question: text.question,
				requestedBy: { agentId: e.agentId, runId }, subject: text.subject, expiresAt: null, cause: "approval_needed",
			} }, next(k), projectId);
			out.push(env); continue;
		}
		if (t === "MERGE_APPROVED" || t === "MERGE_DENIED") {
			const d = e.data as any; const ok = t === "MERGE_APPROVED";
			const by = typeof d.by === "string" ? d.by : null;
			const env = toEnvelope(runId, { ...e, type: "approval.decided", data: {
				approvalId: approvalIdFor(runId, String(d.id)), status: ok ? "approved" : "denied",
				decidedBy: by ? { clientId: by, principal: by } : null, decidedAt: new Date(e.at).toISOString(),
				reason: typeof d.reason === "string" ? d.reason : null, cause: ok ? "approved" : "denied",
			} }, next(k), projectId);
			out.push(env); continue;
		}
		const isPause = t === "AGENT_PAUSED";
		if (!isPause && !(t in AGENT_CAUSE) || !e.agentId) continue;
		const cause: LifecycleCause = isPause ? ((e.data as any)?.result?.limit === "quota" ? "usage_limit" : "paused") : AGENT_CAUSE[t]!;
		const env = toEnvelope(runId, { ...e, data: { ...e.data, cause } }, next(k), projectId);
		if (AGENT_TEXT_CAUSE[cause]) env.text = env.text.replace(/\.$/, `${AGENT_TEXT_CAUSE[cause]}.`);
		out.push(env);
		// fold run state
		const a = e.agentId;
		if (t === "AGENT_SPAWNED") { status.set(a, "pending"); parents.set(a, (e.data as any).parent ?? null); }
		else if (t === "AGENT_STARTED" || t === "AGENT_RESUMED" || t === "AGENT_CONTINUED") status.set(a, "running");
		else if (isPause) status.set(a, "paused");
		else if (t === "AGENT_DONE") { status.set(a, "done"); hadResult = true; }
		else if (t === "AGENT_FAILED") { status.set(a, "failed"); hadResult = true; }
		else if (TERMINAL.has(t)) { status.set(a, "cancelled"); if (t === "AGENT_CANCELLED" && (e.data as any)?.by === "run") runCancel = true; }
		if (t === "AGENT_REAPED") reaped++;
		const live = [...status].filter(([id, s]) => isLive(id, s)).map(([, s]) => s);
		if ((t === "AGENT_STARTED" || t === "AGENT_RESUMED" || t === "AGENT_CONTINUED") && (run === "new" || run === "ended")) { runEvt(e, "run.started", t === "AGENT_CONTINUED" ? "continued" : "started"); run = "running"; }
		else if (t === "AGENT_RESUMED" && run === "paused") { runEvt(e, "run.resumed", "resumed"); run = "running"; }
		else if (isPause && run === "running" && live.length && live.every((s) => s === "paused")) { runEvt(e, "run.paused", "all_agents_paused"); run = "paused"; }
		else if (TERMINAL.has(t) && run !== "new" && run !== "ended" && live.length === 0) {
			const outcome = goalState([...status].map(([id, status]) => ({ status, parent: parents.get(id) })));
			if (runCancel && hadResult) runEvt(e, "run.cancelled", "cancelled");
			else if (outcome === "failed") runEvt(e, "run.failed", "agent_failed");
			// Agents were stopped mid-work because their parent ended: the run was cut short, not completed.
			else if (outcome === "done" && reaped) {
				runEvt(e, "run.cancelled", "parent_ended");
				const env = out.at(-1)!;
				env.data = { ...env.data, reason: `Stopped: ${reaped} agent${reaped === 1 ? " was" : "s were"} still working when their parent ended` };
				env.text = "The run was stopped: its parent ended while agents still worked.";
			}
			else if (outcome === "done") runEvt(e, "run.completed", "all_agents_done");
			else runEvt(e, "run.cancelled", "all_agents_cancelled");
			run = "ended"; runCancel = false; hadResult = false; reaped = 0;
		}
	}
	return out;
}
/** Where the run itself stands in the lifecycle feed: new (nothing ran yet), running, paused, or ended. */
export function runPhase(runId: string, evs: RawEvent[]): "new" | "running" | "paused" | "ended" {
	const last = lifecycleEvents(runId, evs).filter((e) => e.type.startsWith("run.") && e.type !== "run.created" && !GOAL_TYPES.has(e.type)).at(-1)?.type;
	if (!last) return "new";
	return last === "run.started" || last === "run.resumed" ? "running" : last === "run.paused" ? "paused" : "ended";
}
export const isLifecycleType = (t: string): t is LifecycleType => (LIFECYCLE_TYPES as readonly string[]).includes(t);
export { dottedType };
