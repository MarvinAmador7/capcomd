// harness.v1 agent threads: GET …/thread (write cursor, paging, 404s), live agent.thread_item_changed frames (?thread=1:
// ephemeral, no SSE id, opt-in, coalesced, resumable through the route), the raw media routes, and the writer's
// chunking. The adapters and blocks/1 are tested in packages/agent-thread.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addClient, loadClients } from "../../src/api/clients";
import { CAPABILITY_NAMES, EventData, ThreadItem, ThreadPage, ThreadTail } from "../../src/api/contract";
import { HarnessEvent } from "../../src/api/envelope";
import { INLINE_TEXT_MAX_BYTES } from "../../src/api/inline-cap";
import { harnessApp, servedType } from "../../src/api/server";
import { memorySource } from "../../src/api/source";
import { harnessState } from "../../src/api/state";
import { CALL_MAX_BYTES, itemCalls } from "../../src/agents/thread-store";
import { ITEM_MAX_BYTES, threadBuilder } from "../../packages/agent-thread/src/index";

const dir = mkdtempSync(join(tmpdir(), "harness-thread-"));
const cpath = join(dir, "clients.json");
const token = addClient("reader", ["read"], cpath).token;
const run = { id: "run-1", projectId: null, label: "demo", state: "running", goal: null, repo: "/r", createdAt: "2026-10-26T07:00:00.000Z" };
const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));

/** A lead's thread as the daemon stores it: the builder's drafts with a seq per write and an order per item. */
function store() {
	const items: any[] = [];
	const order = new Map<string, number>();
	let seq = 0;
	const put = (agentId: string, d: any) => { seq++; const o = order.get(d.id) ?? seq; order.set(d.id, o); const i = items.findIndex((x) => x.id === d.id); const row = { ...d, seq, order: o, agentId }; if (i >= 0) items.splice(i, 1); items.push(row); return row; };
	return { items, put };
}

function app(o: { threadMs?: number } = {}) {
	const agent: any = { id: "a1", runId: "run-1", parent: null, depth: 0, profile: "lead", status: "running", text: "Agent a1 is now running.", activity: null, task: "t", taskAttachment: null, result: null, workspace: null, provider: "claude", model: null, effort: null, updatedAt: null };
	const st = store();
	const src = memorySource({
		runs: [run], agents: { "run-1": [agent] }, items: { "run-1": st.items },
		events: { "run-1": [{ seq: 1, at: Date.now(), type: "RUN_NEW", agentId: null, data: { budget: {}, label: "demo" } }] },
		attachments: { "run-1": { "att-00000000000000000000000a": { mime: "image/png", bytes: PNG }, "att-00000000000000000000000b": { mime: "image/png", bytes: new TextEncoder().encode('<svg onload="alert(1)"/>') } } },
		files: { "run-1": { a1: { "charts/rows.png": PNG, "notes.md": new TextEncoder().encode("# hi"), "bin.dat": new Uint8Array([0, 1, 2, 255]) } } },
	});
	const a = harnessApp({ source: src, clients: () => loadClients(cpath), heartbeatMs: 60_000, pollMs: 10, threadMs: o.threadMs ?? 100, state: harnessState(null) });
	const b = threadBuilder({ cli: "claude", idPrefix: "itm-a1-x", now: () => 0 });
	const feed = (ev: unknown) => b.event(ev).map((d) => st.put("a1", d));
	return { st, feed, req: (p: string, h: Record<string, string> = {}) => a.request(p, { headers: { authorization: `Bearer ${token}`, ...h } }) };
}
async function read(res: Response, ms: number, until?: RegExp) {
	const r = res.body!.getReader(); const dec = new TextDecoder(); let t = ""; const end = Date.now() + ms;
	let pending: Promise<any> | null = null;
	while (Date.now() < end && !(until && until.test(t))) {
		pending ??= r.read();
		const x = await Promise.race([pending, new Promise<any>((ok) => setTimeout(() => ok(null), 20))]);
		if (!x) continue;
		pending = null;
		if (x.value) t += dec.decode(x.value);
		if (x.done) break;
	}
	r.cancel().catch(() => {});
	return t;
}
const frames = (t: string) => t.split("\n\n").filter((f) => f.includes("event: agent.thread_item_changed\n"));
const env = (f: string) => JSON.parse(f.slice(f.indexOf("data: ") + 6));
const toolUse = (id: string, name = "Bash", input: unknown = { command: "bun test" }) => ({ type: "assistant", message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] } });
const toolResult = (id: string, extra: Record<string, unknown> = {}) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, ...extra });
const say = (text: string) => ({ type: "assistant", message: { id: `m-${text.length}-${text.slice(0, 5)}`, content: [{ type: "text", text }] } });

describe("GET …/thread", () => {
	test("items by write cursor: a tool call is seen open, then again done; 404 for an unknown agent or run", async () => {
		const { req, feed } = app();
		feed(say("## Plan\n\n- one\n- two"));
		feed(toolUse("t1", "Glob", { pattern: "*.ts" }));
		const first = await (await req("/v1/runs/run-1/agents/a1/thread")).json() as any;
		expect(ThreadPage.safeParse(first).success).toBe(true);
		expect(first.items.map((i: any) => [i.kind, i.status, i.rev])).toEqual([["say", "done", 1], ["tool", "open", 1]]);
		expect(first.next).toBeNull();
		const cursor = first.items.at(-1).seq;
		feed(toolResult("t1", { tool_use_result: { durationMs: 412 } }));
		const later = await (await req(`/v1/runs/run-1/agents/a1/thread?after=${cursor}`)).json() as any;
		expect(later.items).toMatchObject([{ kind: "tool", status: "done", rev: 2, durationMs: 412, order: first.items[1].order }]);
		expect(later.items[0].seq).toBeGreaterThan(cursor);
		expect((await req("/v1/runs/run-1/agents/nope/thread")).status).toBe(404);
		expect((await req("/v1/runs/run-x/agents/a1/thread")).status).toBe(404);
	});

	test("paging: `limit`, then `next` until null", async () => {
		const { req, feed } = app();
		for (let i = 0; i < 5; i++) feed(say(`message ${i}`));
		const p1 = await (await req("/v1/runs/run-1/agents/a1/thread?limit=2")).json() as any;
		expect(p1.items.length).toBe(2);
		const p2 = await (await req(`/v1/runs/run-1/agents/a1/thread?limit=2&after=${p1.next}`)).json() as any;
		const p3 = await (await req(`/v1/runs/run-1/agents/a1/thread?limit=2&after=${p2.next}`)).json() as any;
		expect([...p1.items, ...p2.items, ...p3.items].map((i: any) => i.text)).toEqual([0, 1, 2, 3, 4].map((i) => `message ${i}`));
		expect(p3.next).toBeNull();
	});

	test("the per-item cap is the daemon's inline text cap", () => {
		expect(ITEM_MAX_BYTES).toBe(INLINE_TEXT_MAX_BYTES);
	});
});

describe("GET …/thread/tail (agents.thread_tail)", () => {
	/** Highest rev of each id wins, sorted by position: the thread as a client holds it. */
	const merge = (...pages: any[][]) => {
		const m = new Map<string, any>();
		for (const it of pages.flat()) if (!m.has(it.id) || m.get(it.id).rev < it.rev) m.set(it.id, it);
		return [...m.values()].sort((a, b) => a.order - b.order);
	};
	const tail = async (req: ReturnType<typeof app>["req"], q = "") => {
		const res = await req(`/v1/runs/run-1/agents/a1/thread/tail${q}`);
		expect(res.status).toBe(200);
		const body = await res.json() as any;
		expect(ThreadTail.safeParse(body).success).toBe(true);
		return body;
	};

	test("advertised in /v1/health", async () => {
		const { req } = app();
		expect(CAPABILITY_NAMES).toContain("agents.thread_tail");
		expect(((await (await req("/v1/health")).json()) as any).capabilities).toContain("agents.thread_tail");
	});

	test("the newest items by position, oldest first, each at its latest rev; `before` pages up until null; 404s", async () => {
		const { req, feed } = app();
		feed(toolUse("t0", "Glob", { pattern: "*.ts" }));   // placed first, finished last: its position stays first
		for (let i = 0; i < 9; i++) feed(say(`message ${i}`));
		feed(toolResult("t0"));
		const p1 = await tail(req, "?limit=4");
		expect(p1.items.map((i: any) => i.text)).toEqual([5, 6, 7, 8].map((i) => `message ${i}`));
		expect(p1.items.map((i: any) => i.order)).toEqual([...p1.items.map((i: any) => i.order)].sort((a: number, b: number) => a - b));
		expect(p1.before).toBe(p1.items[0].order);
		const p2 = await tail(req, `?limit=4&before=${p1.before}`);
		expect(p2.items.map((i: any) => i.text)).toEqual([1, 2, 3, 4].map((i) => `message ${i}`));
		const p3 = await tail(req, `?limit=4&before=${p2.before}`);
		expect(p3.items.map((i: any) => [i.kind, i.text ?? null])).toEqual([["tool", expect.anything()], ["say", "message 0"]]);
		expect(p3.items[0]).toMatchObject({ status: "done", rev: 2 });
		expect(p3.before).toBeNull();
		// Together: the whole thread, each item once, as a read from the start gives it.
		const all = [...p3.items, ...p2.items, ...p1.items];
		expect(new Set(all.map((i) => i.id)).size).toBe(all.length);
		const full = await (await req("/v1/runs/run-1/agents/a1/thread?limit=500")).json() as any;
		expect(all).toEqual(merge(full.items));
		// Defaults: everything fits one page.
		const whole = await tail(req);
		expect([whole.items.length, whole.before]).toEqual([10, null]);
		expect((await req("/v1/runs/run-1/agents/nope/thread/tail")).status).toBe(404);
		expect((await req("/v1/runs/run-x/agents/a1/thread/tail")).status).toBe(404);
		expect((await req("/v1/runs/run-1/agents/a1/thread/tail?limit=501")).status).toBe(422);
	});

	test("an empty thread: no items, nothing above, the run's cursor", async () => {
		const { req } = app();
		expect(await tail(req)).toEqual({ items: [], before: null, cursor: 0 });
	});

	test("the cursor joins the route: every write after the tail comes back by `after`, none is lost or doubled", async () => {
		const { req, feed, st } = app();
		feed(toolUse("t1"));                                  // open, above the tail's page
		for (let i = 0; i < 6; i++) feed(say(`message ${i}`));
		feed(toolUse("t2"));                                  // open, in the tail's page
		const t = await tail(req, "?limit=3");
		expect(t.cursor).toBe(Math.max(...st.items.map((i) => i.seq)));
		// Writes after the tail was read: both tools finish, two new messages.
		feed(toolResult("t1")); feed(toolResult("t2")); feed(say("after the tail")); feed(say("and another"));
		const caught = await (await req(`/v1/runs/run-1/agents/a1/thread?after=${t.cursor}`)).json() as any;
		expect(caught.items.every((i: any) => i.seq > t.cursor)).toBe(true);
		const floor = t.items[0].order;
		const shown = merge(t.items, caught.items).filter((i) => i.order >= floor);
		const truth = merge(st.items).filter((i) => i.order >= floor);
		expect(shown).toEqual(truth);
		expect(shown.filter((i) => i.kind === "tool").map((i) => [i.status, i.rev])).toEqual([["done", 2]]);   // t2, finished after the tail
		// t1 changed above the page: it came by cursor at its latest rev; a page above reaches it later, the same.
		const t1 = caught.items.find((i: any) => i.order < floor);
		expect(t1).toMatchObject({ kind: "tool", status: "done", rev: 2 });
		let above: any[] = [];
		for (let before = t.before; before !== null;) { const p = await tail(req, `?limit=2&before=${before}`); above = [...p.items, ...above]; before = p.before; }
		expect(merge(above, t.items, caught.items)).toEqual(merge(st.items));
	});

	test("the cursor joins the live stream: open the stream, read the tail, then frames and `after` meet with no gap", async () => {
		const { req, feed, st } = app();
		for (let i = 0; i < 5; i++) feed(say(`old ${i}`));
		const res = await req("/v1/streams/run-1/events?thread=1");
		await Bun.sleep(30);                                  // the stream's poller has its starting point
		const t = await tail(req, "?limit=2");
		setTimeout(() => { feed(toolUse("t9")); feed(say("live one")); }, 40);
		setTimeout(() => feed(toolResult("t9")), 200);
		const text = await read(res, 1500, /"rev":2/);
		const live = frames(text).map((f) => env(f).data.item);
		expect(live.length).toBeGreaterThan(0);
		expect(live.every((i) => i.seq > t.cursor)).toBe(true);
		const caught = await (await req(`/v1/runs/run-1/agents/a1/thread?after=${t.cursor}`)).json() as any;
		const floor = t.items[0].order;
		expect(merge(t.items, live, caught.items).filter((i) => i.order >= floor)).toEqual(merge(st.items).filter((i) => i.order >= floor));
		expect(merge(t.items, live).filter((i) => i.order >= floor).map((i) => (i.kind === "say" ? i.text : `${i.kind} ${i.status}`))).toEqual(["old 3", "old 4", "tool done", "live one"]);
	});
});

describe("live agent.thread_item_changed frames (?thread=1)", () => {
	test("ephemeral, no SSE id, the full item as the route serves it, on the full stream and the lifecycle feed", async () => {
		for (const path of ["/v1/streams/run-1/events?thread=1", "/v1/streams/run-1/events?feed=lifecycle&thread=1"]) {
			const { req, feed, st } = app();
			const res = await req(path);
			setTimeout(() => feed(toolUse("t1")), 40);
			setTimeout(() => feed(toolResult("t1")), 250);
			const t = await read(res, 1500, /"status":"done"/);
			const fs = frames(t);
			expect(fs.length).toBe(2);
			for (const f of fs) {
				expect(f).not.toMatch(/^id: /m);
				const e = env(f);
				expect(HarnessEvent.safeParse(e).success).toBe(true);
				expect(EventData["agent.thread_item_changed"].safeParse(e.data).success).toBe(true);
				expect(ThreadItem.safeParse(e.data.item).success).toBe(true);
				expect(e).toMatchObject({ durability: "ephemeral", entitySeq: 0, entity: "a1", agentId: "a1", type: "agent.thread_item_changed" });
			}
			expect(fs.map((f) => [env(f).data.item.status, env(f).data.item.rev])).toEqual([["open", 1], ["done", 2]]);
			expect(env(fs[1]!).data.item).toEqual(st.items.at(-1));
		}
	});

	test("opt-in: no thread frames without ?thread=1, and never replayed", async () => {
		const { req, feed } = app();
		for (const path of ["/v1/streams/run-1/events", "/v1/streams/run-1/events?feed=lifecycle&activity=1"]) {
			const res = req(path);
			setTimeout(() => feed(say(`hello ${path}`)), 30);
			const t = await read(await res, 400);
			expect(t).toContain("snapshot.end");
			expect(t).not.toContain("agent.thread_item_changed");
		}
		expect(((await (await req("/v1/events?scope=run-1")).json()) as any[]).some((e) => e.type === "agent.thread_item_changed")).toBe(false);
		expect(((await (await req("/v1/runs/run-1/lifecycle")).json()) as any[]).some((e) => e.type === "agent.thread_item_changed")).toBe(false);
	});

	test("coalesced: many revs of one item between polls are one frame with the latest rev", async () => {
		const { req, st } = app({ threadMs: 200 });
		const res = await req("/v1/streams/run-1/events?thread=1");
		const burst = (async () => {
			await Bun.sleep(30);
			for (let rev = 1; rev <= 30; rev++) { st.put("a1", { ...ThreadItem.parse({ id: "itm-a1-p", rev, seq: 0, order: 0, agentId: "a1", kind: "plan", status: rev < 30 ? "open" : "done", at: new Date(0).toISOString(), durationMs: null, text: `rev ${rev}`, blocks: [], format: "blocks/1", redacted: false, tool: null, error: null, truncated: null, child: null }) }); await Bun.sleep(5); }
		})();
		const t = await read(res, 1200, /"text":"rev 30"/);
		await burst;
		const fs = frames(t);
		expect(fs.length).toBeGreaterThanOrEqual(1);
		expect(fs.length).toBeLessThanOrEqual(4); // ~150 ms of writes at one poll per 200 ms, not 30
		expect(env(fs.at(-1)!).data.item.rev).toBe(30);
		const revs = fs.map((f) => env(f).data.item.rev);
		expect([...revs].sort((a, b) => a - b)).toEqual(revs);
	});

	test("resume: frames start at connect; what came before is read from the route by cursor", async () => {
		const { req, feed } = app();
		feed(say("before the stream"));
		const res = await req("/v1/streams/run-1/events?thread=1");
		setTimeout(() => feed(say("after connecting")), 40);
		const t = await read(res, 800, /after connecting/);
		expect(frames(t).map((f) => env(f).data.item.text)).toEqual(["after connecting"]);
		const page = await (await req("/v1/runs/run-1/agents/a1/thread?after=0")).json() as any;
		expect(page.items.map((i: any) => i.text)).toEqual(["before the stream", "after connecting"]);
	});
});

describe("media routes", () => {
	test("attachments: bytes with the sniffed type, nosniff and a CSP; an svg claiming image/png is text", async () => {
		const { req } = app();
		const png = await req("/v1/runs/run-1/attachments/att-00000000000000000000000a/content");
		expect(png.status).toBe(200);
		expect(png.headers.get("content-type")).toBe("image/png");
		expect(png.headers.get("x-content-type-options")).toBe("nosniff");
		expect(png.headers.get("content-security-policy")).toContain("sandbox");
		expect(new Uint8Array(await png.arrayBuffer())).toEqual(PNG);
		const svg = await req("/v1/runs/run-1/attachments/att-00000000000000000000000b/content");
		expect(svg.headers.get("content-type")).toBe("text/plain; charset=utf-8");
		expect((await req("/v1/runs/run-1/attachments/att-00000000000000000000ffff/content")).status).toBe(404);
		const json = await (await req("/v1/runs/run-1/attachments/att-00000000000000000000000a")).json() as any;
		expect(json).toMatchObject({ encoding: "base64", attachment: { mediaType: "image/png" } });
	});

	test("workspace files: normalized relative paths only, regular files, sniffed types", async () => {
		const { req } = app();
		const img = await req("/v1/runs/run-1/agents/a1/workspace?path=charts/rows.png");
		expect([img.status, img.headers.get("content-type"), img.headers.get("content-disposition")]).toEqual([200, "image/png", "inline"]);
		expect((await req("/v1/runs/run-1/agents/a1/workspace?path=notes.md")).headers.get("content-type")).toBe("text/plain; charset=utf-8");
		const bin = await req("/v1/runs/run-1/agents/a1/workspace?path=bin.dat");
		expect([bin.headers.get("content-type"), bin.headers.get("content-disposition")]).toEqual(["application/octet-stream", "attachment"]);
		for (const p of ["../secret", "charts/../../x", "/etc/passwd", "./notes.md", "charts//rows.png", ".git/config", "%2e%2e/x", ""])
			expect([p, (await req(`/v1/runs/run-1/agents/a1/workspace?path=${encodeURIComponent(p)}`)).status]).toEqual([p, 422]);
		expect((await req("/v1/runs/run-1/agents/a1/workspace?path=missing.png")).status).toBe(404);
		expect((await req("/v1/runs/run-1/agents/zz/workspace?path=notes.md")).status).toBe(404);
	});

	test("served types never come from the agent's claim", () => {
		expect(servedType(PNG, "video/mp4")).toEqual({ type: "image/png", inline: true });
		expect(servedType(new TextEncoder().encode("<html><script>"), "image/png")).toEqual({ type: "text/plain; charset=utf-8", inline: true });
		expect(servedType(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74]), "video/mp4")).toEqual({ type: "video/mp4", inline: true });
		expect(servedType(new Uint8Array([0xff, 0xfe, 0]), null)).toEqual({ type: "application/octet-stream", inline: false });
	});
});

describe("thread writes", () => {
	test("calls stay under the cap, in order; images go one per call", () => {
		const big = (i: number) => ({ id: `i${i}`, rev: 1, text: "x".repeat(100_000) }) as any;
		const calls = itemCalls([big(1), big(2), big(3), { id: "s", rev: 1, text: "y" } as any], [{ id: "att-1", sha256: "", bytes: 1, mime: "image/png", base64: "AA==" }]);
		expect(calls[0]).toEqual({ items: [], attachments: [expect.objectContaining({ id: "att-1" })] });
		expect(calls.slice(1).flatMap((c) => c.items.map((i) => i.id))).toEqual(["i1", "i2", "i3", "s"]);
		for (const c of calls.slice(1)) expect(c.items.length === 1 || Buffer.byteLength(JSON.stringify(c.items)) <= CALL_MAX_BYTES).toBe(true);
	});
});

describe("bookkeeping is internal (ADR-026 §7, agents.thread_internal)", () => {
	const bookkeeping = (f: (ev: unknown) => unknown) => {
		f(say("Spawned the parser; waiting for it."));
		f(toolUse("w", "Bash", { command: "capcomd await agt-2 --wake" })); f(toolResult("w"));
		f(toolUse("s", "mcp__capcomd__capcomd_status", {})); f(toolResult("s"));
		f(toolUse("t", "Bash", { command: "bun test" })); f(toolResult("t"));
		f({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10 });
		f(say("The parser landed."));
	};
	test("the thread routes leave it out unless asked; asked, each item says it", async () => {
		const { req, feed } = app();
		bookkeeping(feed);
		const shown = ThreadPage.parse(await (await req("/v1/runs/run-1/agents/a1/thread?after=0")).json());
		expect(shown.items.map((i) => i.text)).toEqual(["Spawned the parser; waiting for it.", "Run bun test", "The parser landed."]);
		const all = ThreadPage.parse(await (await req("/v1/runs/run-1/agents/a1/thread?after=0&internal=true")).json());
		expect(all.items.filter((i) => i.internal).map((i) => [i.kind, i.status])).toEqual([["tool", "done"], ["tool", "done"], ["other", "done"]]);
		expect(all.items.filter((i) => !i.internal).map((i) => i.text)).toEqual(shown.items.map((i) => i.text));
		// The tail too, and its `before` pages over what it leaves out.
		const tail = ThreadTail.parse(await (await req("/v1/runs/run-1/agents/a1/thread/tail?limit=2")).json());
		expect(tail.items.map((i) => i.text)).toEqual(["Run bun test", "The parser landed."]);
		const above = ThreadTail.parse(await (await req(`/v1/runs/run-1/agents/a1/thread/tail?limit=5&before=${tail.before}`)).json());
		expect(above.items.map((i) => i.text)).toEqual(["Spawned the parser; waiting for it."]);
		expect(above.before).toBeNull();
		expect(ThreadTail.parse(await (await req("/v1/runs/run-1/agents/a1/thread/tail?limit=50&internal=1")).json()).items.length).toBe(6);
		expect((await req("/v1/runs/run-1/agents/a1/thread?internal=yes")).status).toBe(422);
	});
	test("live frames leave it out unless the stream asks with internal=1", async () => {
		for (const [path, want] of [["/v1/streams/run-1/events?thread=1", 3], ["/v1/streams/run-1/events?thread=1&internal=1", 6]] as const) {
			const { req, feed } = app();
			const res = await req(path);
			setTimeout(() => bookkeeping(feed), 40);
			const t = await read(res, 1500, /The parser landed/);
			const items = new Map(frames(t).map((f) => [env(f).data.item.id, env(f).data.item]));
			expect(items.size).toBe(want);
			expect([...items.values()].some((i: any) => i.internal)).toBe(want === 6);
		}
	});
	test("advertised in /v1/health, with GET /v1/schemas for typed hand-backs", async () => {
		const { req } = app();
		const caps = ((await (await req("/v1/health")).json()) as any).capabilities;
		expect(caps).toContain("agents.thread_internal");
		expect(caps).toContain("agents.handback_typed");
		const s = (await (await req("/v1/schemas")).json()) as any;
		expect(s.schemas.map((x: any) => x.id)).toEqual(["handback@1", "review-verdict@1", "review-verdict@2"]);
		expect(s.schemas[0]).toMatchObject({ name: "handback", version: 1, schema: { type: "object", required: ["status", "outcome"] } });
	});
});
