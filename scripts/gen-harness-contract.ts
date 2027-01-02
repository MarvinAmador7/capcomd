// Writes openapi/capcomd.json, docs/events.md and docs/harness-contract.md from src/api/contract.ts. --check fails if either is stale.
import { readFileSync, writeFileSync } from "node:fs";
import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { z } from "zod";
import { ACTIVITY_DOC, ApiError, CAPABILITIES, CAPABILITY_NAMES, ATTACHMENT_CONTENT_DOC, BINARY_ROUTES, contract, ERROR_STATUSES, EventData, LIFECYCLE_DOC, StreamFrames, STREAM_DOC, THREAD_DOC, THREAD_STREAM_DOC, THREAD_TAIL_DOC, WORKSPACE_FILE_DOC } from "../src/api/contract";
import { Block, Inline, Link, ListItem, MediaSource, THREAD_FORMAT, ThreadItem, threadItemJsonSchema } from "../packages/agent-thread/src/index";
import { EVENT_TYPE_DOC, EVENT_TYPE_PATTERN, HarnessEvent, TIMESTAMP_DOC, TIMESTAMP_PATTERN } from "../src/api/envelope";
import { AgentWorkspace, WORKSPACE_DOC } from "../src/api/workspace";

const spec = await new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] }).generate(contract, {
	info: { title: "capcomd harness API", version: "harness.v1" },
});

// Swift (swift-openapi-generator) handles OpenAPI 3.1 `type: [T, "null"]` but drops fields typed `anyOf: [T, {type: null}]`.
const nullFold = (n: any): any => {
	if (Array.isArray(n)) return n.map(nullFold);
	if (!n || typeof n !== "object") return n;
	const o: any = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, nullFold(v)]));
	// The oRPC converter drops zod .meta() extensions; restore x-untrusted from UntrustedText's description.
	if (typeof o.description === "string" && o.description.startsWith("Agent-written text")) o["x-untrusted"] = true;
	// Published schemas stay open (§6.2: old clients ignore new fields); the daemon checks its own output strictly.
	if (o.additionalProperties === false) delete o.additionalProperties;
	// Pin the timestamp wire format (Date#toISOString): every date-time carries the exact pattern.
	if (o.format === "date-time") {
		o.pattern = TIMESTAMP_PATTERN; o.description ??= TIMESTAMP_DOC;
		// One pattern per timestamp: zod's stacked allOf patterns make generators wrap the string (value1/value2).
		if (Array.isArray(o.allOf) && o.allOf.every((a: any) => a && Object.keys(a).every((k) => k === "pattern" || k === "format"))) delete o.allOf;
	}
	const alts = o.anyOf;
	if (Array.isArray(alts) && alts.length === 2) {
		const i = alts.findIndex((a: any) => a && a.type === "null" && Object.keys(a).length === 1);
		const t = alts[1 - i];
		if (i >= 0 && t && typeof t.type === "string" && !t.anyOf) {
			const { anyOf: _, ...rest } = o;
			return { ...rest, ...t, type: [t.type, "null"], ...(t.enum ? { enum: [...t.enum, null] } : {}) };
		}
	}
	return o;
};
const errorSchema = z.toJSONSchema(ApiError, { unrepresentable: "any" }) as any;
delete errorSchema.$schema; delete errorSchema.id;
// Every event payload and stream frame is a named component so the Swift client gets one type per event.
const schemaName = (t: string) => t.split(/[._]/).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
const payloads: Record<string, any> = {};
for (const m of [EventData, StreamFrames]) for (const [t, sc] of Object.entries<z.ZodType>(m)) {
	const j = z.toJSONSchema(sc, { unrepresentable: "any" }) as any; delete j.$schema; delete j.id;
	payloads[`${schemaName(t)}${t.startsWith("stream.") || t.startsWith("snapshot.") ? "Frame" : "Data"}`] = { ...j, "x-event-type": t };
}
// Thread items are a recursive tree (blocks/1): named components with $refs, not the converter's inlined depth-limited copy.
const threadReg = z.registry<{ id: string }>();
for (const [id, s] of Object.entries<z.ZodType>({ ThreadItem, ThreadBlock: Block, ThreadInline: Inline, ThreadLink: Link, ThreadMediaSource: MediaSource, ThreadListItem: ListItem }))
	threadReg.add(s, { id });
const threadSchemas = (z.toJSONSchema(threadReg, { uri: (id) => `#/components/schemas/${id}`, unrepresentable: "any" }) as any).schemas as Record<string, any>;
for (const s of Object.values(threadSchemas)) { delete s.$schema; delete s.id; delete s.$id; }
const threadRef = { $ref: "#/components/schemas/ThreadItem" };
for (const p of ["/v1/runs/{runId}/agents/{agentId}/thread", "/v1/runs/{runId}/agents/{agentId}/thread/tail"])
	(spec as any).paths[p].get.responses["200"].content["application/json"].schema.properties.items.items = threadRef;
payloads.AgentThreadItemChangedData = { type: "object", properties: { agentId: { type: "string" }, item: threadRef }, required: ["agentId", "item"], additionalProperties: {}, description: (EventData as any)["agent.thread_item_changed"].description, "x-event-type": "agent.thread_item_changed" };
// A skill to read is drawn from the same blocks.
{
	const agent = (spec as any).paths["/v1/runs/{runId}/agents"].get.responses["200"].content["application/json"].schema.items.properties;
	agent.brief = { type: "array", items: { $ref: "#/components/schemas/ThreadBlock" }, description: agent.brief.description };
	// The same agent in the stream's snapshot: its own copy of the tree would point at definitions this file doesn't have.
	const frame = payloads.SnapshotAgentsFrame;
	frame.properties.agents.items.properties.brief = agent.brief; delete frame.$defs;
	const text = (spec as any).paths["/v1/skills/text"].get.responses["200"].content["application/json"].schema.properties;
	text.blocks = { type: ["array", "null"], items: { $ref: "#/components/schemas/ThreadBlock" }, description: "The same as a thread's blocks, for Markdown; null for any other file" };
}
(spec as any).components = { ...(spec as any).components, schemas: { ...(spec as any).components?.schemas, Error: errorSchema, ...payloads, ...threadSchemas } };
for (const ops of Object.values<any>(spec.paths ?? {})) for (const op of Object.values<any>(ops)) {
	if (op.operationId === "health") continue;
	for (const s of ERROR_STATUSES) op.responses[String(s)] ??= { description: `Error (${s})`, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
	// Routes that need a scope a token may lack (configure is new in sandboxes.settings): 403 forbidden.
	if (["sandboxes.settings", "projects.setup", "projects.gitInit", "projects.publish", "plugins.enable", "plugins.disable", "profiles.update"].includes(op.operationId)) op.responses["403"] ??= { description: "Error (403): the token lacks the configure scope", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
	// The out-of-process protocol (plugins.protocol): only the plugin's own token.
	if (/^plugins\.(openSession|hooks|answer|emit|storage)/.test(op.operationId)) op.responses["403"] ??= { description: "Error (403): not the token capcomd minted for this plugin's process (or, for events, it lacks the steer scope or the type isn't declared)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
	// Publishing (projects.git): 503 unavailable when the GitHub CLI fails.
	if (op.operationId === "projects.publish") op.responses["503"] ??= { description: "Error (503 unavailable): the GitHub CLI couldn't create or push the repository", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
	// Actions (sandboxes.actions): the steer scope, and 503 unavailable when a provider doesn't answer.
	if (op.operationId === "sandboxes.action") {
		op.responses["403"] ??= { description: "Error (403): the token lacks the steer scope", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
		op.responses["503"] ??= { description: "Error (503 unavailable): the provider (or capcomd's records) didn't answer in time", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
	}
}
// Raw-bytes routes (served natively): their 200 is the file itself, not JSON.
for (const ops of Object.values<any>(spec.paths ?? {})) for (const op of Object.values<any>(ops)) {
	if (!(BINARY_ROUTES as readonly string[]).includes(op.operationId)) continue;
	const ok = op.responses["200"];
	ok.content = { "application/octet-stream": { schema: { type: "string", format: "binary" } } };
	ok.description = "The bytes; Content-Type says what they are (image/png, image/jpeg, image/gif, image/webp, video/*, audio/*, text/plain, application/octet-stream)";
}
// oRPC's eventIterator says event is always "message"; capcomd names each frame by its type.
const sseEvent = (n: any, what: string): any => {
	if (!n || typeof n !== "object") return;
	if (n.properties?.event?.const === "message" || (n.properties?.event?.type === "string" && n.properties.event.description !== what && n.properties.event.description?.startsWith("Frame type"))) n.properties.event = { type: "string", description: what };
	for (const v of Object.values(n)) sseEvent(v, what);
};
for (const ops of Object.values<any>(spec.paths ?? {})) for (const op of Object.values<any>(ops)) for (const r of Object.values<any>(op.responses ?? {}))
	sseEvent(r.content?.["text/event-stream"], op.operationId === "plugins.hooks" ? "Frame type: the frame's `frame` (hook.call, hook.dropped, session.closing)" : "Frame type: the envelope's dotted type, or stream.reset / snapshot.*");
const folded = nullFold(spec);
if (JSON.stringify(folded).includes('"#/$defs/')) throw new Error("a schema in openapi/capcomd.json points at $defs of its own, which the file doesn't have: name the type as a component");
// One pattern per timestamp: zod stacks extra patterns in allOf, which makes generators wrap the string (value1/value2).
const onePattern = (n: any): void => {
	if (!n || typeof n !== "object") return;
	if (Array.isArray(n.allOf) && n.allOf.length && n.allOf.every((a: any) => a && Object.keys(a).length === 1 && "pattern" in a)) {
		delete n.allOf; n.pattern = TIMESTAMP_PATTERN; n.format = "date-time"; n.description ??= TIMESTAMP_DOC;
	}
	for (const v of Object.values(n)) onePattern(v);
};
onePattern(folded);
const loose = (n: any, path: string): string[] => !n || typeof n !== "object" ? [] :
	[...(n.format === "date-time" && (n.pattern !== TIMESTAMP_PATTERN || n.allOf) ? [path] : []), ...(n.const === "message" ? [path] : []), ...Object.entries(n).flatMap(([k, v]) => loose(v, `${path}/${k}`))];
const unpinned = loose(folded, "#");
if (unpinned.length) { console.error(`timestamp without pattern, or SSE event "message":\n${unpinned.join("\n")}`); process.exit(1); }
const anyOfNull = (n: any, path: string): string[] => !n || typeof n !== "object" ? [] :
	[...(Array.isArray(n.anyOf) && n.anyOf.some((a: any) => a?.type === "null") ? [path] : []), ...Object.entries(n).flatMap(([k, v]) => anyOfNull(v, `${path}/${k}`))];
const closed = (n: any, path: string): string[] => !n || typeof n !== "object" ? [] :
	[...(n.additionalProperties === false ? [path] : []), ...Object.entries(n).flatMap(([k, v]) => closed(v, `${path}/${k}`))];
const shut = closed(folded, "#");
if (shut.length) { console.error(`additionalProperties:false remains (published schemas must stay open):\n${shut.join("\n")}`); process.exit(1); }
const left = anyOfNull(folded, "#");
if (left.length) { console.error(`anyOf-null unions remain (Swift drops these fields):\n${left.join("\n")}`); process.exit(1); }
const openapi = `${JSON.stringify(folded, null, 2)}\n`;

let md = "# harness.v1 events\n\nGenerated by `bun scripts/gen-harness-contract.ts` from `src/api/contract.ts`; do not edit.\n";
md += `Timestamps: ${TIMESTAMP_DOC} (pattern \`${TIMESTAMP_PATTERN}\`).\n`;
md += "Every event uses the envelope in `src/api/envelope.ts`; the payload below is its `data`.\n";
md += `Every event type matches one pattern, \`${EVENT_TYPE_PATTERN}\` (packages/plugin/src/event-type.ts). ${EVENT_TYPE_DOC}. The types below are the kernel's; a plugin's own events are not listed here.\n`;
md += "Payloads are open: clients must ignore unknown fields (§6.2, new fields don't bump the version); the daemon emits only declared fields. ";
md += "Fields with `\"x-untrusted\": true` are agent-written: render as plain text, never markdown, links or actions. ";
md += `Thread items (\`agent.thread_item_changed\`, GET …/thread) are the one structured exception: their \`blocks\` (format \`${THREAD_FORMAT}\`) are daemon-parsed structure, `;
md += "and every string inside them is still agent-written plain text: no HTML, no link followed and no media loaded without the user's click, and links only to the targets the daemon classified (docs/harness-contract.md, Agent threads).\n";
const js = (sc: z.ZodType) => JSON.stringify(nullFold(z.toJSONSchema(sc, { unrepresentable: "any" })), null, 2);
for (const [type, schema] of Object.entries(EventData)) md += `\n## \`${type}\`\n\n\`\`\`json\n${type === "agent.thread_item_changed" ? JSON.stringify({ type: "object", description: (schema as any).description, properties: { agentId: { type: "string" }, item: { $ref: "harness-contract.md#item-schema-blocks1 (ThreadItem)" } }, required: ["agentId", "item"] }, null, 2) : js(schema)}\n\`\`\`\n`;
md += `\n# Lifecycle feed\n\n${LIFECYCLE_DOC}\n`;
md += `\n# Agent activity\n\n${ACTIVITY_DOC}\n`;
md += `\n# Stream frames\n\n\`GET /v1/streams/{scope}/events\`: ${STREAM_DOC}\n`;
for (const [type, schema] of Object.entries(StreamFrames)) md += `\n## \`${type}\`\n\n\`\`\`json\n${js(schema)}\n\`\`\`\n`;

let hc = "# harness.v1 contract\n\nGenerated by `bun scripts/gen-harness-contract.ts` from `src/api/`; do not edit. ";
hc += "Design: [harness-architecture.md](harness-architecture.md). Machine-readable: [openapi/capcomd.json](../openapi/capcomd.json); event payloads: [events.md](events.md).\n";
hc += "\n## Procedures\n\n| Procedure | Method | Path | Notes |\n|---|---|---|---|\n";
const walk = (node: any, name: string[]): void => {
	if (node?.["~orpc"]) { const r = node["~orpc"].route; hc += `| \`${name.join(".")}\` | ${r.method} | \`${r.path}\` | ${r.description ?? ""} |\n`; return; }
	for (const [k, v] of Object.entries(node)) walk(v, [...name, k]);
};
walk(contract, []);
hc += "\n## Capabilities\n\n`GET /v1/health` returns `capabilities`: one name per feature added after harness.v1 first shipped. A client feature-detects by checking for the name ";
hc += "before it offers the feature (a daemon without the field has none of them), and ignores names it doesn't know. A name is never reused for something else.\n\n| Capability | What it means |\n|---|---|\n";
for (const k of CAPABILITY_NAMES) hc += `| \`${k}\` | ${CAPABILITIES[k]} |\n`;
hc += "\n## Event envelope\n\nEvery SSE event and replayed event has this shape. `seq` is persisted per scope in the same transaction as the event write, ";
hc += "so it is a stable resume cursor across daemon restarts; `(entity, entitySeq)` is the exactly-once dedupe key. ";
hc += "Today's upper-case types map to dotted names (`AGENT_SPAWNED` → `agent.spawned`); the CLI's `capcomd.v1` output is unchanged. ";
hc += `Every type matches one pattern, \`${EVENT_TYPE_PATTERN}\`. ${EVENT_TYPE_DOC}.\n\n`;
hc += `\`\`\`json\n${JSON.stringify(nullFold(z.toJSONSchema(HarnessEvent)), null, 2)}\n\`\`\`\n`;
hc += `\n## Agent activity\n\n${ACTIVITY_DOC}\n`;
const itemSchema = nullFold(threadItemJsonSchema()) as any;
delete itemSchema.$schema;
hc += `\n## Agent threads\n\n${THREAD_DOC}\n\n### Newest first\n\n${THREAD_TAIL_DOC}\n\n### Live items\n\n${THREAD_STREAM_DOC}\n\n### Media files\n\n${WORKSPACE_FILE_DOC}\n\n${ATTACHMENT_CONTENT_DOC}\n`;
hc += `\n### Security\n\nAgent text stays untrusted inside the tree. Clients show a web link's host next to its text, and the full URL when \`mismatch\` is set; \`none\` links are plain text; remote media never loads by itself (only on an explicit click), and attachment, inline and workspace media load through the daemon only (the raw routes above: nosniff, a CSP that runs nothing, never HTML or svg). No client action is ever derived from item text.\n`;
hc += `\n### Item schema (\`${THREAD_FORMAT}\`)\n\nAlso exported by packages/agent-thread (\`threadItemJsonSchema()\`); golden sessions for other languages' decoders are in packages/agent-thread/fixtures/golden.\n\n\`\`\`json\n${JSON.stringify(itemSchema, null, 2)}\n\`\`\`\n`;
hc += `\n## Event types\n\n${Object.keys(EventData).map((t) => `- [\`${t}\`](events.md#${t.replace(/\./g, "")})`).join("\n")}\n`;
hc += `\n## Agent workspace\n\n${WORKSPACE_DOC}\n\n\`\`\`json\n${JSON.stringify(nullFold(z.toJSONSchema(AgentWorkspace)), null, 2)}\n\`\`\`\n`;

const out: [string, string][] = [["openapi/capcomd.json", openapi], ["docs/events.md", md], ["docs/harness-contract.md", hc]];
if (process.argv.includes("--check")) {
	const stale = out.filter(([f, c]) => { try { return readFileSync(f, "utf8") !== c; } catch { return true; } }).map(([f]) => f);
	if (stale.length) { console.error(`stale: ${stale.join(", ")} (run bun scripts/gen-harness-contract.ts)`); process.exit(1); }
	console.log("harness contract files are up to date");
} else for (const [f, c] of out) writeFileSync(f, c);
