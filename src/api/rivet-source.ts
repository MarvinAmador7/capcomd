import { perRevision } from "../actors/revision";
import { BoardPage } from "./contract";
import { attachmentId } from "./inline-cap";
import { pinnedPersona } from "../profiles/persona";
import { goalState } from "../core/goal-state";
// HarnessSource over the Rivet scope actors: what `capcomd serve` exposes on the harness socket.
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { client, existingActor, generateRunId } from "../core/relay";
import { redactShapes } from "../agents/redact";
import { listSkills, readSkill } from "../agents/skills";
import { archiveRun, asRelay, cancelAny, decideMerge, pauseAgents, recentRuns, restoreRun, resumeAgents, sendToAgent, TARGET_KV } from "../primitives/ops";
import { mergeConfigFor } from "../merge/run-config";
import { tracePath } from "../utils/tracing-simple";
import { VERSION } from "../utils/self";
import { isoTs } from "./envelope";
import { agentActivity, describeEvent, waitActivity } from "./describe";
import { armedData } from "../actors/wakes";
import { inlineOrAttach, INLINE_TEXT_MAX_BYTES } from "./inline-cap";
import { soulsFrom, approvalIdFor, isProposalApproval, isQuestionApproval, proposalApproval, questionApproval, type ProposalOutcome, brainSendOutcome, CreateRunError, mergeApprovalText, parseApprovalId, projectIdOf, SendRefused, type ArchiveOutcome, type CreateRunInput, type GoalOutcome, type HarnessSource, type PendingApproval } from "./source";
import { applyRunPatch, hooks, principalOf, untrusted } from "../plugins/hooks";
import { PluginError } from "../../packages/plugin/src/errors";
import type { Principal } from "../../packages/plugin/src/shapes";
import { goalSummary } from "../primitives/goal";
import { RelayError } from "../core/errors";
import { startDetachedRun } from "./create-run";
import { triggerOfRun } from "../triggers/intake";
import { runTitle, type TitleAgent } from "./run-title";
import { briefOf } from "./brief";
import { workspaceOf } from "./workspace";
import { mirrorFor, workTips } from "./run-files";
import { RUN_REPO_KV } from "../merge/run-config";
import { liveDescendants, sandboxSurface, taskLine, type MachineOwner, type Ownership, type RecordedMachine } from "./sandboxes";
import { MACHINE_PREFIX, type SandboxProvider } from "../providers/sandbox";
import { sandboxName, type ListedProvider } from "../providers/registry";
import { forgetMachine, jobOwnerText, jobsHeld, machineNameFor, readMachineLedger, type AgentMachine, type LedgerEntry } from "../providers/machines";
import { fileSettingsStore, settingsPath } from "../providers/settings";
import { shownTitle } from "../primitives/agent-title";

const lower = (p: string | null) => (p ? p.toLowerCase() : null);
const cap = (t: string) => (Buffer.byteLength(t) <= INLINE_TEXT_MAX_BYTES ? t : Buffer.from(t).subarray(0, INLINE_TEXT_MAX_BYTES).toString("utf8").replace(/\uFFFD+$/, ""));
/** A run's scope only when it already exists, else null. Every read here goes through it: reading a run must never
 * create an empty scope actor (the runs index can list runs this engine never had, and the menu bar's daemon stream
 * lists every run twice a second). A missing scope reads as a run in state "unknown", with no agents and no events. */
const existingScope = (runId: string) => existingActor("scope", [runId]);
type Scope = NonNullable<Awaited<ReturnType<typeof existingScope>>>;
/** Thread items in actor calls of at most ITEMS_PER_CALL rows (an item can be ~150 KB; a call answers at most 8 MB). */
const ITEMS_PER_CALL = 25;
async function itemsAfter(s: Scope, after: number, limit: number, agentId?: string, internal = true): Promise<any[]> {
	const out: any[] = [];
	for (let cur = after; out.length < limit;) {
		const rows = (await s.getItems({ ...(agentId ? { agentId } : {}), after: cur, limit: Math.min(ITEMS_PER_CALL, limit - out.length), ...(internal ? {} : { shared: true }) })) as any[];
		out.push(...rows);
		if (rows.length < Math.min(ITEMS_PER_CALL, limit - out.length + rows.length)) break;
		cur = rows.at(-1)!.seq;
	}
	return out;
}

/** One agent's items placed before `before` (null: the newest), newest first, in calls of ITEMS_PER_CALL rows. */
async function itemsBefore(s: Scope, agentId: string, before: number | null, limit: number, internal = true): Promise<any[]> {
	const out: any[] = [];
	for (let cur = before; out.length < limit;) {
		const want = Math.min(ITEMS_PER_CALL, limit - out.length);
		const rows = (await s.getItemsBefore({ agentId, ...(cur === null ? {} : { before: cur }), limit: want, ...(internal ? {} : { shared: true }) })) as any[];
		out.push(...rows);
		if (rows.length < want) break;
		cur = rows.at(-1)!.order;
	}
	return out;
}

/** harness.v1 Agent.provider/model from the spec recorded at spawn ({...profile, kind, model}): the profile's provider,
 * else the runner's (an agent chosen by CAPCOMD_AGENT has no profile); a fake agent has neither. */
export function agentRuntime(spec: unknown): { provider: "claude" | "codex" | "fx" | null; model: string | null; effort: string | null } {
	const s = (spec && typeof spec === "object" ? spec : {}) as Record<string, unknown>;
	if (s.kind === "fake") return { provider: null, model: null, effort: null };
	const provider = s.provider === "claude" || s.provider === "codex" || s.provider === "fx" ? s.provider : s.kind === "claude-code" ? "claude" : s.kind === "codex" || s.kind === "fx" ? s.kind : null;
	const str = (v: unknown) => (provider && typeof v === "string" && v ? v : null);
	return { provider, model: str(s.model), effort: str(s.effort) };
}

const LIVE = new Set(["pending", "running", "paused"]);
const TERMINAL_RUN = new Set(["completed", "failed", "cancelled"]);
/** How long the direct look at one recorded machine's own agent may take before that machine counts as unknown. */
const RECORD_CHECK_MS = 5_000;
function within<T>(p: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([p, new Promise<T>((_, no) => { timer = setTimeout(() => no(new Error("timed out")), ms); })]).finally(() => clearTimeout(timer));
}
const daemonSandbox = () => { try { return sandboxName(); } catch { return null; /* unknown CAPCOMD_SANDBOX */ } };
const workerKey = (runId: string, agentId: string, epoch: number) => (epoch > 1 ? [runId, agentId, `e${epoch}`] : [runId, agentId]);

/** A live agent's machine as its owner, from its worker's record (null when the worker holds no machine now). */
function agentOwner(runId: string, a: any, wk: any, live: any[], sandbox: string | null, name: (ctx: any) => string | null, needVm = true): MachineOwner | null {
	const ctx = wk?.context ?? {};
	if (!wk || wk.state === "destroyed" || wk.state === "failed") return null;
	if (needVm && (typeof ctx.vmId !== "string" || !ctx.vmId)) return null;
	const place = typeof ctx.sandbox === "string" && ctx.sandbox ? ctx.sandbox : sandbox;
	if (!place) return null;
	return {
		sandbox: place, vmId: typeof ctx.vmId === "string" && ctx.vmId ? ctx.vmId : null, name: name(ctx),
		runId, agentId: a.agentId, role: lower(a.profile ?? null), task: taskLine(a.task),
		workerState: String(wk.state), createdAt: Number.isFinite(Number(ctx.createdAt)) ? Number(ctx.createdAt) : null,
		// Cancelling it (Delete) stops these too: its Delete question says how many.
		descendants: liveDescendants(live, a.agentId),
	};
}

/**
 * Who holds one machine this capcomd recorded for an agent (src/actors/worker.ts), asked of that agent directly (its
 * worker by its own key, its scope by run), not through the recent runs: an agent outside the newest 500 runs still
 * owns its machine. null: nobody holds it now (the worker destroyed it or moved on, or the agent ended). Throws when
 * the engine can't say (the machine is then unknown, never deletable).
 */
async function recordedAgentOwner(rec: AgentMachine, sandbox: string | null): Promise<MachineOwner | null> {
	// A worker this engine doesn't have: the engine can't say who holds the machine (it may be another engine's).
	const worker = await existingActor("worker", rec.workerKey);
	if (!worker) throw new Error(`no worker ${rec.workerKey.join("/")} on this engine`);
	const wk = await (worker as any).getWorker({ workerId: rec.agentId });
	if (!wk || wk.state === "destroyed" || wk.state === "failed") return null;
	const ctx = wk.context ?? {};
	// The worker's machine now is this one (the same idempotency key), on this place.
	if (typeof ctx.idemKey === "string" && machineNameFor(ctx.idemKey) !== rec.name) return null;
	if (!rec.agentId.startsWith("agt-")) {
		// A `capcomd run` recipe's worker: no agent of its own; it holds its machine while its run hasn't ended.
		const runActor = await existingActor("run", [rec.runId]);
		const run = runActor ? await runActor.getRun({ runId: rec.runId }) : null;
		if (!run || TERMINAL_RUN.has(run.state)) return null;
		const place = typeof ctx.sandbox === "string" && ctx.sandbox ? ctx.sandbox : sandbox;
		if (!place) return null;
		return { sandbox: place, vmId: typeof ctx.vmId === "string" && ctx.vmId ? ctx.vmId : null, name: rec.name, runId: rec.runId, agentId: null, role: null, task: null,
			workerState: String(wk.state), createdAt: Number.isFinite(Number(ctx.createdAt)) ? Number(ctx.createdAt) : null };
	}
	const agents = ((await (await existingScope(rec.runId))?.listAgents({})) ?? []) as any[];
	const live = agents.filter((a) => LIVE.has(a.status));
	const a = live.find((x) => x.agentId === rec.agentId);
	if (!a) return null;
	// Its current worker is this one (a resumed agent runs on a new epoch's worker; the old one's machine is left behind).
	if (workerKey(rec.runId, a.agentId, Number(a.epoch ?? 1)).join("\u0000") !== rec.workerKey.join("\u0000")) return null;
	// Still provisioning (no vmId yet, the provider may list it already): owned, starting.
	return agentOwner(rec.runId, a, wk, live, sandbox, () => rec.name, false);
}

/**
 * ADR-026 §6: a parked machine's owner, from its record in the machines ledger: its agent (whatever its status: an idle
 * agent's machine is parked), with the worker state `parked` and its delete deadline (its retention). null when its
 * worker doesn't hold it parked any more (woken by its next attempt, or deleted meanwhile). Throws when the engine
 * can't say.
 */
async function parkedOwner(rec: AgentMachine & { parked: NonNullable<AgentMachine["parked"]> }): Promise<MachineOwner | null> {
	const worker = await existingActor("worker", rec.workerKey);
	if (!worker) throw new Error(`no worker ${rec.workerKey.join("/")} on this engine`);
	const wk = await (worker as any).getWorker({ workerId: rec.agentId });
	if (wk?.state !== "parked") return null;
	const a = ((await (await existingScope(rec.runId))?.listAgents({})) ?? [] as any[]).find((x: any) => x.agentId === rec.agentId);
	return {
		sandbox: rec.sandbox, vmId: rec.parked.vmId, name: rec.name, runId: rec.runId, agentId: rec.agentId, role: lower(a?.profile ?? null), task: taskLine(a?.task),
		workerState: "parked", createdAt: rec.createdAt, deleteAt: rec.parked.deleteAt, descendants: 0,
	};
}

/**
 * Who uses capcomd's machines now (ADR-021 §3), from capcomd's own records, never from provider labels: each pending,
 * running or paused agent of the recent runs whose worker actor holds a VM that isn't destroyed; capcomd's own jobs
 * (the machines ledger); and, for a machine in this capcomd's ledger that none of those claims, that machine's own
 * agent asked directly. `recorded` is the ledger itself (null when it can't be read): the only machines without an
 * owner the resources route lists. Reads existing actors only (a missing scope or worker is skipped, never created).
 */
export async function machineOwners(limit = 500, env: Record<string, string | undefined> = process.env, o: { recordedOwner?: (rec: AgentMachine, daemon: string | null) => Promise<MachineOwner | null>; checkMs?: number } = {}): Promise<Ownership> {
	const { vmNameFor } = await import("../providers/boxd");
	const daemon = daemonSandbox();
	const perRun = await Promise.all(recentRuns(limit).map(async (r) => {
		const agents = (await existingScope(r.runId).then((s) => s?.listAgents({}) ?? []).catch(() => [])) as any[];
		const live = agents.filter((a) => LIVE.has(a.status));
		const rows = await Promise.all(live.map(async (a): Promise<MachineOwner | null> => {
			const wk = await existingActor("worker", workerKey(r.runId, a.agentId, Number(a.epoch ?? 1))).then((w) => (w as any)?.getWorker({ workerId: a.agentId }) ?? null).catch(() => null);
			return agentOwner(r.runId, a, wk, live, daemon, (ctx) => (typeof ctx.idemKey === "string" ? vmNameFor(ctx.idemKey, MACHINE_PREFIX) : null));
		}));
		return rows.filter((x): x is MachineOwner => !!x);
	}));
	const ledger = readMachineLedger(env);
	const owners = [...perRun.flat(), ...jobOwners(env, ledger ?? [])];
	if (ledger === null) return { owners, recorded: null };
	const claimed = new Set(owners.filter((o) => o.name).map((o) => `${o.sandbox}\u0000${o.name}`));
	const recorded = await Promise.all(ledger.map(async (e): Promise<RecordedMachine> => {
		const rec = e.record;
		if (!rec) return { sandbox: null, name: e.name, unsure: true };
		const m: RecordedMachine = { sandbox: rec.sandbox, name: rec.name };
		if (rec.kind !== "agent" || claimed.has(`${rec.sandbox}\u0000${rec.name}`)) return m;
		try {
			// ADR-026 §6: a parked machine is its idle agent's, parked (listed with its retention, deleted on its own).
			const held = rec.parked && !o.recordedOwner ? await within(parkedOwner(rec as AgentMachine & { parked: NonNullable<AgentMachine["parked"]> }), o.checkMs ?? RECORD_CHECK_MS)
				: await within((o.recordedOwner ?? recordedAgentOwner)(rec, daemon), o.checkMs ?? RECORD_CHECK_MS);
			if (held) owners.push(held);
			return m;
		} catch { return { ...m, unsure: true }; }
	}));
	return { owners, recorded };
}

/** Machines capcomd's own jobs hold now (checks, logins, environment builds): the machines ledger, never provider labels. */
export function jobOwners(env: Record<string, string | undefined> = process.env, ledger: LedgerEntry[] | null = readMachineLedger(env)): MachineOwner[] {
	return jobsHeld(ledger ?? []).map((m) => ({
		sandbox: m.sandbox, vmId: null, name: m.name, kind: m.kind, runId: m.runId, agentId: null, task: null,
		...jobOwnerText(m), workerState: "busy", createdAt: m.createdAt,
	}));
}

/** This capcomd's ledger as the resources route reads it (no agent lookups): tests and tools. */
export function recordedMachines(env: Record<string, string | undefined> = process.env): RecordedMachine[] | null {
	const ledger = readMachineLedger(env);
	return ledger === null ? null : ledger.map((e) => (e.record ? { sandbox: e.record.sandbox, name: e.name } : { sandbox: null, name: e.name, unsure: true }));
}

// One provider per place for the resources routes (list, and an orphan's Delete): the daemon's own (getDependencies)
// for its sandbox; for another, a provider made once here (a DockerProvider has no side effects until asked; boxd
// shares the daemon's per-sandbox one).
/**
 * run.creating (plugin API §6.6.3) for a run an app starts (POST /v1/runs), here in the daemon before `capcomd run`
 * starts it. Only `sandbox` applies at this site (the request carries no label or budget to lower); a refusal is the
 * request's 422 with the plugin's reason. A run a trigger starts (src/triggers/intake.ts) is its source plugin's.
 */
async function runCreating(runId: string, input: CreateRunInput, principal: Principal): Promise<CreateRunInput> {
	const { isListedProvider } = await import("../providers/registry");
	const by = principal.kind === "plugin" ? `plugin:${principal.name}` : "operator";
	const options = { runId, label: input.goal.slice(0, 200), goal: untrusted(input.goal, by), budget: {}, checks: {}, reviewer: null, target: input.targetBranch ?? null,
		goalBranch: typeof input.goalBranch === "string" && input.base ? { branch: input.goalBranch, base: input.base } : null, sandbox: input.sandbox ?? null, profile: input.profile ?? null, driver: input.driver ?? null, repo: input.repo ?? null };
	const out = await hooks.fire("run.creating", "modify", { options }, { principal, entity: runId, runId,
		apply: (p, patch) => {
			if (patch.label !== undefined || patch.budget !== undefined) throw new PluginError("invalid", "a run started from POST /v1/runs takes only a sandbox patch here");
			return applyRunPatch(p, patch, isListedProvider);
		} });
	if (out.decision === "deny") throw new CreateRunError(`refused by ${out.plugin ? `the ${out.plugin} plugin` : "capcomd (the daemon is stopping)"}: ${out.text}`);
	const sandbox = out.payload.options.sandbox;
	return sandbox && sandbox !== input.sandbox ? { ...input, sandbox: sandbox as ListedProvider } : input;
}

/** runs.create (POST /v1/runs), and a run the trigger intake starts as its source plugin (src/triggers/intake.ts):
 *  run.creating, then `capcomd run --detach` in the project's directory. */
export async function createRunAs(input: CreateRunInput, principal: Principal = principalOf(null)) {
	const runId = generateRunId();
	if (hooks.listening("run.creating")) input = await runCreating(runId, input, principal);
	const { repo } = await startDetachedRun({ ...input, runId });
	// What GET /v1/runs/{runId} shows once the run's process has registered it, but for the state.
	return { id: runId, projectId: projectIdOf(repo), label: input.goal, state: "starting", goal: input.goal, ...(input.files?.length ? { files: input.files } : {}), ...(input.skills?.length ? { skills: input.skills } : {}), ...runTitle({ label: input.goal, goal: input.goal, skills: input.skills }), repo, createdAt: isoTs(Date.now()) };
}

const listers = new Map<string, SandboxProvider>();
async function lister(name: ListedProvider): Promise<SandboxProvider> {
	let p = listers.get(name);
	if (p) return p;
	const deps = await import("../dependencies");
	if (name === "docker" && sandboxName() !== "docker") p = new (await import("../providers/docker")).DockerProvider();
	else p = deps.providerNamed(name);
	listers.set(name, p);
	return p;
}

/** Run.trigger (capability triggers): the trigger a run was started from, when one was (src/triggers/intake.ts). */
function withTrigger(runId: string): { trigger?: NonNullable<ReturnType<typeof triggerOfRun>> } {
	const t = triggerOfRun(runId);
	return t ? { trigger: t } : {};
}

/** A run as harness.v1 shows it (GET /v1/runs), from its row of the runs index (`recentRuns`); also `ctx.runs`
 *  (src/plugins/services.ts). */
export async function runOfRow(r: ReturnType<typeof recentRuns>[number]) {
	const run = await runRows(r.runId, JSON.stringify([r.label, r.repo, r.createdAt]), () => readRun(r));
	return { ...run, ...withTrigger(r.runId) };
}
type RunShown = Awaited<ReturnType<typeof readRun>>["value"];
/** Apps ask for the list every couple of seconds: a run that hasn't changed since isn't read again. */
const runRows = perRevision<RunShown>();
async function readRun(r: ReturnType<typeof recentRuns>[number]) {
	const s = await existingScope(r.runId).catch(() => null);
	const meta = (s ? await s.getScope({}).catch(() => null) : null) as { goal?: string | null; files?: import("../files/store").SentFile[]; skills?: string[]; ended?: { state: string; reason?: string | null } | null; goalBranch?: import("../actors/scope").GoalState | null; agentTitle?: { title: string } | null; archived?: { at: number; by: string } | null } | null;
	let read = !!meta;
	const agents = s && meta ? await s.listAgents({}).catch(() => { read = false; return []; }) : [];
	const outcome = goalState(agents);
	// A run that ended by itself (it couldn't start its planner, or was stopped before any agent ran): failed / cancelled.
	const goal = meta?.goal ?? null;
	const value = { id: r.runId, projectId: projectIdOf(r.repo), label: r.label, state: !meta ? "unknown" : outcome === "running" ? "running" : meta.ended ? meta.ended.state : outcome === "done" ? "idle" : outcome, goal, ...(meta?.files ? { files: meta.files } : {}), ...(meta?.skills ? { skills: meta.skills } : {}), ...runTitle({ label: r.label, goal, skills: meta?.skills, agentTitle: meta?.agentTitle?.title ?? null, agents: (agents as TitleAgent[]).map((a) => ({ ...a, task: a.task ? redactShapes(String(a.task)) : null })) }), repo: r.repo, createdAt: isoTs(r.createdAt),
		...(meta?.ended?.reason && outcome !== "running" ? { reason: meta.ended.reason } : {}),
		goalBranch: goalSummary(meta?.goalBranch, agents as any[], !!meta?.ended),
		// Capability runs.archive: set only on an archived run.
		...(meta?.archived ? { archived: true as const, archivedAt: isoTs(meta.archived.at) } : {}) };
	return { value, keep: read };
}

/** POST …/archive|restore from what the op did or threw. */
async function archiveOutcome(run: () => Promise<{ changed: boolean }>): Promise<ArchiveOutcome> {
	try { return { ok: true, changed: (await run()).changed }; } catch (e) {
		const err = e as { code?: string; message?: string };
		if (err.code === "not_found") return { ok: false, status: 404, code: "not_found", message: String(err.message) };
		if (err.code === "conflict") return { ok: false, status: 409, code: "conflict", message: String(err.message) };
		throw e;
	}
}

/** How long a run scope's events feed stays connected after its last waiter left: a client resuming its waits (the usual
 *  loop: wait, handle, wait again from the cursor) reuses it instead of connecting each time. */
const FEED_LINGER_MS = 5000;

/**
 * Capability events.wait's push over the run scopes' `eventsChanged` broadcast (src/actors/scope.ts: sent after every
 * transaction that appended to the event log, once it committed). One connection per run scope while anything waits on
 * it, shared by its waiters. Each (re)connect tells them all to look: an append while it wasn't connected can't have
 * reached it. rivetkit sends the connection's event subscriptions just after it opens, so the look waits for an answer
 * over the connection, which comes after the subscription is in place: from then on no append goes untold.
 */
function scopeEventFeeds() {
	type Feed = { conn: any; listeners: Set<() => void>; linger: ReturnType<typeof setTimeout> | null };
	const feeds = new Map<string, Feed>();
	const tell = (f: Feed) => { for (const l of [...f.listeners]) try { l(); } catch { /* a waiter's failure is its own */ } };
	const close = (runId: string, f: Feed) => {
		if (feeds.get(runId) === f) feeds.delete(runId);
		try { void Promise.resolve(f.conn.dispose?.()).catch(() => {}); } catch { /* already gone */ }
	};
	return {
		subscribe(runId: string, onAppend: () => void): (() => void) | null {
			let f = feeds.get(runId);
			if (!f) {
				let conn: any;
				try { conn = (client().scope as any).get([runId]).connect(); } catch { return null; }
				const feed: Feed = { conn, listeners: new Set(), linger: null };
				conn.on("eventsChanged", () => tell(feed));
				conn.onOpen?.(() => { void Promise.resolve().then(() => conn.getEvents({ since: Number.MAX_SAFE_INTEGER })).catch(() => {}).finally(() => tell(feed)); });
				conn.onError?.(() => {});
				feeds.set(runId, f = feed);
			}
			if (f.linger) { clearTimeout(f.linger); f.linger = null; }
			const feed = f, l = () => onAppend();
			feed.listeners.add(l);
			return () => {
				if (!feed.listeners.delete(l) || feed.listeners.size) return;
				feed.linger = setTimeout(() => { if (!feed.listeners.size) close(runId, feed); }, FEED_LINGER_MS);
				(feed.linger as { unref?: () => void }).unref?.();
			};
		},
		listeners: (runId?: string) => runId === undefined ? [...feeds.values()].reduce((n, f) => n + f.listeners.size, 0) : feeds.get(runId)?.listeners.size ?? 0,
		/** Connections open now (lingering ones too). */
		connections: () => feeds.size,
	};
}

export function rivetSource(): HarnessSource & { eventListeners(runId?: string): number; eventFeeds(): number } {
	const feeds = scopeEventFeeds();
	const runsIndex = () => recentRuns(500);
	const runs = async () => Promise.all(runsIndex().map(runOfRow));
	const run = async (runId: string) => { const r = runsIndex().find((r) => r.runId === runId); return r ? runOfRow(r) : null; };
	const surface = sandboxSurface({
		// The user config (~/.capcomd/config.json `sandboxes`); off with CAPCOMD_NO_CONFIG.
		settings: fileSettingsStore(settingsPath()),
		logins: async () => (await import("./settings")).driverLogins(),
		// Docker's memory for the Agents at once row (asked of the docker CLI at most every 5 minutes, 3 s timeout).
		agentSlots: async (name) => (await import("../providers/capacity")).slotsInfo(name),
		availability: async (name) => {
			const { sandboxAvailable, defaultSandbox } = await import("./run-options");
			return { ...(await sandboxAvailable(name)), default: (await defaultSandbox()) === name };
		},
		list: async (name) => (await lister(name)).list(MACHINE_PREFIX),
		owners: () => machineOwners(),
		// Delete (capability sandboxes.actions): an orphan through the place's provider; an agent's machine by cancelling
		// the agent the way `capcomd cancel <run> <agt>` does (its worker then destroys the machine).
		destroy: async (name, vmId) => (await lister(name)).destroy(vmId),
		forget: (_name, machine) => forgetMachine(machine),
		// ADR-026 §6: a parked machine's Delete deletes only the machine (its worker destroys it); its agent stays idle.
		deleteParked: async (name, machine) => (await import("../primitives/park")).deleteParked(name, machine),
		cancelAgent: async (runId, agentId, by) => {
			const r = await cancelAny(runId, agentId, `cancelled by ${by}`, by);
			return { changed: r.kind === "agents" ? r.agents.cancelled.includes(agentId) : !!r.agents?.cancelled.includes(agentId) };
		},
	});
	return {
		version: VERSION,
		...surface,
		runs, run,
		projects: async () => {
			const by = new Map<string, { id: string; name: string; repo: string | null; goal: string | null; runIds: string[] }>();
			for (const r of (await runs()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))) {
				if (!r.projectId) continue;
				const p = by.get(r.projectId) ?? { id: r.projectId, name: basename(r.repo ?? r.projectId), repo: r.repo, goal: null, runIds: [] };
				p.runIds.push(r.id);
				p.goal ??= r.goal;
				by.set(r.projectId, p);
			}
			return [...by.values()];
		},
		board: async (runId, since, next) => {
			const s = await existingScope(runId);
			if (!s) return null;
			const page = BoardPage.parse(await s.board({ who: "driver", cmd: { action: "work", since, next } }).catch(asRelay));
			for (const task of page.tasks) task.title = redactShapes(task.title);
			return page;
		},
		agents: async (runId) => {
			const indexed = runsIndex().some((r) => r.runId === runId);
			const s = await existingScope(runId);
			// A run in the index whose scope this engine doesn't have (another engine's): listed as "unknown", no agents.
			if (!s) return indexed ? [] : null;
			if (!indexed && !(await s.getScope({}).catch(() => null))) return null;
			const [all, armed] = await Promise.all([s.listAgents({}) as Promise<any[]>, (s.wakeList({ state: "armed" }) as Promise<any[]>).catch(() => [] as any[])]);
			// Capability agents.wake: a running agent waiting between turns shows what it waits for, not its last tool call.
			const waits = new Map<string, any>();
			for (const w of armed) if (!waits.has(w.agentId)) waits.set(w.agentId, w);
			const activityOf = (a: any) => {
				const w = a.status === "running" || a.held ? waits.get(a.agentId) : undefined;
				return w ? waitActivity({ wakeId: w.wakeId, ...armedData(w), armedAt: w.createdAt } as any) : agentActivity(a.activity, a.status);
			};
			// Agents spawned before the workspace was recorded: the run's repository, where every agent works today.
			const runRepo = all.some((a) => !a.workspace)
				? ((await s.kvGet({ k: RUN_REPO_KV }).catch(() => null))?.value as Record<string, string> | undefined)?.CAPCOMD_REPO ?? runsIndex().find((r) => r.runId === runId)?.repo ?? null
				: null;
			return all.map((a) => {
				const inl = inlineOrAttach(redactShapes(String(a.task ?? "")));
				return {
					id: a.agentId, runId, parent: a.parent, depth: a.depth, profile: lower(a.profile),
					profileVersion: a.profileVersion ?? null, profileSource: a.profileSource ?? null, avatarSeed: a.avatarSeed ?? null, avatarParts: a.avatarParts ?? null, ...(a.contract?.direct === true ? { direct: true as const } : {}), why: typeof a.contract?.why === "string" ? redactShapes(a.contract.why) : null, status: a.status,
					text: describeEvent("agent.status_changed", { status: a.status }, a.agentId), activity: activityOf(a),
					task: inl.text, taskAttachment: inl.attachment, ...(a.parent && inl.text ? briefOf(inl.text) : {}), result: a.result ?? null, workspace: a.workspace ?? workspaceOf(runRepo),
					...agentRuntime(a.spec), createdAt: a.createdAt ? isoTs(a.createdAt) : null, updatedAt: a.updatedAt ? isoTs(a.updatedAt) : null,
					...shownTitle(a.titleState, inl.text ?? redactShapes(String(a.task ?? ""))),
					// Capability agents.idle: a message woke its current attempt (while it is set up, it is waking).
					...(a.continued ? { continued: { at: isoTs(a.continued.at), by: String(a.continued.by), from: a.continued.from } } : {}),
					// Capability agents.ask: the question it asked and stopped on, until it is answered.
					asked: a.asked ? { questionId: a.asked.questionId, approvalId: approvalIdFor(runId, a.asked.questionId), question: a.asked.question, recommend: a.asked.recommend,
						options: a.asked.options, why: a.asked.why ?? null, holds: a.asked.holds ?? null, to: a.asked.to ?? null, at: isoTs(a.asked.at),
						...(a.asked.leads?.some(Boolean) ? { leads: a.asked.leads } : {}), ...(a.asked.files?.length ? { files: a.asked.files } : {}), ...(a.asked.questions?.length ? { questions: a.asked.questions } : {}),
						// Capability profiles.propose: a profile it proposed (its approval is of kind profile).
						...(a.asked.kind === "profile" && a.asked.proposal ? { kind: "profile" as const, proposal: { name: a.asked.proposal.name } } : {}) } : null,
				};
			});
		},
		events: async (runId, after) => (await existingScope(runId).then((s) => s?.getEvents({ since: after }) ?? []).catch(() => [])) as any,
		subscribeEvents: (runId, onAppend) => feeds.subscribe(runId, onAppend),
		eventListeners: (runId) => feeds.listeners(runId),
		eventFeeds: () => feeds.connections(),
		transcript: async (runId, agentId, after, limit) => {
			const s = await existingScope(runId).catch(() => null);
			const a = s ? await s.getAgent({ agentId }).catch(() => null) : null;
			if (!s || !a) return null;
			const lines = (await s.getLogs({ agentId, after, tail: limit })) as Array<{ seq: number; at: number; stream: string; line: string }>;
			return lines.map((l) => ({ seq: l.seq, at: isoTs(l.at), stream: l.stream, text: cap(l.line) }));
		},
		attachment: async (runId, id) => {
			const r = await existingScope(runId).then((s) => s?.getAttachment({ id }) ?? null).catch(() => null);
			if (!r) return null;
			// Tool images are stored base64 with a `;base64` media type suffix (scope.putItems).
			const b64 = r.mediaType.endsWith(";base64");
			return { attachment: { id: r.id, bytes: r.bytes, sha256: r.sha256, mediaType: b64 ? r.mediaType.slice(0, -7) : r.mediaType }, text: r.body, encoding: b64 ? "base64" : "utf8" };
		},
		attachmentContent: async (runId, id) => {
			const r = await existingScope(runId).then((s) => s?.getAttachment({ id }) ?? null).catch(() => null);
			if (!r) return null;
			const b64 = r.mediaType.endsWith(";base64");
			return { mime: b64 ? r.mediaType.slice(0, -7) : r.mediaType, bytes: new Uint8Array(Buffer.from(r.body, b64 ? "base64" : "utf8")) };
		},
		thread: async (runId, agentId, after, limit, internal = false) => {
			const s = await existingScope(runId).catch(() => null);
			const a = s ? await s.getAgent({ agentId }).catch(() => null) : null;
			if (!s || !a) return null;
			return itemsAfter(s, after, limit, agentId, internal);
		},
		threadBefore: async (runId, agentId, before, limit, internal = false) => {
			const s = await existingScope(runId).catch(() => null);
			const a = s ? await s.getAgent({ agentId }).catch(() => null) : null;
			if (!s || !a) return null;
			return itemsBefore(s, agentId, before, limit, internal);
		},
		threadAfter: async (runId, after, limit) => existingScope(runId).then((s) => (s ? itemsAfter(s, after, limit) : [])).catch(() => []),
		threadHead: async (runId) => Number(await existingScope(runId).then((s) => s?.itemsHead() ?? 0).catch(() => 0)),
		workspaceFile: async (runId, agentId, path) => {
			const s = await existingScope(runId).catch(() => null);
			const a = s ? await s.getAgent({ agentId }).catch(() => null) : null;
			if (!s || !a) return null;
			const tip = workTips((await s.getEvents({ since: 0 }).catch(() => [])) as any).find((w) => w.agentId === agentId);
			if (!tip) return { error: "not_found", message: "the agent has no pushed work or checkpoint yet" };
			const cfg = await mergeConfigFor(runId).catch(() => null);
			if (!cfg) return { error: "unavailable", message: "no repository is configured for this run" };
			return mirrorFor({ remote: cfg.remote, target: cfg.target, workdir: cfg.workdir }).readFile(tip, path);
		},
		trace: async (runId) => {
			const p = tracePath(runId);
			if (!existsSync(p)) return [];
			return readFileSync(p, "utf8").split("\n").filter(Boolean).flatMap((l) => {
				try {
					const s = JSON.parse(l);
					return [{ traceId: s.traceId, spanId: s.spanId, parentSpanId: s.parentSpanId ?? null, name: s.name, start: isoTs(s.startTime), end: s.endTime ? isoTs(s.endTime) : null, status: Number(s.status?.code ?? 0), attributes: s.attributes ?? {} }];
				} catch { return []; }
			}).sort((a, b) => a.start.localeCompare(b.start));
		},
		skills: (repo) => listSkills(repo),
		runOptions: async (repo) => (await import("./run-options")).runOptionsFor(repo),
		profiles: async (repo) => (await import("./profiles")).profilesFor(repo),
		profile: async (name, repo) => (await import("./profiles")).profileFor(name, repo),
		updateProfile: async (name, repo, body) => (await import("./profiles")).updateProfileFor(name, repo, body),
		feed: async () => (await import("./feed")).feed(runsIndex().map((r) => r.runId), async (runId) => { const s = await existingScope(runId); return s ? await s.feedRows() : null; }),
		// Capability profiles.work: one `profileWork` query per listed run (with `repo`, that project's runs only).
		profileWork: async (name, repo, limit) => {
			const W = await import("./profile-work");
			let rows = runsIndex();
			if (repo !== undefined) {
				const { launchContext } = await import("./create-run");
				rows = W.projectRuns(rows, repo, launchContext(repo).repo);
			}
			return W.profileWork(name, rows, async (runId, profile, n) => {
				const s = await existingScope(runId);
				return s ? ((await s.profileWork({ profile, limit: n })) as import("./profile-work").WorkRow[]) : null;
			}, limit);
		},
		souls: {
			...soulsFrom(),
			agent: async (runId, agentId, repo) => {
				const s = await existingScope(runId).catch(() => null);
				const a = s ? await s.getAgent({ agentId }).catch(() => null) : null;
				if (!s || !a) return null;
				const pin = pinnedPersona(a.spec), kept = pin ? await s.getAttachment({ id: attachmentId(pin.hash) }).catch(() => null) : null;
				const text = pin ? kept?.body ?? null : (a.spec as { appendSystemPrompt?: string } | null)?.appendSystemPrompt ?? null;
				return (await import("./souls")).agentSoulOf({ profile: a.profile, text, at: isoTs(a.createdAt) }, repo);
			},
		},
		persona: async (name, repo) => (await import("./profiles")).personaFor(name, repo),
		updatePersona: async (name, repo, body) => (await import("./profiles")).updatePersonaFor(name, repo, body),
		skill: async (name, at) => readSkill(name, at?.repo ?? (at?.runId ? (await (await import("../mcp/projects")).runProject(at.runId))?.path : null)),
		logins: async (provider) => (await import("./settings")).logins(process.env, undefined, provider),
		environments: async () => (await import("./settings")).environments(),
		service: async () => (await import("./settings")).serviceState(),
		approvals: async (runId) => {
			const s = await existingScope(runId).catch(() => null);
			const ops = (await (s?.listOps({ state: "awaiting_approval", kind: "merge" }) ?? Promise.resolve([])).catch(() => [])) as any[];
			const merges = ops.map((op): PendingApproval => {
				const text = mergeApprovalText(op.data);
				return { approvalId: approvalIdFor(runId, op.id), kind: "merge", status: "pending", question: text.question,
					requestedBy: { agentId: (op.data.agentId as string) ?? null, runId }, subject: text.subject, expiresAt: null, requestedAt: isoTs(op.updatedAt) };
			});
			// Capability agents.ask: every open question, whoever it is asked of (the user can always answer), oldest first.
			const qs = (await (s?.listQuestions({ state: "open" }) ?? Promise.resolve([])).catch(() => [])) as any[];
			const waits = qs.length ? ((await (s as any).heldUpBy({ agentIds: qs.map((q) => q.agentId) }).catch(() => ({}))) as Record<string, string[]>) : {};
			return [...merges, ...qs.reverse().map((q) => (q.kind === "profile" ? proposalApproval(runId, q) : questionApproval(runId, q, waits[q.agentId])))];
		},
		approval: async (approvalId) => {
			const id = parseApprovalId(approvalId);
			if (!id) return null;
			// Capability profiles.propose: open until the user creates or declines it.
			if (isProposalApproval(approvalId)) {
				const q = (await existingScope(id.runId).then((s) => s?.getQuestion({ questionId: id.opId }) ?? null).catch(() => null)) as any;
				if (!q) return null;
				const pending = q.state === "open", created = q.answer === "created";
				const by = q.answeredBy as string | null;
				return { runId: id.runId, pending, decision: pending ? null : { approvalId, status: q.state === "withdrawn" ? "withdrawn" : created ? "approved" : "denied", decidedBy: by ? { clientId: by, principal: by } : null,
					decidedAt: q.answeredAt ? isoTs(q.answeredAt) : null, reason: q.note ?? null, ...(created && q.proposal?.created ? { profile: q.proposal.created } : {}) } };
			}
			if (isQuestionApproval(approvalId)) {
				const q = (await existingScope(id.runId).then((s) => s?.getQuestion({ questionId: id.opId }) ?? null).catch(() => null)) as any;
				if (!q) return null;
				// Open, or answered by an agent: a person can still answer it (their answer replaces the agent's).
				const pending = q.state === "open" || (q.state === "answered" && /^agt-/.test(String(q.answeredBy)));
				const by = q.answeredBy as string | null;
				return { runId: id.runId, pending, decision: pending ? null : { approvalId, status: q.state === "withdrawn" ? "withdrawn" : "answered", decidedBy: by ? { clientId: by, principal: by } : null,
					decidedAt: q.answeredAt ? isoTs(q.answeredAt) : null, reason: q.note ?? null, ...(q.answer ? { answer: q.answer } : {}) } };
			}
			const op = (await existingScope(id.runId).then((s) => s?.getOp({ opId: id.opId }) ?? null).catch(() => null)) as any;
			if (!op || op.kind !== "merge") return null;
			const pending = op.state === "awaiting_approval";
			const by = (op.data?.by ?? op.result?.by) as string | undefined;
			return { runId: id.runId, pending, decision: pending ? null : { approvalId, status: op.state === "denied" || op.data?.denied ? "denied" : "approved", decidedBy: by ? { clientId: by, principal: by } : null, decidedAt: op.updatedAt ? isoTs(op.updatedAt) : null, reason: null } };
		},
		decide: async (approvalId, approve, by, reason, answer) => {
			const id = parseApprovalId(approvalId)!;
			if (isQuestionApproval(approvalId)) {
				const s = await existingScope(id.runId);
				if (!s) throw new RelayError("not_found", `run ${id.runId} not found`, "Check the approval id.");
				const r: any = await s.answerQuestion({ questionId: id.opId, by, ...(answer !== undefined ? { answer } : { recommended: approve }), note: reason ?? null });
				return { answer: String(r.question?.answer ?? answer ?? ""), recommended: r.question ? !!r.question.recommend && String(r.question.answer).trim().toLowerCase() === String(r.question.recommend).trim().toLowerCase() : answer === undefined };
			}
			await decideMerge(id.runId, id.opId, { approve, by, ...(reason ? { reason } : {}) });
		},
		decideProposal: (approvalId, o) => decideProposal(approvalId, o),
		createRun: (input) => createRunAs(input),
		// The repository verify and merge use for this run (its recorded settings, else the daemon's), and its target.
		repo: async (runId) => {
			const cfg = await mergeConfigFor(runId).catch(() => null);
			if (!cfg) return null;
			// The operator's target (what runTarget reads), from the run's scope only when it exists.
			const t: any = (await existingScope(runId).then((s) => s?.kvGet({ k: TARGET_KV }) ?? null).catch(() => null))?.value;
			return { remote: cfg.remote, target: (typeof t?.branch === "string" ? t.branch : undefined) ?? cfg.target, workdir: cfg.workdir };
		},
		// The CLI's own paths (capcomd pause / resume / cancel / send), so the API changes state exactly as they do.
		control: async (runId, action, by, agentId) => {
			const who = agentId ? `${agentId} and its descendants have` : `${runId} has`;
			if (action === "pause") {
				const r = await pauseAgents(runId, agentId, by);
				return { changed: r.paused, pending: r.pausing, noop: r.paused.length || r.pausing.length ? null : `${who} no pending or running agent to pause` };
			}
			if (action === "resume") {
				// With an agent, nothing paused in its subtree is a conflict (the CLI's error), reported as the noop.
				const r = await resumeAgents(runId, agentId, by).catch((e) => { if ((e as { code?: string }).code === "conflict") return { resumed: [] as string[] }; throw e; });
				return { changed: r.resumed, pending: [], noop: r.resumed.length ? null : `${who} no paused agent to resume` };
			}
			const r = await cancelAny(runId, agentId, `cancelled by ${by}`, by);
			// A run that hadn't ended is cancelled even with no agent left to stop (runEnded): only an ended run is the noop.
			if (r.kind === "agents") return { changed: r.agents.cancelled, pending: [], noop: r.agents.cancelled.length || r.agents.runEnded ? null : agentId ? `nothing to cancel in ${runId}: every agent has ended` : `nothing to cancel: ${runId} has ended` };
			return { changed: r.agents?.cancelled ?? [], pending: [], noop: r.run.changed ? null : `${runId} is ${r.run.state}; nothing to cancel` };
		},
		// The user's title (PUT/DELETE …/title): the same scope action as the CLI, the MCP tools and `capcomd title` in a VM.
		setAgentTitle: async (runId, agentId, title, key) => {
			const s = await existingScope(runId);
			if (!s) return null;
			try {
				const r = await s.setTitle({ agentId, title, by: "user", setBy: "user", key });
				return { ok: true, title: r.title, titleSource: r.titleSource as never, changed: r.changed };
			} catch (e) {
				const code = (e as { code?: string }).code;
				if (code === "not_found") return null;
				if (code === "usage") return { ok: false, message: (e as Error).message };
				throw e;
			}
		},
		writeTo: async (runId, tag, body, key, skills, files) => {
			try { return await (await import("../primitives/ops")).writeTo(runId, { tag, body, key, ...(skills?.length ? { skills } : {}), ...(files?.length ? { files } : {}) }); }
			catch (e) {
				const err = e as { code?: string; reason?: string; message?: string };
				if (err.reason === "archived" || err.code === "archived") throw new SendRefused(409, "archived", String(err.message));
				if (e instanceof RelayError && ["usage", "config", "conflict"].includes(e.code)) throw new SendRefused(422, "invalid", e.message, "tag");
				throw e;
			}
		},
		send: async (runId, to, body, key, skills, turn, files) => {
			try {
				const r = await sendToAgent(runId, { to, from: "operator", body, key, ...(skills?.length ? { skills } : {}), ...(files?.length ? { files } : {}), ...(turn?.provider ? { provider: turn.provider } : {}), ...(turn?.model ? { model: turn.model } : {}), ...(turn?.effort ? { effort: turn.effort } : {}) });
				return { seq: r.seq, note: r.note, ...((r as { continued?: boolean }).continued ? { continued: true } : {}) };
			} catch (e) {
				const err = e as { code?: string; reason?: string; message?: string };
				if (err.reason === "archived" || err.code === "archived") throw new SendRefused(409, "archived", String(err.message));
				if (err.reason === "invalid") throw new SendRefused(422, "invalid", String(err.message), turn?.provider && !/^(model|effort) /.test(String(err.message)) ? "provider" : /effort/.test(String(err.message)) ? "effort" : "model");
				throw e;
			}
		},
		archive: (runId, by) => archiveOutcome(() => archiveRun(runId, by)),
		restore: (runId, by) => archiveOutcome(() => restoreRun(runId, by)),
		inspectProject: async (path) => { const P = await import("./projects"); return P.inspectProject(path, await projectDeps()); },
		knownProjects: async () => { const P = await import("./projects"); return P.knownProjects(await projectDeps()); },
		setUpProject: async (input) => { const P = await import("./projects"); return P.setUpProject(input, await projectDeps()); },
		initGit: async (path) => { const G = await import("./project-git"); return G.initGit(path, await projectDeps()); },
		openFolder: async (input) => {
			const [F, P, d] = await Promise.all([import("./folder-projects"), import("./projects"), projectDeps()]);
			return F.openFolder(input, d, (p) => P.inspectProject(p, d));
		},
		publishOptions: async (path) => { const G = await import("./project-git"); return G.publishOptions(path, await projectDeps()); },
		publishProject: async (input) => { const G = await import("./project-git"); return G.publishProject(input, await projectDeps()); },
		projectBranches: async (q) => { const P = await import("./projects"); return P.projectBranches(q, await projectDeps()); },
		goal: async (runId) => {
			try { return await (await import("../primitives/goal")).goalView(runId); }
			catch (e) { if (e instanceof RelayError && e.code === "not_found") return null; throw e; }
		},
		goalPatch: async (runId, path, head) => {
			try { return await (await import("../primitives/goal")).goalPatch(runId, path, head); }
			catch (e) { if (e instanceof RelayError && e.code === "not_found") return null; throw e; }
		},
		openPullRequest: (runId, by, o) => goalAction(async () => (await import("../primitives/goal")).openGoalPullRequest(runId, { by, stopped: o?.stopped === true })),
		keepBranch: (runId, by) => goalAction(async () => (await import("../primitives/goal")).keepGoalBranch(runId, { by }) as Promise<{ runId: string; branch: string; base: string; kept: true; changed: boolean }>),
		folderAction: (runId, o) => goalAction(async () => (await import("../primitives/goal")).folderAction(runId, o)),
		brainProposals: async (runId) => {
			if (!(await existingScope(runId))) return null;
			const P = await import("../context/brain-proposals");
			return { runId, proposals: (await P.brainProposals(runId)).map((x) => P.proposalView(x.value)) };
		},
		// One send per run at a time in this daemon: two clients' sends (or a retry with another key) never draft the
		// same proposal twice (groundray-write finds a draft the branch holds anyway).
		sendBrainProposals: async (runId, by, o) => {
			if (!(await existingScope(runId))) return { ok: false, status: 404, code: "not_found", message: `run ${runId} not found` };
			const P = await import("../context/brain-proposals");
			const { actorOf } = await import("../context/groundray-write");
			const prior = brainSends.get(runId) ?? Promise.resolve();
			const mine = prior.catch(() => {}).then(() => P.sendBrainProposals(runId, { by, ...(o?.agentId ? { agentId: o.agentId } : {}) }));
			brainSends.set(runId, mine);
			try { return brainSendOutcome(runId, actorOf(by), await mine); } finally { if (brainSends.get(runId) === mine) brainSends.delete(runId); }
		},
	};
}

/** POST …/brain-proposals/send in flight, by run. */
const brainSends = new Map<string, Promise<unknown>>();

/** A goal-branch action's RelayError as the API's refusal: not_found 404, conflict 409, usage 422; anything else throws (500). */
async function goalAction<T>(f: () => Promise<T>): Promise<GoalOutcome<T>> {
	try { return { ok: true, body: await f() }; }
	catch (e) {
		if (!(e instanceof RelayError)) throw e;
		if (e.code === "not_found") return { ok: false, status: 404, code: "not_found", message: e.message };
		if (e.code === "conflict") return { ok: false, status: 409, code: e.reason === "stopped" ? "stopped" : "conflict", message: e.message };
		if (e.code === "usage" || e.code === "config") return { ok: false, status: 422, code: "invalid", message: e.message };
		throw e;
	}
}

/** Project setup runs in the daemon's own environment, with its logins and its forges (plugin API §7.4). */
async function projectDeps(): Promise<import("./projects").ProjectDeps> {
	const P = await import("./projects");
	return { env: process.env, logins: async () => (await import("./settings")).projectLogins(), ghReady: () => P.publishLogin() };
}

/**
 * Capability profiles.propose: the user's decision on a proposal. Create writes the profile (src/profiles/propose.ts,
 * one of this process's profile writes) where they picked, with their changes, trusts its persona and skills, then
 * records the decision (the proposer continues); Decline records it with their note. A profile that can't be written is
 * a 422 (409 when its name is taken now), and nothing is recorded: the proposal stays open.
 */
async function decideProposal(approvalId: string, o: { create: boolean; by: string; note?: string | null; place?: "project" | "user"; profile?: { name?: string; values?: Record<string, string | null>; persona?: string | null } }): Promise<ProposalOutcome> {
	const id = parseApprovalId(approvalId);
	const no = (status: 404 | 409 | 422, code: string, message: string, field?: string): ProposalOutcome => ({ ok: false, status, code, message, ...(field ? { field } : {}) });
	if (!id) return no(404, "not_found", `approval ${approvalId} not found`);
	const s = await existingScope(id.runId);
	const q = (s ? await s.getQuestion({ questionId: id.opId }).catch(() => null) : null) as import("../actors/questions").QuestionRow | null;
	if (!s || !q || q.kind !== "profile" || !q.proposal) return no(404, "not_found", `approval ${approvalId} not found`);
	if (q.state !== "open") return no(409, "already_decided", `the proposal is ${q.state === "withdrawn" ? "withdrawn" : "already decided"}`);
	const decided = (e: unknown): ProposalOutcome | null => {
		const code = String((e as { code?: string }).code ?? "");
		return ["already_answered", "conflict"].includes(code) ? no(409, "already_decided", (e as Error).message) : null;
	};
	if (!o.create) {
		try { await s.decideProposal({ questionId: q.questionId, by: o.by, outcome: "declined", note: o.note ?? null }); } catch (e) { const r = decided(e); if (r) return r; throw e; }
		return { ok: true, profile: null, event: null };
	}
	const P = await import("../profiles/propose");
	const { ProfileWriteError } = await import("../profiles/write");
	const { profileWrite, changesOf } = await import("./profiles");
	const p = q.proposal, place = o.place ?? p.place;
	let made: { c: import("../profiles/propose").CreatedProfile; edited: boolean };
	try {
		made = await profileWrite(() => {
			const { input, edited } = P.asCreated({ name: p.name, extends: p.extends, values: p.values, persona: p.persona, place: p.place }, o.profile);
			return { c: P.createProposedProfile(input, { place, agentsFile: p.agentsFile, source: process.env, by: o.by }), edited };
		});
	} catch (e) {
		if (e instanceof P.ProposalError) return no(422, "invalid", e.message, e.field?.replace(/^values\./, ""));
		if (e instanceof ProfileWriteError) return no(e.code === "conflict" ? 409 : e.code === "not_found" ? 404 : 422, e.code === "read_only" ? "invalid" : e.code, e.message, e.field);
		throw e;
	}
	const created = { name: made.c.name, place, edited: made.edited };
	try { await s.decideProposal({ questionId: q.questionId, by: o.by, outcome: "created", created }); } catch (e) { const r = decided(e); if (r) return r; throw e; }
	const { profileChanges } = await import("../profiles/write");
	const changes = changesOf(profileChanges(undefined, made.c.after.profiles[made.c.name]));
	const where = place === "user" ? "for all projects" : `in ${p.project ?? "the project"}`;
	return { ok: true, profile: created, event: {
		entity: `profile:${created.name}`, text: `Profile ${created.name} was created ${where}${made.edited ? " with your changes" : ""}, as ${q.agentId} proposed.`,
		data: { name: created.name, version: made.c.version, previousVersion: 0, layer: made.c.layer, path: made.c.file, changes, proposal: { approvalId, runId: id.runId, agentId: q.agentId, edited: made.edited } },
	} };
}
