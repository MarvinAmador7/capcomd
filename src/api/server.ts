// harness.v1 server (docs/harness-architecture.md §6-7): Hono app on the 0600 Unix socket. JSON routes are the oRPC
// contract (src/api/contract.ts) served by OpenAPIHandler; the SSE stream and the write routes (decision, runs.create,
// run controls, messages) are native Hono routes because they need SSE framing, Last-Event-ID and Idempotency-Key.
// Every non-2xx body is ApiError {code, message}.
import { list as listArtifacts } from "../artifacts/store";
import { decideKey, keyAsks } from "../artifacts/keys";
import * as Share from "../share/service";
import { HostError } from "../share/types";
import { again as againChange, answer as answerChange, changes as changesOf, start as startChange, stop as stopChange, stopAll as stopChanges } from "../artifacts/quick";
import { address as artifactAddress, all as allArtifacts, decide as decideAsk, deleted as deletedArtifacts, drop as dropArtifact, restore as restoreArtifact, update as updateArtifact } from "../artifacts/service";
import { begin as beginSignIn, cancel as stopSigningIn, forget as forgetConnection, view as connectionView } from "../connections/client";
import { KINDS, read as readConnections } from "../connections/store";
import { ArtifactAskedBody, ArtifactRulesBody, ArtifactOpenBody, ArtifactChangeBody, ArtifactAnswerBody, ArtifactShareBody, ArtifactShareUpdateBody, ArtifactTalkBody, ShareAskBody, ShareHostBody, ArtifactPatch, ConnectionAskBody, ConnectionBody, VaultAskBody, VaultKeyBody, VaultKeyPatch } from "./contract";
import * as K from "../vault/keys";
import { read as readVault, VaultError } from "../vault/store";
import { type SentFile, FILE_ID, FILE_MAX_BYTES, FileRefused, filePath, putFile, putPath, resolveFiles } from "../files/store";
import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { implement, ORPCError } from "@orpc/server";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import type { z } from "zod";
import { ProfileSoulBody, SoulRevBody, BoxdConnectBody, BoxdDisconnectBody, BoxdKeyBody, BrainProposalsSendBody, CAPABILITY_NAMES, contract, CreateRunBody, EVIDENCE_EXHIBIT_MAX_BYTES, EVIDENCE_PAGE_DEFAULT, ExhibitBody, FolderActionBody, type EventsPage, type EventsQuery, FRONT_WAIT_DEFAULT_MS, FrontDecisionBody, FrontMergeBody, FrontVerifyBody, type PluginDetail, type Plugins, MESSAGE_BODY_MAX_BYTES, ProfilePersonaBody, ProfileWriteBody, ProjectFolderBody, ProjectGitInitBody, ProjectPublishBody, ProjectSetupBody, PullRequestBody, StreamFrames, THREAD_PAGE_MAX, TRANSCRIPT_PAGE_MAX } from "./contract";
import { resolveSkills } from "../agents/skills";
import { listSchemas } from "../schemas";
import { mediaOfPath, sniffImage, workspacePath } from "../../packages/agent-thread/src/index";
import { authenticate, loadClients, pluginClients, type AuthedClient, type ClientRecord, type ClientScope } from "./clients";
import type { PluginDetail as HostPluginDetail, PluginProtocol, PluginSummary as HostPluginSummary } from "../../packages/plugin/src/host/host";
import type { ContributionStore } from "../../packages/plugin/src/host/context";
import type { Principal } from "../../packages/plugin/src/shapes";
import { Redactor } from "../agents/redact";
import { ProtocolError, type FrameSink } from "../../packages/plugin/src/host/process";
import { PluginError, type PluginErrorCode } from "../../packages/plugin/src/errors";
import type { PluginStore } from "../plugins/storage";
import { bodyHash, resolveDecide, type DecideBody } from "./idempotency";
import { CreateRunError, entityOf, envelopes, isQuestionApproval, isProposalApproval, messagesOf, SendRefused, toEnvelope, type CreateRunInput, type HarnessSource } from "./source";
import { isoTs, type HarnessEvent } from "./envelope";
import { agentIds, EVENTS_PAGE_MAX, eventTypes, listParam, matches, reachedStates, type EventFilter } from "./events-wait";
import { lifecycleEvents } from "./lifecycle";
import { daemonEnvelope, harnessState, type HarnessState } from "./state";
import { currentRecovery } from "../utils/recovery";
import { parseSettingsPatch } from "./sandboxes";
import { daemonBoxdConnect, type BoxdConnect } from "./boxd-connect";
import { runFiles } from "./run-files";
import { onLiveItems } from "../agents/live-items";
import { isListedProvider, PROVIDER_LABEL } from "../providers/registry";
import { resourceActionEvent, resourceDeletedEvent } from "../providers/machine-audit";
import { toRelayError, type ErrorCode } from "../core/errors";
import type { FrontDoorOps, FrontOp } from "./front-door";
import { addExhibit, artifactSlice, evidencePage, evidenceStore, isTextArtifact } from "../cli/commands/evidence";
import { EvidenceStoreError, type EvidenceStore } from "../verification/store";

export const HEARTBEAT_MS = 15_000;
/** events.wait's look interval while its scope pushes its appends (a fallback for a tell lost while reconnecting). */
export const WAIT_FALLBACK_MS = 5000;

/** What a raw-bytes route serves a file as (see the routes). */
export function servedType(bytes: Uint8Array, hint: string | null): { type: string; inline: boolean } {
	const img = sniffImage(bytes);
	if (img) return { type: img, inline: true };
	if (hint && /^(video|audio)\//.test(hint)) return { type: hint, inline: true };
	const text = bytes.length <= 5 * 1024 * 1024 && !bytes.includes(0) ? new TextDecoder("utf-8", { fatal: true }) : null;
	try { if (text) { text.decode(bytes); return { type: "text/plain; charset=utf-8", inline: true }; } } catch { /* not UTF-8 */ }
	return { type: "application/octet-stream", inline: false };
}
const STATUS_CODE: Record<number, string> = { 400: "invalid", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 422: "invalid", 503: "unavailable" };
/** POST routes that need the configure scope (projects.setup, projects.git). */
const CONFIGURE_POSTS = new Set(["/v1/projects", "/v1/projects/git-init", "/v1/projects/publish", "/v1/projects/folder", "/v1/files/local"]);
/** POST …/brain-proposals/send (capability context.brain_proposals): the configure scope too (drafts in the caller's name). */
const ARTIFACT_WRITES = /^\/v1\/(artifacts\/[^/]+(\/restore|\/changes(\/[^/]+)?|\/share(\/update|\/rules)?|\/asked\/[^/]+|\/talks\/[^/]+)?|share-asks\/[^/]+|artifact-key-asks\/[^/]+|share-hosts\/[^/]+|connections\/[^/]+|connection-asks\/[^/]+|vault\/(keys(\/[^/]+)?|asks\/[^/]+))$/;
const BRAIN_SEND = /^\/v1\/runs\/[^/]+\/brain-proposals\/send$/;
/** Connect boxd (capability sandboxes.connect): every route, GET too, needs the configure scope. */
const BOXD_CONNECT = /^\/v1\/sandboxes\/boxd\/(connect(\/cancel)?|key)$/;
const err = (c: Context, status: 401 | 403 | 404 | 409 | 413 | 422 | 503 | 504, code: string, message: string, extra: Record<string, unknown> = {}) => c.json({ code, message, ...extra }, status);

/** agent.activity_changed: at most one frame per agent per this many ms (ACTIVITY_DOC). */
export const ACTIVITY_MS = 1000;
/** agent.thread_item_changed: stored items are looked for this often, and when one is written here (src/agents/live-items.ts). */
export const THREAD_MS = 250;
/** A query flag set: `true` or `1`. */
const asked = (v: string | undefined) => v === "true" || v === "1";

/** Capability profiles.propose: a decision's `place` and `profile` (the user's changes), checked; a string says what's wrong
 *  (`<field>: …`). */
function proposalChanges(raw: Record<string, unknown>): Pick<DecideBody, "place" | "profile"> | string {
	const out: Pick<DecideBody, "place" | "profile"> = {};
	if (raw.place !== undefined) {
		if (raw.place !== "project" && raw.place !== "user") return "place: project or user (All projects)";
		out.place = raw.place;
	}
	if (raw.profile !== undefined) {
		const p = raw.profile as Record<string, unknown> | null;
		if (!p || typeof p !== "object" || Array.isArray(p)) return "profile: {name?, values?, persona?}";
		const prof: NonNullable<DecideBody["profile"]> = {};
		if (p.name !== undefined) { if (typeof p.name !== "string") return "name: a profile name"; prof.name = p.name; }
		if (p.values !== undefined) {
			const v = p.values as Record<string, unknown> | null;
			if (!v || typeof v !== "object" || Array.isArray(v) || Object.values(v).some((x) => x !== null && typeof x !== "string")) return "values: {<field id>: <value> | null}";
			prof.values = v as Record<string, string | null>;
		}
		if (p.persona !== undefined) { if (p.persona !== null && typeof p.persona !== "string") return "persona: its text, or null"; prof.persona = p.persona as string | null; }
		out.profile = prof;
	}
	return out;
}
/** GET …/thread: a page stops at about this many bytes of items (`next` says where to go on). */
export const THREAD_PAGE_MAX_BYTES = 4 * 1024 * 1024;
/** The daemon's plugin host as the gateway uses it (capabilities plugins and plugins.protocol, plugin API §9, §13.2). */
export type GatewayHost = {
	detail(name: string): HostPluginDetail | null;
	enable(name: string, by?: string): Promise<HostPluginSummary>;
	disable(name: string): Promise<HostPluginSummary>;
	protocol: PluginProtocol;
	/** What the plugins registered: their API routes (/v1/x/<name>/…) and feature flags (plugin API §4.7.3). */
	contributions: Pick<ContributionStore, "list">;
};
export type ServerOptions = {
	source: HarnessSource; clients?: () => ClientRecord[]; plugins?: () => z.infer<typeof Plugins>["plugins"]; heartbeatMs?: number; pollMs?: number; waitFallbackMs?: number; activityMs?: number; threadMs?: number; snapshotSteps?: number; state?: HarnessState;
	/** A plugin route's handler deadline (plugin API §4.7.3; default ROUTE_DEADLINE_MS). */
	routeDeadlineMs?: number;
	/** The plugin host behind GET /v1/plugins/{name}, the controls and the out-of-process protocol (absent: 404 / 409). */
	pluginHost?: GatewayHost;
	/** A plugin's private storage (src/plugins/storage.ts), for its /v1/plugins/{name}/storage routes. */
	pluginStorage?: (plugin: string) => PluginStore;
	/** A front door's verify, merge and approval (capability ops.front_door, src/api/front-door.ts; absent: 404). */
	frontDoor?: FrontDoorOps;
	/** The evidence store behind the evidence routes (capability evidence; default: the daemon's, `<state>/evidence`). */
	evidence?: EvidenceStore;
	/** Connect boxd (capability sandboxes.connect, src/api/boxd-connect.ts): the daemon's, started once; absent: made on the first request. */
	boxdConnect?: BoxdConnect;
};

/** The out-of-process protocol's routes (plugin API §9.3-§9.6): only the plugin's own token, whatever its scopes. */
const PROTOCOL_ROUTE = /^\/v1\/plugins\/[^/]+\/(sessions|hooks|storage)(\/|$)/;
const PLUGIN_CONTROL = /^\/v1\/plugins\/[^/]+\/(enable|disable)$/;
const PLUGIN_STATUS: Record<PluginErrorCode, 403 | 404 | 409 | 422 | 503> = { forbidden: 403, not_found: 404, conflict: 409, invalid: 422, widening: 422, unsupported: 422, disposed: 409, timeout: 503, unavailable: 503 };
/** A plugin route's thrown PluginError (plugin API §4.7.3); any other code, or any other throw, is 500 "plugin error". */
const ROUTE_STATUS: Partial<Record<PluginErrorCode, 403 | 404 | 409 | 422 | 503>> = { forbidden: 403, not_found: 404, conflict: 409, invalid: 422, unavailable: 503 };
const PLUGIN_ROUTES = "/v1/x/";
/** Capability ops.front_door: a decision on a merge needs the approve scope, as POST /v1/approvals/{id}/decision does. */
const FRONT_DECISION = /^\/v1\/runs\/[^/]+\/merges\/[^/]+\/decision$/;
/** A front door's operation refused: its relay.v1 code as the gateway's status and code (ApiError `relay` keeps it). */
const FRONT_STATUS: Record<ErrorCode, [422 | 404 | 409 | 503, string]> = {
	usage: [422, "invalid"], config: [422, "invalid"], not_found: [404, "not_found"], conflict: [409, "conflict"], run_failed: [409, "conflict"], engine_unreachable: [503, "unavailable"], engine_recovering: [503, "unavailable"],
};

/** A plugin route's request body is at most this many bytes; a bigger one is 413 before the handler runs (§4.7.3). */
export const ROUTE_BODY_MAX_BYTES = 1024 * 1024;
/** A plugin route's handler that hasn't answered by then is 504 `timeout`, its signal aborted (§4.7.3). */
export const ROUTE_DEADLINE_MS = 30_000;

/** A request's body as text, or null once it is over `max` bytes: read no further than that, whatever its
 *  content-length says (a chunked body has none). */
async function cappedText(req: Request, max: number): Promise<string | null> {
	const declared = Number(req.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > max) return null;
	if (!req.body) return "";
	const reader = req.body.getReader(), chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) { await reader.cancel().catch(() => {}); return null; }
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** A route pattern's `{name}` segment (plugin API §4.7.3); any other segment is literal. */
const ROUTE_PARAM = /^\{([^{}]+)\}$/;
/** How many `{param}` segments a route pattern has: the fewest wins at the gateway. Counted by segment, not by name, as
 *  the manifest validator counts them, so `/{x}/{x}` has two. */
const paramCount = (pattern: string): number => pattern.split("/").filter((s) => ROUTE_PARAM.test(s)).length;

/** A plugin route's params when `path` matches its `pattern`: a `{name}` segment takes one path segment; null otherwise. */
export function routeParams(pattern: string, path: string): Record<string, string> | null {
	const want = pattern.split("/"), got = path.split("/");
	if (want.length !== got.length) return null;
	const params: Record<string, string> = {};
	for (const [i, w] of want.entries()) {
		const name = ROUTE_PARAM.exec(w)?.[1];
		if (name === undefined) { if (w !== got[i]) return null; continue; }
		if (!got[i]) return null;
		try { params[name] = decodeURIComponent(got[i]!); } catch { return null; }
	}
	return params;
}

/** Whom a plugin route runs as (plugin API §11.2): the caller, never the plugin. A read-only client is a viewer. */
function callerPrincipal(cl: AuthedClient): Principal {
	if (cl.plugin) return { kind: "plugin", name: cl.plugin, scopes: cl.scopes.filter((s): s is "read" | "steer" | "configure" => s !== "approve") };
	return cl.scopes.every((s) => s === "read") ? { kind: "viewer", clientId: cl.clientId } : { kind: "operator", clientId: cl.clientId };
}

/** The plugin socket's door (plugin API §5.5 step 4, §9.2): only a token the daemon minted for a plugin's process gets
 *  through, so nothing else sees the daemon there before its plugins have loaded and the harness socket opens. */
export function pluginsOnly(fetch: (req: Request) => Response | Promise<Response>): (req: Request) => Response | Promise<Response> {
	return (req) => authenticate(req.headers.get("authorization"), pluginClients())
		? fetch(req)
		: Response.json({ code: "unauthorized", message: "this socket serves the plugins capcomd starts (CAPCOMD_PLUGIN_TOKEN); clients use the harness socket" }, { status: 401 });
}

export function harnessApp(o: ServerOptions) {
	const src = o.source;
	const clients = o.clients ?? (() => loadClients());
	const heartbeatMs = o.heartbeatMs ?? HEARTBEAT_MS;
	const pollMs = o.pollMs ?? 500;
	const oneRun = async (runId: string) => (src.run ? await src.run(runId) : (await src.runs()).find((r) => r.id === runId)) ?? null;
	// events.wait's look interval while its scope pushes appends: only a fallback. A server given its own pollMs (tests)
	// keeps that one.
	const waitFallbackMs = o.waitFallbackMs ?? o.pollMs ?? WAIT_FALLBACK_MS;
	const activityMs = o.activityMs ?? ACTIVITY_MS;
	const threadMs = o.threadMs ?? THREAD_MS;
	const routeDeadlineMs = o.routeDeadlineMs ?? ROUTE_DEADLINE_MS;
	// (clientId, key) → stored outcome and approvalId → decision, persisted so a retry after restart replays.
	const state = o.state ?? harnessState();
	// Capability evidence: the daemon's store, opened on the first request for it.
	let evidenceOpened = o.evidence;
	const evidence = () => (evidenceOpened ??= evidenceStore());
	// approvalId → in-flight decision; claimed synchronously before any await so concurrent requests cannot both decide.
	const inflight = new Map<string, { kid: string; hash: string; done: Promise<Record<string, unknown> | null> }>();
	// runs.create: (clientId, key) → in-flight start.
	type Outcome = { status: number; body: object };
	const creating = new Map<string, { hash: string; done: Promise<Outcome> }>();
	// Daemon/project streams: known runs missing from the list whose log was already read for run.deleted. Each is read
	// once per daemon (again only after it is listed and then missing again), never on every 500ms tick: a state file
	// holding hundreds of runs this daemon doesn't list (another ledger's) turned every tick into hundreds of actor calls.
	const deletionChecked = new Set<string>();

	const os = implement(contract).$context<{ client: AuthedClient }>();
	/** A profile read's answer, or its refusal as the client's error. */
	const answered = async <T>(ask: () => Promise<{ ok: true; body: T } | import("./profiles").ProfileRefusal>): Promise<T> => {
		let r: Awaited<ReturnType<typeof ask>>;
		try { r = await ask(); } catch (e) {
			if (e instanceof CreateRunError) throw new ORPCError("UNPROCESSABLE_CONTENT", { message: e.message });
			throw e;
		}
		if (r.ok) return r.body;
		throw new ORPCError(r.status === 404 ? "NOT_FOUND" : "UNPROCESSABLE_CONTENT", { message: r.message });
	};
	const nf = (what: string) => new ORPCError("NOT_FOUND", { message: `${what} not found` });
	/**
	 * GET /v1/events/wait (capability events.wait; src/api/events-wait.ts has the rules). Each
	 * look reads every event after the cursor, so nothing appended between two looks is missed; the cursor ends at the
	 * highest seq looked at. A run's log is read whole once (entitySeq counts from its start, as the plain replay's do),
	 * then only what is new.
	 *
	 * A wait looks again as soon as its scope says it appended (the run scope's eventsChanged through the source's
	 * subscribeEvents, the daemon's onDaemonEvent), subscribed before its first look: an append after that look tells it,
	 * one before it is in it. A tell only says "look now"; the look still decides. A slow poll (waitFallbackMs) stays,
	 * for a tell lost while the feed reconnects; with no push from the source, it polls every pollMs as before.
	 */
	const eventsPage = async (input: z.infer<typeof EventsQuery>, signal?: AbortSignal): Promise<z.infer<typeof EventsPage>> => {
		let filter: EventFilter;
		try { filter = { types: eventTypes(listParam(input.type)), agents: agentIds(listParam(input.agent)) }; } catch (e) {
			throw new ORPCError("BAD_REQUEST", { message: (e as Error).message });
		}
		const scope = input.scope, after = input.after ?? 0;
		if (scope !== "daemon" && !scope.startsWith("run-")) throw new ORPCError("BAD_REQUEST", { message: "type, agent and wait take a run or the daemon scope (a project's stream has only run.created)" });
		const deadline = Date.now() + (input.wait ?? 0) * 1000;
		// Before-or-after: the named agents' states, read before the events (a state changes with its event's append).
		const agentsBefore = scope === "daemon" ? null : await src.agents(scope);
		if (scope !== "daemon" && agentsBefore === null) throw nf(scope);
		const log: HarnessEvent[] = [];
		const counts = new Map<string, number>();
		let cursor = after, read = 0;
		const look = async (): Promise<HarnessEvent[]> => {
			const fresh: HarnessEvent[] = scope === "daemon"
				? state.daemonEvents(read).map(daemonEnvelope)
				: (await src.events(scope, read)).map((e) => { const k = entityOf(scope, e); const n = (counts.get(k) ?? 0) + 1; counts.set(k, n); return toEnvelope(scope, e, n); });
			const found: HarnessEvent[] = [];
			for (const e of fresh) {
				if (found.length >= EVENTS_PAGE_MAX) break; // a full page: the cursor stays on its last event
				read = Math.max(read, e.seq);
				if (scope !== "daemon") log.push(e);
				if (e.seq <= cursor) continue;
				cursor = e.seq;
				if (matches(filter, e)) found.push(e);
			}
			return found;
		};
		// The daemon's events are kept in memory: read from the cursor. A run's whole log once, for entitySeq and `reached`.
		if (scope === "daemon") read = after;
		// Subscribed before the first look (a wait only): a tell that comes while no nap is waiting makes the next nap
		// return at once, so one during a look isn't lost.
		let told = false, wake: (() => void) | null = null;
		const poke = () => { if (wake) { const w = wake; wake = null; w(); } else told = true; };
		const unsubscribe = (input.wait ?? 0) > 0 && !signal?.aborted
			? (scope === "daemon" ? state.onDaemonEvent?.(poke) : src.subscribeEvents?.(scope, poke)) ?? null
			: null;
		const napMs = unsubscribe ? waitFallbackMs : pollMs;
		const nap = (ms: number) => new Promise<void>((ok) => {
			if (told || signal?.aborted) { told = false; ok(); return; }
			const t = setTimeout(() => { wake = null; ok(); }, ms);
			wake = () => { clearTimeout(t); ok(); };
		});
		signal?.addEventListener("abort", poke);
		try {
			let events = await look();
			if (events.length) return { events, cursor, reached: [], timedOut: false };
			const reached = reachedStates(filter, agentsBefore, log, after);
			if (reached.length) return { events: [], cursor, reached, timedOut: false };
			while (Date.now() < deadline && !signal?.aborted) {
				await nap(Math.max(1, Math.min(napMs, deadline - Date.now())));
				if (signal?.aborted) break;
				events = await look();
				if (events.length) return { events, cursor, reached: [], timedOut: false };
			}
			return { events: [], cursor, reached: [], timedOut: input.wait !== undefined && input.wait > 0 };
		} finally {
			signal?.removeEventListener("abort", poke);
			unsubscribe?.();
		}
	};
	const router = {
		// The kernel's features, then the flags active plugins added (x.<plugin>.<flag>, plugin API §4.7.3).
		health: os.health.handler(() => ({ ok: true as const, api: "harness.v1" as const, version: src.version, capabilities: [...CAPABILITY_NAMES, ...(o.pluginHost?.contributions.list("capability").map((e) => e.key) ?? [])], recovery: currentRecovery() })),
		projects: {
			list: os.projects.list.handler(() => src.projects()),
			inspect: os.projects.inspect.handler(({ input }) => src.inspectProject(input.path)),
			known: os.projects.known.handler(async () => ({ projects: await src.knownProjects() })),
			// Served natively below (Idempotency-Key, the configure scope): this handler is never reached.
			setup: os.projects.setup.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			// Served natively below (refusals carry `field` and `problem`; the POSTs take an Idempotency-Key): never reached.
			folder: os.projects.folder.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			gitInit: os.projects.gitInit.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			publishOptions: os.projects.publishOptions.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			publish: os.projects.publish.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			branches: os.projects.branches.handler(({ input }) => src.projectBranches(input)),
		},
		artifacts: {list: os.artifacts.list.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), open: os.artifacts.open.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), update: os.artifacts.update.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), restore: os.artifacts.restore.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), change: os.artifacts.change.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), answer: os.artifacts.answer.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), stop: os.artifacts.stop.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), share: os.artifacts.share.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), sendShare: os.artifacts.sendShare.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), unshare: os.artifacts.unshare.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), talk: os.artifacts.talk.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), answerShare: os.artifacts.answerShare.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), answerKey: os.artifacts.answerKey.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), connectHost: os.artifacts.connectHost.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), disconnectHost: os.artifacts.disconnectHost.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), remove: os.artifacts.remove.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), },
		connections: { change: os.connections.change.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), remove: os.connections.remove.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), answer: os.connections.answer.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), },
		vault: { list: os.vault.list.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), add: os.vault.add.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), update: os.vault.update.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), remove: os.vault.remove.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }), answer: os.vault.answer.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }) },
		feed: os.feed.handler(async () => src.feed()),
		runs: {
			list: os.runs.list.handler(() => src.runs()),
			get: os.runs.get.handler(async ({ input }) => (await oneRun(input.runId)) ?? (() => { throw nf(input.runId); })()),
			board: os.runs.board.handler(async ({ input }) => {
				const page = await src.board(input.runId, input.since ?? 0, input.next).catch((error) => {
					const { code } = toRelayError(error);
					if (code === "conflict") throw new ORPCError("CONFLICT", { message: "Board cursor ahead of this run. Refresh from zero." });
					if (code === "engine_recovering" || code === "engine_unreachable") throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Board temporarily unavailable." });
					throw error;
				});
				if (!page) throw nf(input.runId);
				return page;
			}),
			trace: os.runs.trace.handler(({ input }) => src.trace(input.runId)),
			messages: os.runs.messages.handler(async ({ input }) => messagesOf(await src.events(input.runId, 0)).filter((m) => m.seq > (input.after ?? 0))),
			lifecycle: os.runs.lifecycle.handler(async ({ input }) => {
				if ((await src.agents(input.runId)) === null) throw nf(input.runId);
				return lifecycleEvents(input.runId, await src.events(input.runId, 0)).filter((e) => e.seq > (input.after ?? 0));
			}),
			files: os.runs.files.handler(async ({ input }) => {
				const agents = await src.agents(input.runId);
				if (agents === null) throw nf(input.runId);
				if (input.agentId && !agents.some((a) => a.id === input.agentId)) throw nf(input.agentId);
				const [events, repo] = await Promise.all([src.events(input.runId, 0), src.repo(input.runId)]);
				return runFiles({ runId: input.runId, events, repo, ...(input.agentId ? { agentId: input.agentId } : {}), ...(input.limit ? { limit: input.limit } : {}) });
			}),
			goal: os.runs.goal.handler(async ({ input }) => (await src.goal(input.runId)) ?? (() => { throw nf(`goal branch of ${input.runId}`); })()),
			goalPatch: os.runs.goalPatch.handler(async ({ input }) => {
				const p = await src.goalPatch(input.runId, input.path, input.head);
				if (!p) throw nf(`goal branch of ${input.runId}`);
				if (!("error" in p)) return p;
				throw p.error === "not_found" ? new ORPCError("NOT_FOUND", { message: p.message }) : new ORPCError("CONFLICT", { message: p.message });
			}),
			// Served natively below (Idempotency-Key, the steer scope): never reached.
			pullRequest: os.runs.pullRequest.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			folder: os.runs.folder.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			keepBranch: os.runs.keepBranch.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			brainProposals: os.runs.brainProposals.handler(async ({ input }) => (await src.brainProposals(input.runId)) ?? (() => { throw nf(`run ${input.runId}`); })()),
			// Served natively below (Idempotency-Key, the configure scope): never reached.
			sendBrainProposals: os.runs.sendBrainProposals.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		agents: {
			tree: os.agents.tree.handler(async ({ input }) => (await src.agents(input.runId)) ?? (() => { throw nf(input.runId); })()),
			transcript: os.agents.transcript.handler(async ({ input }) => {
				const limit = Math.min(input.limit ?? 200, TRANSCRIPT_PAGE_MAX);
				const items = await src.transcript(input.runId, input.agentId, input.after ?? 0, limit + 1);
				if (!items) throw nf(input.agentId);
				const page = items.slice(0, limit);
				return { items: page, next: items.length > limit ? page.at(-1)!.seq : null };
			}),
			thread: os.agents.thread.handler(async ({ input }) => {
				const limit = Math.min(input.limit ?? 200, THREAD_PAGE_MAX);
				const items = await src.thread(input.runId, input.agentId, input.after ?? 0, limit + 1, asked(input.internal));
				if (!items) throw nf(input.agentId);
				// At most `limit` items and about THREAD_PAGE_MAX_BYTES of them (always at least one).
				const page: typeof items = [];
				let bytes = 0;
				for (const it of items.slice(0, limit)) {
					const n = Buffer.byteLength(JSON.stringify(it));
					if (page.length && bytes + n > THREAD_PAGE_MAX_BYTES) break;
					page.push(it); bytes += n;
				}
				return { items: page, next: items.length > page.length ? page.at(-1)!.seq : null };
			}),
			// Capability agents.thread_tail: the newest items by position, about THREAD_PAGE_MAX_BYTES of them at most (always
			// at least one). The cursor is read first: a write after it comes back by GET …/thread?after=cursor.
			soul: os.agents.soul.handler(async ({ input }) => (await src.souls.agent(input.runId, input.agentId, input.repo)) ?? (() => { throw nf(input.agentId); })()),
			threadTail: os.agents.threadTail.handler(async ({ input }) => {
				const limit = Math.min(input.limit ?? 100, THREAD_PAGE_MAX);
				const cursor = await src.threadHead(input.runId);
				const items = await src.threadBefore(input.runId, input.agentId, input.before ?? null, limit + 1, asked(input.internal));
				if (!items) throw nf(input.agentId);
				const page: typeof items = [];   // newest first
				let bytes = 0;
				for (const it of items.slice(0, limit)) {
					const n = Buffer.byteLength(JSON.stringify(it));
					if (page.length && bytes + n > THREAD_PAGE_MAX_BYTES) break;
					page.push(it); bytes += n;
				}
				const before = items.length > page.length ? page.at(-1)!.order : null;
				return { items: page.reverse(), before, cursor };
			}),
			// Raw bytes: served by the native route below (this handler is never reached).
			workspace: os.agents.workspace.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		attachments: {
			get: os.attachments.get.handler(async ({ input }) => (await src.attachment(input.runId, input.attachmentId)) ?? (() => { throw nf(input.attachmentId); })()),
			content: os.attachments.content.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		evidence: {
			list: os.evidence.list.handler(async ({ input }) => {
				if ((await src.agents(input.runId)) === null) throw nf(input.runId);
				const { runId, fields, limit, cursor, ...filter } = input;
				try { return evidencePage(evidence().listRecords(runId, filter), { ...(fields ? { fields: fields.split(",") } : {}), limit: limit ?? EVIDENCE_PAGE_DEFAULT, ...(cursor ? { cursor } : {}) }); } catch (e) {
					if (e instanceof EvidenceStoreError) throw new ORPCError("UNPROCESSABLE_CONTENT", { message: e.message });
					throw e;
				}
			}),
			get: os.evidence.get.handler(async ({ input }) => ((await src.agents(input.runId)) !== null && evidence().getRecord(input.runId, input.evidenceId)) || (() => { throw nf(input.evidenceId); })()),
			// Served natively below (a slice as JSON or a binary's bytes; the steer scope and the body's cap): never reached.
			artifact: os.evidence.artifact.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			add: os.evidence.add.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		runOptions: { get: os.runOptions.get.handler(async ({ input }) => {
			try { return await src.runOptions(input.repo); } catch (e) {
				if (e instanceof CreateRunError) throw new ORPCError("UNPROCESSABLE_CONTENT", { message: e.message });
				throw e;
			}
		}) },
		// Capability profiles: as GET /v1/run-options, a `repo` that isn't a project is 422.
		profiles: {
			list: os.profiles.list.handler(async ({ input }) => {
				try { return await src.profiles(input.repo); } catch (e) {
					if (e instanceof CreateRunError) throw new ORPCError("UNPROCESSABLE_CONTENT", { message: e.message });
					throw e;
				}
			}),
			// Capability profiles.edit: one profile as rows; 404 for a name that isn't one, 422 when they can't be read.
			get: os.profiles.get.handler(async ({ input }) => {
				let r: Awaited<ReturnType<typeof src.profile>>;
				try { r = await src.profile(input.name, input.repo); } catch (e) {
					if (e instanceof CreateRunError) throw new ORPCError("UNPROCESSABLE_CONTENT", { message: e.message });
					throw e;
				}
				if (r.ok) return r.detail;
				throw new ORPCError(r.status === 404 ? "NOT_FOUND" : "UNPROCESSABLE_CONTENT", { message: r.message });
			}),
			// Served natively below (Idempotency-Key, the configure scope): never reached.
			update: os.profiles.update.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			// Capability profiles.work: its newest agents; a `repo` that isn't a project is 422.
			work: os.profiles.work.handler(async ({ input }) => {
				try { return await src.profileWork(input.name, input.repo, input.limit ?? 10); } catch (e) {
					if (e instanceof CreateRunError) throw new ORPCError("UNPROCESSABLE_CONTENT", { message: e.message });
					throw e;
				}
			}),
			// Capability profiles.persona: the one route that serves a persona's text.
			persona: os.profiles.persona.handler(async ({ input }) => {
				let r: Awaited<ReturnType<typeof src.persona>>;
				try { r = await src.persona(input.name, input.repo); } catch (e) {
					if (e instanceof CreateRunError) throw new ORPCError("UNPROCESSABLE_CONTENT", { message: e.message });
					throw e;
				}
				if (r.ok) return r.persona;
				throw new ORPCError(r.status === 404 ? "NOT_FOUND" : "UNPROCESSABLE_CONTENT", { message: r.message });
			}),
			updatePersona: os.profiles.updatePersona.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			// Capability profiles.soul; the writes are served natively below.
			soul: os.profiles.soul.handler(({ input }) => answered(() => src.souls.get(input.name, input.repo))),
			reads: os.profiles.reads.handler(({ input }) => answered(() => src.souls.reads(input.name, input.repo))),
			updateSoul: os.profiles.updateSoul.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			approveSoul: os.profiles.approveSoul.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		profileSouls: {
			plan: os.profileSouls.plan.handler(({ input }) => answered(() => src.souls.plan(input.repo))),
			move: os.profileSouls.move.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		skills: {
			list: os.skills.list.handler(({ input }) => src.skills(input?.repo)),
			read: os.skills.read.handler(async ({ input }) => {
				const r = await (await import("./skills")).skillFor(input);
				if (!r) throw new ORPCError("NOT_FOUND", { message: `there is no skill ${input.id}${input.file ? ` with a file ${input.file}` : ""} here` });
				return r;
			}),
			set: os.skills.set.handler(async ({ input }) => {
				if (!(await import("../agents/skill-catalog")).setSkillOff(input.body.repo, input.body.id, input.body.off)) throw new ORPCError("NOT_FOUND", { message: `there is no skill ${input.body.id} to turn off here` });
				return { ok: true as const };
			}),
		},
		schemas: { list: os.schemas.list.handler(() => ({ schemas: listSchemas().map((s) => ({ id: s.id, name: s.name, version: s.version, description: s.description, schema: s.schema as unknown as Record<string, unknown> })) })) },
		// ?sandbox= (capability sandboxes): one place's rows; a name that isn't a listed place is 404.
		logins: { list: os.logins.list.handler(async ({ input }) => {
			if (input.sandbox !== undefined && !isListedProvider(input.sandbox)) throw nf(`sandbox ${input.sandbox.slice(0, 64)}`);
			return { logins: (await src.logins(input.provider)).filter((l) => input.sandbox === undefined || l.sandbox === input.sandbox) };
		}) },
		environments: { list: os.environments.list.handler(async ({ input }) => {
			if (input.sandbox !== undefined && !isListedProvider(input.sandbox)) throw nf(`sandbox ${input.sandbox.slice(0, 64)}`);
			return { environments: (await src.environments()).filter((e) => input.sandbox === undefined || e.sandbox === input.sandbox) };
		}) },
		// ADR-021 (capabilities sandboxes, sandboxes.resources). Unlisted providers (the test fakes) are 404 like unknown ones.
		sandboxes: {
			list: os.sandboxes.list.handler(async () => ({ sandboxes: await src.sandboxes() })),
			get: os.sandboxes.get.handler(async ({ input }) => (await src.sandbox(input.name)) ?? (() => { throw nf(`sandbox ${input.name.slice(0, 64)}`); })()),
			resources: os.sandboxes.resources.handler(async ({ input }) => (await src.sandboxResources(input.name, { ...(input.limit ? { limit: input.limit } : {}), ...(input.cursor ? { cursor: input.cursor } : {}) })) ?? (() => { throw nf(`sandbox ${input.name.slice(0, 64)}`); })()),
			resource: os.sandboxes.resource.handler(async ({ input }) => {
				if (!isListedProvider(input.name)) throw nf(`sandbox ${input.name.slice(0, 64)}`);
				return (await src.sandboxResource(input.name, input.id)) ?? (() => { throw nf(`resource ${input.id.slice(0, 128)}`); })();
			}),
		},
		service: { get: os.service.get.handler(() => src.service()) },
		// Capability plugins: the daemon's plugin host (src/plugins/host.ts), as it is now.
		plugins: {
			list: os.plugins.list.handler(() => ({ plugins: o.plugins?.() ?? [] })),
			get: os.plugins.get.handler(({ input }) => (o.pluginHost?.detail(input.name) as z.infer<typeof PluginDetail> | null) ?? (() => { throw nf(`plugin ${input.name.slice(0, 64)}`); })()),
			// Served natively below (Idempotency-Key, the configure scope; the protocol's own-token rule, SSE): never reached.
			enable: os.plugins.enable.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			disable: os.plugins.disable.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			openSession: os.plugins.openSession.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			hooks: os.plugins.hooks.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			answer: os.plugins.answer.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			emit: os.plugins.emit.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			storageList: os.plugins.storageList.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			storageGet: os.plugins.storageGet.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			storagePut: os.plugins.storagePut.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			storageDelete: os.plugins.storageDelete.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		// Served natively below (capability files: the bytes themselves): never reached.
		files: {
			add: os.files.add.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			addLocal: os.files.addLocal.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			content: os.files.content.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		// Served natively below (capability ops.front_door: the front doors' own tokens, a bounded wait): never reached.
		frontDoor: {
			verify: os.frontDoor.verify.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			merge: os.frontDoor.merge.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
			decide: os.frontDoor.decide.handler(() => { throw new ORPCError("NOT_FOUND", { message: "served natively" }); }),
		},
		events: {
			replay: os.events.replay.handler(async ({ input }) => {
				if (input.scope === "daemon") return state.daemonEvents(input.after ?? 0).map(daemonEnvelope);
				if (!input.scope.startsWith("run-")) return [];
				return envelopes(input.scope, await src.events(input.scope, 0)).filter((e) => e.seq > (input.after ?? 0));
			}),
			wait: os.events.wait.handler(({ input, signal }) => eventsPage(input, signal)),
		},
	};
	const rpc = new OpenAPIHandler(router);

	const app = new Hono<{ Variables: { client: AuthedClient } }>();
	app.use("*", async (c, next) => {
		if (c.req.method === "GET" && c.req.path === "/v1/health") return next();
		const cl = authenticate(c.req.header("authorization"), [...clients(), ...pluginClients()]);
		if (!cl) return err(c, 401, "unauthorized", "missing or unknown bearer token (create one with `capcomd clients add`)");
		c.set("client", cl);
		// A plugin's protocol routes need its own token, any scope (the route checks it, plugin API §9.3); a plugin's API
		// route needs the scope it declares, which the gateway checks once it found the route (§4.7.3).
		if (PROTOCOL_ROUTE.test(c.req.path) || c.req.path.startsWith(PLUGIN_ROUTES)) return next();
		// PATCH changes settings (capability sandboxes.settings), POST /v1/projects sets a folder up (projects.setup) and
		// …/git-init and …/publish start and publish its repository (projects.git), a plugin's enable and disable
		// (plugins), PUT /v1/profiles/{name} changes a profile (profiles.edit), and POST …/brain-proposals/send writes
		// drafts in a company's brain in the caller's name (context.brain_proposals): the configure scope, which steering
		// a run doesn't give.
		const configures = c.req.method === "PATCH" || (c.req.method !== "GET" && ARTIFACT_WRITES.test(c.req.path)) || (c.req.method === "POST" && (CONFIGURE_POSTS.has(c.req.path) || PLUGIN_CONTROL.test(c.req.path) || BRAIN_SEND.test(c.req.path))) || (c.req.method !== "GET" && (c.req.path.startsWith("/v1/profiles/") || c.req.path === "/v1/profile-souls"));
		const need: ClientScope = BOXD_CONNECT.test(c.req.path) ? "configure" : c.req.method === "GET" ? "read" : configures ? "configure" : c.req.path.startsWith("/v1/approvals/") || (c.req.method === "POST" && FRONT_DECISION.test(c.req.path)) ? "approve" : "steer";
		if (!cl.scopes.includes(need)) return err(c, 403, "forbidden", `token lacks the ${need} scope`);
		return next();
	});

	app.post("/v1/approvals/:approvalId/decision", async (c) => {
		const approvalId = c.req.param("approvalId");
		const key = c.req.header("idempotency-key");
		if (!key || key.length < 8 || key.length > 200) return err(c, 422, "invalid", "Idempotency-Key header (8-200 chars) is required");
		const raw = await c.req.json().catch(() => null) as (DecideBody & Record<string, unknown>) | null;
		if (!raw || (raw.decision !== "approve" && raw.decision !== "deny" && raw.decision !== "answer") || (raw.reason !== undefined && typeof raw.reason !== "string") || (raw.answer !== undefined && typeof raw.answer !== "string")) return err(c, 422, "invalid", "body must be {decision: approve|deny|answer, reason?, answer?}");
		// Capability agents.ask: a question is answered (decision answer with `answer`, or approve: its recommendation); a
		// merge is approved or denied.
		const question = isQuestionApproval(approvalId), proposal = isProposalApproval(approvalId);
		if (raw.decision === "answer" && !question) return err(c, 422, "invalid", proposal ? "a profile proposal is created (approve) or declined (deny, with `reason`), not answered" : "only a question takes an answer: approve or deny this approval", { field: "decision" });
		// Capability profiles.propose: approve (Create) may say where it goes and carry the user's changes.
		const changes = proposalChanges(raw);
		if (typeof changes === "string") return err(c, 422, "invalid", changes, { field: changes.split(":")[0]! });
		if (!proposal && (raw.place !== undefined || raw.profile !== undefined)) return err(c, 422, "invalid", "place and profile are a profile proposal's (kind profile)", { field: raw.place !== undefined ? "place" : "profile" });
		if (question && raw.decision === "deny") return err(c, 422, "invalid", "a question takes an answer (decision answer with `answer`), or approve to take its recommendation", { field: "decision" });
		if (raw.decision === "answer" && !raw.answer?.trim()) return err(c, 422, "invalid", "decision answer needs `answer`", { field: "answer" });
		const body: DecideBody = { decision: raw.decision, ...(raw.reason !== undefined ? { reason: raw.reason } : {}), ...(raw.decision === "answer" ? { answer: raw.answer } : {}),
			...(proposal && raw.decision === "approve" ? changes : {}) };
		const client = c.get("client");
		const kid = `${client.clientId}\u0000${key}`;
		const hash = bodyHash(approvalId, body);
		const conflict = (existing?: unknown) => err(c, 409, "already_decided", "approval already decided", existing ? { decision: existing } : {});
		const pend = inflight.get(approvalId);
		if (pend) {
			if (pend.kid !== kid) return conflict();
			if (pend.hash !== hash) return err(c, 409, "idempotency_conflict", "Idempotency-Key reused with a different body");
			const r = await pend.done;
			return r ? c.json(r, 200) : err(c, 409, "already_decided", "approval decision failed; retry");
		}
		const prior = state.key(kid);
		if (!prior && !state.decision(approvalId)) {
			// claim before the first await
			let resolve!: (v: Record<string, unknown> | null) => void;
			const done = new Promise<Record<string, unknown> | null>((r) => (resolve = r));
			inflight.set(approvalId, { kid, hash, done });
			try {
				const where = await src.approval(approvalId);
				if (!where) { resolve(null); return err(c, 404, "not_found", `approval ${approvalId} not found`); }
				if (!where.pending) { resolve(null); return conflict(where.decision ?? { approvalId, status: "approved", decidedBy: null, decidedAt: null, reason: null }); }
				if (proposal) {
					// Create writes the profile, then records the decision; a profile that can't be written leaves it open.
					if (!src.decideProposal) { resolve(null); return err(c, 404, "not_found", `approval ${approvalId} not found`); }
					const r = await src.decideProposal(approvalId, { create: body.decision === "approve", by: `client:${client.clientId}`, note: body.reason ?? null, ...(body.place ? { place: body.place } : {}), ...(body.profile ? { profile: body.profile } : {}) });
					if (!r.ok) {
						resolve(null);
						if (r.code === "already_decided") return conflict((await src.approval(approvalId))?.decision ?? undefined);
						return err(c, r.status, r.code, r.message, r.field ? { field: r.field } : {});
					}
					if (r.event) state.recordDaemonEvent({ type: "profile.changed", entity: r.event.entity, text: r.event.text, data: { ...r.event.data, clientId: client.clientId } });
					const decision = { approvalId, status: body.decision === "approve" ? "approved" : "denied", decidedBy: { clientId: client.clientId, principal: client.name }, decidedAt: isoTs(Date.now()), reason: body.reason ?? null,
						...(r.profile ? { profile: r.profile } : {}) };
					state.recordDecision(kid, { approvalId, bodyHash: hash, status: 200, result: decision }, decision);
					resolve(decision);
					return c.json(decision, 200);
				}
				const answered = await src.decide(approvalId, body.decision !== "deny", `client:${client.clientId}`, body.reason, body.decision === "answer" ? body.answer : undefined).catch((e) => {
					// A question someone answered meanwhile (a person, or it was withdrawn): already decided.
					if (["already_answered", "conflict"].includes(String((e as { code?: string }).code))) return "taken" as const;
					throw e;
				});
				if (answered === "taken") { resolve(null); return conflict((await src.approval(approvalId))?.decision ?? undefined); }
				const decision = { approvalId, status: question ? "answered" : body.decision === "approve" ? "approved" : "denied", decidedBy: { clientId: client.clientId, principal: client.name }, decidedAt: isoTs(Date.now()), reason: body.reason ?? null,
					...(answered ? { answer: answered.answer, recommended: answered.recommended } : {}) };
				state.recordDecision(kid, { approvalId, bodyHash: hash, status: 200, result: decision }, decision);
				resolve(decision);
				return c.json(decision, 200);
			} catch (e) { resolve(null); throw e; } finally { inflight.delete(approvalId); }
		}
		const where = prior ? true : await src.approval(approvalId);
		if (!where) return err(c, 404, "not_found", `approval ${approvalId} not found`);
		const out = resolveDecide({ prior, approvalId, body, existingDecision: state.decision(approvalId) ?? null });
		if (out.kind === "replay") return c.json(out.result as object, out.status as 200);
		if (out.kind === "error") return err(c, 409, out.code, out.code === "already_decided" ? "approval already decided" : "Idempotency-Key reused with a different body", out.existing ? { decision: out.existing } : {});
		return conflict();
	});

	// runs.create: start a run (always detached). Keys are scoped to (clientId, procedure) (§7.4); only a started run is
	// recorded, so a request that failed can be retried with the same key.
	app.post("/v1/runs", async (c) => {
		const key = c.req.header("idempotency-key");
		if (!key || key.length < 8 || key.length > 200) return err(c, 422, "invalid", "Idempotency-Key header (8-200 chars) is required");
		const parsed = CreateRunBody.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) {
			const i = parsed.error.issues[0];
			return err(c, 422, "invalid", i?.path.length ? `${i.path.join(".")}: ${i.message}` : "body must be a JSON object {goal, repo?, profile?, planner?, targetBranch?, driver?, effort?, model?, sandbox?, base?, goalBranch?, plugins?, fork?}", i?.path.length ? { field: String(i.path[0]) } : {});
		}
		const p = parsed.data;
		if (p.profile !== undefined && p.driver !== undefined) return err(c, 422, "invalid", "profile and driver can't be combined: driver runs the project's planner agent, which picks its own workers; send one of them");
		if (p.profile !== undefined && p.effort !== undefined) return err(c, 422, "invalid", "profile and effort can't be combined: effort is the planner agent's (the driver's), and profile runs one agent of that profile, with no planner");
		if (p.profile !== undefined && p.model !== undefined) return err(c, 422, "invalid", "profile and model can't be combined: model is the planner agent's (the driver's), and profile runs one agent of that profile, with no planner");
		if (p.profile !== undefined && p.planner !== undefined) return err(c, 422, "invalid", "profile and planner can't be combined: planner runs a planner agent, which picks its own workers, and profile runs one agent of that profile, with no planner; send one of them", { field: "planner" });
		if (p.profile !== undefined && p.fork !== undefined) return err(c, 422, "invalid", "profile and fork can't be combined: a fork starts a planner with the other conversation, and profile runs one agent with no planner", { field: "fork" });
		// GET /v1/run-options for this run (the body's project, when it names one), read once when something needs it.
		let options: Awaited<ReturnType<typeof src.runOptions>> | undefined;
		if (p.planner !== undefined || p.effort !== undefined || p.model !== undefined || p.sandbox !== undefined) {
			try { options = await src.runOptions(p.repo); } catch (e) {
				if (e instanceof CreateRunError) return err(c, 422, "invalid", e.message);
				throw e;
			}
		}
		// Capability runs.planner: one of the profiles that can plan (`planners`); its provider is the run's driver.
		const chosen = p.planner !== undefined ? (options!.planners ?? []).find((x) => x.name === p.planner) : undefined;
		if (p.planner !== undefined && !chosen) return err(c, 422, "invalid", `planner ${p.planner} isn't a profile that can plan ${p.repo !== undefined ? "in this project" : "here"} (it doesn't exist or may not spawn agents): GET /v1/run-options lists the planners`, { field: "planner" });
		if (options && (p.effort !== undefined || p.model !== undefined || p.sandbox !== undefined)) {
			// The chosen driver, else the chosen planner's provider, else the default.
			const drivers = options.drivers;
			const d = p.driver !== undefined ? drivers.find((x) => x.provider === p.driver) : chosen ? drivers.find((x) => x.provider === chosen.provider) : drivers.find((x) => x.default);
			if (p.effort !== undefined) {
				if (!d) return err(c, 422, "invalid", `effort needs a driver: ${p.repo !== undefined ? "this project" : "this daemon"} has no default planner profile (run capcomd setup), so send driver too`);
				if (!d.efforts.includes(p.effort)) return err(c, 422, "invalid", d.efforts.length ? `effort ${JSON.stringify(p.effort)} isn't a ${d.label} level: use one of ${d.efforts.join(", ")}` : `${d.label}'s effort can't be set`);
			}
			if (p.model !== undefined) {
				if (!d) return err(c, 422, "invalid", `model needs a driver: ${p.repo !== undefined ? "this project" : "this daemon"} has no default planner profile (run capcomd setup), so send driver too`, { field: "model" });
				const ids = (d.models ?? []).map((m) => m.id);
				if (!ids.includes(p.model)) return err(c, 422, "invalid", `model ${JSON.stringify(p.model)} isn't a ${d.label} model capcomd offers: use one of ${ids.join(", ")}`, { field: "model" });
			}
			// Logins and agent environments are per sandbox: a driver that can't run in the chosen one is refused now, not
			// minutes later (capability runs.options.sandbox). A run of one `profile` has no driver: `capcomd run` checks
			// that profile's login and environment there instead.
			const fit = p.sandbox !== undefined && p.profile === undefined ? d?.sandboxes?.[p.sandbox] : undefined;
			if (fit && !fit.available) return err(c, 422, "invalid", `${d!.label} can't drive a run in ${PROVIDER_LABEL[p.sandbox as keyof typeof PROVIDER_LABEL] ?? p.sandbox}: ${fit.reason ?? "unavailable"}`);
		}
		// A run's plugin settings (capability plugins.config, plugin API §10.2 layer 5): per-run ones only, checked against
		// the plugins of the run's project (`capcomd run` checks them again where it starts the run).
		let plugins: Record<string, Record<string, unknown>> | undefined;
		if (p.plugins !== undefined && Object.keys(p.plugins).length) {
			const RC = await import("../plugins/run-config");
			try { plugins = await RC.checkRunPluginConfig(p.plugins, { ...(p.repo ? { cwd: p.repo } : {}) }); } catch (e) {
				if (e instanceof RC.RunConfigError) return err(c, 422, "invalid", e.message, { field: e.field });
				throw e;
			}
		}
		const input: CreateRunInput = { goal: p.goal.trim(), ...(plugins ? { plugins } : {}), ...(p.repo !== undefined ? { repo: p.repo } : {}), ...(p.profile !== undefined ? { profile: p.profile } : {}), ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}), ...(p.driver !== undefined ? { driver: p.driver } : {}), ...(p.effort !== undefined ? { effort: p.effort } : {}), ...(p.model !== undefined ? { model: p.model } : {}), ...(p.sandbox !== undefined ? { sandbox: p.sandbox as NonNullable<CreateRunInput["sandbox"]> } : {}),
			...(p.base !== undefined ? { base: p.base } : {}), ...(p.goalBranch !== undefined ? { goalBranch: p.goalBranch } : {}), ...(p.planner !== undefined ? { planner: p.planner } : {}), ...(p.fork !== undefined ? { fork: p.fork } : {}), ...(p.tag?.length ? { tag: p.tag } : {}) };
		if (p.files?.length) {
			const f = resolveFiles(p.files);
			if ("error" in f) return err(c, 422, "invalid", f.error, { field: "files" });
			input.files = f.files;
		}
		if (p.skills?.length) {
			const s = await resolveSkills(p.skills, { read: (n) => src.skill(n, p.repo ? { repo: p.repo } : {}) });
			if ("error" in s) return err(c, 422, "invalid", s.error, { field: "skills" });
			input.skills = [...new Set(p.skills)];
		}
		const kid = `${c.get("client").clientId}\u0000runs.create\u0000${key}`;
		// driver and sandbox are part of the body (another value: idempotency_conflict); a request without them hashes as
		// before they existed, so a retry across the upgrade still replays.
		const hash = JSON.stringify(["runs.create", input.goal, input.repo ?? null, input.profile ?? null, input.targetBranch ?? null, ...(input.driver || input.sandbox || input.effort ? [input.driver ?? null, input.sandbox ?? null, ...(input.effort ? [input.effort] : [])] : []),
			...(input.base !== undefined || input.goalBranch !== undefined ? [{ base: input.base ?? null, goalBranch: input.goalBranch ?? null }] : []),
			...(input.model !== undefined ? [{ model: input.model }] : []), ...(input.plugins ? [{ plugins: input.plugins }] : []), ...(input.files ? [{ files: input.files.map((f) => f.id) }] : []), ...(input.skills ? [{ skills: input.skills }] : []), ...(input.planner !== undefined ? [{ planner: input.planner }] : []), ...(input.fork ? [{ fork: [input.fork.runId, input.fork.agentId ?? null] }] : []), ...(input.tag ? [{ tag: input.tag }] : [])]);
		const conflict = () => err(c, 409, "idempotency_conflict", "Idempotency-Key reused with a different body");
		const replay = (r: Outcome) => c.json(r.body, r.status as 201, r.status === 201 ? { "idempotent-replayed": "true" } : {});
		const prior = state.key(kid);
		if (prior) return prior.bodyHash === hash ? replay({ status: prior.status, body: prior.result as object }) : conflict();
		const pend = creating.get(kid);
		if (pend) return pend.hash === hash ? replay(await pend.done) : conflict();
		// claim before the first await: a concurrent retry with this key waits for this outcome instead of starting a second run
		let resolve!: (o: Outcome) => void;
		creating.set(kid, { hash, done: new Promise<Outcome>((r) => (resolve = r)) });
		try {
			const run = await src.createRun(input);
			state.recordKey(kid, { runId: run.id, bodyHash: hash, status: 201, result: run });
			resolve({ status: 201, body: run });
			return c.json(run, 201);
		} catch (e) {
			const out: Outcome = e instanceof CreateRunError ? { status: 422, body: { code: "invalid", message: e.message, ...(e.field ? { field: e.field } : {}) } } : { status: 500, body: { code: "internal", message: (e as Error).message } };
			resolve(out);
			return c.json(out.body, out.status as 422);
		} finally { creating.delete(kid); }
	});

	// Raw bytes for thread media (contract: attachments.content, agents.workspace). The type comes from the bytes, never
	// from the agent: images by signature, video/audio by extension, UTF-8 text as text/plain, the rest a download.
	// Never HTML or svg; nosniff, and a CSP that runs nothing if a browser opens it anyway.
	const raw = (bytes: Uint8Array, hint: string | null) => {
		const t = servedType(bytes, hint);
		// The cast: which lib's BodyInit tsc picks (Bun's or the DOM's) isn't stable across runs, and the DOM's wants an
		// ArrayBuffer-backed view; these bytes always are one.
		return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": t.type, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "content-disposition": t.inline ? "inline" : "attachment", "cache-control": "private, no-store" } });
	};
	// Capability files: what the user gives an agent with a message or a goal (src/files/store.ts).
	const kept = async (c: Context, put: () => Promise<SentFile>) => {
		try { return c.json(await put(), 201); } catch (e) {
			if (!(e instanceof FileRefused)) throw e;
			return err(c, e.code === "too_large" ? 413 : e.code === "not_found" ? 404 : 422, e.code === "not_found" ? "not_found" : "invalid", e.message);
		}
	};
	app.post("/v1/files", async (c) => {
		const name = c.req.query("name");
		if (!name || name.length > 1024) return err(c, 422, "invalid", "name (the file's name) is required", { field: "name" });
		if (Number(c.req.header("content-length") ?? 0) > FILE_MAX_BYTES) return err(c, 413, "invalid", `${name} is over ${FILE_MAX_BYTES / 1024 / 1024} MB`);
		return kept(c, () => putFile(name, (c.req.raw.body ?? new Response("").body!) as unknown as AsyncIterable<Uint8Array>));
	});
	app.post("/v1/files/local", async (c) => {
		const b = await c.req.json().catch(() => null) as { path?: unknown } | null;
		if (typeof b?.path !== "string" || !b.path) return err(c, 422, "invalid", "body must be {path}", { field: "path" });
		return kept(c, () => putPath(b.path as string));
	});
	app.get("/v1/files/:fileId/content", async (c) => {
		const f = filePath(c.req.param("fileId"));
		return f && !f.folder ? raw(new Uint8Array(await Bun.file(f.path).arrayBuffer()), f.mediaType) : err(c, 404, "not_found", `${c.req.param("fileId").slice(0, 64)} not found`);
	});
	app.get("/v1/runs/:runId/attachments/:attachmentId/content", async (c) => {
		const id = c.req.param("attachmentId");
		if (!/^att-[0-9a-f]+$/.test(id)) return err(c, 422, "invalid", "attachmentId is att-<hex>");
		const a = await src.attachmentContent(c.req.param("runId"), id);
		return a ? raw(a.bytes, a.mime) : err(c, 404, "not_found", `${id} not found`);
	});
	app.get("/v1/runs/:runId/agents/:agentId/workspace", async (c) => {
		const asked = c.req.query("path") ?? "";
		const path = workspacePath(asked);
		if (!path || path !== asked) return err(c, 422, "invalid", "path must be relative to the repository root, '/'-separated and normalized (no .., no .git)");
		const f = await src.workspaceFile(c.req.param("runId"), c.req.param("agentId"), path);
		if (!f) return err(c, 404, "not_found", `${c.req.param("agentId")} not found`);
		if ("error" in f) return err(c, f.error === "too_large" ? 422 : 404, f.error === "too_large" ? "invalid" : "not_found", f.message);
		return raw(f.bytes, mediaOfPath(path)?.mime ?? null);
	});

	// Capability evidence (verification layer, evidence-store.md §7). An artifact: a text one as a slice of its lines,
	// within the contract's bounds (EvidenceSliceQuery: the text is looked for in up to 8 MiB, as a fixed string, so no
	// caller's regular expression runs here); any other as its bytes.
	app.get("/v1/runs/:runId/evidence/:evidenceId/artifacts/:name", async (c) => {
		const runId = c.req.param("runId"), id = c.req.param("evidenceId"), name = c.req.param("name");
		const record = (await src.agents(runId)) !== null && /^evd-[0-9a-f]{16}$/.test(id) ? evidence().getRecord(runId, id) : null;
		const artifact = record?.artifacts.find((a) => a.name === name);
		if (!artifact) return err(c, 404, "not_found", record ? `${id} has no artifact named ${name}` : `${id} not found`);
		const gone = () => err(c, 404, "not_found", `${name}'s bytes are no longer stored`);
		if (!isTextArtifact(artifact)) { const bytes = evidence().readBlob(artifact.digest); return bytes ? raw(bytes, artifact.mediaType) : gone(); }
		try {
			const slice = artifactSlice(evidence(), artifact, c.req.query(), "fixed");
			return slice ? c.json({ name: artifact.name, mediaType: artifact.mediaType, ...slice }, 200) : gone();
		} catch (e) {
			if (e instanceof EvidenceStoreError) return err(c, 422, "invalid", e.message);
			throw e;
		}
	});
	// An exhibit (the steer scope, checked above). The record is an agent's whatever the body says: the body's schema
	// has no origin, verifier or outcome to set, and the kernel's writer fills them (src/verification/writer.ts).
	app.post("/v1/runs/:runId/evidence", async (c) => {
		const runId = c.req.param("runId");
		if ((await src.agents(runId)) === null) return err(c, 404, "not_found", `${runId} not found`);
		// base64 of the largest exhibit, and room for the other fields.
		const text = await cappedText(c.req.raw, Math.ceil(EVIDENCE_EXHIBIT_MAX_BYTES / 3) * 4 + 64 * 1024);
		if (text === null) return err(c, 413, "invalid", `an exhibit is at most ${EVIDENCE_EXHIBIT_MAX_BYTES} bytes`);
		let json: unknown = null;
		try { json = JSON.parse(text); } catch { /* refused below */ }
		const body = ExhibitBody.safeParse(json);
		if (!body.success) return err(c, 422, "invalid", `body must be {name, mediaType, data (base64) | text, summary, claimIds?}: ${body.error.issues[0]!.path.join(".") || "body"}: ${body.error.issues[0]!.message}`, body.error.issues[0]!.path.length ? { field: String(body.error.issues[0]!.path[0]) } : {});
		try { return c.json(await addExhibit(evidence(), runId, body.data), 201); } catch (e) {
			if (!(e instanceof EvidenceStoreError)) throw e;
			if (e.code === "artifact_too_large") return err(c, 413, "invalid", e.message);
			return e.code === "run_full" || e.code === "verification_full" ? err(c, 409, "conflict", e.message) : err(c, 422, "invalid", e.message);
		}
	});

	// Run controls and steer messages (steer scope). Same Idempotency-Key rules as decisions: the key is scoped to the
	// client; the same key + same request replays the first 200; the same key on another request is idempotency_conflict.
	// Only a success is stored: an error changed nothing, so a retry looks again. Concurrent duplicates share one apply.
	// `owner`: whose keys these are when not the client's (a plugin's, across its process's restarts and their tokens).
	const writing = new Map<string, { hash: string; done: Promise<Outcome> }>();
	const idempotent = async (c: Context, request: unknown[], apply: (client: AuthedClient, key: string) => Promise<Outcome>, owner?: string) => {
		const key = c.req.header("idempotency-key");
		if (!key || key.length < 8 || key.length > 200) return err(c, 422, "invalid", "Idempotency-Key header (8-200 chars) is required");
		const client = c.get("client");
		const kid = `${owner ?? client.clientId}\u0000${key}`;
		const hash = JSON.stringify(request);
		const reused = () => err(c, 409, "idempotency_conflict", "Idempotency-Key reused with a different request");
		const prior = state.key(kid);
		if (prior) return prior.bodyHash === hash ? c.json(prior.result as object, prior.status as 200) : reused();
		const pend = writing.get(kid);
		if (pend) {
			if (pend.hash !== hash) return reused();
			const r = await pend.done;
			return c.json(r.body, r.status as 200);
		}
		let settle!: (o: Outcome) => void, fail!: (e: unknown) => void;
		const done = new Promise<Outcome>((ok, no) => { settle = ok; fail = no; });
		done.catch(() => {});
		writing.set(kid, { hash, done });
		try {
			const out = await apply(client, key);
			if (out.status === 200 || out.status === 201) state.recordKey(kid, { bodyHash: hash, status: out.status, result: out.body });
			settle(out);
			return c.json(out.body, out.status as 200);
		} catch (e) {
			fail(e);
			throw e;
		} finally { writing.delete(kid); }
	};
	const gone = (what: string): Outcome => ({ status: 404, body: { code: "not_found", message: `${what} not found` } });

	for (const action of ["pause", "resume", "cancel"] as const) {
		app.post(`/v1/runs/:runId/${action}`, (c) => {
			const runId = c.req.param("runId");
			return idempotent(c, [`runs.${action}`, runId], async (client) => {
				if ((await src.agents(runId)) === null) return gone(`run ${runId}`);
				const r = await src.control(runId, action, `client:${client.clientId}`);
				if (r.noop) return { status: 409, body: { code: "conflict", message: r.noop } };
				return { status: 200, body: { runId, action, changed: r.changed, pending: r.pending } };
			});
		});
	}

	// Agent controls (capability agent.pause): the agent and its descendants, through the same paths as `capcomd pause|resume <runId> <agt>`.
	for (const action of ["pause", "resume", "cancel"] as const) {
		app.post(`/v1/runs/:runId/agents/:agentId/${action}`, (c) => {
			const runId = c.req.param("runId"), agentId = c.req.param("agentId");
			return idempotent(c, [`agents.${action}`, runId, agentId], async (client) => {
				const agents = await src.agents(runId);
				if (agents === null) return gone(`run ${runId}`);
				if (!agents.some((x) => x.id === agentId)) return gone(`agent ${agentId}`);
				const r = await src.control(runId, action, `client:${client.clientId}`, agentId);
				if (r.noop) return { status: 409, body: { code: "conflict", message: r.noop } };
				return { status: 200, body: { runId, agentId, action, changed: r.changed, pending: r.pending } };
			});
		});
	}

	// The user's title for an agent (capability agents.title): PUT sets it, DELETE clears it. Not rate limited (an agent's
	// own renames are); the scope gets its own key too, so a retry after a daemon restart records it once.
	const titleRoute = (c: Context, title: string | null) => {
		const runId = c.req.param("runId")!, agentId = c.req.param("agentId")!;
		return idempotent(c, ["agents.title", runId, agentId, title], async (client, key) => {
			const r = await src.setAgentTitle(runId, agentId, title, `harness:${client.clientId}:${key}`);
			if (!r) return (await src.agents(runId)) === null ? gone(`run ${runId}`) : gone(`agent ${agentId}`);
			if (!r.ok) return { status: 422, body: { code: "invalid", message: r.message, field: "title" } };
			return { status: 200, body: { runId, agentId, title: r.title, titleSource: r.titleSource, changed: r.changed } };
		});
	};
	app.put("/v1/runs/:runId/agents/:agentId/title", async (c) => {
		const raw = await c.req.json().catch(() => null) as { title?: unknown } | null;
		if (!raw || typeof raw.title !== "string" || raw.title.length > 200) return err(c, 422, "invalid", "body must be {title: 1 to 4 words}", { field: "title" });
		return titleRoute(c, raw.title);
	});
	app.delete("/v1/runs/:runId/agents/:agentId/title", (c) => titleRoute(c, null));

	app.post("/v1/runs/:runId/agents/:agentId/messages", async (c) => {
		const runId = c.req.param("runId"), agentId = c.req.param("agentId");
		const raw = await c.req.json().catch(() => null) as { body?: unknown; skills?: unknown; provider?: unknown; model?: unknown; effort?: unknown; tag?: unknown; files?: unknown } | null;
		const fileIds = (raw?.files ?? []) as string[];
		if (!Array.isArray(fileIds) || fileIds.some((x) => typeof x !== "string" || !FILE_ID.test(x))) return err(c, 422, "invalid", "files must be a list of ids from POST /v1/files", { field: "files" });
		if (!raw || typeof raw.body !== "string" || (!raw.body.length && !fileIds.length)) return err(c, 422, "invalid", "body must be {body: non-empty string, skills?: [name], provider?: string, model?: string, effort?: string}");
		for (const f of ["provider", "model", "effort"] as const) if (raw[f] !== undefined && raw[f] !== null && (typeof raw[f] !== "string" || !(raw[f] as string).length || (raw[f] as string).length > 100)) return err(c, 422, "invalid", `${f} must be a non-empty string`, { field: f });
		const turn = { ...(raw.provider ? { provider: raw.provider as string } : {}), model: (raw.model as string | null | undefined) ?? null, effort: (raw.effort as string | null | undefined) ?? null };
		const changes = !!(turn.provider || turn.model || turn.effort);
		if (Buffer.byteLength(raw.body) > MESSAGE_BODY_MAX_BYTES) return err(c, 422, "invalid", `body is over ${MESSAGE_BODY_MAX_BYTES} bytes`);
		if (raw.skills !== undefined && (!Array.isArray(raw.skills) || raw.skills.some((x) => typeof x !== "string" || !x))) return err(c, 422, "invalid", "skills must be a list of skill names from GET /v1/skills");
		const body = raw.body;
		const names = (raw.skills ?? []) as string[];
		const tag = (raw.tag ?? []) as string[];
		if (!Array.isArray(tag) || tag.length > 8 || tag.some((x) => typeof x !== "string" || !x)) return err(c, 422, "invalid", "tag must be a list of at most 8 profile names", { field: "tag" });
		if (tag.length && changes) return err(c, 422, "invalid", "tag can't be combined with provider, model or effort: those are the thread's own agent's", { field: "tag" });
		// Skills are part of the request: the same key with other skills is idempotency_conflict, like another body. A
		// request without skills hashes as before skill attach, so a retry across the upgrade still replays.
		// A model or effort is part of the request too (a request without them hashes as before).
		return idempotent(c, ["agents.send", runId, agentId, body, ...(names.length ? [names] : []), ...(changes ? [turn] : []), ...(tag.length ? [{ tag }] : []), ...(fileIds.length ? [{ files: fileIds }] : [])], async (client, key) => {
			const agents = await src.agents(runId);
			if (agents === null) return gone(`run ${runId}`);
			const a = agents.find((x) => x.id === agentId);
			if (!a) return gone(`agent ${agentId}`);
			// ADR-026 §1: every agent of a run that isn't archived takes messages; an idle one continues with it as its next
			// turn. Capability agents.messages.model: a model and effort its provider's harness offers (GET /v1/run-options).
			if (changes) {
				const bad = await turnProblem(a, turn);
				if (bad) return { status: 422, body: { code: "invalid", message: bad.message, field: bad.field } };
			}
			// Read here (not before the key check), so a replay still answers after a skill is removed.
			const sk = await resolveSkills(names, { read: (n) => src.skill(n, { runId }) });
			if ("error" in sk) return { status: 422, body: { code: "invalid", message: sk.error } };
			const files = resolveFiles(fileIds);
			if ("error" in files) return { status: 422, body: { code: "invalid", message: files.error, field: "files" } };
			// The scope's own message key: a retry after a daemon restart (or after the 24h key window) still sends once.
			try {
				if (tag.length) {
					if (!src.writeTo || a.parent) return { status: 422, body: { code: "invalid", message: `${agentId} isn't the thread's planner: write to it without tag`, field: "tag" } };
					const r = await src.writeTo(runId, tag, body, `harness:${client.clientId}:${key}`, sk.skills, files.files);
					return { status: 200, body: { runId, to: agentId, from: "operator", seq: r.seq, note: null } };
				}
				const r = await src.send(runId, agentId, body, `harness:${client.clientId}:${key}`, sk.skills, changes ? turn : undefined, files.files);
				return { status: 200, body: { runId, to: agentId, from: "operator", seq: r.seq, note: r.note, ...(r.continued ? { continued: true } : {}) } };
			} catch (e) {
				if (e instanceof SendRefused) return { status: e.status, body: { code: e.code, message: e.message, ...(e.field ? { field: e.field } : {}) } };
				throw e;
			}
		});
	});

	/** Capability agents.messages.model: a model and effort the agent's provider's harness offers (GET /v1/run-options
	 *  drivers[].models / efforts), or why not (the field it is about). */
	const turnProblem = async (a: { id: string; provider: string | null }, turn: { provider?: string; model: string | null; effort: string | null }): Promise<{ message: string; field: string } | null> => {
		const drivers = a.provider ? (await src.runOptions().catch(() => null))?.drivers ?? [] : [];
		const provider = turn.provider ?? a.provider;
		const driver = drivers.find((d) => d.provider === provider);
		if (!driver && turn.provider) return { message: a.provider ? `provider ${JSON.stringify(turn.provider)} isn't an agent here: use one of ${drivers.map((d) => d.provider).join(", ")}` : `${a.id} can't be handed to another agent (it isn't a Claude, Codex or fx agent)`, field: "provider" };
		if (!driver) return { message: `${a.id} has no model or effort a message can change (${a.provider ? `no ${a.provider} harness here` : "it isn't a Claude, Codex or fx agent"})`, field: turn.model ? "model" : "effort" };
		if (turn.model && !driver.models.some((m) => m.id === turn.model)) return { message: `model ${JSON.stringify(turn.model)} isn't a ${driver.label} model capcomd offers: use one of ${driver.models.map((m) => m.id).join(", ")}`, field: "model" };
		if (turn.effort && !driver.efforts.includes(turn.effort)) return { message: `effort ${JSON.stringify(turn.effort)} isn't one ${driver.label} offers: use one of ${driver.efforts.join(", ")}`, field: "effort" };
		return null;
	};

	// Capability runs.archive: an archived run is read-only (its agents take no messages) until it is restored.
	for (const action of ["archive", "restore"] as const) {
		app.post(`/v1/runs/:runId/${action}`, (c) => {
			const runId = c.req.param("runId");
			return idempotent(c, [`runs.${action}`, runId], async (client) => {
				const r = await src[action](runId, `client:${client.clientId}`);
				if (!r.ok) return { status: r.status, body: { code: r.code, message: r.message } };
				return { status: 200, body: { runId, archived: action === "archive", changed: r.changed } };
			});
		});
	}

	// Capability ops.front_door (plugin API §6.1): the CLI's and `capcomd mcp`'s verify, merge and approval of a merge run
	// here, in the daemon, so every plugin's gate (an out-of-process plugin's too) judges them as it judges an agent's.
	// Only the one-call tokens those front doors make for it: an app or a plugin gets 403 (an operator's merge past the
	// gates, a check command of its own, are the operator's front doors' alone). Idempotent by the operation's id; the
	// answer waits at most `waitMs`, then says it still runs (202) and the caller asks again with its id.
	const frontOp = async <S extends z.ZodTypeAny>(c: Context, schema: S, start: (b: z.infer<S>) => Promise<FrontOp>) => {
		if (!(c.get("client") as AuthedClient).frontDoor) return err(c, 403, "forbidden", "this route runs the CLI's and capcomd mcp's own operations (the one-call tokens they make for it); an app or a plugin can't call it");
		if (!o.frontDoor) return err(c, 404, "not_found", "this daemon doesn't run front doors' operations");
		const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) {
			const i = parsed.error.issues[0];
			return err(c, 422, "invalid", i?.path.length ? `${i.path.join(".")}: ${i.message}` : "the body must be a JSON object", i?.path.length ? { field: String(i.path[0]) } : {});
		}
		const wait = (parsed.data as { waitMs?: number }).waitMs ?? FRONT_WAIT_DEFAULT_MS;
		try {
			const op = await start(parsed.data);
			op.done.catch(() => {}); // still running when the answer goes: its end (or failure) is the next ask's
			let timer: ReturnType<typeof setTimeout> | undefined;
			const r = await Promise.race([op.done.then((v) => ({ v })), new Promise<null>((res) => { timer = setTimeout(() => res(null), wait); })]).finally(() => clearTimeout(timer));
			if (!r) return c.json({ done: false, id: op.id, state: "running" }, 202);
			return c.json({ done: true, id: op.id, state: String(r.v.state ?? ""), op: r.v }, 200);
		} catch (e) {
			const r = toRelayError(e);
			const [status, code] = FRONT_STATUS[r.code] ?? [409, "conflict"];
			return err(c, status, code, r.message, { relay: r.toJSON().error });
		}
	};
	app.post("/v1/runs/:runId/verifications", (c) => frontOp(c, FrontVerifyBody, (b) => o.frontDoor!.verify(c.req.param("runId"), b)));
	app.post("/v1/runs/:runId/merges", (c) => frontOp(c, FrontMergeBody, (b) => o.frontDoor!.merge(c.req.param("runId"), b)));
	app.post("/v1/runs/:runId/merges/:mergeId/decision", async (c) => {
		const mergeId = c.req.param("mergeId");
		if (!/^mrg-[A-Za-z0-9]+$/.test(mergeId)) return err(c, 422, "invalid", `${mergeId.slice(0, 64)} isn't a merge id (mrg-…)`, { field: "mergeId" });
		return frontOp(c, FrontDecisionBody, (b) => o.frontDoor!.decide(c.req.param("runId"), mergeId, b));
	});

	// Goal branches (capability runs.goal_branch; the steer scope): open a pull request from the run's goal branch into its
	// base, or keep the branch. Both are idempotent in themselves; the Idempotency-Key rules are the other write routes'.
	app.post("/v1/runs/:runId/pull-request", async (c) => {
		const runId = c.req.param("runId");
		// The body is optional (`{"stopped": true}`: the person agreed to open one for a stopped run).
		const raw = await c.req.text().catch(() => "");
		let body: unknown = null;
		if (raw.trim()) { try { body = JSON.parse(raw); } catch { return err(c, 422, "invalid", "the body must be JSON: {\"stopped\": true}, or none"); } }
		const parsed = PullRequestBody.safeParse(body ?? {});
		if (!parsed.success) return err(c, 422, "invalid", "the body must be {\"stopped\": true}, or none");
		const stopped = parsed.data.stopped === true;
		return idempotent(c, ["runs.pullRequest", runId, ...(stopped ? ["stopped"] : [])], async (client) => {
			const r = await src.openPullRequest(runId, `client:${client.clientId}`, { stopped });
			return r.ok ? { status: 200, body: r.body } : { status: r.status, body: { code: r.code, message: r.message } };
		});
	});
	app.post("/v1/runs/:runId/keep-branch", (c) => {
		const runId = c.req.param("runId");
		return idempotent(c, ["runs.keepBranch", runId], async (client) => {
			const r = await src.keepBranch(runId, `client:${client.clientId}`);
			return r.ok ? { status: 200, body: r.body } : { status: r.status, body: { code: r.code, message: r.message } };
		});
	});

	// Capability projects.folder: a run's work into the user's folder, or out again.
	app.post("/v1/runs/:runId/folder", async (c) => {
		const runId = c.req.param("runId");
		const parsed = FolderActionBody.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) return err(c, 422, "invalid", "the body must be {\"action\": \"add\" or \"undo\"}", { field: "action" });
		const b = parsed.data;
		return idempotent(c, ["runs.folder", runId, b.action, b.keepBoth === true], async (client) => {
			const r = await src.folderAction(runId, { ...b, by: `client:${client.clientId}` });
			return r.ok ? { status: 200, body: r.body } : { status: r.status, body: { code: r.code, message: r.message } };
		});
	});

	// A run's proposals to a company's brain (capability context.brain_proposals; the configure scope, checked above):
	// send those waiting for a person as the caller, as `capcomd context brain propose --run <runId> --yes` does. The
	// write-route Idempotency-Key rules: a replay answers the first 200 and sends nothing again; a 503 (one couldn't be
	// sent) isn't kept, so the same key sends the rest. A plugin's token never sends in a person's name (ADR-025 §7).
	app.post("/v1/runs/:runId/brain-proposals/send", async (c) => {
		const runId = c.req.param("runId");
		if (c.get("client").plugin) return err(c, 403, "forbidden", "a plugin can't send a run's proposals to a brain: a person sends them, as themselves");
		const raw = await c.req.text().catch(() => "");
		let body: unknown = null;
		if (raw.trim()) { try { body = JSON.parse(raw); } catch { return err(c, 422, "invalid", "the body must be JSON: {\"agentId\": \"agt-…\"}, or none"); } }
		const parsed = BrainProposalsSendBody.safeParse(body ?? {});
		if (!parsed.success) return err(c, 422, "invalid", "the body must be {\"agentId\": \"agt-…\"}, or none", { field: "agentId" });
		const agentId = parsed.data.agentId;
		return idempotent(c, ["runs.sendBrainProposals", runId, agentId ?? null], async (client) => {
			const r = await src.sendBrainProposals(runId, callerPrincipal(client), agentId ? { agentId } : {});
			if (r.ok) return { status: 200, body: r.body };
			return { status: r.status, body: { code: r.code, message: r.message, ...(r.sent ? { sent: r.sent } : {}) } };
		});
	});

	// PATCH /v1/sandboxes/{name}/settings (capability sandboxes.settings; the configure scope, checked above). No
	// Idempotency-Key: `rev` makes a retry safe (a retry after a change that landed is 409, and the value is already set).
	app.patch("/v1/sandboxes/:name/settings", async (c) => {
		const name = c.req.param("name");
		const patch = parseSettingsPatch(await c.req.json().catch(() => null));
		if (typeof patch === "string") return err(c, 422, "invalid", patch);
		const r = await src.updateSandboxSettings(name, patch);
		if (!r.ok) return err(c, r.status, r.code, r.message, r.rev !== undefined ? { rev: r.rev } : {});
		const client = c.get("client");
		const place = PROVIDER_LABEL[name as keyof typeof PROVIDER_LABEL] ?? name;
		for (const ch of r.changes) {
			const f = r.detail.settings.find((x) => x.id === ch.id);
			const say = (v: string | null) => (v === null ? "unset" : f?.choices.find((x) => x.value === v)?.label ?? v);
			state.recordDaemonEvent({
				type: "sandbox.settings_changed", entity: `sandbox:${name}`,
				text: `${place}: ${f?.label ?? ch.id} is now ${say(ch.to)} (was ${say(ch.from)}).`,
				data: { sandbox: name, id: ch.id, from: ch.from, to: ch.to, clientId: client.clientId },
			});
		}
		return c.json(r.detail, 200);
	});

	// Connect boxd (capability sandboxes.connect; the configure scope for every route, checked above): the app's one button to
	// a working boxd key (src/api/boxd-connect.ts). No Idempotency-Key: a POST while a flow runs returns that flow, a
	// cancel or a disconnect that already happened answers the state it left. A plugin's token never signs in to an account
	// or keeps a key. The key a PUT carries is never read back, logged or put in a message.
	let boxd: Promise<BoxdConnect> | undefined = o.boxdConnect ? Promise.resolve(o.boxdConnect) : undefined;
	const boxdConnect = () => (boxd ??= daemonBoxdConnect());
	const connectGate = (c: Context) => ((c.get("client") as AuthedClient).plugin ? err(c, 403, "forbidden", "a plugin's token can't connect or disconnect a boxd account: a person does, in the app") : null);
	const connectBody = async <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } } }, shape: string, required = false) => {
		const raw = await c.req.text().catch(() => "");
		let json: unknown = {};
		if (raw.trim()) { try { json = JSON.parse(raw); } catch { return { refused: err(c, 422, "invalid", `the body must be JSON: ${shape}`) }; } } else if (required) return { refused: err(c, 422, "invalid", `the body must be JSON: ${shape}`) };
		const parsed = schema.safeParse(json);
		if (parsed.success) return { body: parsed.data };
		const i = parsed.error.issues[0];
		const field = typeof i?.path[0] === "string" ? i.path[0] : undefined;
		return { refused: err(c, 422, "invalid", i?.path.length ? `${i.path.join(".")}: ${i.message}` : `the body must be JSON: ${shape}`, field ? { field } : {}) };
	};
	const connectAnswer = (c: Context, r: Awaited<ReturnType<BoxdConnect["start"]>>) =>
		r.ok ? c.json(r.state, 200) : err(c, r.status, r.code, r.message, r.field ? { field: r.field } : {});
	app.get("/v1/sandboxes/boxd/connect", async (c) => connectGate(c) ?? c.json(await (await boxdConnect()).status(), 200));
	app.post("/v1/sandboxes/boxd/connect", async (c) => {
		const gate = connectGate(c); if (gate) return gate;
		const p = await connectBody(c, BoxdConnectBody, "{installCli?, org?}");
		if (!p.body) return p.refused!;
		return connectAnswer(c, await (await boxdConnect()).start({ ...(p.body.installCli !== undefined ? { installCli: p.body.installCli } : {}), ...(p.body.org !== undefined ? { org: p.body.org } : {}) }));
	});
	app.post("/v1/sandboxes/boxd/connect/cancel", async (c) => connectGate(c) ?? c.json(await (await boxdConnect()).cancel(), 200));
	app.delete("/v1/sandboxes/boxd/connect", async (c) => {
		const gate = connectGate(c); if (gate) return gate;
		const p = await connectBody(c, BoxdDisconnectBody, "{revoke?}");
		if (!p.body) return p.refused!;
		return connectAnswer(c, await (await boxdConnect()).disconnect(p.body.revoke !== undefined ? { revoke: p.body.revoke } : {}));
	});
	app.put("/v1/sandboxes/boxd/key", async (c) => {
		const gate = connectGate(c); if (gate) return gate;
		const p = await connectBody(c, BoxdKeyBody, "{key}", true);
		if (!p.body) return p.refused!;
		return connectAnswer(c, await (await boxdConnect()).putKey(p.body.key));
	});

	// PUT /v1/profiles/{name} (capability profiles.edit; the configure scope, checked above): change a profile in its own
	// file. Both an Idempotency-Key (a replay answers the first 200 and writes once) and `rev` (a change made from a stale
	// read is 409). A write that changed something is audited on the daemon stream (profile.changed).
	app.put("/v1/profiles/:name", async (c) => {
		const name = c.req.param("name"), repo = c.req.query("repo");
		if (repo !== undefined && !repo.startsWith("/")) return err(c, 422, "invalid", "repo: repo must be an absolute path", { field: "repo" });
		const p = await bodyOf(c, ProfileWriteBody, "{values: {<field id>: <value> | null}, rev}");
		if (!p.body) return p.refused!;
		const b = p.body;
		return idempotent(c, ["profiles.update", name, repo ?? null, b.values, b.rev], async (client) => {
			let r: Awaited<ReturnType<typeof src.updateProfile>>;
			try { r = await src.updateProfile(name, repo, b); } catch (e) {
				if (e instanceof CreateRunError) return { status: 422, body: { code: "invalid", message: e.message } };
				throw e;
			}
			if (!r.ok) {
				const { ok: _, status, ...body } = r;
				return { status, body };
			}
			if (r.event) state.recordDaemonEvent({ type: "profile.changed", entity: r.event.entity, text: r.event.text, data: { ...r.event.data, clientId: client.clientId } });
			return { status: 200, body: r.detail };
		});
	});

	// PUT /v1/profiles/{name}/persona (capability profiles.persona; the configure scope, checked above): write its persona
	// in the profile's own directory, from the hash it was read at (`rev`), with an Idempotency-Key. Audited as
	// profile.changed on the daemon stream, without the text.
	app.put("/v1/profiles/:name/persona", async (c) => {
		const name = c.req.param("name"), repo = c.req.query("repo");
		if (repo !== undefined && !repo.startsWith("/")) return err(c, 422, "invalid", "repo: repo must be an absolute path", { field: "repo" });
		const p = await bodyOf(c, ProfilePersonaBody, "{text, rev}");
		if (!p.body) return p.refused!;
		const b = p.body;
		// The request is kept (with the key) by its text's hash, not the text.
		return idempotent(c, ["profiles.persona", name, repo ?? null, createHash("sha256").update(b.text).digest("hex"), b.rev], async (client) => {
			let r: Awaited<ReturnType<typeof src.updatePersona>>;
			try { r = await src.updatePersona(name, repo, b); } catch (e) {
				if (e instanceof CreateRunError) return { status: 422, body: { code: "invalid", message: e.message } };
				throw e;
			}
			if (!r.ok) {
				const { ok: _, status, ...body } = r;
				return { status, body };
			}
			if (r.event) state.recordDaemonEvent({ type: "profile.changed", entity: r.event.entity, text: r.event.text, data: { ...r.event.data, clientId: client.clientId } });
			return { status: 200, body: r.persona };
		});
	});

	// Capability profiles.soul (the configure scope, checked above): write a soul, approve the words its files have, move
	// a project's prompts into souls. Idempotency-Key rules as the persona's; each change is audited without its text.
	type SoulAnswer = { ok: true; body: object; event?: import("./profiles").PersonaEvent | null } | import("./profiles").ProfileRefusal;
	const soulRoute = async <B extends { rev: string }>(c: Context, body: z.ZodType<B>, shape: string, act: (repo: string | undefined, b: B, by: string) => Promise<SoulAnswer>) => {
		const repo = c.req.query("repo");
		if (repo !== undefined && !repo.startsWith("/")) return err(c, 422, "invalid", "repo: repo must be an absolute path", { field: "repo" });
		const p = await bodyOf(c, body, shape);
		if (!p.body) return p.refused!;
		const b = p.body;
		return idempotent(c, ["profiles.soul", c.req.method, c.req.path, repo ?? null, createHash("sha256").update(JSON.stringify(b)).digest("hex")], async (client) => {
			let r: SoulAnswer;
			try { r = await act(repo, b, `client:${client.clientId}`); } catch (e) {
				if (e instanceof CreateRunError) return { status: 422, body: { code: "invalid", message: e.message } };
				throw e;
			}
			if (!r.ok) { const { ok: _, status, ...no } = r; return { status, body: no }; }
			if (r.event) state.recordDaemonEvent({ type: "profile.changed", entity: r.event.entity, text: r.event.text, data: { ...r.event.data, clientId: client.clientId } });
			return { status: 200, body: r.body };
		});
	};
	app.put("/v1/profiles/:name/soul", (c) => soulRoute(c, ProfileSoulBody, "{text, rev}", (repo, b, by) => src.souls.update(c.req.param("name"), repo, b, by)));
	app.post("/v1/profiles/:name/soul/approve", (c) => soulRoute(c, SoulRevBody, "{rev}", (repo, b, by) => src.souls.approve(c.req.param("name"), repo, b, by)));
	app.post("/v1/profile-souls", (c) => soulRoute(c, SoulRevBody, "{rev}", (repo, b, by) => src.souls.move(repo, b, by)));

	// POST /v1/sandboxes/{name}/resources/{id}/actions/{action} (capability sandboxes.actions; the steer scope, as
	// cancelling a run). Today only delete. The write-route Idempotency-Key rules (a replay answers the first 200 and
	// acts once). No body, no parameters: the machine and the action are the whole request. Each action that changed
	// something is audited on the daemon stream: sandbox.resource_action, then sandbox.resource_deleted (cause action).
	app.post("/v1/sandboxes/:name/resources/:id/actions/:action", (c) => {
		const name = c.req.param("name"), id = c.req.param("id"), action = c.req.param("action");
		return idempotent(c, ["sandboxes.action", name, id, action], async (client) => {
			const r = await src.sandboxAction(name, id, action, `client:${client.clientId}`);
			if (!r.ok) return { status: r.status, body: { code: r.code, message: r.message } };
			if (r.changed) {
				state.recordDaemonEvent(resourceActionEvent(name, id, action, r.owner, client.clientId, { parked: !!r.parked }));
				state.recordDaemonEvent(resourceDeletedEvent(name, id, "action"));
			}
			return { status: 200, body: { resource: r.resource, changed: r.changed } };
		});
	});

	// POST /v1/projects (capability projects.setup; the configure scope, checked above): set a folder up as a project. The
	// write-route Idempotency-Key rules: a replay answers the first 200 and writes nothing again; only a 200 is kept. A
	// setup that changed something is audited on the daemon stream (project.configured).
	app.post("/v1/projects", async (c) => {
		const parsed = ProjectSetupBody.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) {
			const i = parsed.error.issues[0];
			const field = typeof i?.path[0] === "string" ? i.path[0] : undefined;
			return err(c, 422, "invalid", i?.path.length ? `${i.path.join(".")}: ${i.message}` : "body must be a JSON object {path, mode, target, check?, agents, budgetUsd?, expect?, gitignore?}", field ? { field } : {});
		}
		const b = parsed.data;
		return idempotent(c, ["projects.setup", b.path, b.mode, b.target, b.check ?? null, b.agents, b.budgetUsd ?? null, b.expect ? (b.expect.repo ?? null) : "-", b.gitignore ?? false], async (client) => {
			const r = await src.setUpProject(b);
			if (!r.ok) {
				const { ok: _, status, ...body } = r;
				return { status, body };
			}
			if (r.changed) state.recordDaemonEvent({
				type: "project.configured", entity: `project:${r.project.name}`,
				text: r.event.text, data: { path: r.project.root, name: r.project.name, ...r.event.data, clientId: client.clientId },
			});
			return { status: 200, body: { project: r.project, changed: r.changed } };
		});
	});

	// Capability projects.git: start a folder's repository and publish it to GitHub, so it can then be set up (above). The
	// POSTs follow the write-route Idempotency-Key rules and are audited on the daemon stream; refusals carry the daemon's
	// sentence, the field it's about and the inspect problem code.
	const bodyOf = async <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } } }, shape: string) => {
		const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
		if (parsed.success) return { body: parsed.data };
		const i = parsed.error.issues[0];
		const field = typeof i?.path[0] === "string" ? i.path[0] : undefined;
		return { refused: err(c, 422, "invalid", i?.path.length ? `${i.path.join(".")}: ${i.message}` : `body must be a JSON object ${shape}`, field ? { field } : {}) };
	};
	// Capability artifacts. Everything that changes one or a connection needs the configure scope (checked above).
	const connections = () => Object.keys(KINDS).map((id) => { const { signinUrl: _, ...v } = connectionView(id); return v; });
	app.get("/v1/artifacts", async (c) => {
		const repo = c.req.query("repo"), runId = c.req.query("runId");
		const list = listArtifacts(), artifacts = allArtifacts(process.env, list).filter((a) => !repo || a.project === repo);
		const here = new Set(artifacts.map((a) => a.id)), mine = (a: { project: string; runId: string }) => (!repo || a.project === repo) && (!runId || a.runId === runId);
		return c.json({
			artifacts, changes: artifacts.flatMap((a) => changesOf(a.id).map((x) => ({ artifactId: a.id, ...x }))), deleted: deletedArtifacts(process.env, list).filter((a) => !repo || a.project === repo),
			asks: readConnections().asks.filter((a) => (!repo || a.project === repo) && (!runId || a.runId === runId)), connections: connections(),
			shares: Share.shares().filter((s) => here.has((s as { artifactId: string }).artifactId)), talks: Share.talks().filter((s) => here.has((s as { artifactId: string }).artifactId)), hosts: await Share.hosts(),
			shareAsks: Share.asks().filter(mine), keyAsks: keyAsks().filter(mine),
		});
	});
	app.post("/v1/artifacts/:id/open", async (c) => {
		const raw = await c.req.text(), p = ArtifactOpenBody.safeParse(raw.trim() ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : {});
		if (!p.success) return err(c, 422, "invalid", "the body must be {\"version\": 2, \"seen\": true}, or none");
		try {
			const url = await artifactAddress(c.req.param("id"), p.data.version, { seen: p.data.seen, brief: p.data.brief });
			return url ? c.json({ url }) : err(c, 404, "not_found", "no such artifact");
		} catch (e) { return err(c, 503, "unavailable", String((e as Error).message).slice(0, 1000)); }
	});
	app.patch("/v1/artifacts/:id", async (c) => {
		const p = await bodyOf(c, ArtifactPatch, "{version}, {off} or {clear}");
		if (!p.body) return p.refused!;
		const r = updateArtifact(c.req.param("id"), p.body);
		return r === null ? err(c, 404, "not_found", "no such artifact") : typeof r === "string" ? err(c, 422, "invalid", r) : c.json(r);
	});
	app.post("/v1/artifacts/:id/restore", async (c) => { const a = await restoreArtifact(c.req.param("id")); return a ? c.json(a) : err(c, 404, "not_found", "no such artifact, or its 30 days are over"); });
	app.post("/v1/artifacts/:id/changes", async (c) => {
		const id = c.req.param("id"), p = await bodyOf(c, ArtifactChangeBody, "{part, want, after}");
		if (!p.body) return p.refused!;
		const { hand } = await import("../artifacts/op"), r = startChange(id, p.body, hand);
		return r ? c.json({ artifactId: id, ...r }) : err(c, 404, "not_found", "no such artifact");
	});
	app.post("/v1/artifacts/:id/changes/:change", async (c) => {
		const id = c.req.param("id"), p = await bodyOf(c, ArtifactAnswerBody, "{answer} or {again: true}");
		if (!p.body) return p.refused!;
		const { hand } = await import("../artifacts/op"), r = "again" in p.body ? againChange(id, c.req.param("change"), hand) : answerChange(id, c.req.param("change"), p.body.answer, hand);
		return r ? c.json({ artifactId: id, ...r }) : err(c, 404, "not_found", "no such change");
	});
	app.delete("/v1/artifacts/:id/changes/:change", async (c) => c.json({ stopped: stopChange(c.req.param("id"), c.req.param("change")) }));
	app.delete("/v1/artifacts/:id", async (c) => (stopChanges(c.req.param("id")), c.json({ deleted: await dropArtifact(c.req.param("id")) })));
	// Sharing one (src/share).
	const sharing = async (c: Context, fn: () => unknown) => {
		try { const r = await fn(); return r === null ? err(c, 404, "not_found", "no such thing") : c.json(r as object); } catch (e) {
			if (e instanceof Share.ShareError) return err(c, e.code === "not_found" ? 404 : e.code === "invalid" ? 422 : 409, e.code, e.message);
			if (e instanceof HostError) return err(c, e.code === "key" ? 422 : 503, e.code === "key" ? "invalid" : "unavailable", e.message, e.code === "key" ? { field: "key" } : {});
			throw e;
		}
	};
	const telling_ = async () => (await import("../artifacts/op")).tell;
	app.put("/v1/artifacts/:id/share", async (c) => { const p = await bodyOf(c, ArtifactShareBody, "{access, people, updates}"); return p.body ? sharing(c, () => Share.share(c.req.param("id"), p.body)) : p.refused!; });
	app.post("/v1/artifacts/:id/share/update", async (c) => { const p = await bodyOf(c, ArtifactShareUpdateBody, "{show, held}"); return p.body ? sharing(c, () => Share.send(c.req.param("id"), p.body)) : p.refused!; });
	app.put("/v1/artifacts/:id/share/rules", async (c) => { const p = await bodyOf(c, ArtifactRulesBody, "{rules}"); return p.body ? sharing(c, async () => Share.limit(c.req.param("id"), p.body.rules)) : p.refused!; });
	app.post("/v1/artifacts/:id/asked/:asked", async (c) => { const p = await bodyOf(c, ArtifactAskedBody, "{allow, always}"); return p.body ? sharing(c, () => Share.answerAsked(c.req.param("id"), c.req.param("asked"), p.body)) : p.refused!; });
	app.delete("/v1/artifacts/:id/share", (c) => sharing(c, async () => ({ stopped: await Share.stop(c.req.param("id")) })));
	app.post("/v1/artifacts/:id/talks/:talk", async (c) => { const p = await bodyOf(c, ArtifactTalkBody, "{reply}, {ask: true} or {close: true}, each with seen"); return p.body ? sharing(c, () => Share.talk(c.req.param("id"), c.req.param("talk"), p.body)) : p.refused!; });
	app.post("/v1/share-asks/:id", async (c) => { const p = await bodyOf(c, ShareAskBody, "{allow}"); return p.body ? sharing(c, async () => Share.decide(c.req.param("id"), p.body.allow, await telling_())) : p.refused!; });
	app.post("/v1/artifact-key-asks/:id", async (c) => { const p = await bodyOf(c, ShareAskBody, "{allow}"); return p.body ? sharing(c, async () => decideKey(c.req.param("id"), p.body.allow, await telling_())) : p.refused!; });
	app.post("/v1/share-hosts/cloudflare", async (c) => { const p = await bodyOf(c, ShareHostBody, "{key} or {check: true}"); return p.body ? sharing(c, () => Share.host(p.body)) : p.refused!; });
	app.delete("/v1/share-hosts/cloudflare", (c) => sharing(c, () => Share.unhost()));
	app.post("/v1/connections/:id", async (c) => {
		const id = c.req.param("id");
		if (!Object.hasOwn(KINDS, id)) return err(c, 404, "not_found", `no connection "${id}"`);
		const p = await bodyOf(c, ConnectionBody, "{action, url}");
		if (!p.body) return p.refused!;
		if (p.body.action === "cancel") { stopSigningIn(id); return c.json(connectionView(id)); }
		const r = await beginSignIn(id, { url: p.body.url });
		return "invalid" in r ? err(c, 422, "invalid", r.invalid, { field: "url" }) : c.json(r);
	});
	app.delete("/v1/connections/:id", async (c) => {
		const id = c.req.param("id");
		if (!Object.hasOwn(KINDS, id)) return err(c, 404, "not_found", `no connection "${id}"`);
		forgetConnection(id);
		return c.json(connectionView(id));
	});
	app.post("/v1/connection-asks/:id", async (c) => {
		const id = c.req.param("id"), p = await bodyOf(c, ConnectionAskBody, "{allow, url}");
		if (!p.body) return p.refused!;
		const r = await decideAsk(id, p.body.allow, { url: p.body.url, tell: (await import("../artifacts/op")).tell });
		if ("missing" in r) return err(c, 404, "not_found", "no such request");
		return "invalid" in r ? err(c, 422, "invalid", r.invalid, { field: "url" }) : c.json(connectionView(readConnections().asks.find((a) => a.id === id)!.connection));
	});
	// Capability vault. A value comes in here and never goes out: every answer is K.view.
	const vault = () => { const f = readVault(); return { keys: f.keys.map(K.view), asks: f.asks }; };
	const vaulted = async (c: Context, fn: () => unknown) => {
		try { const r = await fn(); return r === null ? err(c, 404, "not_found", "no such key") : c.json(r as object); } catch (e) {
			if (e instanceof VaultError) return err(c, 422, "invalid", [e.message, e.hint].filter(Boolean).join(" "));
			throw e;
		}
	};
	// A project is what its threads carry: its repository's address, or its folder when it has none. Clients may send the folder.
	const homes = async <T extends { projects?: string[] | null }>(b: T): Promise<T> => {
		if (!b.projects) return b;
		const { launchContext } = await import("./create-run");
		return { ...b, projects: [...new Set(b.projects.map((p) => { try { return p.startsWith("/") && !p.endsWith(".git") ? launchContext(p).repo || p : p; } catch { return p; } }))] };
	};
	const telling = async () => (await import("../artifacts/op")).tell;
	app.get("/v1/vault", (c) => vaulted(c, vault));
	app.post("/v1/vault/keys", async (c) => {
		const p = await bodyOf(c, VaultKeyBody, "{name, value, sites, projects}");
		return p.body ? vaulted(c, async () => { const k = K.add(await homes(p.body!)); await K.settle(k.id, true, await telling()); return K.view(k); }) : p.refused!;
	});
	app.patch("/v1/vault/keys/:id", async (c) => {
		const p = await bodyOf(c, VaultKeyPatch, "{value}, {sites}, {projects} or {readable}");
		return p.body ? vaulted(c, async () => { const k = K.update(c.req.param("id"), await homes(p.body!)); if (k) await K.settle(k.id, p.body!.value !== undefined, await telling()); return k && K.view(k); }) : p.refused!;
	});
	app.delete("/v1/vault/keys/:id", (c) => vaulted(c, () => ({ removed: K.forget(c.req.param("id")) })));
	app.post("/v1/vault/asks/:id", async (c) => {
		const p = await bodyOf(c, VaultAskBody, "{allow, value}");
		if (!p.body) return p.refused!;
		return vaulted(c, async () => { const r = await K.decide(c.req.param("id"), { ...p.body!, tell: await telling() }); return "missing" in r ? null : vault(); });
	});
	const refusal = (r: { status: number; code: string; message: string; field?: string; problem?: string }): Outcome =>
		({ status: r.status, body: { code: r.code, message: r.message, ...(r.field ? { field: r.field } : {}), ...(r.problem ? { problem: r.problem } : {}) } });
	app.post("/v1/projects/git-init", async (c) => {
		const p = await bodyOf(c, ProjectGitInitBody, "{path}");
		if (!p.body) return p.refused!;
		const b = p.body;
		return idempotent(c, ["projects.gitInit", b.path], async (client) => {
			const r = await src.initGit(b.path);
			if (!r.ok) return refusal(r);
			state.recordDaemonEvent({ type: "project.git_initialized", entity: r.event.entity, text: r.event.text, data: { ...r.event.data, clientId: client.clientId } });
			return { status: 200, body: r.inspection };
		});
	});
	app.post("/v1/projects/folder", async (c) => {
		const p = await bodyOf(c, ProjectFolderBody, "{path} or {name}");
		if (!p.body) return p.refused!;
		const b = p.body;
		return idempotent(c, ["projects.folder", b.path ?? null, b.name ?? null, ...(b.allow ? [b.allow] : [])], async (client) => {
			const r = await src.openFolder(b);
			if (!r.ok) return refusal(r);
			const { root, name, values } = r.project;
			if (r.changed) state.recordDaemonEvent({
				type: "project.configured", entity: `project:${name}`, text: `Opened the folder ${name} as a project.`,
				data: { path: root, name, mode: "direct", target: "main", check: values.check, agents: r.agents, budgetUsd: null, clientId: client.clientId },
			});
			return { status: 200, body: { project: r.project, created: r.created, changed: r.changed, secrets: r.secrets } };
		});
	});
	app.get("/v1/projects/publish-options", async (c) => {
		const path = c.req.query("path") ?? "";
		if (!path.startsWith("/") || path.length > 4096) return err(c, 422, "invalid", "path: path must be an absolute path", { field: "path" });
		const r = await src.publishOptions(path);
		if (!r.ok) { const o = refusal(r); return c.json(o.body, o.status as 422); }
		return c.json(r.options);
	});
	app.post("/v1/projects/publish", async (c) => {
		const p = await bodyOf(c, ProjectPublishBody, "{path, owner, name, visibility}");
		if (!p.body) return p.refused!;
		const b = p.body;
		return idempotent(c, ["projects.publish", b.path, b.owner, b.name, b.visibility], async (client) => {
			const r = await src.publishProject(b);
			if (!r.ok) return refusal(r);
			state.recordDaemonEvent({ type: "project.published", entity: r.event.entity, text: r.event.text, data: { ...r.event.data, clientId: client.clientId } });
			return { status: 200, body: r.inspection };
		});
	});

	// ---- plugins (capabilities plugins and plugins.protocol; plugin API §9, §13.2) ----------------------------------
	const host = o.pluginHost;
	const noHost = (c: Context) => err(c, 409, "conflict", "this daemon runs no plugin host");
	const caller = (c: Context) => { const cl = c.get("client") as AuthedClient; return { clientId: cl.clientId, plugin: cl.plugin ?? null }; };
	/** A refused protocol request (ProtocolError) or primitive (PluginError) as an ApiError; anything else is thrown on. */
	const refusedBy = (c: Context, e: unknown) => {
		if (e instanceof ProtocolError) return err(c, e.status, e.code, e.message);
		if (e instanceof PluginError) return err(c, PLUGIN_STATUS[e.code], e.code, e.message);
		throw e;
	};
	const control = (action: "enable" | "disable") => app.post(`/v1/plugins/:name/${action}`, async (c) => {
		const name = c.req.param("name");
		if (!host) return noHost(c);
		// A plugin never turns plugins on or off, whatever its scopes: disabling another's gate would bypass it (§11.3).
		if ((c.get("client") as AuthedClient).plugin) return err(c, 403, "forbidden", "a plugin's token can't enable or disable plugins");
		return idempotent(c, [`plugins.${action}`, name], async (client) => {
			const d = host.detail(name);
			if (!d) return gone(`plugin ${name.slice(0, 64)}`);
			// The kernel's own plugins hold the places, agents, forges and front doors the daemon runs on: they stay up. One
			// a person turns on (the watchdog) they may turn off.
			if (action === "disable" && d.source === "builtin" && !(await import("../plugins/builtins")).OPT_IN.has(name)) return { status: 409, body: { code: "conflict", message: `${name} is built into capcomd: it can't be disabled` } };
			try { return { status: 200, body: action === "enable" ? await host.enable(name, `client:${client.clientId}`) : await host.disable(name) }; } catch (e) {
				if (e instanceof PluginError) return { status: PLUGIN_STATUS[e.code], body: { code: e.code, message: e.message } };
				throw e;
			}
		});
	});
	control("enable");
	control("disable");

	app.post("/v1/plugins/:name/sessions", async (c) => {
		if (!host) return noHost(c);
		const body = await c.req.json().catch(() => null);
		try { return c.json(host.protocol.open(c.req.param("name"), caller(c), body), 200); } catch (e) { return refusedBy(c, e); }
	});

	app.get("/v1/plugins/:name/hooks", (c) => {
		if (!host) return noHost(c);
		const lastRaw = c.req.header("last-event-id");
		const last = lastRaw && /^\d+$/.test(lastRaw) ? Number(lastRaw) : null;
		const enc = new TextEncoder();
		let ctl!: ReadableStreamDefaultController<Uint8Array>;
		let closed = false, hb: ReturnType<typeof setInterval> | undefined, detach: (() => void) | undefined;
		const end = () => { if (closed) return; closed = true; clearInterval(hb); detach?.(); };
		const stream = new ReadableStream<Uint8Array>({ start: (k) => { ctl = k; }, cancel: end });
		// A write to a controller that is already closed ends the stream instead of throwing on every heartbeat (see the events stream).
		const push = (chunk: string) => { if (closed) return; try { ctl.enqueue(enc.encode(chunk)); } catch { end(); } };
		const sink: FrameSink = {
			frame: (f) => push(`id: ${f.seq}\nevent: ${f.frame}\ndata: ${JSON.stringify(f)}\n\n`),
			close: () => { if (closed) return; end(); try { ctl.close(); } catch { /* already closed */ } },
		};
		push(": connected\n\n");
		try { detach = host.protocol.attach(c.req.param("name"), caller(c), c.req.query("session") ?? "", last, sink); } catch (e) { closed = true; return refusedBy(c, e); }
		hb = setInterval(() => push(": heartbeat\n\n"), heartbeatMs);
		c.req.raw.signal?.addEventListener?.("abort", end);
		return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
	});

	app.post("/v1/plugins/:name/hooks/:callId", async (c) => {
		if (!host) return noHost(c);
		const body = await c.req.json().catch(() => null);
		try { await host.protocol.answer(c.req.param("name"), caller(c), c.req.param("callId"), body); return c.body(null, 204); } catch (e) { return refusedBy(c, e); }
	});

	// ctx.events.emit over the wire: the same checks as in process (the steer scope, a declared type, redaction, caps).
	app.post("/v1/plugins/:name/events", async (c) => {
		if (!host) return noHost(c);
		const name = c.req.param("name");
		let ctx;
		try { ctx = host.protocol.context(name, caller(c)); } catch (e) { return refusedBy(c, e); }
		const raw = await c.req.json().catch(() => null) as Record<string, unknown> | null;
		if (!raw || typeof raw.type !== "string" || typeof raw.stream !== "string" || typeof raw.text !== "string" || !raw.data || typeof raw.data !== "object" || Array.isArray(raw.data) || (raw.entity !== undefined && typeof raw.entity !== "string"))
			return err(c, 422, "invalid", "body must be EmitBody {type, stream, entity, text, data, durability?}");
		const e = { type: raw.type, stream: raw.stream, entity: (raw.entity as string | undefined) ?? "", text: raw.text, data: raw.data as Record<string, unknown>, ...(raw.durability !== undefined ? { durability: raw.durability as "durable" } : {}) };
		return idempotent(c, ["plugins.events", name, e], async () => {
			try { return { status: 201, body: await ctx.events.emit(e) }; } catch (x) {
				if (x instanceof PluginError) return { status: PLUGIN_STATUS[x.code], body: { code: x.code, message: x.message } };
				throw x;
			}
		}, `plugin:${name}`);
	});

	// The plugin's private storage (§8.4), the daemon scope or `?run=` a run's.
	const storage = async (c: Context, fn: (store: PluginStore, scope: "daemon" | { runId: string }) => Promise<Response>) => {
		if (!host || !o.pluginStorage) return noHost(c);
		const name = c.req.param("name")!;
		try {
			host.protocol.context(name, caller(c));
			const run = c.req.query("run");
			return await fn(o.pluginStorage(name), run ? { runId: run } : "daemon");
		} catch (e) { return refusedBy(c, e); }
	};
	app.get("/v1/plugins/:name/storage", (c) => storage(c, async (s, scope) => c.json({ entries: await s.list(scope, c.req.query("prefix") ?? "") }, 200)));
	app.get("/v1/plugins/:name/storage/:key{.+}", (c) => storage(c, async (s, scope) => {
		const e = await s.get(scope, c.req.param("key"));
		return e ? c.json(e, 200) : err(c, 404, "not_found", "no such key");
	}));
	app.put("/v1/plugins/:name/storage/:key{.+}", (c) => storage(c, async (s, scope) => {
		const raw = await c.req.json().catch(() => null) as { value?: unknown; expect?: unknown } | null;
		if (!raw || !("value" in raw) || (raw.expect !== undefined && raw.expect !== null && typeof raw.expect !== "string")) return err(c, 422, "invalid", "body must be {value, expect?: string | null}");
		const key = c.req.param("key");
		try { return c.json(await s.put(scope, key, raw.value, raw.expect as string | null | undefined), 200); } catch (e) {
			if (e instanceof PluginError && e.code === "conflict") return err(c, 409, "conflict", e.message, { current: await s.get(scope, key) });
			throw e;
		}
	}));
	app.delete("/v1/plugins/:name/storage/:key{.+}", (c) => storage(c, async (s, scope) => { await s.delete(scope, c.req.param("key")); return c.body(null, 204); }));

	app.get("/v1/streams/:scope/events", (c) => {
		const scope = c.req.param("scope");
		if (!/^(daemon|prj-[A-Za-z0-9_-]+|run-[A-Za-z0-9_-]+)$/.test(scope)) return err(c, 422, "invalid", "scope is daemon, prj-<id> or run-<id>");
		const lastRaw = c.req.header("last-event-id");
		const last = lastRaw && /^\d+$/.test(lastRaw) ? Number(lastRaw) : null;
		const enc = new TextEncoder();
		let timer: ReturnType<typeof setInterval> | undefined, hb: ReturnType<typeof setInterval> | undefined, threadTimer: ReturnType<typeof setInterval> | undefined, offLive: (() => void) | undefined, closed = false;
		const stop = () => { closed = true; clearInterval(timer); clearInterval(hb); clearInterval(threadTimer); offLive?.(); };
		const stream = new ReadableStream<Uint8Array>({
			start: async (ctl) => {
				// Every write goes through push: a controller that is already closed (the client went away and the runtime closed the
				// stream before, or without, calling cancel) ends the stream and its timers instead of throwing on every tick forever
				// (0.15.0-beta.2, 2026-12-03: leaked heartbeats wrote 937,000 "Controller is already closed" errors, 640 MB of log).
				const push = (chunk: string) => { if (closed) return; try { ctl.enqueue(enc.encode(chunk)); } catch { stop(); } };
				const send = (event: string, data: unknown, id?: number) => push(`${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
				// Frames sharing a seq (an agent event + the run.* event it caused) form a group: only the LAST frame carries `id: N`
				// and each group is written in one enqueue, so a cut mid-group resumes from N-1 and the group is resent
				// (clients dedupe by envelope id). Every stream path writes through here.
				const sendGroups = (fs: Array<{ event: string; data: unknown; seq: number }>) => {
					if (closed || !fs.length) return;
					let buf = "";
					fs.forEach((f, i) => {
						const lastOfGroup = fs[i + 1]?.seq !== f.seq;
						buf += `${lastOfGroup ? `id: ${f.seq}\n` : ""}event: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`;
						if (lastOfGroup) { push(buf); buf = ""; }
					});
				};
				const frame = (name: keyof typeof StreamFrames, data: unknown, id?: number) => send(name, data, id);
				hb = setInterval(() => push(": heartbeat\n\n"), heartbeatMs);
				push(": connected\n\n");
				if (!scope.startsWith("run-")) {
					// daemon and project scopes: run.created per run; seq is the run's persisted seq (stable across deletes/ties).
					let seen = last ?? 0, busy = false;
					const tick = async () => {
						// One tick at a time: a slow engine must not stack a new tick (and its actor calls) every pollMs.
						if (busy || closed) return;
						busy = true;
						try { await daemonTick(); } finally { busy = false; }
					};
					const daemonTick = async () => {
						const all = await src.runs();
						const seqOf = state.seqs(all);
						// Drop a seq only on a confirmed deletion (run.deleted in the run's log), never because the list came back short.
						const listed = new Set(all.map((r) => r.id));
						for (const id of listed) deletionChecked.delete(id);
						for (const id of state.knownRuns()) {
							if (closed) return;
							if (listed.has(id) || deletionChecked.has(id)) continue;
							deletionChecked.add(id);
							if ((await src.events(id, 0).catch(() => [])).some((e) => e.type === "run.deleted" || e.type === "RUN_DELETED")) state.runDeleted(id);
						}
						const runs = [...all].sort((a, b) => seqOf.get(a.id)! - seqOf.get(b.id)!);
						let top = seen;
						const out: Array<{ event: string; data: unknown; seq: number }> = [];
						runs.forEach((r) => {
							const i = seqOf.get(r.id)! - 1;
							top = Math.max(top, i + 1);
							if (i + 1 <= seen || (scope.startsWith("prj-") && r.projectId !== scope)) return;
							out.push({ event: "run.created", seq: i + 1, data: { v: 1, id: `evt_${scope}_${i + 1}`, scope, seq: i + 1, entity: r.id, entitySeq: 1, type: "run.created", typeVersion: 1, durability: "durable", ts: r.createdAt ?? isoTs(Date.now()), epochMs: r.createdAt ? Date.parse(r.createdAt) : Date.now(), projectId: r.projectId, runId: r.id, agentId: null, text: "Run created.", data: { label: r.label, goal: r.goal, budget: null } } });
						});
						// The daemon's own durable events (settings changes): daemon stream only, from the same seq counter.
						if (scope === "daemon") for (const e of state.daemonEvents(seen)) { top = Math.max(top, e.seq); out.push({ event: e.type, seq: e.seq, data: daemonEnvelope(e) }); }
						out.sort((a, b) => a.seq - b.seq);
						sendGroups(out);
						seen = top;
					};
					await tick();
					if (!closed) timer = setInterval(() => { tick().catch(() => {}); }, pollMs);
					return;
				}
				const runId = scope;
				const all = await src.events(runId, 0);
				// ?activity=1: ephemeral agent.activity_changed frames (ACTIVITY_DOC). The agents are read at most once per
				// activityMs and a frame goes out only when an agent's line changed, so each agent gets at most one a second.
				// No SSE id (never a resume cursor); seq is the last durable seq seen; never replayed.
				const wantActivity = c.req.query("activity") === "1";
				const sentActivity = new Map<string, string>();
				let activityAt = 0, activityN = 0;
				const activitySig = (a: { activity: { kind: string; text: string } | null }) => (a.activity ? `${a.activity.kind}\u0000${a.activity.text}` : "");
				const seedActivity = (agents: Array<{ id: string; activity: { kind: string; text: string } | null }>) => { for (const a of agents) sentActivity.set(a.id, activitySig(a)); activityAt = Date.now(); };
				// ?thread=1: ephemeral agent.thread_item_changed frames (THREAD_STREAM_DOC). Only a connection that asked polls the
				// run's thread writes, at most every threadMs, and sends the latest rev of each item it found; no SSE id.
				const wantThread = c.req.query("thread") === "1";
				// Capability agents.thread_internal: an agent's bookkeeping only with ?internal=1 (or true).
				const wantInternal = /^(1|true)$/.test(c.req.query("internal") ?? "");
				let durable = all.at(-1)?.seq ?? 0, threadN = 0;
				const startThread = async () => {
					if (!wantThread || closed) return;
					let tcur = await src.threadHead(runId).catch(() => 0), tbusy = false;
					if (closed) return;
					// The last stored row of each item still being written: a live change (src/agents/live-items.ts) is that row
					// with its new content, so it keeps its place in the thread.
					type Row = Awaited<ReturnType<HarnessSource["threadAfter"]>>[number];
					const open = new Map<string, Row>();
					const early = new Map<string, Partial<Row> & { rev: number }>();
					const sendItem = (it: Row) => {
						const now = Date.now();
						send("agent.thread_item_changed", {
							v: 1, id: `evt_${runId}_thread_${it.id}_${it.rev}_${++threadN}`, scope: runId, seq: durable, entity: it.agentId, entitySeq: 0, type: "agent.thread_item_changed", typeVersion: 1,
							durability: "ephemeral", ts: isoTs(now), epochMs: now, projectId: null, runId, agentId: it.agentId, text: `Thread: ${it.kind} ${it.status === "open" ? "started" : "updated"}.`,
							data: { agentId: it.agentId, item: it },
						});
					};
					let again = false;
					const look = async (): Promise<void> => {
						if (closed) return;
						if (tbusy) { again = true; return; }
						tbusy = true;
						try {
							const latest = new Map<string, Row>();
							for (const it of await src.threadAfter(runId, tcur, 500)) { latest.set(it.id, it); tcur = Math.max(tcur, it.seq); }
							for (const it of latest.values()) {
								if (it.internal && !wantInternal) continue;
								if (it.status === "open") open.set(it.id, it); else open.delete(it.id);
								const ahead = early.get(it.id);
								early.delete(it.id);
								sendItem(ahead && it.status === "open" && ahead.rev > it.rev ? { ...it, ...ahead } : it);
							}
						} catch { /* next tick */ } finally { tbusy = false; }
						if (again) { again = false; await look(); }
					};
					threadTimer = setInterval(look, threadMs);
					// A client that connects while a reply is being written: its row was stored before `tcur`.
					for (const it of await src.threadAfter(runId, Math.max(0, tcur - 200), 200).catch(() => [])) if (it.status === "open" && !open.has(it.id)) open.set(it.id, it);
					if (closed) return;
					offLive = onLiveItems(runId, (change) => {
						if (!change) { void look(); return; }
						const { item } = change, row = open.get(item.id);
						const now = { rev: item.rev, status: item.status, text: item.text, blocks: item.blocks, truncated: item.truncated } as Partial<Row> & { rev: number };
						if (row) { if (!row.internal || wantInternal) sendItem({ ...row, ...now }); } else early.set(item.id, now);
					});
				};
				const sendActivity = async (seq: number) => {
					durable = Math.max(durable, seq);
					if (!wantActivity || closed || Date.now() - activityAt < activityMs) return;
					activityAt = Date.now();
					for (const a of (await src.agents(runId)) ?? []) {
						const sig = activitySig(a);
						if ((sentActivity.get(a.id) ?? "") === sig) continue;
						sentActivity.set(a.id, sig);
						const now = Date.now();
						send("agent.activity_changed", {
							v: 1, id: `evt_${runId}_activity_${a.id}_${now}_${++activityN}`, scope: runId, seq, entity: a.id, entitySeq: 0, type: "agent.activity_changed", typeVersion: 1,
							durability: "ephemeral", ts: isoTs(now), epochMs: now, projectId: null, runId, agentId: a.id, text: a.activity?.text ?? a.text,
							data: { agentId: a.id, status: a.status, activity: a.activity },
						});
					}
				};
				if (c.req.query("feed") === "lifecycle") {
					// Lifecycle feed: snapshot of state (run, agents, approvals), then only lifecycle events. Folded from the full log each tick.
					const head = all.at(-1)?.seq ?? 0;
					let cursor: number;
					if (last !== null && last <= head) cursor = last;
					else {
						if (last !== null) frame("stream.reset", { snapshotSeq: head, reason: "compacted" });
						const run = await oneRun(runId);
						if (run) frame("snapshot.run", { run });
						const agents = (await src.agents(runId)) ?? [];
						frame("snapshot.agents", { agents });
						seedActivity(agents);
						frame("snapshot.approvals", { approvals: await src.approvals(runId) });
						frame("snapshot.end", { snapshotSeq: head }, head);
						cursor = head;
					}
					let busy = false;
					const tick = async () => {
						if (busy || closed) return;
						busy = true;
						try {
							const evs = await src.events(runId, 0);
							sendGroups(lifecycleEvents(runId, evs).filter((e) => e.seq > cursor).map((e) => ({ event: e.type, data: e, seq: e.seq })));
							cursor = Math.max(cursor, evs.at(-1)?.seq ?? 0);
							await sendActivity(cursor);
						} finally { busy = false; }
					};
					await tick();
					await startThread();
					timer = setInterval(() => { tick().catch(() => {}); }, pollMs);
					return;
				}
				const head = all.at(-1)?.seq ?? 0;
				let cursor: number;
				if (last !== null && last <= head) {
					cursor = last;
				} else {
					// Fresh connect, or a cursor this daemon never issued (store reset): snapshot, then live from snapshotSeq+1.
					if (last !== null) frame("stream.reset", { snapshotSeq: head, reason: "compacted" });
					const run = await oneRun(runId);
					if (run) frame("snapshot.run", { run });
					const agents = (await src.agents(runId)) ?? [];
					frame("snapshot.agents", { agents });
					seedActivity(agents);
					frame("snapshot.approvals", { approvals: await src.approvals(runId) });
					frame("snapshot.steps", { steps: envelopes(runId, all).slice(-(o.snapshotSteps ?? 200)) });
					frame("snapshot.threads", { messages: messagesOf(all).slice(-200) });
					frame("snapshot.end", { snapshotSeq: head }, head);
					cursor = head;
				}
				const counts = new Map<string, number>();
				for (const e of all) if (e.seq <= cursor) counts.set(entityOf(runId, e), (counts.get(entityOf(runId, e)) ?? 0) + 1);
				let busy = false;
				const tick = async () => {
					if (busy || closed) return;
					busy = true;
					try {
						const out: Array<{ event: string; data: unknown; seq: number }> = [];
						for (const e of await src.events(runId, cursor)) {
							const k = entityOf(runId, e); const n = (counts.get(k) ?? 0) + 1; counts.set(k, n);
							const env = envelopes(runId, [e])[0]!; env.entitySeq = n;
							out.push({ event: env.type, data: env, seq: e.seq });
							cursor = e.seq;
						}
						sendGroups(out);
						await sendActivity(cursor);
					} finally { busy = false; }
				};
				await tick();
				await startThread();
				timer = setInterval(() => { tick().catch(() => {}); }, pollMs);
			},
			cancel: () => stop(),
		});
		c.req.raw.signal?.addEventListener?.("abort", () => stop());
		return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
	});

	// Plugin API routes (capability plugins.routes; plugin API §4.7.3): METHOD /v1/x/<name>/<path>, served by the route an
	// active plugin registered with ctx.api.route (gone from the store once it is disposed). The caller's token needs the
	// route's declared scope; the handler runs as the caller, JSON in and out. A PluginError it throws keeps its code where
	// the spec maps one; anything else is 500 "plugin error", its message only in the daemon log. Never a stream: the
	// streams are the kernel's, a plugin publishes events instead. A body over ROUTE_BODY_MAX_BYTES is 413 before the
	// handler runs; a handler that hasn't answered within the deadline is 504 `timeout`, its signal aborted.
	const redactor = new Redactor();
	app.all(`${PLUGIN_ROUTES}*`, async (c) => {
		const path = new URL(c.req.url).pathname;
		const name = path.slice(PLUGIN_ROUTES.length).split("/")[0]!;
		const method = c.req.method;
		const found = (host?.contributions.list("api") ?? [])
			.filter((e) => e.plugin === name && e.value.spec.method === method)
			.map((e) => ({ spec: e.value.spec, params: routeParams(`${PLUGIN_ROUTES}${name}${e.value.spec.path}`, path) }))
			.filter((r): r is { spec: typeof r.spec; params: Record<string, string> } => r.params !== null)
			// A literal segment wins over a parameter: the route with the fewest parameters.
			.sort((a, b) => paramCount(a.spec.path) - paramCount(b.spec.path))[0];
		if (!found) return err(c, 404, "not_found", `${method} ${path.slice(0, 200)}: no active plugin serves it`);
		const client = c.get("client");
		if (!client.scopes.includes(found.spec.scope)) return err(c, 403, "forbidden", `token lacks the ${found.spec.scope} scope`);
		let body: unknown;
		const text = method === "GET" || method === "DELETE" ? "" : await cappedText(c.req.raw, ROUTE_BODY_MAX_BYTES);
		if (text === null) return err(c, 413, "invalid", `the body is over ${ROUTE_BODY_MAX_BYTES} bytes`);
		if (text.trim()) try { body = JSON.parse(text); } catch { return err(c, 422, "invalid", "the body must be JSON"); }
		const failed = (message: string) => {
			console.log(JSON.stringify({ plugin: name, level: "error", message: redactor.text(`${method} ${path}: ${message}`), fields: {} }));
			return c.json({ code: "internal", message: "plugin error" }, 500);
		};
		let out: unknown;
		// The handler's signal: aborted when the caller goes away or when the deadline passes.
		const deadline = new AbortController();
		const signal = c.req.raw.signal ? AbortSignal.any([c.req.raw.signal, deadline.signal]) : deadline.signal;
		const late = Symbol("late");
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const answer = Promise.resolve(found.spec.handler({ params: found.params, query: c.req.query(), body, principal: callerPrincipal(client), signal }));
			const expired = new Promise<typeof late>((resolve) => { timer = setTimeout(() => resolve(late), routeDeadlineMs); });
			out = await Promise.race([answer, expired]);
			if (out === late) {
				answer.catch(() => {}); // what it does after the deadline goes nowhere
				deadline.abort(new PluginError("timeout", `the route didn't answer within ${routeDeadlineMs} ms`));
				return err(c, 504, "timeout", `${method} ${path.slice(0, 200)}: the plugin didn't answer within ${routeDeadlineMs / 1000} s`);
			}
		} catch (e) {
			const status = e instanceof PluginError ? ROUTE_STATUS[e.code] : undefined;
			if (e instanceof PluginError && status) return err(c, status, e.code, e.message, e.hint ? { hint: e.hint } : {});
			return failed(e instanceof PluginError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e));
		} finally { clearTimeout(timer); }
		if (out === undefined) return c.body(null, 204);
		if (out instanceof Response || out instanceof ReadableStream || typeof out === "function")
			return failed("a route answers with a JSON value, never a Response or a stream (plugin API §4.7.3)");
		let json: string | undefined;
		try { json = JSON.stringify(out); } catch (e) { return failed(`its answer isn't JSON: ${(e as Error).message}`); }
		// A symbol is refused too: JSON.stringify answers undefined rather than throwing.
		if (json === undefined) return failed(`its answer isn't JSON: a ${typeof out}`);
		return c.body(json, 200, { "content-type": "application/json" });
	});

	// A thrown error (engine down, an actor's not_found/conflict) is still an ApiError body.
	app.onError((e, c) => {
		const code = (e as { code?: unknown }).code;
		if (code === "not_found") return err(c, 404, "not_found", e.message);
		if (code === "conflict") return err(c, 409, "conflict", e.message);
		return c.json({ code: "internal", message: e.message || "internal error" }, 500);
	});

	app.all("*", async (c) => {
		const { matched, response } = await rpc.handle(c.req.raw, { context: { client: c.get("client") } });
		if (!matched || !response) return err(c, 404, "not_found", `${c.req.method} ${c.req.path}`);
		if (response.ok) return response;
		const b = await response.json().catch(() => ({})) as { message?: string };
		const status = response.status === 400 ? 422 : response.status in STATUS_CODE ? response.status : 500;
		return c.json({ code: STATUS_CODE[status] ?? "internal", message: b.message ?? response.statusText }, status as 404);
	});
	return app;
}
