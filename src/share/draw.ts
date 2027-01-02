// Drawing a page to send: what a browser would get from this Mac, and nothing of what makes it.
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { baseDir, build } from "../artifacts/base";
import * as H from "../artifacts/host";
import * as S from "../artifacts/store";
import type { Env } from "./types";

export interface PageFile { path: string; type: string; sha256: string; data: string }
export type Views = Record<string, { value: unknown; error?: string; code?: string; missing?: boolean }>;
export interface Drawing {
	n: number;
	/** null: its values are those it was sent with, or not all of them could be read (`whole` says which). */
	html: string | null; whole: boolean;
	files: PageFile[]; views: Views; at: string;
}
export class NotDrawn extends Error {}

const sent = (path: string, bytes: Buffer): PageFile => ({ path, type: Bun.file(path).type, sha256: createHash("sha256").update(bytes).digest("hex"), data: bytes.toString("base64") });
const within = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)) : []);

// What a page may load. The last few are sent only when the page names them: they may be the agent's own notes.
const LOADS = /\.(html?|css|m?js|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp3|m4a|mp4|webm|wasm|json|csv|txt)$/i, NAMED = /\.(json|csv|txt)$/i, NAMES = /\.(html?|css|m?js|svg)$/i;
const quoted = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Over there a page's files are under /assets/: where it names one, say so. A style's own paths are relative to it, and stay. */
export function pointed(text: string, paths: string[], kind: "html" | "js"): string {
	if (!paths.length) return text;
	const any = [...paths].sort((a, b) => b.length - a.length).map((p) => quoted(p)).join("|");
	// A script's import is relative to the script, which moves with what it imports.
	const before = kind === "js" ? "(?<!\\b(?:from|import)\\s*\\(?\\s*)(?<q>[\"'`])" : "(?<q>[\"'(=]|,\\s*|srcset=[\"'])";
	return text.replace(new RegExp(`${before}(?:\\./|/)?(?<p>${any})(?=["'\`)\\s>?#])`, "g"), (_, ...m) => { const g = m.at(-1) as { q: string; p: string }; return `${g.q}${g.p === "page.html" ? "/" : `/assets/${g.p}`}`; });
}
function plain(dir: string): { html: string; files: PageFile[] } {
	const all = within(dir).map((p) => ({ path: p.slice(dir.length + 1), bytes: readFileSync(p) })).filter((f) => f.path === "page.html" || LOADS.test(f.path));
	const texts = all.filter((f) => NAMES.test(f.path)).map((f) => f.bytes.toString("utf8"));
	const goes = all.filter((f) => !NAMED.test(f.path) || texts.some((t) => t.includes(f.path.split("/").at(-1)!))), paths = goes.map((f) => f.path);
	const as = (f: (typeof all)[number]) => {
		const kind = /\.html?$/i.test(f.path) ? "html" : /\.m?js$/i.test(f.path) ? "js" : null;
		return kind ? Buffer.from(pointed(f.bytes.toString("utf8"), paths, kind)) : f.bytes;
	};
	return { html: as(goes.find((f) => f.path === "page.html")!).toString("utf8"), files: goes.filter((f) => f.path !== "page.html").map((f) => sent(`/assets/${f.path}`, as(f))) };
}

/** What is sent is built with today's base: an older one may carry more of its source, and an open page of one can't take new
 * values. One that doesn't say so is built again from its own files, in a folder beside its versions: the version itself,
 * and whoever has it open here, are left alone. */
const AGAIN = 1_000_000;
const stamp = (out: string) => join(out, ".base"), today = (env: Env) => basename(baseDir(env));
const current = (out: string, env: Env) => { try { return existsSync(join(out, "server/server.js")) && readFileSync(stamp(out), "utf8") === today(env); } catch { return false; } };
const building = new Map<string, Promise<number>>();
function built(id: string, n: number, env: Env): Promise<number> {
	const k = S.versionDir(id, n, env);
	let p = building.get(k);
	if (!p) { p = again(id, n, env).finally(() => building.delete(k)); building.set(k, p); }
	return p;
}
async function again(id: string, n: number, env: Env): Promise<number> {
	const dir = S.versionDir(id, n, env), other = S.versionDir(id, AGAIN + n, env);
	if (current(join(dir, "out"), env)) return n;
	if (current(join(other, "out"), env)) return AGAIN + n;
	await H.close(id, AGAIN + n);
	rmSync(other, { recursive: true, force: true });
	cpSync(join(dir, "source"), join(other, "source"), { recursive: true });
	const r = await build(join(other, "source"), join(other, "out"), env).catch((e) => ({ ok: false as const, error: String((e as Error).message) }));
	if (r.ok) { writeFileSync(stamp(join(other, "out")), today(env)); return AGAIN + n; }
	console.error(`sharing ${id}: version ${n} couldn't be built again: ${r.error.slice(0, 300)}`);
	rmSync(other, { recursive: true, force: true });
	throw new NotDrawn("The page couldn’t be made ready to share.");
}
/** Where the built app of a version is, for the place it runs in once it is shared. */
export const outOf = async (id: string, n: number, env: Env) => join(S.versionDir(id, await built(id, n, env), env), "out");
/** Forget what was built again to share it. */
export async function tidy(id: string, env: Env = process.env) {
	for (const { n } of S.get(id, env)?.versions ?? []) { const d = S.versionDir(id, AGAIN + n, env); if (existsSync(d)) { await H.close(id, AGAIN + n); rmSync(d, { recursive: true, force: true }); } }
}

const YOU = { kind: "person" as const, name: "you" };
/** `had`: the values it was last sent with: with the same ones the page isn't drawn again (`html` null, `views` equal). */
export async function draw(id: string, n: number, had: string | null, env: Env = process.env): Promise<Drawing> {
	const v = S.get(id, env)?.versions.find((x) => x.n === n), at = new Date().toISOString();
	if (!v) throw new NotDrawn("That version isn’t there any more.");
	if (v.kind === "page") return { n, ...plain(join(S.versionDir(id, n, env), "source")), views: {}, at, whole: true };
	const m = await built(id, n, env), r = await H.use(id, m, "@views", null, YOU, env);
	if ("error" in r) throw new NotDrawn("The page couldn’t be drawn.");
	const all = r.value as Views, files = within(join(S.versionDir(id, m, env), "out/client/assets")).map((p) => sent(`/assets/${p.split("/client/assets/")[1]!}`, readFileSync(p)));
	const failed = Object.entries(all).filter(([, x]) => x.error);
	if (failed.some(([, x]) => x.missing)) throw new NotDrawn("What it shows couldn’t be read.");
	if (failed.length) {
		// What a service said may hold anything, and the page as drawn has those words in it: only the values go.
		const old = failed.map(([k]) => (S.kept(id, `last:${m}`, k, env) as { at?: string } | null)?.at ?? at).sort()[0]!;
		return { n, html: null, whole: false, files, at: old, views: Object.fromEntries(Object.entries(all).map(([k, x]) => [k, x.error ? { value: x.value, error: "Couldn’t be read just now.", ...(x.code === "signin" || x.code === "away" ? { code: x.code } : {}) } : { value: x.value }])) };
	}
	const views = Object.fromEntries(Object.entries(all).map(([k, x]) => [k, { value: x.value }]));
	if (had !== null && had === markOf(n, views)) return { n, html: null, whole: true, files, views, at };
	const page = await H.look(id, m, env);
	if (page.status !== 200 || (S.kept(id, `last:${m}`, "@drawn", env) as { bad: boolean } | null)?.bad !== false) throw new NotDrawn("What it shows couldn’t be read.");
	// The page read everything once more as it was drawn: the values are those it shows.
	for (const k of Object.keys(views)) { const last = S.kept(id, `last:${m}`, k, env) as { value: unknown } | null; if (last) views[k] = { value: last.value }; }
	return { n, html: page.html, whole: true, files, views, at };
}
export const markOf = (n: number, views: Views) => createHash("sha256").update(JSON.stringify([n, views])).digest("hex");
