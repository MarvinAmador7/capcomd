// Plain-language text per step (envelope `text`): one short sentence a non-engineer can read, written by the daemon
// from trusted fields only (ids, types, statuses, numbers). Agent-written text never goes in here; it stays in `data`.
const who = (agentId: string | null) => (agentId ? `Agent ${agentId}` : "The run");

export function describeEvent(type: string, data: Record<string, unknown>, agentId: string | null): string {
	const a = who(agentId);
	const d = data as Record<string, any>;
	switch (type) {
		case "run.created": return "Run created.";
		case "run.started": return "The run started.";
		case "run.paused": return "The run is paused: every working agent is paused.";
		case "run.resumed": return "The run resumed.";
		case "run.completed": return "The run finished: all agents are done.";
		case "run.failed": return "The run ended with a failed agent.";
		case "run.cancelled": return "The run was cancelled.";
		case "run.deleted": return "The run was deleted.";
		case "run.granted": return "The run's budget was raised.";
		case "run.ended": return d.state === "failed" ? "The run could not start." : "The run was cancelled.";
		// Branch names are ref-safe (letters, digits, . _ - /), checked when the run was created.
		case "run.goal_completed": return `The work is ready on ${d.branch ?? "the goal branch"}: open a pull request into ${d.base ?? "the base"}, or keep the branch.`;
		case "run.pr_opened": return `Pull request #${Number(d.number) || "?"} opened from ${d.branch ?? "the goal branch"} into ${d.base ?? "the base"}.`;
		case "run.branch_kept": return `Kept ${d.branch ?? "the goal branch"} without a pull request.`;
		// Titles are agent-written: the text says who renamed what, never the title itself (it stays in data).
		case "run.titled": return d.setBy ? `Agent ${d.setBy} named the run.` : "The run was named.";
		case "agent.spawned": return `${a} was started${d.parent ? ` by ${d.parent}` : ""}${d.profile ? ` as ${String(d.profile).toLowerCase()}` : ""}.`;
		case "agent.started": return `${a} began working.`;
		case "agent.titled": return d.by === "cleared" ? `Your name for ${agentId ?? "the agent"} was cleared.` : d.by === "self" ? `${a} named its tab.`
			: d.by === "parent" ? `${a} was named by ${d.setBy ?? "its parent"}.` : d.by === "user" ? `You renamed ${agentId ?? "the agent"}.` : `${a} was named by the driver.`;
		case "agent.done": return `${a} finished.`;
		case "agent.failed": return `${a} failed.`;
		case "agent.checkpointed": return `${a} saved a checkpoint (${Number(d.files) || 0} files).`;
		case "agent.notice_raised": return `${a} needs attention.`;
		case "agent.notice_cleared": return `${a} no longer needs attention.`;
		// One finished step of the agent's history: the activity line in past tense ("Read 4 files", "Ran the tests").
		case "agent.step": return describeActivity(typeof d.kind === "string" ? d.kind : "tool", Number(d.n), true);
		case "agent.paused": return `${a} paused.`;
		case "agent.resumed": return `${a} resumed.`;
		case "agent.granted": return `${a} got more budget.`;
		case "agent.adopted": return `Agent ${d.to} took over from ${d.from}.`;
		case "agent.reaped": return `${a} was stopped because its parent ${d.orphanOf} ended.`;
		case "agent.cancelled": return `${a} was cancelled.`;
		// Capability agents.wake: ids, kinds and the daemon's own sentence only (the agent's note stays in data).
		case "agent.wake_armed": return `${a} ended its turn, ${waitLine(d).replace(/^W/, "w")}.`;
		case "agent.woken": return d.by === "time" ? `${a} was woken: its check-in time came.` : d.by === "deadline" ? `${a} was woken: its wait ran out.` : `${a} was woken: what it waited for happened.`;
		case "agent.wake_cancelled": return d.reason === "ended" ? `${a} ended while it waited.` : d.reason === "archived" ? `${a}'s check-ins ended with the run.` : `${a} stopped waiting.`;
		// Capability agents.ask: ids only (the question and the answer are agent-written: they stay in data).
		case "agent.asked": if (d.kind === "profile") return `${a} proposed a profile and stopped until you decide.`;
			return `${a} asked ${typeof d.to === "string" ? d.to : "you"} a question and stopped until it is answered.`;
		case "agent.answered": if (d.kind === "profile") return d.answer === "created" ? `${a}'s proposed profile was created.` : `${a}'s proposed profile was declined.`;
			return `${a}'s question was answered${typeof d.by === "string" ? ` by ${/^agt-/.test(d.by) ? d.by : "a person"}` : ""}.`;
		case "agent.question_passed": return `${a}'s question went up to ${typeof d.to === "string" ? d.to : "you"}.`;
		case "agent.question_withdrawn": if (d.kind === "profile") return `${a}'s profile proposal was withdrawn.`;
			return `${a}'s question was withdrawn.`;
		// ADR-026 §1: a message woke an idle agent into its next attempt; a message changed the model it runs with.
		case "agent.continued": return `${a} picked up a message and is working again.`;
		case "agent.model_changed": if (d.provider) return `${d.provider} takes over ${a}${d.applied === false ? " after its current turn" : ""}.`; return d.applied === false ? `${a} switches model after its current turn.` : `${a}'s model changed.`;
		case "run.archived": return "The run was archived: restore it to continue.";
		case "run.restored": return "The run was restored.";
		case "agent.status_changed": return `${a} is now ${d.status}.`;
		// The server sets this event's text to the activity line itself (built from the stored kind and count).
		case "agent.activity_changed": return `${a} is ${d.status === "running" ? "working" : `now ${d.status ?? "idle"}`}.`;
		case "agent.thread_item_changed": return `${a}'s thread changed.`;
		case "deadlock.detected": return "Agents are waiting on each other; capcomd broke the deadlock.";
		case "drive.failed": return `${a} could not be driven (attempt ${Number(d.attempt) || 1}).`;
		case "token.revoked": return "An agent token was revoked.";
		case "message.sent": return `${a} sent a message to ${typeof d.to === "string" ? d.to : "agents"}.`;
		case "verify.started": return "Verification started.";
		case "verify.passed": return "Verification passed.";
		case "verify.failed": return "Verification failed.";
		case "evidence.recorded": return "Evidence was recorded for a verification.";
		case "verification.claim_judged": return "A claim of a verification was judged.";
		case "verification.decided": return "The policy decided on a verification.";
		case "merge.started": return "Merge started.";
		case "merge.succeeded": return "Merged.";
		case "merge.failed": return "The merge failed.";
		case "merge.approval_requested": return "A merge is waiting for your approval.";
		case "merge.approved": return "The merge was approved.";
		case "merge.denied": return "The merge was denied.";
		// Branch names are ref-safe (letters, digits, . _ - /), checked when the check was asked for.
		case "check.started": return `${agentId && d.askedBy === agentId ? `${a} asked for the checks on` : "Checking"} ${typeof d.branch === "string" ? d.branch : "a branch"}.`;
		case "check.passed": return `The checks passed on ${typeof d.branch === "string" ? d.branch : "the branch"}.`;
		case "check.failed": return d.checks?.status === "missing" ? `Couldn't check ${typeof d.branch === "string" ? d.branch : "the branch"}: it isn't on the repository.` : `The checks failed on ${typeof d.branch === "string" ? d.branch : "the branch"}.`;
		// The label is the starter's words (untrusted): the text names the job by its id only.
		case "job.started": return d.kind === "timer" ? `A timer (${d.jobId}) was set.` : `${d.plugin || !agentId ? `The ${d.plugin ?? "capcomd"} plugin` : a} started a background job (${d.jobId}).`;
		case "job.ended": return d.state === "done" ? `Background job ${d.jobId} finished.` : d.state === "failed" ? `Background job ${d.jobId} failed (exit ${d.code ?? "?"}).` : d.state === "killed" ? `Background job ${d.jobId} was stopped.` : `Background job ${d.jobId} was lost.`;
		case "approval.requested": return d.kind === "question" ? `${a} asked a question.` : d.kind === "profile" ? `${a} proposed a profile.` : `Waiting for your approval (${d.kind ?? "request"}).`;
		case "approval.decided": return d.status === "answered" ? "Question answered." : `Approval ${d.status ?? "decided"}.`;
		case "task.changed": return "A task contract or its work changed.";
		case "task.added": return "A task was added.";
		case "task.claimed": return "A task was picked up.";
		case "task.lease_expired": return "A task timed out and is free again.";
		case "task.done": return "A task is done.";
		case "task.released": return "A task was released.";
		case "kv.put": case "kv.deleted": case "kv.swapped": return "A shared value changed.";
		case "sandbox.settings_changed": return "A place's setting was changed.";
		case "sandbox.resource_action": return "A machine was acted on from capcomd.";
		case "sandbox.resource_deleted": return "A machine was deleted.";
		case "project.configured": return "A project was set up.";
		case "profile.changed": return "An agent profile was changed.";
		case "project.git_initialized": return "A git repository was started in a folder.";
		case "project.published": return "A project was published to GitHub.";
		// A source's name is [a-z0-9-] (the manifest's pattern) and a run id capcomd's; the source's ids and threads stay in data.
		case "trigger.received": {
			const from = typeof d.source === "string" ? `A trigger from ${d.source}` : "A trigger";
			switch (d.decision) {
				case "deduped": return `${from} came again; it was already handled.`;
				case "denied": return `${from} was denied.`;
				case "recorded": return `${from} was recorded; nothing ran (observe mode).`;
				case "started": return `${from} started ${d.runId ?? "a run"}.`;
				case "continued": return d.restarted ? `${from} started ${d.runId ?? "a run"}'s planner again; the run follows its thread.` : `${from} went to ${d.runId ?? "a run"}, which follows its thread.`;
				case "failed": return `${from} could not start a run.`;
				default: return `${from} was received.`;
			}
		}
		case "trigger.subscribed": return `${d.runId ?? "A run"} follows a thread from ${d.source ?? "a source"}.`;
		case "trigger.replied": return `${d.runId ?? "A run"} answered on its thread at ${d.source ?? "a source"}.`;
		case "trigger.unsubscribed": return `${d.runId ?? "A run"} no longer follows a thread from ${d.source ?? "a source"}${d.cause === "stopped" ? " (the run was stopped)" : d.cause === "expired" ? " (its time ran out)" : ""}.`;
		case "plugin.loaded": return "A plugin was loaded.";
		case "plugin.failed": return "A plugin failed to load.";
		case "plugin.disposed": return "A plugin was unloaded.";
		case "plugin.version_refused": return "A plugin doesn't support this capcomd.";
		case "plugin.duplicate_refused": return "A second plugin of the same name was refused.";
		case "plugin.config_refused": return `${d.plugin ? `The ${d.plugin} plugin's` : "A plugin's"} settings were refused.`;
		case "plugin.hook_failed": return "A plugin's hook listener failed.";
		case "plugin.suspended": return "A plugin's hooks were suspended.";
		case "plugin.resumed": return "A plugin's hooks were resumed.";
		case "plugin.process_changed": return "A plugin's process changed.";
		case "plugin.config_refused": return "A plugin's config was refused.";
		case "plugin.trusted": return "A project's plugin was trusted.";
		// Plugin names are [a-z0-9-] (the manifest's pattern); the plugin's reason stays in data.
		case "plugin.gate_denied": return `${d.plugin ? `The ${d.plugin} plugin` : "A plugin"} ${d.decision === "hold" ? "held" : "denied"} ${d.entity ?? "an operation"}.`;
		case "plugin.gate_bypassed": return `The operator's merge ${d.entity ?? ""} went past ${Array.isArray(d.plugins) ? d.plugins.length : 0} plugin veto(es).`.replace("  ", " ");
		default: return type.replace(/[._]/g, " ") + ".";
	}
}

// Agent.activity / agent.activity_changed: what the agent is doing, from the daemon's fixed vocabulary plus a count
// (src/agents/activity.ts). Sentence case, no period; progressive while the agent works, past tense once it stopped.
// [now one, now many (# = count), done one, done many]
const ACTIVITY_TEXT: Record<string, [string, string, string, string]> = {
	read: ["Reading a file", "Reading # files", "Read a file", "Read # files"],
	edit: ["Editing a file", "Editing # files", "Edited a file", "Edited # files"],
	write: ["Writing a new file", "Writing # new files", "Wrote a new file", "Wrote # new files"],
	search: ["Searching the code", "Searching the code", "Searched the code", "Searched the code"],
	run: ["Running a command", "Running # commands", "Ran a command", "Ran # commands"],
	test: ["Running the tests", "Running the tests", "Ran the tests", "Ran the tests"],
	build: ["Building the project", "Building the project", "Built the project", "Built the project"],
	install: ["Installing dependencies", "Installing dependencies", "Installed dependencies", "Installed dependencies"],
	check: ["Checking the code", "Checking the code", "Checked the code", "Checked the code"],
	git: ["Looking at the changes", "Looking at the changes", "Looked at the changes", "Looked at the changes"],
	web: ["Looking something up online", "Looking things up online", "Looked something up online", "Looked things up online"],
	spawn: ["Starting a sub-agent", "Starting # sub-agents", "Started a sub-agent", "Started # sub-agents"],
	wait: ["Waiting for sub-agents", "Waiting for sub-agents", "Waited for sub-agents", "Waited for sub-agents"],
	message: ["Sending a message", "Sending # messages", "Sent a message", "Sent # messages"],
	verify: ["Verifying a change", "Verifying # changes", "Asked to verify a change", "Asked to verify # changes"],
	merge: ["Requesting a merge", "Requesting # merges", "Requested a merge", "Requested # merges"],
	report: ["Reporting back", "Reporting back", "Reported back", "Reported back"],
	delegate: ["Handing a step to a helper", "Handing # steps to helpers", "Handed a step to a helper", "Handed # steps to helpers"],
	plan: ["Planning the work", "Planning the work", "Planned the work", "Planned the work"],
	think: ["Thinking", "Thinking", "Thought it through", "Thought it through"],
	tool: ["Using a tool", "Using # tools", "Used a tool", "Used # tools"],
	setup: ["Getting ready", "Getting ready", "Got ready", "Got ready"],
};

/** The activity line for a kind and count; `done` gives the past tense (the agent is no longer working). */
export function describeActivity(kind: string, n: number, done: boolean): string {
	const t = ACTIVITY_TEXT[kind] ?? ACTIVITY_TEXT.tool!;
	const count = Math.max(1, Math.floor(Number(n) || 1));
	return t[(done ? 2 : 0) + (count > 1 ? 1 : 0)]!.replace("#", String(count));
}

// Getting the agent ready (kind "setup", src/agents/activity.ts SETUP_PHASES): [while, once it stopped there].
const SETUP_TEXT: Record<string, [string, string]> = {
	machine: ["Starting the machine", "Stopped while starting the machine"],
	workspace: ["Preparing the workspace", "Stopped while preparing the workspace"],
	fetch: ["Fetching the repository", "Stopped while fetching the repository"],
	copy: ["Copying the repository", "Stopped while copying the repository"],
	install: ["Installing the agent's CLI", "Stopped while installing the agent's CLI"],
	// ADR-026 §5: a continued attempt restores its conversation (its saved session, or its thread) before its CLI starts.
	restore: ["Restoring the conversation", "Stopped while restoring the conversation"],
	agent: ["Starting the agent", "Stopped while starting the agent"],
};

/** Megabytes for a progress line: one decimal under 10 MB, whole above. */
const mbText = (b: number) => { const m = b / 1024 ** 2; return m < 10 ? m.toFixed(1).replace(/\.0$/, "") : String(Math.round(m)); };

/** The line for a setup phase ("Copying the repository · 53% (56 of 105 MB)"); `done`: the agent stopped there. */
export function describeSetup(s: { phase?: unknown; bytes?: unknown; total?: unknown }, done: boolean): string {
	const t = SETUP_TEXT[String(s.phase)] ?? SETUP_TEXT.workspace!;
	if (done) return t[1];
	const bytes = typeof s.bytes === "number" ? s.bytes : null, total = typeof s.total === "number" && s.total > 0 ? s.total : null;
	if (s.phase !== "copy" || bytes === null) return t[0];
	if (total === null) return `${t[0]} (${mbText(bytes)} MB)`;
	return `${t[0]} · ${Math.min(100, Math.floor((bytes / total) * 100))}% (${mbText(Math.min(bytes, total))} of ${mbText(total)} MB)`;
}

/** What an agent waits for between turns (capability agents.wake), from its wake's trusted fields: "Waiting for verify
 *  vfy-…", "Waiting for 3 agents", "Waiting for its check-in". */
export function waitLine(w: { kind?: unknown; op?: unknown; opKind?: unknown; agents?: unknown; mode?: unknown; types?: unknown }): string {
	if (w.kind === "op" && typeof w.op === "string") return `Waiting for ${typeof w.opKind === "string" ? w.opKind : "op"} ${w.op}`;
	if (w.kind === "agents" && Array.isArray(w.agents)) {
		const n = w.agents.length;
		return n === 1 ? `Waiting for ${String(w.agents[0])}` : w.mode === "all" ? `Waiting for ${n} agents` : `Waiting for one of ${n} agents`;
	}
	if (w.kind === "events" && Array.isArray(w.types)) return `Waiting for ${w.types.length === 1 ? String(w.types[0]) : `${w.types.length} kinds of event`}`;
	if (w.kind === "timer") return "Waiting for its check-in";
	return "Waiting";
}

/** Agent.activity while the agent waits between turns: kind wait, and its wake (capability agents.wake). */
export function waitActivity(w: { wakeId: string; kind: string; op?: string; opKind?: string; agents?: string[]; mode?: string; types?: string[]; armedAt: number; at: number | null }) {
	return {
		text: waitLine(w), kind: "wait", at: new Date(w.armedAt).toISOString(),
		wake: {
			id: w.wakeId, kind: w.kind, ...(w.op ? { op: w.op } : {}), ...(w.opKind ? { opKind: w.opKind } : {}), ...(w.agents ? { agents: w.agents } : {}),
			...(w.mode ? { mode: w.mode } : {}), ...(w.types ? { types: w.types } : {}), armedAt: new Date(w.armedAt).toISOString(), at: w.at === null ? null : new Date(w.at).toISOString(),
		},
	};
}

/** Agent.activity from what the scope actor stores ({kind, n, at}, and a setup's phase) and the agent's status. */
export function agentActivity(stored: { kind?: unknown; n?: unknown; at?: unknown; setup?: unknown } | null | undefined, status: string): { text: string; kind: string; at: string; setup?: { phase: string; bytes: number | null; totalBytes: number | null } } | null {
	if (!stored || typeof stored.kind !== "string") return null;
	const at = new Date(Number.isFinite(Number(stored.at)) ? Number(stored.at) : 0).toISOString();
	const done = status !== "running" && status !== "pending";
	const s = stored.kind === "setup" && stored.setup && typeof stored.setup === "object" ? stored.setup as { phase?: unknown; bytes?: unknown; total?: unknown } : null;
	if (s && typeof s.phase === "string") {
		const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
		return { text: describeSetup(s, done), kind: "setup", at, setup: { phase: s.phase, bytes: num(s.bytes), totalBytes: num(s.total) } };
	}
	const kind = stored.kind in ACTIVITY_TEXT ? stored.kind : "tool";
	return { text: describeActivity(kind, Number(stored.n), done), kind, at };
}
