// A request made with a key, by the daemon: the agent says what to send, the key is added here, and only the answer goes back.
import { lookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { BlockList, isIP } from "node:net";
import { VaultError } from "./store";

const inside = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(a, n, "ipv4");
const outside6 = new BlockList(), odd6 = new BlockList();
outside6.addSubnet("2000::", 3, "ipv6");
// Teredo and 6to4 carry an IPv4 address inside, and the last is for documents.
for (const [a, n] of [["2001::", 32], ["2002::", 16], ["2001:db8::", 32]] as const) odd6.addSubnet(a, n, "ipv6");
/** Whether an address is out on the internet: a name that points inside this network is not a service's. */
export const isPublic = (a: string) => isIP(a) === 4 ? !inside.check(a, "ipv4") : isIP(a) === 6 && outside6.check(a, "ipv6") && !odd6.check(a, "ipv6");

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
/** Ours to write, or a way to say another method or part than the one that shows. */
const OURS = /^(host|content-length|transfer-encoding|connection|upgrade|te|trailer|expect|keep-alive|accept-encoding|range|if-range|proxy-.*|x-http-method.*|x-method-override|x-forwarded-.*|forwarded)$/i;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
export const ANSWER_MAX = 150_000;
const READ_MAX = 8 * 1024 * 1024;

export interface Wanted { method: string; url: string; headers: Record<string, string>; body?: string; auth: string }
export interface Ready { method: string; url: URL; headers: Record<string, string>; body: Buffer; place: (key: string) => { headers: Record<string, string>; url: URL } }

/** Check a request before a key is opened for it. */
export function prepare(w: Partial<Wanted>, sites: string[]): Ready {
	const method = String(w.method ?? (w.body === undefined ? "GET" : "POST")).toUpperCase();
	if (!METHODS.has(method)) throw new VaultError(`method ${method.slice(0, 20)}?`, [...METHODS].join(", "));
	let url: URL;
	try { url = new URL(String(w.url ?? "")); } catch { throw new VaultError("that isn't a full address", "Give it with https://."); }
	const host = url.hostname.toLowerCase();
	if (url.protocol !== "https:" || url.port || url.username || url.password) throw new VaultError("a key is only sent over https, on the usual port and with no sign-in in the address", `Use https://${host}/…`);
	if (!sites.includes(host)) throw new VaultError(`this key may not go to ${host}`, sites.length ? `It may go to ${sites.join(", ")}. For another: capcomd vault ask <name> --site ${host} --why "…", then end your turn.` : "It is only for commands: capcomd vault run.");
	url.hash = "";
	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(w.headers ?? {})) {
		if (!TOKEN.test(k) || /[\r\n\0]/.test(String(v))) throw new VaultError(`header ${JSON.stringify(k).slice(0, 60)} can't be sent`, "Name: value, on one line.");
		if (OURS.test(k)) throw new VaultError(`the header ${k} is set by capcomd`, "Leave it out.");
		headers[k.toLowerCase()] = String(v);
	}
	const body = Buffer.from(w.body ?? "", "utf8");
	if (body.length && !headers["content-type"]) headers["content-type"] = /^\s*[[{]/.test(w.body!) ? "application/json" : "application/x-www-form-urlencoded";
	headers["user-agent"] ??= "capcomd";
	const [how = "", ...more] = String(w.auth ?? "bearer").split(":"), arg = more.join(":");
	const taken = (h: string) => { if (headers[h]) throw new VaultError(`leave ${h} out: the key is put there`, "You don't have the key, and it is added for you."); return h; };
	let place: Ready["place"];
	if (how === "bearer" && !arg) { const h = taken("authorization"); place = (k) => ({ url, headers: { ...headers, [h]: `Bearer ${k}` } }); }
	else if (how === "basic") { const h = taken("authorization"); place = (k) => ({ url, headers: { ...headers, [h]: `Basic ${Buffer.from(arg ? `${arg}:${k}` : `${k}:`).toString("base64")}` } }); }
	else if (how === "header" && TOKEN.test(arg) && !OURS.test(arg)) { const h = taken(arg.toLowerCase()); place = (k) => ({ url, headers: { ...headers, [h]: k } }); }
	else if (how === "query" && arg) place = (k) => { const u = new URL(url); u.searchParams.set(arg, k); return { url: u, headers }; };
	else throw new VaultError(`auth ${how.slice(0, 20)}?`, "bearer (what most want) | basic | basic:<user> | header:<Name> | query:<name>");
	return { method, url, headers, body, place };
}

/** Every way an answer could spell the key. */
export function spellings(key: string, name: string): (text: string) => string {
	const b = Buffer.from(key), all = new Set<string>();
	for (const k of [key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1), b.toString("hex"), b.toString("hex").toUpperCase()]) all.add(k);
	// Inside a longer base64 text (Basic, a whole request echoed) it stands in one of three ways.
	for (const enc of ["base64", "base64url"] as const) for (let i = 0; i < 3; i++) {
		const s = Buffer.concat([Buffer.alloc(i), b]).toString(enc).replace(/=+$/, ""), from = i ? i + 1 : 0, to = (i + b.length) % 3 ? s.length - 1 : s.length;
		if (to - from >= 8) all.add(s.slice(from, to));
	}
	const list = [...all].filter((s) => s.length >= 8).sort((a, c) => c.length - a.length);
	const said = `[${name} key]`, escaped = key.length <= 300 ? new RegExp([...key].map(written).join(""), "g") : null;
	return (t) => { const s = list.reduce((s, x) => s.replaceAll(x, said), t); return escaped ? s.replace(escaped, () => said) : s; };
}
const HTML: Record<string, string> = { "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "apos" };
/** One character of the key, as itself or escaped for an address, JSON or a page: any mix of them is still the key. */
function written(c: string): string {
	const code = c.codePointAt(0)!, hex = code.toString(16), any = (h: string) => h.replace(/[a-f]/g, (x) => `[${x}${x.toUpperCase()}]`);
	const ways = [`&#0*${code};`, `&#[xX]0*${any(hex)};`, code < 0x10000 ? `\\\\u${any(hex.padStart(4, "0"))}` : "", ...[...Buffer.from(c)].reduce<string[]>((s, b) => [`${s[0] ?? ""}%(?:25)*${any(b.toString(16).padStart(2, "0"))}`], [])];
	if (HTML[c]) ways.push(`&${HTML[c]};`);
	if (c === "\n") ways.push("\\\\n", "\\r\\n");
	if (c === " ") ways.push("\\+");
	const plain = c.replace(/[\\^$.*+?()[\]{}|\/-]/g, "\\$&");
	ways.push(/[A-Za-z0-9]/.test(c) ? plain : `\\\\?${plain}`);
	return `(?:${ways.filter(Boolean).join("|")})`;
}

/** Tests put a site here, at an address of their own. Never read from the environment: a project's settings reach that. */
export const pretend = new Map<string, string>();
/** Where it is, looked up once: the address that was checked is the one that is called. */
async function addresses(host: string): Promise<string[]> {
	const all = (await lookup(host, { all: true }).catch(() => [])).map((x) => x.address);
	if (!all.length) throw new VaultError(`${host} wasn't found`, "Check the address, or try again: nothing was sent.");
	if (!all.every(isPublic)) throw new VaultError(`${host} is inside a private network`, "A key only goes out to public services.");
	return all;
}

export interface Answer { status: number; headers: Record<string, string>; body?: string; data?: string; cut?: string }
const SHOWN = /^(content-type|location|retry-after|etag|last-modified|link|x-request-id|request-id|x-ratelimit-.*|ratelimit.*)$/;
/** Send it. A redirect is an answer, never followed: the key goes only where it was checked to. */
export async function send(r: Ready, key: string, name: string, o: { timeoutMs?: number } = {}): Promise<Answer> {
	const clean = spellings(key, name), { url, headers } = r.place(key), host = url.hostname, here = pretend.get(host);
	const tos = here ? [here] : await addresses(host);
	for (const [i, to] of tos.entries()) {
		try { return shape(await once(to), clean); } catch (e) {
			const why = (e as { code?: string }).code ?? "";
			// Another address only when this one was never reached: otherwise it may have been done already.
			if (i + 1 < tos.length && /^(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ConnectionRefused)$/.test(why)) continue;
			if (e instanceof VaultError) throw e;
			throw new VaultError(`${host} didn't answer: ${clean(String((e as Error).message)).slice(0, 200)}`, r.method === "GET" || r.method === "HEAD" ? "Try again in a moment." : "It may have been done all the same: check before you send it again.");
		}
	}
	throw new VaultError(`${host} can't be reached`, "Try again in a moment: nothing was sent.");

	function once(to: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer; more: boolean }> {
		return new Promise((done, fail) => {
			const all = { ...headers, host, "accept-encoding": "identity", ...(r.body.length || !/^(GET|HEAD)$/.test(r.method) ? { "content-length": String(r.body.length) } : {}) };
			const at = { method: r.method, path: url.pathname + url.search, headers: all, agent: false as const };
			const got = (a: http.IncomingMessage) => {
				const parts: Buffer[] = [];
				let n = 0, over = false;
				const end = (more: boolean) => { if (over) return; over = true; clearTimeout(late); done({ status: a.statusCode ?? 0, headers: a.headers, body: Buffer.concat(parts), more }); if (more) q.destroy(); };
				a.on("data", (d: Buffer) => { parts.push(d); if ((n += d.length) > READ_MAX) end(true); });
				a.on("end", () => end(false));
				a.on("error", (e) => { if (!over) { over = true; clearTimeout(late); fail(e); } });
			};
			const base = here ? new URL(here) : null;
			const q = base ? http.request({ ...at, host: base.hostname, port: base.port }, got) : https.request({ ...at, host: to, port: 443, servername: host, rejectUnauthorized: true }, got);
			const late = setTimeout(() => q.destroy(new Error("it took too long")), o.timeoutMs ?? 60_000);
			q.on("error", (e) => { clearTimeout(late); fail(e); });
			q.end(r.body.length ? r.body : undefined);
		});
	}
}
function shape(a: { status: number; headers: http.IncomingHttpHeaders; body: Buffer; more: boolean }, clean: (s: string) => string): Answer {
	const enc = a.headers["content-encoding"];
	if (enc && enc !== "identity") throw new VaultError(`the answer came packed (${clean(String(enc)).slice(0, 40)}), so it can't be checked for the key`, `It was sent, and the service answered ${a.status}.`);
	const headers = Object.fromEntries(Object.entries(a.headers).filter(([k]) => SHOWN.test(k)).map(([k, v]) => [k, clean(String(v)).slice(0, 2000)]));
	let text: string | null = null;
	try { text = a.body.includes(0) || a.more ? null : new TextDecoder("utf-8", { fatal: true }).decode(a.body); } catch { /* not text */ }
	if (a.more) return { status: a.status, headers, cut: "over 8 MB, so none of it is here: ask for less" };
	if (text === null) {
		const raw = a.body.toString("latin1");
		const bare = raw.replaceAll("\0", ""); // UTF-16
		if (clean(raw) !== raw || clean(bare) !== bare) return { status: a.status, headers, cut: "it had the key in it, so it isn't here" };
		return a.body.length > ANSWER_MAX * 0.7 ? { status: a.status, headers, cut: `${a.body.length} bytes that aren't text: too many to hand over` } : { status: a.status, headers, data: a.body.toString("base64") };
	}
	const said = clean(text);
	return said.length > ANSWER_MAX ? { status: a.status, headers, body: said.slice(0, ANSWER_MAX), cut: `${said.length} characters, the first ${ANSWER_MAX} are here: ask for less` } : { status: a.status, headers, ...(said ? { body: said } : {}) };
}
