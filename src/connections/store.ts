// Services a person connected (Zoho first), each a remote MCP server signed in to with OAuth. The daemon alone holds the
// sign-ins (<home>/connections.json, 0600); agents and artifacts ask for a tool by name and never see an address or a token.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { homeFile, withProcessHome } from "../utils/home";

type Env = Record<string, string | undefined>;
export interface Kind { id: string; name: string; reads: string; /** Where its address may be: a sign-in never goes anywhere else. */ hosts: RegExp; where: string }
export const KINDS: Record<string, Kind> = {
	zoho: {
		id: "zoho", name: "Zoho CRM", reads: "Reads your deals, contacts and other records. Can’t change anything.",
		// <server>-<number>.zohomcp.<region>: the regions Zoho has (its name servers answer for each, 2026-12-28).
		hosts: /(^|\.)zohomcp\.(com|eu|in|com\.au|com\.cn|jp|ca|sa|uk|ae)$/,
		where: "In Zoho CRM: Setup, Developer Hub, MCP for AI Agents. Install crm-data-insights and copy its link.",
	},
};
export interface Saved {
	/** Its MCP address. Zoho's holds a key: treat it as a secret. */
	url: string;
	client?: OAuthClientInformationMixed; tokens?: OAuthTokens;
	connectedAt?: string;
	/** The projects a person let read through it. */
	projects: string[];
	/** Its sign-in stopped working. */
	signedOut?: boolean;
}
/** An agent asked for a connection and ended its turn. */
export interface Ask { id: string; connection: string; runId: string; agentId: string; project: string; why: string; at: string; state: "asked" | "allowed" | "declined" }
interface File { connections: Record<string, Saved>; asks: Ask[] }

const path = (env: Env) => homeFile("connections.json", withProcessHome(env));
export function read(env: Env = process.env): File {
	const p = path(env);
	if (!existsSync(p)) return { connections: {}, asks: [] };
	const f = JSON.parse(readFileSync(p, "utf8")) as Partial<File>;
	return { connections: f.connections ?? {}, asks: f.asks ?? [] };
}
/** Read, change and write in one step (nothing awaits between them). */
export function change<T>(fn: (f: File) => T, env: Env = process.env): T {
	const p = path(env), f = read(env), out = fn(f);
	f.asks = f.asks.slice(-200);
	mkdirSync(dirname(p), { recursive: true });
	const tmp = `${p}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(f, null, 1), { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, p);
	return out;
}

/** The address a person pasted, or why it can't be one. `CAPCOMD_CONNECTION_LOCAL=1` (tests) lets it be on this machine. */
export function address(kind: Kind, text: string, env: Env = process.env): { url: string } | { error: string } {
	let u: URL;
	try { u = new URL(text.trim()); } catch { return { error: `That isn’t a link. ${kind.where}` }; }
	if (env.CAPCOMD_CONNECTION_LOCAL === "1" && u.hostname === "127.0.0.1") return { url: u.toString() };
	if (u.protocol !== "https:" || u.username || u.password || !kind.hosts.test(u.hostname)) return { error: `That link isn’t from ${kind.name}. ${kind.where}` };
	return { url: u.toString() };
}
