// Talking to Cloudflare's REST API: one call, patient where that is safe, and what its refusals mean for a person.
import { randomBytes } from "node:crypto";
import { HostError, type Env } from "./types";

const API = "https://api.cloudflare.com/client/v4";
/** Only tests go elsewhere, and only to this computer: the key goes along. */
const base = (env: Env) => { const t = env.CAPCOMD_TEST_CLOUDFLARE ?? process.env.CAPCOMD_TEST_CLOUDFLARE; return t && /^http:\/\/127\.0\.0\.1:\d+$/.test(t) ? `${t}/client/v4` : API; };
/** The first wait before asking again; each next one is three times as long. Tests make it short. */
export const pace = { wait: 400 };
const TRIES = 4, PATIENCE = 20_000;

/** Which account, with which key. */
export interface Conn { key: string; account: string; env: Env }
/** Cloudflare said no. `unsure`: no answer, or a broken one, so what was asked may have happened. */
export class Refusal extends Error {
	constructor(readonly status: number, readonly codes: number[], readonly said: string, readonly unsure: boolean) { super(`cloudflare ${status}`); }
}
/** The key itself, or what it may do. A full account, and sign-in that is off, answer 403 too. */
export const denied = (e: unknown): boolean => e instanceof Refusal && (e.status === 401 || (e.status === 403 && !signinOff(e) && !e.codes.includes(10037)) || (e.status === 400 && e.codes.some((c) => c === 6003 || c === 6111)));
export const missing = (e: unknown): boolean => e instanceof Refusal && e.status === 404;
export const signinOff = (e: unknown): boolean => e instanceof Refusal && e.status >= 400 && e.status < 500 && /not[_ ]enabled/i.test(e.said);

/** Several files in one body. Written out, because Bun changes the content types Cloudflare goes by. */
export class Form {
	private readonly line = `capcomd-${randomBytes(16).toString("hex")}`;
	readonly type = `multipart/form-data; boundary=${this.line}`;
	readonly text: string;
	constructor(metadata: object, files: Array<{ name: string; type: string; text: string }>) {
		const part = (name: string, type: string, text: string, file = "") => `--${this.line}\r\nContent-Disposition: form-data; name="${name}"${file}\r\nContent-Type: ${type}\r\n\r\n${text}\r\n`;
		this.text = `${part("metadata", "application/json", JSON.stringify(metadata))}${files.map((f) => part(f.name, f.type, f.text, `; filename="${f.name}"`)).join("")}--${this.line}--\r\n`;
	}
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** `path` from the account on; one starting with "/" from the top. `once`: something that must not happen twice, so no answer is thrown as unsure. */
export async function call<T = unknown>(c: Conn, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object | Form, once = false): Promise<T> {
	const url = `${base(c.env)}${path.startsWith("/") ? path : `/accounts/${c.account}/${path}`}`;
	for (let n = 1, wait = pace.wait; ; n++, wait *= 3) {
		let no: Refusal, after = 0;
		try {
			const form = body instanceof Form;
			const r = await fetch(url, {
				method, redirect: "error", signal: AbortSignal.timeout(form ? 90_000 : 30_000),
				headers: { authorization: `Bearer ${c.key}`, "user-agent": "capcomd", ...(body ? { "content-type": form ? body.type : "application/json" } : {}) },
				...(body ? { body: form ? body.text : JSON.stringify(body) } : {}),
			});
			const text = await r.text();
			let a: { success?: boolean; result?: T; errors?: Array<{ code?: number; message?: string }> } | null = null;
			try { a = JSON.parse(text); } catch { /* a broken answer, or none */ }
			if (r.ok && (a?.success || (!text && method === "DELETE"))) return a?.result as T;
			const errors = Array.isArray(a?.errors) ? a.errors : [];
			no = new Refusal(r.status, errors.map((e) => Number(e?.code)), errors.map((e) => String(e?.message ?? "")).join("; ").replaceAll(c.key, "…").slice(0, 300), r.ok || r.status >= 500);
			after = (Number(r.headers.get("retry-after")) || 0) * 1000;
		} catch { no = new Refusal(0, [], "", true); } // its own words could carry the address or the key
		// 10035: somebody else is changing the same thing.
		const again = no.unsure ? !once : no.status === 429 || no.codes.includes(10035);
		if (!again || n >= TRIES || after > PATIENCE) {
			// What a person is told is short; what was really answered is in the daemon's log, without the key, ids or addresses.
			if (!missing(no)) console.error(`${new Date().toISOString()} cloudflare: ${method} ${path.split("?")[0]!.replace(/capcomd-[\w-]+|[0-9a-f-]{32,}/g, "…")} → ${no.status || "no answer"}${no.codes.length ? ` [${no.codes.join(", ")}]` : ""}${no.said ? ` ${no.said.replace(/\S+@\S+|[0-9a-f-]{32,}/g, "…")}` : ""}`);
			throw no;
		}
		await sleep(Math.max(wait, after));
	}
}
/** null when it isn't there. */
export const look = async <T>(c: Conn, path: string): Promise<T | null> => { try { return await call<T>(c, "GET", path); } catch (e) { if (missing(e)) return null; throw e; } };
/** Make one thing, once: when no answer came, look whether it is there before asking again. */
export async function make<T>(ask: () => Promise<T>, find: () => Promise<T | null>): Promise<T> {
	for (let n = 1; ; n++) {
		try { return await ask(); } catch (e) {
			if (!(e instanceof Refusal) || !e.unsure) throw e;
			const there = await find();
			if (there) return there;
			if (n >= 3) throw e;
			await sleep(pace.wait * n);
		}
	}
}

/** One sentence a person can act on. */
export function plain(e: unknown): HostError {
	if (e instanceof HostError) return e;
	if (!(e instanceof Refusal)) return new HostError("Something went wrong on this Mac while talking to Cloudflare. Try again.", "failed");
	if (signinOff(e)) return new HostError(SIGNIN_OFF, "signin");
	if (denied(e)) return new HostError("Cloudflare doesn't accept the key for this any more. Make a new key and connect Cloudflare again.", "key");
	if (e.status === 429) return new HostError("Cloudflare asks to slow down. Try again in five minutes.", "limit");
	if (e.codes.includes(10037)) return new HostError("Your Cloudflare account has no room for another page. Stop sharing one, or delete something under Workers & Pages there.", "limit");
	if (e.unsure && e.status) return new HostError(`Cloudflare answered, but not in a way capcomd understands (${e.status}). Try again in a few minutes.`, "away");
	if (e.unsure) return new HostError("Cloudflare didn't answer. Check your connection, or try again in a few minutes.", "away");
	return new HostError(e.said ? `Cloudflare said no: ${e.said}` : "Cloudflare said no without saying why. Try again in a few minutes.", "failed");
}
export const SIGNIN_OFF = "Sign-in for visitors is off in your Cloudflare account. Turn on Zero Trust there, then check again.";
