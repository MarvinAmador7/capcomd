// Keeping shared pages as they are here: one loop for each, one step at a time. It makes the place, sends the page and its
// values, and fetches what visitors wrote. Everything it needs to go on is on disk (store.ts) before it is relied on, so
// it can stop anywhere. With nothing shared there is no loop and no timer.
import * as A from "../artifacts/service";
import * as Q from "../artifacts/quick";
import * as Art from "../artifacts/store";
import * as K from "../artifacts/keys";
import { draw, markOf, NotDrawn, outOf, tidy, type Drawing } from "./draw";
import { askThere, person, runsThere } from "./online";
import * as St from "./store";
import { APP_OWN, program } from "./worker/index";
import type { Entry } from "../artifacts/lists.js";
import { HostError, restOf, type Asked, type Beat, type Env, type Lent, type News, type PagePush, type Placed, type PushAnswer, type ShareHost, type SharedTalk, type TalksPush, type ValuesPush } from "./types";

/** As the app draws them: apps/menubar/rune/src/avatar.rs `looks`. */
const roleOf = (profile?: string | null) => (profile === "planner" || profile === "lead" ? profile : profile === "critic" || profile === "reviewer" ? "critic" : "worker");
export interface Agent { name: string; face: string | null }
/** What tests put something of their own in place of. */
export const with_ = {
	host: async (): Promise<ShareHost> => (await import("./cloudflare")).cloudflare,
	draw, outOf,
	/** Who made a version, as people know them. */
	who: async (runId: string, agentId: string): Promise<Agent> => {
		const ask = async () => {
			const [{ whoIs }, { client }, { face }] = await Promise.all([import("../artifacts/op"), import("../core/relay"), import("./face")]);
			const [{ name }, a] = await Promise.all([whoIs(runId, agentId), client().scope.getOrCreate([runId]).getAgent({ agentId }).catch(() => null)]);
			return { name: first(name), face: await face(a?.avatarSeed || a?.profile || agentId, a?.avatarParts ?? null, roleOf(a?.profile)) };
		};
		return Promise.race([ask(), Bun.sleep(3000).then(() => ({ name: "An agent", face: null }))]);
	},
	/** Tell who made a page that it changed: read with what it gets next, without waking it. */
	note: async (runId: string, agentId: string, body: string, key: string): Promise<unknown> => (await import("../core/relay")).client().scope.getOrCreate([runId]).sendMessage({ to: agentId, from: "capcomd", body, key, quiet: true, internal: true }),
	hand: (async (a, c) => (await import("../artifacts/op")).hand(a, c)) as Q.Hand,
	/** The person, as visitors see them: the name this Mac has for them. */
	owner: person,
	/**
	 * How often, in milliseconds. A free Cloudflare account answers 100,000 requests a day, for everything in it. News of a
	 * page somebody has open, every 3 s, is 28,800 a day; of one nobody has, every 20 s, 4,320. With more pages each waits
	 * longer (pace), so all of them together stay under 80,000 and visitors have the rest. Values cost the person's own
	 * services a read: once a minute while somebody looks. When nobody does, every half hour: whoever opens it then sees
	 * something that recent at once, and new values within one `quiet`, when it is known that they are there.
	 */
	times: { news: 3000, quiet: 20_000, values: 60_000, rare: 30 * 60_000, here: 45_000, visit: 60 * 60_000, retry: 3000, most: 60_000, limited: 10 * 60_000, ask: 30_000, drawn: 150_000, copy: 10 * 60_000 },
};
const first = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the program over there is made of: changed by an update of capcomd. */
const edition = (() => { const h = new Bun.CryptoHasher("sha256"); for (const m of program().modules) h.update(m.text); h.update(APP_OWN); return h.digest("hex").slice(0, 16); })();

interface Loop {
	id: string; env: Env; timer?: ReturnType<typeof setTimeout>; busy: Promise<void> | null; again: boolean; fails: number; over: boolean;
	/** The last page drawn, and what was drawn since that hasn't gone out. */
	page: Drawing | null; fresh: Drawing | null; saved: Drawing | null;
	drawing: boolean; drewAt: number; undrawn: { n: number; says: string } | null; /** Whose turn it is, while the newer version can't be drawn. */ older: boolean;
	newsAt: number; /** What it keeps there, as of the last news. */ changed?: number; /** When its program was last asked to be replaced. */ renewedAt: number; stop: AbortController;
}
const loops = new Map<string, Loop>();
/** It is being taken away: whatever was under way ends here. */
class Over extends Error {}

export const same = (a: St.Who | null, b: St.Who) => !!a && a.access === b.access && a.people.length === b.people.length && a.people.every((p) => b.people.includes(p));
const whoOf = (k: St.Kept): St.Who => ({ access: k.access, people: [...k.people] });
/** Everybody it is shared with, and nobody else, can open it. */
export const isOn = (k: St.Kept) => k.version !== null && same(k.told, k) && same(k.pushed, k);
/** Somebody who may no longer open it still can, as far as the page over there knows. */
const keepsIn = (k: St.Kept) => k.version !== null && !!k.pushed && (k.pushed.access === "anyone" ? k.access === "people" : k.pushed.people.some((p) => !k.people.includes(p)));
/** Where an app runs there, a key that may change things counts as one more thing it does: `stripe:change`. */
export const reads = (a: Art.Artifact, n: number, env: Env = process.env) => {
	const all = (a.versions.find((v) => v.n === n)?.needs ?? []).filter((x) => x !== "data" && x !== "web");
	return runsThere(a, n) ? [...all, ...K.lent(a.id, all, env).filter((k) => k.change).map((k) => `${k.id}:change`)] : all;
};
/** What the newest version reads that these people haven't been shown. */
export const newTo = (a: Art.Artifact, k: St.Kept, env: Env = process.env) => reads(a, a.current, env).filter((x) => !k.shown.includes(x));
export const isHere = (k: St.Kept) => k.access === "people" && k.here.who.length > 0 && Date.now() - k.here.at < with_.times.here;
/** Of a page anyone may open it is only known that it was opened: it counts as open for a while. */
const looked = (k: St.Kept) => isHere(k) || (k.access === "anyone" && !!k.openedAt && Date.now() - Date.parse(k.openedAt) < with_.times.visit);

export function moved(t: St.Talk, k: St.Kept) { t.at = new Date().toISOString(); k.talked++; }

/** Start looking after one, or have its loop go now. */
export function go(id: string, env: Env = process.env, o: { anew?: boolean } = {}): Promise<void> {
	let l = loops.get(id);
	if (!l) { if (!St.get(id, env)) return Promise.resolve(); loops.set(id, (l = { id, env, busy: null, again: false, fails: 0, over: false, page: null, fresh: null, saved: null, drawing: false, drewAt: 0, undrawn: null, older: false, newsAt: 0, renewedAt: 0, stop: new AbortController() })); }
	if (o.anew) { l.fails = 0; if (l.undrawn) l.drewAt = 0; }
	return next(l);
}
function next(l: Loop): Promise<void> {
	if (l.busy) { l.again = true; return l.busy; }
	clearTimeout(l.timer); l.timer = undefined;
	if (l.over) return Promise.resolve();
	return (l.busy = (async () => {
		let wait: number | null = 0;
		do { l.again = false; wait = await step(l).catch((e) => { console.error(`sharing ${l.id}: ${String((e as Error)?.message ?? e).slice(0, 300)}`); return with_.times.most; }); } while (l.again && !l.over);
		l.busy = null;
		if (wait === null) { l.over = true; if (loops.get(l.id) === l) loops.delete(l.id); }
		if (l.over) return;
		l.timer = setTimeout(() => void next(l), Math.max(wait!, 5)); l.timer.unref?.();
	})());
}
/** What is under way ends now: it is being taken away. */
export function interrupt(id: string) { const l = loops.get(id); if (l) { l.stop.abort(); l.stop = new AbortController(); } }
/** Leave everything as it is on disk and do nothing more, as when capcomd ends. */
export async function pause() { const all = [...loops.values()]; loops.clear(); for (const l of all) { l.over = true; clearTimeout(l.timer); l.stop.abort(); } await Promise.all(all.map((l) => l.busy)); }
export const running = () => loops.size;
export const everyLoop = () => { for (const l of loops.values()) void go(l.id, l.env, { anew: true }); };

/** One round. How long until the next, or null when it is over. */
async function step(l: Loop): Promise<number | null> {
	const T = with_.times, a = Art.get(l.id, l.env);
	let k = St.change(l.id, (x) => { if (!a?.current || a.deletedAt) x.stopping = true; }, l.env);
	if (!k) return null;
	let wrong: unknown = null;
	try {
		if (k.stopping) { await takeAway(l, k); return null; }
		k = St.change(l.id, (x) => { if (x.want !== a!.current && x.updates === "now" && !newTo(a!, x, l.env).length) x.want = a!.current; }, l.env)!;
		// Whom it is taken from comes first: a sign-in over there lasts a week, so the page itself has to refuse them.
		if (keepsIn(k)) try { await sendPage(l); } catch (e) { if (e instanceof Over) throw e; wrong = e; }
		// Somebody else was taken off meanwhile, or it didn't arrive: once more, before the others lose sight of it.
		if (keepsIn(now(l)) && pageFor(l, now(l))) try { await sendPage(l); wrong = null; } catch (e) { if (e instanceof Over) throw e; wrong = e; }
		// Nothing to send without them, or not what these people see: nobody sees anything until it is drawn again.
		if (keepsIn(now(l))) try { const who = whoOf(now(l)); await blank(l, now(l), who); put(l, (x) => { x.pushed = who; x.mark = null; }); } catch (e) { if (e instanceof Over) throw e; wrong ??= e; }
		if (!same(k.told, k)) try { await admit(l, k); } catch (e) { wrong ??= e; } else if (k.program !== edition) await renew(l, k);
		k = now(l);
		if (k.placed?.url && (k.told || k.version !== null)) {
			// Its keys changed, or one was taken back.
			if (k.version && k.app) await appThere(l, k.version);
			await sendPage(l);
			if (now(l).version !== null) {
				if (Date.now() - l.newsAt >= pace(l, now(l)) - 5) await fetchNews(l);
				follow(l);
				await sendTalks(l);
				await copyBack(l);
			}
		}
		if (wrong) throw wrong;
		l.fails = 0;
		k = now(l);
		const unread = l.undrawn && l.undrawn.n === k.want && wantsPage(k) ? l.undrawn.says : null, trouble = k.app ? k.trouble : null;
		St.change(l.id, (x) => { x.problem = unread ? { code: "failed", message: `${unread} ${x.version === null ? "It goes up once that works." : x.mark === null ? "They see an empty page until that works." : "They still see it as it was."}` } : trouble ? { code: "failed", message: `It can’t read what it shows: ${trouble.says.replace(/[.\s]+$/, "")}. They still see it as it was.` } : null; }, l.env);
	} catch (e) {
		if (e instanceof Over || St.get(l.id, l.env)?.stopping && !k.stopping) { l.again = true; return 0; }
		l.fails++;
		const h = e instanceof HostError ? e : new HostError("Something went wrong while sending it. capcomd keeps trying.", "failed");
		if (!(e instanceof HostError)) console.error(`sharing ${l.id}: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
		// A page that is up and misses one round is nothing to tell a person about, nor is a new address that isn't known everywhere yet.
		St.change(l.id, (x) => { if (x.stopping) x.problem = { code: h.code, message: `${x.closed ? "Nobody can open it any more, but it couldn’t be removed from Cloudflare yet." : "It couldn’t be taken away yet, so people may still open it."} capcomd keeps trying. ${h.message}` }; else if (l.fails > (isOn(x) ? 1 : x.told && x.version === null ? 4 : 0)) x.problem = { code: h.code, message: `${h.message}${keepsIn(x) ? " Until then, whoever you took off may still get in." : ""}` }; }, l.env);
		return h.code === "limit" ? T.limited : Math.min(T.retry * 2 ** (l.fails - 1), T.most);
	}
	k = now(l);
	return Math.min(k.version === null ? T.quiet : Math.max(l.newsAt + pace(l, k) - Date.now(), 0), drawIn(l, k));
}
/** The record as it is this moment; what was going on ends when it is being taken away. */
function now(l: Loop): St.Kept { const k = St.get(l.id, l.env); if (!k || k.stopping || l.over) throw new Over(); return k; }
const put = (l: Loop, fn: (k: St.Kept) => void) => { St.change(l.id, fn, l.env); };

function pace(l: Loop, k: St.Kept): number {
	const T = with_.times;
	if (!isHere(k)) return T.quiet * Math.max(1, loops.size / 5);
	const busy = [...loops.values()].filter((x) => { const o = x === l ? k : St.get(x.id, x.env); return o && isHere(o); }).length;
	return T.news * Math.max(1, busy / 2);
}

async function admit(l: Loop, k: St.Kept) {
	const asked = whoOf(k), h = await with_.host();
	const worker = (p: Placed | null) => p?.made.find((m) => m.kind === "worker")?.id, was = worker(k.placed);
	const keep = (p: Placed) => put(l, (x) => {
		x.placed = p;
		// Made again over there, it has nothing yet and counts from the start.
		if (was && worker(p) && worker(p) !== was) { x.cursor = 0; x.toldTalks = -1; x.pushed = null; x.mark = null; delete x.app; delete x.data; delete x.copied; }
	});
	// Stopped halfway, whom it lets in isn't known, and is asked for whole again. `k.placed` follows what was changed.
	put(l, (x) => { x.told = null; });
	const made = !(k.told && k.placed);
	const placed = !made ? await h.allow(k.placed!, asked.access, asked.people, l.env, keysOf(l, k.app?.version)).catch((e) => { keep(k.placed!); throw e; })
		: await h.place({ artifactId: l.id, name: Art.get(l.id, l.env)?.name ?? l.id, ...asked, had: k.placed, wrote: keep, keys: keysOf(l, k.app?.version) }, l.env);
	keep(placed);
	put(l, (x) => { x.told = asked; if (made) x.program = edition; if (isOn(x)) x.problem = null; });
}
/** capcomd was updated: the page's program too. It works meanwhile as it did, so a no is tried again later and bothers nobody. */
async function renew(l: Loop, k: St.Kept) {
	if (Date.now() - l.renewedAt < with_.times.limited) return;
	l.renewedAt = Date.now();
	try {
		const placed = await (await with_.host()).place({ artifactId: l.id, name: Art.get(l.id, l.env)?.name ?? l.id, ...whoOf(k), had: k.placed, wrote: (p) => put(l, (x) => { x.placed = p; }), keys: keysOf(l, k.app?.version) }, l.env);
		// Talks it didn't know how to show go out again.
		put(l, (x) => { x.placed = placed; x.program = edition; x.toldTalks = -1; if (x.app) x.app.mark = ""; });
	} catch (e) { if (e instanceof Over) throw e; console.error(`sharing ${l.id}: its program stays as it was: ${String((e as Error)?.message ?? e).slice(0, 300)}`); }
}
const blank = (l: Loop, k: St.Kept, who: St.Who) => ask(l, k, "PUT", "page", { seq: up(l), version: 0, name: "", html: "<!doctype html>", files: [], views: {}, at: new Date().toISOString(), ...who, owner: "" } satisfies PagePush);
async function takeAway(l: Loop, k: St.Kept) {
	if (k.placed) {
		const p = k.placed;
		// Closed first, in one short request: removing it is several, and the first may fail.
		if (p.url && !k.closed) try {
			// An app draws by itself, and is then ahead of what this Mac knew.
			for (let tries = 0, done = false; !done; tries++) {
				try { await blank(l, k, { access: "people", people: [] }); done = true; } catch (e) { if (!(e instanceof Late) || tries > 4) throw e; }
			}
			put(l, (x) => { x.closed = true; });
		} catch (e) {
			if (e instanceof Over) throw e;
			// What follows closes it too. Not before what people write in it is here, all of it: as long as it is open there may be more.
			if (k.data?.moved && await (await with_.host()).there(p, l.env)) throw e instanceof HostError ? e : new HostError("It couldn’t be closed yet.", "away");
		}
		if (k.data?.moved) {
			// What people wrote in it comes back first. Deleted there by hand, the last copy is what is left.
			try { await copy(l, k); } catch (e) { if (await (await with_.host()).there(p, l.env)) throw e instanceof HostError ? e : new HostError("What it keeps couldn’t be fetched yet.", "away"); }
			put(l, (x) => { delete x.data; });
		}
		try { await (await with_.host()).remove(p, l.env); } catch (e) { put(l, (x) => { x.placed = p; }); throw e; }
	}
	St.drop(l.id, l.env);
	await tidy(l.id, l.env).catch(() => {});
}

// ---- Talking to the page over there.

class Late extends Error { constructor(readonly none: boolean) { super("it has a later one"); } }
/** Written down before it is used: after a restart the next one is still higher. */
const up = (l: Loop) => St.change(l.id, (x) => { x.seq++; }, l.env)!.seq;
async function ask<T>(l: Loop, k: St.Kept, method: string, path: string, body?: PagePush | ValuesPush | Beat | TalksPush): Promise<T> {
	const p = k.placed!, away = (why: string) => new HostError(`The shared page can’t be reached right now${why}.`, "away");
	let r: Response, text: string;
	try {
		r = await fetch(new URL(`/_capcomd/${path}`, p.url), {
			method, redirect: "manual", signal: AbortSignal.any([l.stop.signal, AbortSignal.timeout(with_.times.ask)]),
			headers: { "user-agent": "capcomd", authorization: `Bearer ${p.secret}`, ...(p.pass ? { "cf-access-client-id": p.pass.id, "cf-access-client-secret": p.pass.secret } : {}), ...(body ? { "content-type": "application/json" } : {}) },
			...(body ? { body: JSON.stringify(body) } : {}),
		});
		text = await r.text();
	} catch { throw away(""); }
	const j = (() => { try { return JSON.parse(text) as unknown; } catch { return null; } })();
	if (r.status === 409) {
		const last = Number((j as { seq?: unknown } | null)?.seq ?? 0);
		put(l, (x) => { if (last > x.seq) x.seq = last; if (!last) x.mark = null; });
		throw new Late(!last);
	}
	if (r.status === 429) throw new HostError("Your Cloudflare answered as much as its plan allows for now. capcomd tries again soon.", "limit");
	// Just made, it answers for a moment as if it weren't there.
	if (!r.ok || j === null) throw away(` (it answered ${r.status})`);
	return j as T;
}
async function pushPage(l: Loop, d: Drawing & { html: string }) {
	let had: string[] = [];
	await appThere(l, d.n);
	for (let tries = 0; ; tries++) {
		const k = now(l), who = whoOf(k), mark = markOf(d.n, d.views);
		const files = d.files.map(({ data, ...f }) => (had.includes(f.path) ? { ...f, data } : f));
		let r: PushAnswer;
		try { r = await ask<PushAnswer>(l, k, "PUT", "page", { seq: up(l), version: d.n, name: Art.get(l.id, l.env)?.name ?? "", html: d.html, files, views: d.views, at: d.at, ...who, owner: with_.owner(), app: k.app ? { needs: Art.get(l.id, l.env)?.versions.find((v) => v.n === d.n)?.needs ?? [], rules: k.rules ?? {} } : null }); }
		catch (e) { if (e instanceof Late && tries < 4) continue; throw e; }
		if ("missing" in r) { if (tries > 3) throw new HostError("The page’s files didn’t arrive. capcomd keeps trying.", "failed"); had = [...had, ...r.missing]; continue; }
		// Kept as it went: somebody can be taken off later without drawing it again, also after a restart.
		if (l.saved !== d) { St.savePage(l.id, d, l.env); l.saved = d; }
		put(l, (x) => { x.pushed = who; x.version = d.n; x.mark = mark; x.toldRules = rulesOf(k); x.sentAt = d.at; if (isOn(x)) x.problem = null; });
		return;
	}
}
const drawable = (d: Drawing | null): d is Drawing & { html: string } => d?.html != null;
const rulesOf = (k: St.Kept) => JSON.stringify(k.rules ?? {});
/** The same version has to be sent again: for other people, or with other rules. */
const again = (k: St.Kept) => !same(k.pushed, k) || k.mark === null || (!!k.app && (k.toldRules ?? "{}") !== rulesOf(k));
const wantsPage = (k: St.Kept) => k.version !== k.want || again(k);
/** The page to send now: the one they should see, or the one they do while the newer one can't be drawn. */
const pageFor = (l: Loop, k: St.Kept) => (drawable(l.page) && (l.page.n === k.want || (l.page.n === k.version && again(k))) ? l.page : null);
async function sendPage(l: Loop) {
	const f = l.fresh, k = now(l);
	if (!l.page && k.version !== null) l.page = l.saved = St.page(l.id, l.env);
	if (drawable(f)) l.page = f; else if (f?.whole && l.page?.n === f.n) l.page = { ...l.page, at: f.at };
	const page = pageFor(l, k);
	if (wantsPage(k) && page) await pushPage(l, page);
	else if (f && f.n === k.version && k.mark !== null && !k.app) {
		const html = f.html ?? (l.page?.n === f.n ? l.page.html : null);
		try {
			if (markOf(f.n, f.views) === k.mark) { if (f.whole) { await ask(l, k, "POST", "beat", { at: f.at }); put(l, (x) => { x.sentAt = f.at; }); } }
			else if (html !== null) {
				await ask(l, k, "PATCH", "values", { seq: up(l), views: f.views, html, at: f.at });
				if (drawable(f)) { St.savePage(l.id, f, l.env, l.saved?.n === f.n); l.saved = f; }
				put(l, (x) => { x.mark = markOf(f.n, f.views); x.sentAt = f.at; });
			}
		} catch (e) {
			if (!(e instanceof Late)) throw e;
			// It has none (send it all), or a later one than this Mac remembers (say it again, higher).
			l.again = true;
			if (!e.none) return;
		}
	}
	l.fresh = null;
}
/** Draw when it is time, beside everything else: a slow service must not hold up what visitors write. How long until it is. */
function drawIn(l: Loop, k: St.Kept): number {
	const T = with_.times;
	if (l.drawing) return T.most;
	const missing = wantsPage(k) && !pageFor(l, k), stuck = l.undrawn?.n === k.want;
	// Over there it draws itself.
	if (!missing && k.app) return T.most;
	const wait = l.drewAt + (missing ? (stuck ? T.values : 0) : looked(k) || k.version === null ? T.values : T.rare) - Date.now();
	if (wait > 0) return wait;
	// While the newer one can't be drawn, the one they have is looked after too, in turn.
	l.older = missing && stuck && k.version !== null && k.version !== k.want && !k.app && same(k.pushed, k) && !l.older;
	const n = missing && !l.older ? k.want : k.version ?? k.want, whole = missing && !l.older;
	l.drawing = true; l.drewAt = Date.now();
	const undrawn = (says: string) => { l.undrawn = { n, says }; };
	Promise.race([with_.draw(l.id, n, whole ? null : k.mark, l.env), Bun.sleep(T.drawn).then(() => { throw new NotDrawn("What it shows took too long to read."); })])
		.then((d) => { l.fresh = d; if (whole && d.html === null) undrawn("What it shows couldn’t be read."); else if (l.undrawn?.n === n) l.undrawn = null; })
		.catch((e) => { undrawn(e instanceof NotDrawn ? e.message : "The page couldn’t be drawn."); if (!(e instanceof NotDrawn)) console.error(`sharing ${l.id}: ${String((e as Error)?.message ?? e).slice(0, 300)}`); })
		.finally(() => { l.drawing = false; if (!l.over) void next(l); });
	return T.most;
}

// ---- An app runs over there, and what it keeps is there.

/** The keys it may use there: those the person let it, as the people it is shared with were shown. */
function keysFor(l: Loop, n: number | undefined) {
	const a = Art.get(l.id, l.env), k = St.get(l.id, l.env);
	if (!a || !k || n === undefined) return [];
	return K.lent(l.id, a.versions.find((v) => v.n === n)?.needs ?? [], l.env).filter((x) => k.shown.includes(x.id)).map((x) => ({ ...x, change: x.change && k.shown.includes(`${x.id}:change`) }));
}
const keysOf = (l: Loop, n: number | undefined): Lent[] => keysFor(l, n).map(({ mark: _, value, ...x }) => ({ ...x, value: value() }));
/** Its own program is there, this version with what it may use; or isn't, when it needs none. */
async function appThere(l: Loop, n: number) {
	const a = Art.get(l.id, l.env), k = now(l);
	if (!runsThere(a, n)) {
		if (!k.app) return;
		if (k.data?.moved) await copy(l, k);
		const p = now(l).placed!;
		try { await (await with_.host()).app(p, null, l.env); } finally { put(l, (x) => { x.placed = p; }); }
		put(l, (x) => { delete x.app; delete x.data; delete x.copied; delete x.trouble; x.asked = []; });
		return;
	}
	const mark = new Bun.CryptoHasher("sha256").update(JSON.stringify([n, edition, keysFor(l, n).map(({ value: _, ...x }) => x)])).digest("hex");
	if (k.app?.mark !== mark) {
		const out = await with_.outOf(l.id, n, l.env);
		// Written down before it is asked for: stopping finds it, also after this Mac died halfway.
		put(l, (x) => { const made = x.placed!.made; if (!made.some((m) => m.kind === "app")) made.push({ kind: "app", id: null, name: `${x.placed!.worker}-app`, at: new Date().toISOString() }); });
		const p = now(l).placed!;
		try { await (await with_.host()).app(p, { out, version: n, keys: keysOf(l, n) }, l.env); } finally { put(l, (x) => { x.placed = p; }); }
		put(l, (x) => { x.app = { version: n, mark }; });
	}
	if (!now(l).data?.moved) await moveData(l);
}
/** What it kept on this Mac goes along, once. From then on it is kept there (online.ts). */
async function moveData(l: Loop) {
	put(l, (x) => { x.data ??= { seed: crypto.randomUUID(), moved: false }; });
	const k = now(l), from = Art.listsOf(l.id, l.env);
	for (let after: string | null = null, first = true; ; first = false) {
		const d = from.dump(after);
		const r = await askMac<{ had?: true }>(l, k, "PUT", "data", { seed: k.data!.seed, first, last: !d.next, entries: d.entries });
		if (r.had || !d.next) break;
		after = d.next;
	}
	put(l, (x) => { if (x.data?.seed === k.data!.seed) x.data.moved = true; });
}
/** The copy on this Mac, whole or not at all. */
async function copy(l: Loop, k: St.Kept) {
	let entries: Entry[] = [], changed = 0, tries = 0;
	const at = Date.now();
	for (let after: string | null = null; ; ) {
		const d: { changed: number; seeded: string | null; entries: Entry[]; next: string | null } = await askMac(l, k, "GET", `data${after ? `?after=${encodeURIComponent(after)}` : ""}`);
		if (d.seeded !== k.data?.seed) throw new HostError("What it keeps isn’t where it was put.", "failed");
		if (!after) changed = d.changed;
		// Changed while it was read, it is read again: part of it would be from before.
		else if (d.changed !== changed && tries < 4) { tries++; entries = []; after = null; continue; }
		entries.push(...d.entries);
		if (!d.next) break;
		after = d.next;
	}
	const to = Art.listsOf(l.id, l.env);
	to.replace(entries);
	put(l, (x) => { x.copied = { changed, at }; });
}
async function copyBack(l: Loop) {
	const k = now(l);
	if (!k.data?.moved || l.changed === undefined || l.changed === (k.copied?.changed ?? 0) || Date.now() - (k.copied?.at ?? 0) < with_.times.copy) return;
	await copy(l, k).catch((e) => { if (e instanceof Over) throw e; console.error(`sharing ${l.id}: what it keeps wasn't copied: ${String((e as Error)?.message ?? e).slice(0, 300)}`); });
}
async function askMac<T>(l: Loop, k: St.Kept, method: string, path: string, body?: unknown): Promise<T> {
	const a = await askThere(k.placed!, method, path, body, AbortSignal.any([l.stop.signal, AbortSignal.timeout(60_000)])).catch(() => null);
	try { if (a?.status === 200) return JSON.parse(a.text) as T; } catch { /* below */ }
	throw new HostError(`What the app keeps can’t be reached right now${a ? ` (it answered ${a.status})` : ""}.`, "away");
}

// ---- What visitors write. Theirs, whatever it says: it is kept and shown, and nothing here acts on it.

const text = (v: unknown, most: number) => (typeof v === "string" ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, most) : "");
/** One step of the way to a part, as the page's script writes it (visitor.js.txt `whereOf`): nothing that reads as a sentence. */
const STEP = /^(?:[a-z][a-z0-9]{0,15}(?:-[a-z0-9]{1,15}){0,3}(?::nth-of-type\(\d{1,5}\))?|#(?:[\w-]|\\[0-9a-f]{1,6} |\\[^\s\w]){1,60})$/;
const partOf = (p: News["said"][number]["part"]) => (p && typeof p.where === "string" && p.where.length <= 500 && p.where.split(" > ").every((s) => STEP.test(s)) ? { where: p.where, words: text(p.words, 200).replace(/\s+/g, " ") } : null);
async function fetchNews(l: Loop) {
	const k = now(l), n = await ask<News>(l, k, "GET", `news?after=${k.cursor}`);
	l.newsAt = Date.now();
	const picked: Array<{ id: string; text: string; said: St.Said }> = [];
	put(l, (x) => {
		// Fetched again after a stop in the middle, the same news changes nothing.
		const all = [...(n.said ?? []).map((s) => ({ ...s, says: true as const })), ...(n.closed ?? []).map((c) => ({ ...c, closes: true as const })), ...(n.opened ?? []).map((c) => ({ ...c, opens: true as const })), ...(n.picked ?? []).map((c) => ({ ...c, picks: true as const }))].filter((s) => s.cursor > x.cursor).sort((a, b) => a.cursor - b.cursor);
		for (const s of all) {
			const id = String(s.talk).slice(0, 100);
			let t = x.talks.find((y) => y.id === id);
			if ("closes" in s) {
				// With an agent on it, only the person ends it. Said again either way: they see it as it is.
				if (t && t.state !== "working" && t.state !== "asking" && t.state !== "closed") { t.state = "closed"; t.closedBy = text(s.name, 80) || null; moved(t, x); } else x.talked++;
				continue;
			}
			if ("opens" in s) { if (t?.state === "closed") { t.state = restOf(t.messages); t.closedBy = null; moved(t, x); } continue; }
			if ("picks" in s) {
				// Only what the agent offered, and only from whom it was asked: anything else is theirs to read first.
				const email = text(s.email, 200).toLowerCase();
				if (t?.state === "asking" && t.ask?.to?.email === email && t.ask.answers.includes(s.text)) picked.push({ id, text: s.text, said: { from: "visitor", name: text(s.name, 80) || email, email, text: s.text, at: Number.isNaN(Date.parse(s.at)) ? new Date().toISOString() : s.at } });
				else x.talked++;
				continue;
			}
			const at = Number.isNaN(Date.parse(s.at)) ? new Date().toISOString() : s.at;
			if (!t) x.talks.push((t = { id, part: partOf(s.part), state: "new", messages: [], at, changeId: null, agent: null }));
			t.messages.push({ from: "visitor", name: text(s.name, 80) || text(s.email, 200), email: text(s.email, 200).toLowerCase(), text: text(s.text, 4000), at });
			// Their own words are the person's to read first, also in place of an answer.
			if (t.state === "working" || t.state === "asking") t.more = true; else { t.state = "new"; t.closedBy = null; }
			moved(t, x);
		}
		x.cursor = Math.max(x.cursor, Number(n.cursor) || 0, ...all.map((s) => s.cursor));
		if (n.opens > x.opens) x.openedAt = new Date().toISOString();
		x.opens = Number(n.opens) || x.opens;
		for (const p of n.people ?? []) x.seen[String(p.email).toLowerCase()] = p.openedAt;
		if (x.app) { x.trouble = n.app?.trouble ? { code: text(n.app.trouble.code, 40), says: text(n.app.trouble.says, 300) } : null; x.asked = (n.asked ?? []).slice(0, 200).flatMap((a): Asked[] => (typeof a.id === "string" && typeof a.action === "string" && typeof a.email === "string" ? [{ id: a.id.slice(0, 80), email: text(a.email, 200).toLowerCase(), action: text(a.action, 80), input: a.input ?? null, at: text(a.at, 40), ...(typeof a.says === "string" ? { says: text(a.says, 160) } : {}), ...(typeof a.of === "string" ? { of: text(a.of, 500) } : {}), part: partOf(a.part ?? null) }] : [])); }
		x.here = { at: Date.now(), who: (n.people ?? []).filter((p) => p.here).map((p) => String(p.email).toLowerCase()) };
	});
	l.changed = n.app?.changed;
	for (const p of picked) answered(l.id, p.id, p.said, l.env);
}
/** Who can press one of the agent's answers, beside the person: whoever of the visitors wrote last, and is still let in. */
const asker = (t: St.Talk, k: St.Kept) => { const m = t.messages.findLast((m) => m.from === "visitor" && m.email && k.people.includes(m.email)); return m ? { email: m.email!, name: m.name } : null; };
/** The agent's question is answered: it goes on. False when it isn't asking any more. */
export function answered(id: string, talkId: string, said: St.Said | null, env: Env, words = said?.text ?? ""): boolean {
	const t = St.get(id, env)?.talks.find((x) => x.id === talkId);
	if (t?.state !== "asking" || !t.changeId) return false;
	St.change(id, (x) => { const y = x.talks.find((z) => z.id === talkId)!; if (said) y.messages.push(said); y.state = "working"; y.ask = null; delete y.more; moved(y, x); }, env);
	Q.answer(id, t.changeId, words, with_.hand, env);
	return true;
}
/** Where each change that was asked for has got to. */
function follow(l: Loop) {
	// As it is now: a version may have come in since this round began.
	const current = Art.get(l.id, l.env)?.current ?? 0;
	const a = Art.get(l.id, l.env), news: Array<{ talk: string; version: number; says: string }> = [];
	const all = St.get(l.id, l.env)?.talks.some((t) => t.state === "working" || t.state === "asking") ? Q.changes(l.id, l.env, true) : [], versions = a?.versions.map((v) => v.n) ?? [];
	put(l, (x) => {
		for (const t of x.talks) {
			const says = (words: string) => { t.messages.push({ from: "agent", name: t.agent?.name ?? "An agent", text: words, at: new Date().toISOString() }); };
			if (t.state === "asking" && !all.some((y) => y.id === t.changeId && y.state === "asking")) { t.state = "working"; t.ask = null; moved(t, x); }
			if (t.state === "working") {
				const c = all.find((y) => y.id === t.changeId);
				if (!t.made && c?.state === "done") t.made = { says: c.says ?? "It’s in", version: c.version ?? x.want };
				if (!t.made && c?.state === "asking" && c.ask) { says(c.ask.question); t.state = "asking"; t.ask = { answers: c.ask.answers, to: c.ask.answers.length ? asker(t, x) : null }; moved(t, x); continue; }
				if (!t.made && !c) { t.state = restOf(t.messages); delete t.more; moved(t, x); continue; }
				if (!t.made && c?.state === "failed") { says(c.says ? `${c.says}.` : "I couldn’t do it."); t.state = "failed"; delete t.more; moved(t, x); continue; }
				if (!t.made) continue;
				// Done is when they can see it.
				if (x.version !== null && x.version >= t.made.version) {
					const v = t.made.version;
					says(t.made.says); t.state = t.more ? "new" : "done";
					// Found as they wanted it already, nothing changed.
					if (v > (t.asked ?? 0)) news.push({ talk: t.id, version: v, says: t.made.says });
					if (v > (t.asked ?? 0)) (t.changes ??= []).push({ version: v, was: versions.filter((n) => n < v).at(-1) ?? null, at: new Date().toISOString() });
				}
				else if (current < t.made.version) t.state = "new";
				else continue;
				delete t.made; delete t.more; moved(t, x);
			}
		}
		// Done ones stay, to look back at: the last few hundred.
		const over = x.talks.filter((t) => t.state === "closed").sort((a, b) => b.at.localeCompare(a.at)).slice(300);
		if (over.length) x.talks = x.talks.filter((t) => !over.includes(t));
	});
	// Made by somebody else than its agent, which would go on from the page as it remembers it.
	for (const n of news) {
		const v = a?.versions.find((x) => x.n === n.version);
		if (a && v?.quick) void with_.note(v.runId, v.agentId, `The artifact “${a.name}” (${a.id}) was changed on the page itself, for somebody it is shared with: “${n.says.replace(/[“”]/g, "'")}”. It is version ${n.version} now. Read its files again before you change it.`, `talk:${n.talk}:${n.version}`).catch((e) => console.error(`sharing ${l.id}: its agent wasn't told: ${String((e as Error)?.message ?? e).slice(0, 200)}`));
	}
}
/** The latest of it, when it is more than one request may hold (the program takes 1.5 MB). */
function within(talks: SharedTalk[]): SharedTalk[] {
	let room = 1_000_000;
	const out: SharedTalk[] = [];
	for (const t of talks.slice(-900).reverse()) {
		const messages: SharedTalk["messages"] = [];
		room -= Buffer.byteLength(JSON.stringify({ ...t, messages }));
		for (const m of t.messages.slice(-100).reverse()) { room -= Buffer.byteLength(JSON.stringify(m)) + 1; if (room < 0) break; messages.unshift(m); }
		if (!messages.length) break;
		out.unshift({ ...t, messages });
	}
	return out;
}
async function sendTalks(l: Loop) {
	const k = now(l);
	if (k.talked === k.toldTalks) return;
	// The open ones last: they are kept when there is too much. What is being written here has only what was said so far.
	const old = k.talks.filter((t) => t.state === "closed").sort((a, b) => a.at.localeCompare(b.at)).slice(-60);
	const talks = [...old, ...k.talks.filter((t) => t.state !== "closed")].map(({ id, part, state, messages, agent, ask, closedBy }): SharedTalk => ({ id, part, state, messages, agent, ask: ask ?? null, closedBy: closedBy ?? null }));
	await ask(l, k, "PUT", "talks", { talks: within(talks) });
	put(l, (x) => { x.toldTalks = k.talked; });
}

// A page changed, was put back a version or deleted, or a change of it moved on.
const watch: Parameters<typeof A.watching.add>[0] = (id, env) => {
	const k = St.get(id, env);
	if (!k) return;
	const a = Art.get(id, env);
	// Written down now: put back a moment later, it still isn't shared.
	if ((!a?.current || a.deletedAt) && !k.stopping) { St.change(id, (x) => { x.stopping = true; }, env); interrupt(id); }
	void go(id, env);
};
/** Only in the process that looks after what is shared: one that runs an agent makes versions too, and must not start a loop of its own. */
export const begin = () => { A.watching.add(watch); };
