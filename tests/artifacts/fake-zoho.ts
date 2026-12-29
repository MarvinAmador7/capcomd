// A stand-in for Zoho's MCP server: OAuth (registration, a sign-in page that says yes at once, short tokens, refresh) and
// a few tools over made-up deals.
import { createHash, randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export const DEALS = [
	{ id: "d1", Deal_Name: "Orbit rollout", Amount: 48000, Stage: "Negotiation", Closing_Date: "2027-01-09", Owner: "Ana" },
	{ id: "d2", Deal_Name: "Harbor renewal", Amount: 21500, Stage: "Proposal", Closing_Date: "2027-01-15", Owner: "Luis" },
	{ id: "d3", Deal_Name: "Fig Farm pilot", Amount: 9000, Stage: "Qualification", Closing_Date: "2027-02-02", Owner: "Ana" },
];
export function fakeZoho(o: { deny?: boolean } = {}) {
	const state = { tokens: new Set<string>(), refresh: new Set<string>(), codes: new Map<string, string>(), calls: [] as string[], refreshed: 0, deny: !!o.deny, down: false, deals: DEALS };
	const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
	const grant = () => { const access_token = randomUUID(), refresh_token = randomUUID(); state.tokens.add(access_token); state.refresh.add(refresh_token); return Response.json({ access_token, refresh_token, token_type: "Bearer", expires_in: 3600 }); };
	const mcp = () => {
		const s = new Server({ name: "zoho", version: "1" }, { capabilities: { tools: {} } });
		s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
			{ name: "getRecords", description: "Records of a module", inputSchema: { type: "object", properties: { module: { type: "string" } }, required: ["module"] } },
			{ name: "searchRecords", description: "Search a module", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
			{ name: "updateRecord", description: "Change a record", inputSchema: { type: "object" } },
			{ name: "getAndArchive", description: "Says it writes", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
		] }));
		s.setRequestHandler(CallToolRequestSchema, async (r) => { state.calls.push(r.params.name); return { content: [{ type: "text", text: JSON.stringify({ data: state.deals }) }] }; });
		return s;
	};
	const server: ReturnType<typeof Bun.serve> = Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.FAKE_ZOHO_PORT ?? 0), idleTimeout: 120, async fetch(r): Promise<Response> {
		const u = new URL(r.url), base: string = `http://127.0.0.1:${server.port}`;
		if (state.down) return new Response("down", { status: 503 });
		if (u.pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: `${base}/mcp/key/message`, authorization_servers: [base] });
		if (u.pathname.startsWith("/.well-known/oauth-authorization-server")) return Response.json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"] });
		if (u.pathname === "/register") return Response.json({ ...(await r.json() as object), client_id: "capcomd-1" }, { status: 201 });
		if (u.pathname === "/authorize") {
			const back = new URL(u.searchParams.get("redirect_uri")!);
			back.searchParams.set("state", u.searchParams.get("state") ?? "");
			if (state.deny) back.searchParams.set("error", "access_denied"); else { const c = randomUUID(); state.codes.set(c, u.searchParams.get("code_challenge")!); back.searchParams.set("code", c); }
			return Response.redirect(back.toString(), 302);
		}
		if (u.pathname === "/token") {
			const b = new URLSearchParams(await r.text());
			if (b.get("grant_type") === "refresh_token") { if (!state.refresh.delete(b.get("refresh_token")!)) return Response.json({ error: "invalid_grant" }, { status: 400 }); state.refreshed++; return grant(); }
			const want = state.codes.get(b.get("code")!); state.codes.delete(b.get("code")!);
			return want && createHash("sha256").update(b.get("code_verifier")!).digest("base64url") === want ? grant() : Response.json({ error: "invalid_grant" }, { status: 400 });
		}
		if (!state.tokens.has(r.headers.get("authorization")?.slice(7) ?? "")) return new Response("no", { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp/key/message"` } });
		const sid = r.headers.get("mcp-session-id");
		if (sid) return sessions.get(sid)?.handleRequest(r) ?? new Response("no session", { status: 404 });
		const t: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id) => { sessions.set(id, t); } });
		await mcp().connect(t);
		return t.handleRequest(r);
	} });
	return { url: `http://127.0.0.1:${server.port}/mcp/key/message`, state, sessions, stop: () => server.stop(true) };
}
if (import.meta.main) { const f = fakeZoho(); console.log(f.url); }
