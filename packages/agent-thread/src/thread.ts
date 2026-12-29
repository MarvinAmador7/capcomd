// Agent CLI events → thread items. Feed each decoded JSON line of the CLI's stream (Claude Code `--output-format
// stream-json --verbose`, Codex `exec --json`, capcomd's fx bridge) to `event`; it returns the items it created or changed, each with its
// current rev. Nothing is dropped and nothing throws: an event this doesn't know becomes an `other` item.
//
// Claude: every content block arrives whole as its own `assistant` event (several share a message id); a tool_use opens
// a tool item that the user event carrying the matching tool_result (by tool_use_id) closes. Codex: items start,
// update and complete under one id; tool steps are command_execution, file_change, mcp_tool_call and web_search. fx
// (its ACP session as the bridge prints it): whole messages and thoughts; a tool_call opens a tool item that the
// tool_call_update ending it (completed, failed) closes; each turn ends with a result line.
import { CODEX_ASK, mayAsk } from "./ask";
import { claudeToolKind, codexItemKind, fxToolKind } from "./kinds";
import { classifyLink, workspacePath, type LinkContext } from "./links";
import { plainBlocks, toBlocks } from "./markdown";
import { claudeInputDiff, claudeResultDiff } from "./diff";
import { checkImage, type StoredImage } from "./images";
import { capBytes, oneLine, sanitize, tailBytes } from "./sanitize";
import { claudeSummary, skillsOf, codexSummary, fxSummary } from "./summary";
import { isClaudeNamingCall, isCodexNamingCall, isFxNamingCall } from "./naming";
import { BOOKKEEPING_SYSTEM, isBookkeepingCommand, isBookkeepingTool } from "./bookkeeping";
import { THREAD_FORMAT, type BlockNode, type ItemDraft, type LinkNode, type ToolDiffT, type ToolInfoT } from "./schema";

const EDIT_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
export const ARGS_MAX_BYTES = 4 * 1024;
export const OUTPUT_MAX_BYTES = 16 * 1024;
const ERROR_MAX_BYTES = 8 * 1024;

export type Cli = "claude" | "codex" | "fx";
export interface ThreadOptions {
	cli: Cli;
	/** Item ids are `${idPrefix}-${n}`: the daemon makes the prefix unique per agent and per run of it. */
	idPrefix: string;
	/** When an event was seen (ms). Default Date.now. */
	now?: () => number;
	/** Link classification context: the workspace root, attachment lookups. */
	link?: LinkContext;
	/** Applied to a reply still being written (its whole text so far), as each finished line is redacted before it gets here. */
	redact?: (text: string) => string;
	/** Store an image a tool returned (the daemon writes it as an attachment). Without it, such images become text. */
	onImage?: (img: StoredImage) => void;
}

const str = (x: unknown) => (typeof x === "string" ? x : "");
const json = (x: unknown) => { try { return JSON.stringify(x ?? null); } catch { return "null"; } };
/** Reconnect / retry notices from codex are progress, not failures. */
const RETRYING = /^\s*(re-?connecting|retrying|stream disconnected|reconnect)/i;
/** A duration the CLI itself reported for a tool (claude's tool_use_result). */
function reportedMs(r: any): number | null {
	if (!r || typeof r !== "object") return null;
	for (const k of ["durationMs", "totalDurationMs", "duration_ms"]) { const v = r[k]; if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.round(v); }
	if (typeof r.durationSeconds === "number" && Number.isFinite(r.durationSeconds) && r.durationSeconds >= 0) return Math.round(r.durationSeconds * 1000);
	return null;
}

/**
 * Claude Code system events: most are its own bookkeeping (the session's start and status, thinking-token estimates,
 * background tasks, hooks, UI and session state; Claude Code 2.1.311 has some seventy), not something the agent did,
 * and the thread leaves them out. The few a reader should see are said in plain words (SYSTEM_SAID); a refused tool
 * call (`permission_denied`) is folded into that call's row (its error code "refused") rather than shown on its own.
 */
const SYSTEM_SAID: Record<string, (raw: any) => string> = {
	compact_boundary: () => "Compacted the conversation",
	api_retry: (raw) => {
		const at = Number(raw.attempt), of = Number(raw.max_retries);
		return `Retrying the model request${at > 0 ? ` (attempt ${at}${of > 0 ? ` of ${of}` : ""})` : ""}`;
	},
	model_fallback: (raw) => str(raw.content) || "Switched to a fallback model",
};

/** A trailing run of this many characters with no space yet may be a secret (or a link) still being written. */
const HOLD_TOKEN = 12;
/** What may be shown of a text still being written: not its last word while that word is long. */
export const settledText = (t: string): string => {
	const last = /\S+$/.exec(t);
	return last && last[0].length >= HOLD_TOKEN ? t.slice(0, last.index) : t;
};

/** A block Claude is writing (`--include-partial-messages`): its item once there is something to show. */
interface Partial_ { kind: "say" | "thinking"; raw: string; id: string | null; dirty: boolean }

export function threadBuilder(o: ThreadOptions) {
	const now = o.now ?? Date.now;
	const ctx = o.link ?? {};
	const items = new Map<string, ItemDraft>();
	const tools = new Map<string, string>(); // CLI call id → item id
	const plans = new Map<string, string>(); // codex todo_list item id → item id
	const ignoredCalls = new Set<string>(); // calls shown as something else (TodoWrite → plan), or not at all (naming the tab)
	const seenBlocks = new Set<string>();
	const editPaths = new Map<string, unknown>(); // claude file-editing call id → its input's path
	const callItems = new Map<string, string>(); // CLI call id → item id, kept after the call closes
	const deniedCalls = new Set<string>(); // open claude calls its permission rules refused: closed with code "refused"
	const partials = new Map<string, Partial_>(); // the block being written, by the call it runs under ("" for the agent's own)
	let n = 0, lastText: string | null = null;
	let held: { text: string; at: string } | null = null; // a codex message that may be its questions written out, until the next event says
	let asked = false; // codex just asked: a short last word about having asked is held too, and dropped if the turn ends on it
	const rel = (p: unknown) => { const s = str(p); return workspacePath(s, ctx.root) ?? s; };

	const create = (d: Omit<ItemDraft, "id" | "rev" | "at" | "format" | "durationMs" | "redacted" | "tool" | "error" | "truncated" | "child" | "blocks" | "status"> & Partial<ItemDraft>): ItemDraft => {
		const item: ItemDraft = {
			id: `${o.idPrefix}-${++n}`, rev: 1, kind: d.kind, status: d.status ?? "done", at: new Date(now()).toISOString(), durationMs: d.durationMs ?? null,
			text: d.text, blocks: d.blocks ?? [], format: THREAD_FORMAT, redacted: d.redacted ?? false, tool: d.tool ?? null, error: d.error ?? null,
			truncated: d.truncated ?? null, child: d.child ?? null, ...(d.internal ? { internal: true } : {}),
		};
		items.set(item.id, item);
		if (item.kind === "say" || item.kind === "result" || item.kind === "error") lastText = item.text.trim();
		return item;
	};
	const update = (id: string, patch: Partial<ItemDraft>): ItemDraft => {
		const prev = items.get(id)!;
		const next: ItemDraft = { ...prev, ...patch, rev: prev.rev + 1 };
		items.set(id, next);
		return next;
	};
	const markdownItem = (kind: "say" | "result", text: string): ItemDraft => {
		const p = toBlocks(text, ctx);
		return create({ kind, text: p.text, blocks: p.blocks, truncated: p.truncated });
	};
	const errorItem = (message: string, code: string | null): ItemDraft => {
		const m = capBytes(sanitize(message), ERROR_MAX_BYTES);
		return create({ kind: "error", text: m, blocks: plainBlocks(m), error: { message: m, code } });
	};
	const other = (summary: string, internal = false): ItemDraft => create({ kind: "other", text: oneLine(summary) || "Event", internal });
	/** A CLI system event (BOOKKEEPING_SYSTEM): recorded, internal. */
	const system = (subtype: string, summary: string): ItemDraft => other(summary, BOOKKEEPING_SYSTEM.has(subtype));
	const thinking = (text: string, redacted: boolean): ItemDraft => {
		if (redacted || !text.trim()) return create({ kind: "thinking", text: "", redacted: true });
		const p = toBlocks(text, ctx);
		return create({ kind: "thinking", text: p.text, blocks: p.blocks, truncated: p.truncated });
	};
	const fileLinks = (paths: unknown[]): LinkNode[] =>
		paths.flatMap((p) => { const s = str(p); if (!s) return []; const l = classifyLink(s, workspacePath(s, ctx.root) ?? s, ctx); return l.target === "file" ? [l] : []; });
	/** `internal`: the call is bookkeeping (BOOKKEEPING_CALLS): a wake, a wait, a poll of its own state. */
	const openTool = (callId: string, t: Omit<ToolInfoT, "callId" | "isError" | "output">, internal = false): ItemDraft => {
		const tool: ToolInfoT = { callId, name: oneLine(t.name, 200), kind: t.kind, summary: t.summary, isError: false, args: t.args, output: null, files: t.files, diff: t.diff };
		const opened = skillsOf(t.name, t.kind, t.args);
		if (opened.length) tool.skills = opened;
		const item = create({ kind: "tool", status: "open", text: tool.summary, tool, internal });
		tools.set(callId, item.id);
		callItems.set(callId, item.id);
		return item;
	};
	const closeTool = (callId: string, r: { isError: boolean; output: string | null; durationMs: number | null; blocks?: BlockNode[]; error?: string | null; code?: string | null; diff?: ToolDiffT | null }): ItemDraft | null => {
		const id = tools.get(callId);
		if (!id) return null;
		tools.delete(callId);
		const prev = items.get(id)!;
		const output = r.output === null ? null : tailBytes(sanitize(r.output), OUTPUT_MAX_BYTES);
		const errorText = r.isError ? capBytes(sanitize(r.error ?? r.output ?? "failed"), ERROR_MAX_BYTES) : null;
		return update(id, {
			status: "done", durationMs: r.durationMs, blocks: r.blocks ?? prev.blocks,
			tool: { ...prev.tool!, isError: r.isError, output, diff: r.diff === undefined ? prev.tool!.diff : r.diff }, error: errorText !== null ? { message: errorText, code: r.code ?? null } : null,
		});
	};
	/** Calls still open when the turn or the agent ended. */
	const closeAll = (why: string): ItemDraft[] =>
		[...tools.keys()].flatMap((c) => closeTool(c, { isError: true, output: null, durationMs: null, error: why, code: "unfinished" }) ?? []);
	const planItem = (todos: Array<{ text: string; done: boolean }>, status: "open" | "done", existing?: string): ItemDraft => {
		const list: BlockNode = { t: "list", ordered: false, start: null, items: todos.map((t) => ({ checked: t.done, blocks: plainBlocks(oneLine(t.text, 500)) })) };
		const text = todos.map((t) => `- [${t.done ? "x" : " "}] ${oneLine(t.text, 500)}`).join("\n");
		return existing ? update(existing, { status, text, blocks: todos.length ? [list] : [] }) : create({ kind: "plan", status, text, blocks: todos.length ? [list] : [] });
	};

	/** Claude tool_result content → output text and media blocks (images stored through onImage). */
	const claudeResult = (content: unknown): { text: string; blocks: BlockNode[] } => {
		if (typeof content === "string") return { text: content, blocks: [] };
		if (!Array.isArray(content)) return { text: "", blocks: [] };
		const texts: string[] = [], blocks: BlockNode[] = [];
		for (const c of content as any[]) {
			if (c?.type === "text" && typeof c.text === "string") texts.push(c.text);
			else if (c?.type === "image") {
				const data = c.source?.type === "base64" ? str(c.source.data) : "";
				const img = data && o.onImage ? checkImage(data) : null;
				if (img && "id" in img) {
					o.onImage!(img);
					blocks.push({ t: "media", kind: "image", source: { type: "inline", attachmentId: img.id }, alt: "Image from the tool", mime: img.mime, bytes: img.bytes, width: img.width, height: img.height });
				} else blocks.push({ t: "paragraph", children: [{ t: "link", text: `Image not shown${img && "rejected" in img ? ` (${img.rejected})` : ""}`, href: null, target: "none", host: null, id: null, path: null, mismatch: false }] });
			}
		}
		return { text: texts.join("\n"), blocks };
	};

	/** The block being written, as its item now: a new one (returned by `event`), or its next revision (`live`). */
	const partialItem = (p: Partial_): ItemDraft | null => {
		p.dirty = false;
		const t = toBlocks((o.redact ?? ((x: string) => x))(settledText(p.raw)), ctx);
		if (p.kind === "say" && !t.text.trim()) return null;
		const patch = { text: t.text, blocks: t.blocks, truncated: t.truncated };
		if (p.id) return update(p.id, patch);
		const item = create({ kind: p.kind, status: "open", ...patch });
		p.id = item.id;
		return item;
	};
	/** Its writing stopped with no finished block (the turn failed, a retried request): it stays as far as it got. */
	const endPartial = (key: string): ItemDraft[] => {
		const p = partials.get(key);
		partials.delete(key);
		return p?.id ? [update(p.id, { status: "done" })] : [];
	};
	const endPartials = (): ItemDraft[] => [...partials.keys()].flatMap(endPartial);
	/** The finished block of what was being written: the same item, closed. */
	const finishPartial = (key: string, kind: Partial_["kind"], done: ItemDraft): ItemDraft => {
		const p = partials.get(key);
		if (!p?.id || p.kind !== kind) { if (p?.kind === kind) partials.delete(key); return done; }
		partials.delete(key);
		const open = items.get(p.id)!;
		items.delete(done.id);
		return update(p.id, { status: "done", kind: done.kind, text: done.text, blocks: done.blocks, truncated: done.truncated, redacted: done.redacted, error: done.error,
			...(kind === "thinking" ? { durationMs: Math.max(0, now() - Date.parse(open.at)) } : {}) });
	};
	const claudePartial = (raw: any): ItemDraft[] => {
		const ev = raw.event, key = str(raw.parent_tool_use_id);
		if (ev?.type === "message_start") return endPartial(key);
		if (ev?.type === "content_block_start") {
			const bt = str(ev.content_block?.type);
			if (bt !== "text" && bt !== "thinking") return endPartial(key);
			const out = endPartial(key);
			const p: Partial_ = { kind: bt === "text" ? "say" : "thinking", raw: str(ev.content_block.text ?? ev.content_block.thinking), id: null, dirty: false };
			partials.set(key, p);
			const item = partialItem(p);
			return item ? [...out, item] : out;
		}
		const p = partials.get(key);
		if (ev?.type !== "content_block_delta" || !p) return [];
		const more = p.kind === "say" ? ev.delta?.text : ev.delta?.thinking;
		if (typeof more !== "string" || !more) return [];
		p.raw += more;
		p.dirty = true;
		if (p.id) return [];
		const item = partialItem(p);
		return item ? [item] : [];
	};

	const claude = (raw: any): ItemDraft[] => {
		const out: ItemDraft[] = [];
		const type = str(raw?.type);
		const content = raw?.message?.content;
		if (type === "assistant" && Array.isArray(content)) {
			const mid = str(raw.message?.id), under = str(raw.parent_tool_use_id);
			for (const c of content) {
				// A block the CLI repeats (same message id, same block) is one item.
				const key = mid ? `${mid}:${json(c)}` : null;
				if (key) { if (seenBlocks.has(key)) continue; seenBlocks.add(key); }
				const bt = str(c?.type);
				if (bt === "text") {
					const t = str(c.text);
					if (!t.trim()) continue;
					out.push(finishPartial(under, "say", raw.error ? errorItem(t, str(raw.error) || null) : markdownItem("say", t)));
				} else if (bt === "thinking") out.push(finishPartial(under, "thinking", thinking(str(c.thinking), false)));
				else if (bt === "redacted_thinking") out.push(finishPartial(under, "thinking", thinking("", true)));
				else if (bt === "tool_use") {
					const name = str(c.name), input = c.input && typeof c.input === "object" ? c.input : {};
					const callId = str(c.id) || `anon-${n + 1}`;
					// Naming its tab (`capcomd title …`, capcomd_title) is bookkeeping, not a step: left out with its result.
					if (isClaudeNamingCall(name, input)) { ignoredCalls.add(callId); continue; }
					if (name === "TodoWrite" && Array.isArray(input.todos)) {
						ignoredCalls.add(callId);
						out.push(planItem(input.todos.map((t: any) => ({ text: str(t?.content) || str(t?.activeForm), done: t?.status === "completed" })), "done"));
						continue;
					}
					const edits = EDIT_TOOLS.includes(name);
					if (edits) editPaths.set(callId, input.file_path ?? input.notebook_path);
					out.push(openTool(callId, {
						name, kind: claudeToolKind(name, input), summary: claudeSummary(name, input, rel), args: capBytes(json(input), ARGS_MAX_BYTES),
						files: edits ? fileLinks([input.file_path ?? input.notebook_path]) : [],
						diff: edits ? claudeInputDiff(name, input, ctx.root) : null,
					}, name === "Bash" ? isBookkeepingCommand(str(input.command)) : isBookkeepingTool(name)));
				} else out.push(other(`Assistant ${bt || "block"}`));
			}
		} else if (type === "user" && Array.isArray(content)) {
			const results = content.filter((c: any) => c?.type === "tool_result");
			for (const r of results) {
				const callId = str(r.tool_use_id);
				if (ignoredCalls.delete(callId)) continue;
				const res = claudeResult(r.content);
				// tool_use_result describes the event's only result; with several, it can't be matched to one.
				const one = results.length === 1 ? raw.tool_use_result : undefined;
				// The applied change, with context, replaces the input's; a failed call keeps what it proposed.
				const diff = editPaths.has(callId) && !r.is_error ? claudeResultDiff(one, editPaths.get(callId), ctx.root) : undefined;
				editPaths.delete(callId);
				const refused = deniedCalls.delete(callId) && !!r.is_error;
				const closed = closeTool(callId, { isError: !!r.is_error, output: res.text, durationMs: one !== undefined ? reportedMs(one) : null, blocks: res.blocks, error: r.is_error ? res.text : null, code: refused ? "refused" : null, diff });
				out.push(closed ?? other("A tool result for a call this thread didn't see"));
			}
		} else if (type === "result") {
			out.push(...endPartials(), ...closeAll("The agent finished before this call returned"));
			const text = str(raw.result).trim();
			if (raw.is_error) { if (!text || text !== lastText) out.push(errorItem(text || str(raw.subtype) || "error", str(raw.subtype) || null)); }
			else if (text && text !== lastText) out.push(markdownItem("result", str(raw.result)));
		} else if (type === "system") out.push(...claudeSystem(raw)); else if (type === "rate_limit_event") {
			if (raw.rate_limit_info?.status === "rejected") out.push(other("Usage limit reached"));
		} else if (type === "stream_event") out.push(...claudePartial(raw)); else if (["tool_progress", "tool_use_summary", "auth_status", "keep_alive", "user", "assistant"].includes(type)) {
			// Known and not shown: progress ticks, echoed input.
		} else out.push(other(`Unknown event: ${type || "?"}`));
		return out;
	};

	/** A Claude Code system event: plain words for the few a reader should see, nothing for its bookkeeping. */
	const claudeSystem = (raw: any): ItemDraft[] => {
		const subtype = str(raw.subtype);
		if (subtype === "permission_denied") {
			// The refused call's own row says it (red, "not allowed"): an open call closes refused, a closed one is marked.
			const callId = str(raw.tool_use_id);
			if (callId && ignoredCalls.has(callId)) return [];
			if (callId && tools.has(callId)) { deniedCalls.add(callId); return []; }
			const id = callId ? callItems.get(callId) : undefined;
			const prev = id ? items.get(id) : undefined;
			if (id && prev?.error) return prev.error.code === "refused" ? [] : [update(id, { error: { ...prev.error, code: "refused" } })];
			const name = oneLine(str(raw.tool_name), 200);
			return [other(name ? `Not allowed: ${name}` : "A tool call wasn't allowed")];
		}
		const said = SYSTEM_SAID[subtype];
		return said ? [system(subtype, said(raw))] : [];
	};

	const letGo = (): ItemDraft[] => { const h = held; held = null; return h ? [Object.assign(markdownItem("say", h.text), { at: h.at })] : []; };
	const codex = (raw: any): ItemDraft[] => {
		const type = str(raw?.type);
		const item = raw?.item;
		// The question it asks is a thread item of its own (capcomd's): neither the call nor its text is shown again.
		if (item?.type === "tool_call" && str(item.tool) === CODEX_ASK) { held = null; asked = true; return []; }
		if (asked && type === "turn.completed") held = null;
		const out: ItemDraft[] = letGo();
		if (type === "item.completed" && item?.type === "agent_message" && (mayAsk(str(item.text)) || (asked && str(item.text).trim().length <= 200))) { held = { text: str(item.text), at: new Date(now()).toISOString() }; return out; }
		if ((type === "item.started" || type === "item.updated" || type === "item.completed") && item && typeof item === "object") {
			const id = str(item.id) || `anon-${n + 1}`;
			const done = type === "item.completed";
			switch (item.type) {
				case "command_execution": case "file_change": case "mcp_tool_call": case "web_search": {
					// Naming its tab is bookkeeping, not a step: not shown (the raw events keep it).
					if (isCodexNamingCall(item)) break;
					const fresh = !tools.has(id);
					if (fresh) {
						const name = item.type === "mcp_tool_call" ? `${str(item.server)}.${str(item.tool)}` : str(item.type);
						const args = item.type === "command_execution" ? str(item.command) : item.type === "mcp_tool_call" ? json(item.arguments) : item.type === "file_change" ? json(item.changes) : str(item.query);
						const files = item.type === "file_change" && Array.isArray(item.changes) ? fileLinks(item.changes.filter((ch: any) => ch?.kind !== "delete").map((ch: any) => ch?.path)) : [];
						// file_change carries paths and kinds, not lines: no diff (the files are links).
						const internal = item.type === "command_execution" ? isBookkeepingCommand(str(item.command)) : item.type === "mcp_tool_call" && item.server === "capcomd" && isBookkeepingTool(str(item.tool));
						out.push(openTool(id, { name, kind: codexItemKind(item) ?? "tool", summary: codexSummary(item, rel), args: capBytes(args, ARGS_MAX_BYTES), files, diff: null }, internal));
					}
					if (done) {
						const failed = item.status === "failed" || (item.type === "command_execution" && item.exit_code != null && Number(item.exit_code) !== 0);
						const output = item.type === "command_execution" ? str(item.aggregated_output)
							: item.type === "mcp_tool_call" ? (Array.isArray(item.result?.content) ? item.result.content.map((x: any) => str(x?.text)).join("\n") : item.result != null ? json(item.result) : "")
							: "";
						const error = failed ? str(item.error?.message) || output || `exit ${item.exit_code ?? "failed"}` : null;
						let d = closeTool(id, { isError: failed, output: output || null, durationMs: null, error });
						// Reported only once, done (file_change, web_search): one revision, not open-then-done.
						if (d && fresh) { d = { ...d, rev: 1 }; items.set(d.id, d); }
						if (d) { const i = out.findIndex((x) => x.id === d!.id); if (i >= 0) out[i] = d; else out.push(d); }
					}
					break;
				}
				case "agent_message": if (done && str(item.text).trim()) out.push(markdownItem("say", str(item.text))); break;
				case "reasoning": if (done) out.push(thinking(str(item.text), false)); break;
				case "todo_list": {
					const todos = (Array.isArray(item.items) ? item.items : []).map((t: any) => ({ text: str(t?.text), done: !!t?.completed }));
					const d = planItem(todos, done ? "done" : "open", plans.get(id));
					plans.set(id, d.id);
					out.push(d);
					break;
				}
				case "error": if (done || type === "item.started") { const m = str(item.message); out.push(RETRYING.test(m) ? system("codex_retry", m) : errorItem(m || "error", null)); } break;
				// Codex's own wrapper around the steps it runs (0.180: `exec`): it says nothing, and each step inside has its row.
				case "tool_call": break;
				default: if (done) out.push(other(`Codex ${str(item.type) || "item"}`));
			}
		} else if (type === "turn.failed") {
			asked = false;
			out.push(...closeAll("The turn failed before this call returned"));
			out.push(errorItem(str(raw.error?.message) || "The turn failed", "turn_failed"));
		} else if (type === "error") {
			const m = str(raw.message) || str(raw.error?.message);
			out.push(RETRYING.test(m) ? system("codex_retry", m) : errorItem(m || "error", null));
		} else if (["thread.started", "turn.started", "turn.completed"].includes(type)) {
			asked = false; // Known and not shown.
		} else out.push(other(`Unknown event: ${type || "?"}`));
		return out;
	};

	const fx = (raw: any): ItemDraft[] => {
		const out: ItemDraft[] = [];
		const type = str(raw?.type);
		if (type === "message") {
			const t = str(raw.text);
			if (raw.role === "thought") { if (t.trim()) out.push(thinking(t, false)); }
			else if (t.trim()) out.push(markdownItem("say", t));
		} else if (type === "update") {
			const u = raw.update ?? {};
			const kind = str(u.sessionUpdate);
			if (kind === "tool_call") {
				const callId = str(u.toolCallId) || `anon-${n + 1}`;
				const input = u.rawInput && typeof u.rawInput === "object" ? u.rawInput : {};
				// Naming its tab is bookkeeping, not a step; so are fx's own internals (looking up a capability). A question it
				// asks is a thread item of its own (capcomd's).
				if (isFxNamingCall(u) || u.name === "ask_user_question" || u._meta?.fx?.toolCall?.internal === true) { ignoredCalls.add(callId); return out; }
				const name = str(u.name), mcp = u._meta?.fx?.toolCall?.mcp ?? null;
				const edits = name === "write_file" || name === "edit_file";
				out.push(openTool(callId, {
					name: mcp ? `${str(mcp.server)}.${str(mcp.tool)}` : name || str(u.kind) || "tool", kind: fxToolKind(name, input, mcp), summary: fxSummary(name, input, mcp, rel),
					args: capBytes(name === "shell" ? str(input.command) || json(input) : json(input), ARGS_MAX_BYTES), files: edits ? fileLinks([input.path]) : [], diff: null,
				}, name === "shell" ? isBookkeepingCommand(str(input.command)) : mcp?.server === "capcomd" && isBookkeepingTool(str(mcp.tool))));
			} else if (kind === "tool_call_update" && (u.status === "completed" || u.status === "failed")) {
				const callId = str(u.toolCallId);
				if (ignoredCalls.delete(callId)) return out;
				const text = Array.isArray(u.content) ? u.content.map((c: any) => str(c?.content?.text)).join("\n") : "";
				const exit = u.command_result?.exit_code;
				const failed = u.status === "failed" || (exit !== undefined && exit !== null && Number(exit) !== 0);
				const ms = typeof u.command_result?.duration_ms === "number" ? Math.round(u.command_result.duration_ms) : null;
				// fx's rules, or the bridge, refused the call: it never ran.
				const refused = /tool_permission_denied/.test(text);
				const closed = closeTool(callId, { isError: failed, output: text || null, durationMs: ms, error: failed ? text || `exit ${exit ?? "failed"}` : null, code: refused ? "refused" : null });
				out.push(closed ?? other("A tool result for a call this thread didn't see"));
			} else if (kind === "session_info_update" && u._meta?.fx?.modelResponseRecovery?.message) {
				// fx waiting on the model (a rate limit, a dropped connection): progress, not a failure.
				out.push(system("fx_model_recovery", str(u._meta.fx.modelResponseRecovery.message).replace(/^\W+\s*/, "")));
			}
			// Known and not shown: title and context-window updates, a steering message fx replays, running output.
		} else if (type === "result") {
			out.push(...closeAll("The turn ended before this call returned"));
			const stop = str(raw.stopReason), text = str(raw.lastText).trim();
			if (stop !== "end_turn" && stop !== "cancelled" && !raw.quota) out.push(errorItem(text && text !== lastText ? text : `The turn ended: ${stop || "unknown"}`, stop || null));
		} else if (type === "error") out.push(errorItem(str(raw.message) || "error", str(raw.where) || null));
		else if (type === "quota") out.push(other("Usage limit reached"));
		else if (type === "notice") out.push(other(str(raw.text)));
		else if (["init", "session", "permission", "steer", "ask"].includes(type)) {
			// Known and not shown: the session starting, a refused permission (its call's failed result shows it), a message
			// that reached it while it worked.
		} else out.push(other(`Unknown event: ${type || "?"}`));
		return out;
	};

	return {
		/** One decoded line of the CLI's stream. Returns the items it created or changed (latest rev of each). */
		event(raw: unknown): ItemDraft[] {
			if (!raw || typeof raw !== "object") return [];
			let out: ItemDraft[];
			try { out = o.cli === "codex" ? codex(raw) : o.cli === "fx" ? fx(raw) : claude(raw); } catch (e) { out = [other(`Event not shown (${(e as Error)?.message ?? "error"})`)]; }
			// One entry per item: its latest rev.
			const latest = new Map<string, ItemDraft>();
			for (const d of out) latest.set(d.id, items.get(d.id) ?? d);
			return [...latest.values()];
		},
		/** The agent stopped: calls still open are closed (unfinished). */
		finish(): ItemDraft[] { return [...letGo(), ...endPartials(), ...closeAll("The agent stopped before this call returned")]; },
		/** What is being written now, where it changed since this was last asked (or `event` gave it): parsed here once,
		 *  however many pieces arrived. For showing live; the finished block comes from `event`, a later rev of the same item. */
		live(): ItemDraft[] { return [...partials.values()].flatMap((p) => (p.id && p.dirty ? partialItem(p) ?? [] : [])); },
		/** Every item so far, in order. */
		all(): ItemDraft[] { return [...items.values()]; },
	};
}
export type ThreadBuilder = ReturnType<typeof threadBuilder>;
