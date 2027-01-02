// Adapter behaviour beyond the golden sessions: dedupe, pairing, durations, suppression, unknown events, garbage.
import { describe, expect, test } from "bun:test";
import { handoffDraft, isBookkeepingCommand, isBookkeepingTool, threadBuilder, threadNote, ThreadItem, type ItemDraft } from "../src/index";

const run = (cli: "claude" | "codex" | "fx", events: unknown[], o: { onImage?: (x: any) => void } = {}) => {
	const b = threadBuilder({ cli, idPrefix: "itm-t", now: () => 0, link: { root: "/w/repo" }, ...o });
	const updates: ItemDraft[] = [];
	for (const e of events) updates.push(...b.event(e));
	updates.push(...b.finish());
	const final = new Map<string, ItemDraft>();
	for (const u of updates) final.set(u.id, u);
	return { updates, items: [...final.values()] };
};
const asst = (id: string, ...content: unknown[]) => ({ type: "assistant", message: { id, content } });
const results = (...rs: unknown[]) => ({ type: "user", message: { content: rs } });

describe("claude", () => {
	test("parallel tool calls pair by tool_use_id, in any order; durations only when the CLI reports one", () => {
		const { items } = run("claude", [
			asst("m1", { type: "tool_use", id: "a", name: "Glob", input: { pattern: "**/*.ts" } }),
			asst("m1", { type: "tool_use", id: "b", name: "WebSearch", input: { query: "q" } }),
			results({ type: "tool_result", tool_use_id: "b", content: "r" }),
			{ ...results({ type: "tool_result", tool_use_id: "a", content: "x.ts" }), tool_use_result: { durationMs: 41 } },
		]);
		expect(items.map((i) => [i.tool?.callId, i.status, i.durationMs])).toEqual([["a", "done", 41], ["b", "done", null]]);
		expect(items.map((i) => i.tool!.summary)).toEqual(["Find **/*.ts", "Search the web for q"]);
	});
	test("durationSeconds (WebSearch) and totalDurationMs (Task) count", () => {
		const { items } = run("claude", [
			asst("m", { type: "tool_use", id: "w", name: "WebSearch", input: { query: "q" } }, { type: "tool_use", id: "t", name: "Task", input: { description: "dig" } }),
			{ ...results({ type: "tool_result", tool_use_id: "w", content: "" }), tool_use_result: { durationSeconds: 1.25 } },
			{ ...results({ type: "tool_result", tool_use_id: "t", content: "" }), tool_use_result: { totalDurationMs: 9000 } },
		]);
		expect(items.map((i) => i.durationMs)).toEqual([1250, 9000]);
	});
	test("a repeated block (same message id) is one item", () => {
		const t = { type: "text", text: "hello" };
		expect(run("claude", [asst("m", t), asst("m", t), asst("m2", t)]).items.length).toBe(2);
	});
	test("a result that repeats the last message is not shown again", () => {
		const { items } = run("claude", [asst("m", { type: "text", text: "Done: fixed it." }), { type: "result", subtype: "success", result: "Done: fixed it." }]);
		expect(items.map((i) => i.kind)).toEqual(["say"]);
	});
	test("system bookkeeping is not an item; the few a reader should see are in plain words", () => {
		const { items } = run("claude", [
			{ type: "system", subtype: "task_started", task_id: "b1", description: "capcomd await" },
			{ type: "system", subtype: "task_notification", task_id: "b1", status: "completed" },
			{ type: "system", subtype: "thinking_tokens", estimated_tokens: 120, estimated_tokens_delta: 40 },
			{ type: "system", subtype: "hook_started" },
			{ type: "system", subtype: "something_new" },
			{ type: "system", subtype: "compact_boundary" },
			{ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 2000, error_status: 529 },
		]);
		expect(items.map((i) => i.text)).toEqual(["Compacted the conversation", "Retrying the model request (attempt 2 of 10)"]);
		expect(items.some((i) => i.text.startsWith("System:"))).toBe(false);
	});
	test("a refused call (permission_denied) is folded into its row: closed refused, nothing on its own", () => {
		const denied = (id: string) => ({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: id, decision_reason_type: "rule", message: "needs approval" });
		const { items, updates } = run("claude", [
			asst("m", { type: "tool_use", id: "x", name: "Bash", input: { command: "cd a; git log" } }),
			denied("x"),
			results({ type: "tool_result", tool_use_id: "x", content: "This command requires approval", is_error: true }),
			// Denied after its result came back: the closed row is marked.
			asst("m2", { type: "tool_use", id: "y", name: "Bash", input: { command: "rm -rf x" } }),
			results({ type: "tool_result", tool_use_id: "y", content: "Not allowed", is_error: true }),
			denied("y"),
			// A denial for a call this thread never saw: one quiet line.
			denied("zz"),
		]);
		expect(items.map((i) => [i.kind, i.tool?.isError ?? null, i.error?.code ?? null, i.kind === "other" ? i.text : null])).toEqual([
			["tool", true, "refused", null], ["tool", true, "refused", null], ["other", null, null, "Not allowed: Bash"],
		]);
		expect(updates.filter((u) => u.kind === "other").length).toBe(1);
	});
	test("an error result with new text is an error item with the CLI's code", () => {
		const { items } = run("claude", [{ type: "result", subtype: "error_max_turns", is_error: true }]);
		expect(items).toMatchObject([{ kind: "error", text: "error_max_turns", error: { code: "error_max_turns" } }]);
	});
	test("empty thinking is redacted; a tool result for an unknown call is an other item", () => {
		const { items } = run("claude", [asst("m", { type: "thinking", thinking: "  " }), results({ type: "tool_result", tool_use_id: "zz", content: "?" })]);
		expect(items.map((i) => [i.kind, i.redacted])).toEqual([["thinking", true], ["other", false]]);
	});
	test("tool output is sanitized and keeps its end", () => {
		const big = `${"a".repeat(20_000)}\u001b[31mEND`;
		const { items } = run("claude", [asst("m", { type: "tool_use", id: "x", name: "Bash", input: { command: "ls" } }), results({ type: "tool_result", tool_use_id: "x", content: big })]);
		expect(items[0]!.tool!.output!.endsWith("aEND")).toBe(true);
		expect(items[0]!.tool!.output!.length).toBeLessThanOrEqual(16 * 1024);
	});
	test("images without an attachment store are text, never base64", () => {
		const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
		const ev = [asst("m", { type: "tool_use", id: "x", name: "mcp__b__shot", input: {} }), results({ type: "tool_result", tool_use_id: "x", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: png } }] })];
		expect(JSON.stringify(run("claude", ev).items)).not.toContain(png.slice(0, 20));
		const stored: any[] = [];
		const withStore = run("claude", ev, { onImage: (i) => stored.push(i) });
		expect(stored.map((s) => s.id)).toEqual([expect.stringMatching(/^att-[0-9a-f]{24}$/)]);
		expect(withStore.items[0]!.blocks).toEqual([{ t: "media", kind: "image", source: { type: "inline", attachmentId: stored[0].id }, alt: "Image from the tool", mime: "image/png", bytes: 70, width: 1, height: 1 }]);
		expect(JSON.stringify(withStore.items)).not.toContain(png.slice(0, 20));
	});
});

describe("codex", () => {
	test("Codex's wrapper around a step is not a row; the step inside it is, in plain words", () => {
		const wrap = { id: "w", type: "tool_call", tool: "exec" }, step = { id: "s", type: "mcp_tool_call", server: "capcomd", tool: "capcomd_artifact", arguments: { action: "make" } };
		const { items } = run("codex", [
			{ type: "item.started", item: wrap }, { type: "item.started", item: step },
			{ type: "item.completed", item: { ...step, status: "completed" } }, { type: "item.completed", item: wrap },
		]);
		expect(items.map((i) => [i.kind, i.tool?.summary])).toEqual([["tool", "Make the page"]]);
	});
	test("reconnect notices are other items, real errors are errors", () => {
		const { items } = run("codex", [{ type: "error", message: "Reconnecting... 2/5" }, { type: "error", message: "unexpected status 401" }]);
		expect(items.map((i) => i.kind)).toEqual(["other", "error"]);
	});
	test("a tool step still running when the turn completes is closed unfinished... only at finish", () => {
		const { updates } = run("codex", [{ type: "item.started", item: { id: "i", type: "command_execution", command: "sleep 9" } }, { type: "turn.completed" }]);
		expect(updates.map((u) => [u.rev, u.status, u.error?.code ?? null])).toEqual([[1, "open", null], [2, "done", "unfinished"]]);
	});
});

describe("fx (the bridge's lines)", () => {
	const call = (id: string, name: string, rawInput: unknown, extra: Record<string, unknown> = {}) => ({ type: "update", update: { sessionUpdate: "tool_call", toolCallId: id, name, kind: "execute", status: "pending", rawInput, ...extra } });
	const end = (id: string, status: string, text: string, extra: Record<string, unknown> = {}) => ({ type: "update", update: { sessionUpdate: "tool_call_update", toolCallId: id, status, content: [{ type: "content", content: { type: "text", text } }], ...extra } });
	test("a tool call opens and its end closes it: a non-zero exit and a refusal are errors, with the command's duration", () => {
		const { items } = run("fx", [
			call("a", "shell", { action: "run", command: "bun test" }), end("a", "failed", "1 fail", { command_result: { exit_code: 1, duration_ms: 1234 } }),
			call("b", "shell", { action: "run", command: "git push" }), end("b", "failed", '{"error":{"type":"tool_permission_denied"}}'),
			call("c", "read_file", { path: "/w/repo/src/a.ts" }), end("c", "completed", "text"),
		]);
		expect(items.map((i) => [i.text, i.tool?.kind, i.tool?.isError, i.error?.code ?? null, i.durationMs])).toEqual([
			["Run bun test", "test", true, null, 1234], ["Run git push", "git", true, "refused", null], ["Read src/a.ts", "read", false, null, null],
		]);
	});
	test("naming its tab and fx's own internal steps are left out; capcomd's MCP tools are its ops", () => {
		const { items } = run("fx", [
			call("t", "shell", { action: "run", command: "capcomd title login redirect" }), end("t", "completed", "ok"),
			call("i", "capability_search", {}, { _meta: { fx: { toolCall: { internal: true } } } }), end("i", "completed", "x"),
			call("m", "mcp_capcomd_capcomd_spawn", { profile: "worker" }, { _meta: { fx: { toolCall: { internal: false, mcp: { server: "capcomd", tool: "capcomd_spawn" } } } } }), end("m", "completed", "{}"),
		]);
		expect(items.map((i) => [i.text, i.tool?.name, i.tool?.kind])).toEqual([["Spawn a worker", "capcomd.capcomd_spawn", "spawn"]]);
	});
	test("a turn that ends refused is an error with fx's reason; a quota and fx retrying are notices; messages and thoughts are whole", () => {
		const { items } = run("fx", [
			{ type: "message", role: "thought", text: "hmm" }, { type: "message", role: "agent", text: "AI_GATEWAY_API_KEY authentication failed · HTTP 401" },
			{ type: "result", stopReason: "refused", usage: {}, lastText: "AI_GATEWAY_API_KEY authentication failed · HTTP 401" },
			{ type: "update", update: { sessionUpdate: "session_info_update", _meta: { fx: { modelResponseRecovery: { state: "active", cause: "rate_limited", message: "⚠ Rate limited · HTTP 429 · retrying request in 1s" } } } } },
			{ type: "quota", message: "Rate limited" }, { type: "result", stopReason: "cancelled", usage: {}, lastText: "", quota: "Rate limited" },
			{ type: "error", where: "initialize", message: "fx needs access to Vercel AI Gateway." }, { type: "steer", delivery: "absorbed" }, { type: "brand-new" },
		]);
		expect(items.map((i) => [i.kind, i.text, i.error?.code ?? null])).toEqual([
			["thinking", "hmm", null], ["say", "AI_GATEWAY_API_KEY authentication failed · HTTP 401", null], ["error", "The turn ended: refused", "refused"],
			["other", "Rate limited · HTTP 429 · retrying request in 1s", null], ["other", "Usage limit reached", null],
			["error", "fx needs access to Vercel AI Gateway.", "initialize"], ["other", "Unknown event: brand-new", null],
		]);
	});
});

describe("hand-back", () => {
	test("a child's artifacts become media (images, video) and classified links (files, attachments, web, none)", () => {
		const d = handoffDraft({
			id: "itm-p-handoff-c", at: 0, child: { agentId: "agt-c", status: "done" }, summary: "Wrote shards **1-118**.",
			artifacts: [{ name: "chart", ref: "charts/rows.png" }, { name: "report.md", ref: "report.md" }, { name: "log", ref: "att-0123456789abcdef" }, { name: "dash", ref: "https://grafana.example.com/d/1" }, { name: "bucket", ref: "r2://matchkey/v3.2/" }],
		});
		expect(ThreadItem.safeParse({ ...d, seq: 1, order: 1, agentId: "agt-p" }).success).toBe(true);
		expect(d).toMatchObject({ kind: "handoff", child: { agentId: "agt-c", status: "done" }, text: "Wrote shards **1-118**." });
		expect(d.blocks.map((b) => b.t)).toEqual(["paragraph", "media", "list"]);
		expect(d.blocks[1]).toMatchObject({ kind: "image", source: { type: "workspace", path: "charts/rows.png" }, alt: "chart" });
		const links = (d.blocks[2] as any).items.map((i: any) => i.blocks[0].children[0]);
		expect(links.map((l: any) => [l.text, l.target])).toEqual([["report.md", "file"], ["log", "artifact"], ["dash", "web"], ["bucket", "none"]]);
	});
	test("what a child says of its work goes beside its report, on one card", () => {
		const d = handoffDraft({ id: "x", at: 0, child: { agentId: "agt-c", status: "done", say: " @Selene it's in. " }, summary: "Done: a long report." });
		expect(ThreadItem.safeParse({ ...d, seq: 1, order: 1, agentId: "agt-p" }).success).toBe(true);
		expect(d.child).toMatchObject({ say: "@Selene it's in." });
		expect(d.text).toBe("Done: a long report.");
	});
	test("a reviewer's hand-back is its verdict: child.verdict, and blocks that say it for clients that don't read it", () => {
		const d = handoffDraft({
			id: "itm-p-handoff-r", at: 0, child: { agentId: "agt-r", status: "done" }, summary: "",
			verdict: { passed: false, reasons: ["`sum()` drops nulls", "  ", "no test covers\nthe empty shard\u202e"] },
		});
		expect(ThreadItem.safeParse({ ...d, seq: 1, order: 1, agentId: "agt-p" }).success).toBe(true);
		expect(d.child).toEqual({ agentId: "agt-r", status: "done", verdict: { passed: false, reasons: ["`sum()` drops nulls", "no test covers\nthe empty shard"] } });
		expect(d.blocks.map((b) => b.t)).toEqual(["paragraph", "list"]);
		expect(d.text).toBe("**Didn't pass review**\n\n- `sum()` drops nulls\n- no test covers the empty shard");
		expect((d.blocks[1] as any).items.map((i: any) => i.blocks[0].children.map((c: any) => c.t))).toEqual([["code", "text"], ["text"]]);
		// A summary it wrote too goes between the verdict and the reasons; no verdict: as before.
		const both = handoffDraft({ id: "x", at: 0, child: { agentId: "agt-r", status: "done" }, summary: "Looks right.", verdict: { passed: true, reasons: [] } });
		expect(both.text).toBe("**Passed review**\n\nLooks right.");
		expect(handoffDraft({ id: "y", at: 0, child: { agentId: "agt-c", status: "done" }, summary: "Done." }).child).toEqual({ agentId: "agt-c", status: "done" });
	});
});

describe("typed hand-back (ADR-026 §7)", () => {
	test("handback@1 is the card's child.handback: every field present, strings cleaned; the blocks still say it", () => {
		const d = handoffDraft({
			id: "itm-p-handoff-t", at: 0, child: { agentId: "agt-c", status: "done" }, summary: "Done: added the page.\n- Changed: `a.ts`.",
			handback: { status: "done", outcome: "added the page\u202e", changed: [{ path: "a.ts" }, { path: "" }], checked: [{ check: "bun test", result: "passed", note: "12 pass" }, { check: "x", result: "maybe" }], risks: ["  "], extra: 1 },
		});
		expect(ThreadItem.safeParse({ ...d, seq: 1, order: 1, agentId: "agt-p" }).success).toBe(true);
		expect(d.child).toEqual({ agentId: "agt-c", status: "done", handback: {
			status: "done", outcome: "added the page", changed: [{ path: "a.ts", what: null }], checked: [{ check: "bun test", result: "passed", note: "12 pass" }], risks: [], decide: [],
		} });
		expect(d.text).toStartWith("Done: added the page.");
		// Not a hand-back (no status or outcome): no field, the summary as before.
		expect(handoffDraft({ id: "z", at: 0, child: { agentId: "agt-c", status: "done" }, summary: "ok", handback: { outcome: "x" } }).child).toEqual({ agentId: "agt-c", status: "done" });
	});
	test("review-verdict@1's findings go on the verdict, with severity, file and line", () => {
		const d = handoffDraft({
			id: "itm-p-handoff-v", at: 0, child: { agentId: "agt-r", status: "done" }, summary: "",
			verdict: { passed: false, reasons: ["src/add.ts:3: returns a - b"], findings: [{ text: "returns a - b", severity: "blocker", file: "src/add.ts", line: 3 }, { text: "no test", severity: "loud" }] },
		});
		expect(ThreadItem.safeParse({ ...d, seq: 1, order: 1, agentId: "agt-p" }).success).toBe(true);
		expect((d.child as any).verdict.findings).toEqual([{ text: "returns a - b", severity: "blocker", file: "src/add.ts", line: 3 }, { text: "no test", severity: null, file: null, line: null }]);
	});
});

describe("bookkeeping is internal (ADR-026 §7)", () => {
	test("capcomd waits and polls are bookkeeping; work, and a command that does both, is not", () => {
		for (const c of ["capcomd wake --in 10m --note 'look again'", "capcomd await agt-1 agt-2 --wake", "capcomd status", "capcomd inbox --after 3", "capcomd status agt-1 | jq .result",
			"bash -lc 'capcomd tree'", "cd /w/repo && capcomd wait-any agt-1", "capcomd job output job-1", "/usr/local/bin/capcomd heartbeat working"]) expect(isBookkeepingCommand(c)).toBe(true);
		for (const c of ["capcomd verify --ref agt-1 --wake", "capcomd spawn --task x", "capcomd job start -- npm test", "capcomd result --summary done", "capcomd await agt-1 && capcomd merge --ref agt-1 --require vfy-1",
			"bun test", "echo capcomd status", ""]) expect(isBookkeepingCommand(c)).toBe(false);
		expect(["mcp__capcomd__capcomd_wake", "capcomd_await", "capcomd_wait_any", "capcomd_job_output"].every(isBookkeepingTool)).toBe(true);
		expect(["mcp__capcomd__capcomd_verify", "capcomd_spawn", "mcp__other__capcomd_wake", "Bash"].some(isBookkeepingTool)).toBe(false);
	});
	test("the builder marks a CLI's bookkeeping calls and system events internal, and nothing else", () => {
		const { items } = run("claude", [
			asst("m", { type: "tool_use", id: "a", name: "Bash", input: { command: "capcomd wake --in 5m" } }, { type: "tool_use", id: "b", name: "Bash", input: { command: "bun test" } },
				{ type: "tool_use", id: "c", name: "mcp__capcomd__capcomd_status", input: {} }, { type: "text", text: "Waiting." }),
			results({ type: "tool_result", tool_use_id: "a", content: "{}" }, { type: "tool_result", tool_use_id: "b", content: "ok" }, { type: "tool_result", tool_use_id: "c", content: "{}" }),
			{ type: "system", subtype: "api_retry", attempt: 1, max_retries: 3 },
			{ type: "rate_limit_event", rate_limit_info: { status: "rejected" } },
		]);
		expect(items.map((i) => [i.text, i.internal ?? false])).toEqual([
			["Run capcomd wake --in 5m", true], ["Run bun test", false], [items[2]!.text, true], ["Waiting.", false],
			["Retrying the model request (attempt 1 of 3)", true], ["Usage limit reached", false],
		]);
		// Every rev of a call keeps it (the open one and the done one).
		expect(run("codex", [{ type: "item.started", item: { id: "i", type: "command_execution", command: "bash -lc 'capcomd inbox'" } }]).updates.every((u) => u.internal === true)).toBe(true);
		expect(threadNote({ id: "n", at: 0, text: "scheduled", internal: true }).internal).toBe(true);
		expect("internal" in threadNote({ id: "n", at: 0, text: "model → opus" })).toBe(false);
	});
});

describe("robustness", () => {
	test("garbage never throws and unknown things are never dropped", () => {
		const junk: unknown[] = [null, 1, "x", [], {}, { type: 5 }, { type: "assistant", message: { content: "str" } }, { type: "assistant", message: { content: [null, 1, { type: "tool_use" }, { type: "server_tool_use", name: "x" }] } },
			{ type: "user", message: { content: [{ type: "tool_result" }] } }, { type: "item.completed", item: { type: "mystery" } }, { type: "item.completed", item: null }];
		for (const cli of ["claude", "codex"] as const) {
			const { items } = run(cli, junk);
			for (const i of items) expect(ThreadItem.safeParse({ ...i, seq: 0, order: 0, agentId: "a" }).success).toBe(true);
			expect(items.some((i) => i.kind === "other")).toBe(true);
		}
	});
});

describe("a reply while it is being written (Claude's partial messages)", () => {
	const ev = (event: unknown) => ({ type: "stream_event", event });
	const start = (type: "text" | "thinking") => ev({ type: "content_block_start", content_block: type === "text" ? { type, text: "" } : { type, thinking: "" } });
	const piece = (text: string) => ev({ type: "content_block_delta", delta: { type: "text_delta", text } });
	const builder = (o: Partial<Parameters<typeof threadBuilder>[0]> = {}) => threadBuilder({ cli: "claude", idPrefix: "itm-t", now: () => 0, ...o });

	test("one open item grows in place, parsed once per look, and the finished message closes that same item", () => {
		const b = builder();
		expect(b.event(ev({ type: "message_start" }))).toEqual([]);
		expect(b.event(start("text"))).toEqual([]);
		const [first] = b.event(piece("Hi "));
		expect(first).toMatchObject({ kind: "say", status: "open", text: "Hi ", rev: 1 });
		expect(b.live()).toEqual([]);
		expect(b.event(piece("there, "))).toEqual([]);
		expect(b.event(piece("**you**."))).toEqual([]);
		const live = b.live();
		expect(live).toHaveLength(1);
		expect(live[0]).toMatchObject({ id: first!.id, status: "open", text: "Hi there, **you**.", rev: 2 });
		expect(b.live()).toEqual([]);
		const done = b.event(asst("m1", { type: "text", text: "Hi there, **you**. Bye." }));
		expect(done).toHaveLength(1);
		expect(done[0]).toMatchObject({ id: first!.id, kind: "say", status: "done", text: "Hi there, **you**. Bye.", rev: 3 });
		expect(ThreadItem.safeParse({ ...done[0], seq: 1, order: 1, agentId: "agt-p" }).success).toBe(true);
		// The result repeats the message: nothing new.
		expect(b.event({ type: "result", result: "Hi there, **you**. Bye." })).toEqual([]);
		expect(b.all()).toHaveLength(1);
	});

	test("thinking opens at once and closes as the finished thought; hidden reasoning closes empty", () => {
		const b = builder();
		const [open] = b.event(start("thinking"));
		expect(open).toMatchObject({ kind: "thinking", status: "open", text: "" });
		expect(b.event(asst("m1", { type: "thinking", thinking: "" }))[0]).toMatchObject({ id: open!.id, status: "done", text: "", redacted: true });
	});

	test("a reply cut off stays as far as it got", () => {
		const b = builder();
		b.event(start("text"));
		const [open] = b.event(piece("Half a "));
		b.event(piece("reply"));
		b.live();
		expect(b.finish()).toEqual([expect.objectContaining({ id: open!.id, status: "done", text: "Half a reply" })]);
	});

	test("a secret being written is never shown in part", () => {
		const secret = "sk-ant-api03-abcdefghijklmnop";
		const b = builder({ redact: (t) => t.replaceAll(secret, "[redacted]") });
		b.event(start("text"));
		const seen: string[] = [];
		for (const c of ["The key is ", ...secret, " and more"]) { for (const d of b.event(piece(c))) seen.push(d.text); for (const d of b.live()) seen.push(d.text); }
		expect(seen.at(-1)).toBe("The key is [redacted] and more");
		expect(seen.filter((t) => t.includes("sk-ant-api03-ab"))).toEqual([]);
	});
});
