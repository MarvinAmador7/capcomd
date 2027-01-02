// Keys people gave capcomd (docs/vault.md). The daemon alone opens them; agents know a key by its id. Each value is sealed
// on its own (AES-256-GCM) together with where it may go, so editing the file can't send a key anywhere new. What opens
// them is a file beside it: this keeps keys out of threads, logs and pages, not from a program running as the same user.
import { Database } from "bun:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { homeFile, withProcessHome } from "../utils/home";

export type Env = Record<string, string | undefined>;
export class VaultError extends Error { constructor(message: string, readonly hint: string) { super(message); } }

/** What a key may be used for: part of what is sealed. */
export interface Reach {
	/** The hosts it may be sent to, exactly as written. */
	sites: string[];
	/** The projects that may use it; null: all of them. */
	projects: string[] | null;
	/** Commands an agent runs may read it (`capcomd vault run`). */
	readable: boolean;
}
export interface Who { name: string; runId: string; agentId: string }
export interface Key extends Reach {
	id: string; name: string;
	/** What it does, for a person: "Sends email". */
	does: string;
	/** Made by an agent; null: a person gave it. */
	by: (Who & { project: string }) | null;
	createdAt: string; changedAt: string;
	uses: number; last: { at: string; by: string; runId: string } | null;
	/** The service said no to it (401), and hasn't said yes since. */
	refusedAt: string | null;
	sealed: { iv: string; tag: string; body: string };
}
export type AskKind = "new" | "replace" | "widen";
/** An agent asked for a key and ended its turn. */
export interface Ask {
	id: string; kind: AskKind; key: string; name: string; does: string; sites: string[]; readable: boolean; why: string;
	runId: string; agentId: string; project: string; at: string; state: "asked" | "allowed" | "declined";
}
interface File { format: typeof FORMAT; keys: Key[]; asks: Ask[] }
const FORMAT = "capcomd-vault-1";

const path = (env: Env) => homeFile("vault.json", withProcessHome(env));
const opener = (env: Env) => homeFile("vault.key", withProcessHome(env));
const journal = (env: Env) => homeFile("vault-log.jsonl", withProcessHome(env));

export function read(env: Env = process.env): File {
	const p = path(env);
	if (!existsSync(p)) return { format: FORMAT, keys: [], asks: [] };
	let f: File;
	try { f = JSON.parse(readFileSync(p, "utf8")) as File; } catch { throw new VaultError("the saved keys can't be read: vault.json is damaged", "The person can put back a copy of it, or remove it and add the keys again."); }
	if (f.format !== FORMAT) throw new VaultError("the vault was written by a newer capcomd", "Update capcomd.");
	return f;
}
export function write(p: string, text: string | Buffer) {
	mkdirSync(dirname(p), { recursive: true });
	const tmp = `${p}.${process.pid}.tmp`, fd = openSync(tmp, "w", 0o600);
	try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
	chmodSync(tmp, 0o600);
	renameSync(tmp, p);
	const dir = openSync(dirname(p), "r");
	try { fsyncSync(dir); } finally { closeSync(dir); }
}
let holding = false;
/** One process at a time: the daemon and each run's driver all write here. SQLite's file lock ends with its process. */
export function alone<T>(fn: () => T, env: Env = process.env): T {
	if (holding) return fn();
	const p = homeFile("vault.lock", withProcessHome(env));
	mkdirSync(dirname(p), { recursive: true });
	const db = new Database(p, { create: true });
	try {
		db.exec("PRAGMA busy_timeout = 10000");
		try { db.exec("BEGIN IMMEDIATE"); } catch { throw new VaultError("the saved keys are busy", "Try again in a moment: nothing was sent or changed."); }
		holding = true;
		try { return fn(); } finally { holding = false; db.exec("ROLLBACK"); }
	} finally { db.close(); }
}
/** Read, change and write in one step. */
export function change<T>(fn: (f: File) => T, env: Env = process.env): T {
	return alone(() => {
		const f = read(env), out = fn(f), month = Date.now() - 30 * 86_400_000, old = f.asks.filter((a) => a.state !== "asked").slice(-200);
		f.asks = f.asks.filter((a) => a.state === "asked" ? !(Date.parse(a.at) < month) : old.includes(a));
		write(path(env), JSON.stringify(f, null, 1));
		return out;
	}, env);
}

/** What opens the values. Made once, with the first key: when it is gone, the keys are, and a new one would hide that. */
function master(env: Env, first: boolean): Buffer {
	const p = opener(env);
	if (existsSync(p)) {
		const k = Buffer.from(readFileSync(p, "utf8").trim(), "base64");
		if (k.length === 32) return k;
	} else if (first) {
		const k = randomBytes(32);
		write(p, k.toString("base64"));
		return k;
	}
	throw new VaultError("the saved keys can't be opened: the file that opens them is missing or damaged", "Remove the keys in Settings, Keys, and add them again.");
}
const bound = (id: string, r: Reach) => Buffer.from(JSON.stringify([FORMAT, id, r.sites, r.projects, r.readable]));
export function seal(id: string, r: Reach, value: string, env: Env = process.env): Key["sealed"] {
	const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", master(env, !read(env).keys.length), iv);
	c.setAAD(bound(id, r));
	const body = Buffer.concat([c.update(value, "utf8"), c.final()]);
	return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), body: body.toString("base64") };
}
export function unseal(k: Key, env: Env = process.env): string {
	const d = createDecipheriv("aes-256-gcm", master(env, false), Buffer.from(k.sealed.iv, "base64"), { authTagLength: 16 });
	d.setAAD(bound(k.id, k));
	d.setAuthTag(Buffer.from(k.sealed.tag, "base64"));
	try { return Buffer.concat([d.update(Buffer.from(k.sealed.body, "base64")), d.final()]).toString("utf8"); } catch { throw new VaultError(`the ${k.name} key was changed outside capcomd, so it isn't used`, "Ask the person to replace it in Settings, Keys."); }
}

/** Every use, by request: names and sites, never a value. `start` is written before anything is sent. */
export interface Entry { at: string; request: string; step: "start" | "end"; key: string; project: string; runId: string; agentId: string; epoch?: number; by: string; what: string; status?: number }
export function log(e: Entry, env: Env = process.env): void {
	const p = journal(env);
	alone(() => {
		if (existsSync(p) && statSync(p).size > 5_000_000) renameSync(p, `${p}.1`);
		appendFileSync(p, `${JSON.stringify(e)}\n`, { mode: 0o600 });
	}, env);
}
/** Whether this request was already begun, by this process or one before it. */
export function begun(request: string, env: Env = process.env): boolean {
	const needle = `"request":${JSON.stringify(request)}`;
	return [journal(env), `${journal(env)}.1`].some((p) => existsSync(p) && readFileSync(p, "utf8").includes(needle));
}
/** Whether an agent changed something at a service in this attempt (it isn't only reading), ran a command with a key, or waits for a key it asked for. */
export function workedWithKey(runId: string, agentId: string, epoch: number, env: Env = process.env): boolean {
	if (!existsSync(path(env))) return false;
	try { if (read(env).asks.some((a) => a.runId === runId && a.agentId === agentId && a.state === "asked")) return true; } catch { return false; }
	return [journal(env), `${journal(env)}.1`].some((p) => existsSync(p) && readFileSync(p, "utf8").split("\n").some((l) => {
		if (!l.includes(agentId)) return false;
		let e: Entry;
		try { e = JSON.parse(l) as Entry; } catch { return false; } // a line cut short
		if (e.runId !== runId || e.agentId !== agentId || (e.epoch ?? epoch) !== epoch) return false;
		return e.step === "start" ? e.what.startsWith("command ") : (e.status ?? 500) < 400 && !/^(GET|HEAD) /.test(e.what);
	}));
}
