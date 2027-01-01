// Sharing an artifact: what its parts say to each other. A shared page is a picture the Mac draws and sends (its HTML, its
// browser files and what each view returned) to one small program in the person's own Cloudflare. No action, sign-in or key
// goes along. People read it there and may write on a part of it; the Mac fetches what they wrote.

/** Who may open it. people: those named, by a code sent to their email. anyone: whoever has the link; they only look. */
export type Access = "people" | "anyone";
/** awake: this Mac sends fresh values while it is on. always: the host reads by itself (not built yet: refuse it). */
export type Fresh = "awake" | "always";
/** now: a change goes out once it is made and checked. ask: when the person presses Update. */
export type Updates = "now" | "ask";

// ---- The Mac and the program that serves a page: HTTPS under /_capcomd/, `authorization: Bearer <secret>`.

/** PUT /_capcomd/page: everything a visitor gets. Files it already has are named without data. */
export interface PagePush {
	/** Goes up by one with every push: an older one arriving late is refused with 409. */
	seq: number;
	version: number; name: string; html: string;
	/** Under /assets/…, base64. `data` left out: the program answers {missing: [paths]} when it doesn't have that sha256. */
	files: Array<{ path: string; type: string; sha256: string; data?: string }>;
	/** What each view returned, by name: open pages take these without loading again. */
	views: Record<string, unknown>;
	/** When its values were read. The page says so when nothing newer came for STALE_MS. */
	at: string;
	access: Access;
	/** Lower case. Checked by the program too, behind Cloudflare's own sign-in. */
	people: string[];
	/** The person who shares it, as visitors see them. */
	owner: string;
}
export type PushAnswer = { ok: true } | { missing: string[] };
/** PATCH /_capcomd/values: only the values changed. Same `seq` as pushes. */
export interface ValuesPush { seq: number; views: Record<string, unknown>; html: string; at: string }
/** POST /_capcomd/beat {at}: nothing changed, but the Mac is awake and the values are as good as new. */
export interface Beat { at: string }

/** GET /_capcomd/news?after=<cursor>: what happened there since. */
export interface News {
	cursor: number;
	/** Written by visitors, oldest first. `talk`: a new id, or the talk it goes on with. */
	said: Array<{ cursor: number; talk: string; part: Part | null; email: string; name: string; text: string; at: string }>;
	/** Done pressed, and opened again. */
	closed: Array<{ cursor: number; talk: string; name?: string }>;
	opened?: Array<{ cursor: number; talk: string }>;
	/** One of the agent's own answers, pressed by whom its question was passed on to. */
	picked?: Array<{ cursor: number; talk: string; email: string; name: string; text: string; at: string }>;
	/** By email; `here`: had it open in the last 30 seconds. Empty when anyone may open it. */
	people: Array<{ email: string; openedAt: string; here: boolean }>;
	opens: number;
}
/** PUT /_capcomd/talks: every talk as its people should see it now, those done too, replacing what was there. */
export interface TalksPush { talks: SharedTalk[] }
export interface SharedTalk {
	id: string; part: Part | null; state: TalkState;
	messages: Array<{ from: "visitor" | "owner" | "agent"; name: string; email?: string; text: string; at: string }>;
	/** Who is on it, for "Selene is on it", with their face as a small PNG data: URL. */
	agent: { name: string; face: string | null } | null;
	ask: TalkAsk | null;
	/** Who pressed Done, by name. */
	closedBy: string | null;
}
/** What the agent wants to know: its question is the last thing it said. `to`: the visitor who may answer; null: the owner. */
export interface TalkAsk { answers: string[]; to: { email: string; name: string } | null }
export interface Part { /** A CSS selector in the page. */ where: string; /** Its words, to know it by. */ words: string }
/**
 * new: a visitor wrote last. waiting: the owner did. working: an agent is on it. asking: it wants to know something first.
 * done: what it made is in the page. failed: it couldn't. closed: somebody pressed Done; it is kept, and can be opened again.
 */
export type TalkState = "new" | "waiting" | "working" | "asking" | "done" | "failed" | "closed";
/** What a talk is when nobody is on it and it isn't closed: it follows from who spoke last. */
export const restOf = (messages: Array<{ from: "visitor" | "owner" | "agent" }>): TalkState => ({ visitor: "new", owner: "waiting", agent: "done" } as const)[messages.at(-1)?.from ?? "visitor"];

export const STALE_MS = 3 * 60_000;
/** The program's name in an account: every one capcomd made starts with it. */
export const WORKER_PREFIX = "capcomd-";

// ---- Where pages can be put. One built-in: Cloudflare (src/share/cloudflare.ts).

export type HostState = "off" | "needs-signin" | "on";
export interface HostStatus {
	id: "cloudflare"; name: string; state: HostState; account: string | null;
	/** Where to make the key, with everything filled in; where to turn on sign-in when it is off. */
	keyUrl: string; signinUrl: string | null; problem: string | null;
}
/** One thing made in the person's account. Written down before it is asked for, so a crash never leaves one unknown. */
export interface Made { kind: "worker" | "access-app" | "access-policy" | "service-token"; id: string | null; name: string; at: string }
/** What a page has over there. `secret` and `pass` stay on this Mac (<home>/shares, 0600). */
export interface Placed { url: string; worker: string; secret: string; pass: { id: string; secret: string } | null; made: Made[] }
export class HostError extends Error { constructor(message: string, readonly code: "key" | "signin" | "away" | "limit" | "failed") { super(message); } }
export interface ShareHost {
	status(env?: Env): Promise<HostStatus>;
	/** Check a pasted key, then keep it sealed (src/vault/store.ts's way). Throws HostError "key". */
	connect(key: string, env?: Env, inUse?: () => boolean): Promise<HostStatus>;
	/** Look again whether sign-in is on. */
	check(env?: Env): Promise<HostStatus>;
	disconnect(env?: Env): Promise<void>;
	/** Make or bring up to date the program for a page and who may open it. Safe to repeat. `wrote` is called before each thing is made and after. */
	place(o: { artifactId: string; name: string; access: Access; people: string[]; had: Placed | null; wrote: (p: Placed) => void }, env?: Env): Promise<Placed>;
	/** Change who may open it. Going to "people" closes it to everyone else before it returns. */
	allow(p: Placed, access: Access, people: string[], env?: Env): Promise<Placed>;
	/** Take away everything in `made`. What is already gone counts as taken away. */
	remove(p: Placed, env?: Env): Promise<void>;
}
export type Env = Record<string, string | undefined>;
