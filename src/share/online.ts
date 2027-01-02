// An app that is shared runs where it is shared, and so does what it keeps: from then on this Mac reads and writes it there
// too, and has a copy. Which apps those are, and the way to what they keep.
import { userInfo } from "node:os";
import * as Art from "../artifacts/store";
import { KINDS } from "../connections/store";
import * as St from "./store";
import type { Env, Placed } from "./types";

/** It runs there by itself. One that signs in to a service can't yet: its sign-in lives on this Mac, which sends what it shows. */
export function runsThere(a: Art.Artifact | null, n: number): boolean {
	const v = a?.versions.find((x) => x.n === n);
	return v?.kind === "app" && !v.needs.some((x) => Object.hasOwn(KINDS, x));
}
const first = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
let owner: string | undefined;
/** The person, as the people they share with see them: the name this Mac has for them. */
export const person = (): string => (owner ??= first((process.platform === "darwin" ? Bun.spawnSync(["/usr/bin/id", "-F"]).stdout.toString().trim() : "") || userInfo().username));
export class Away extends Error { readonly code = "away"; }
/** One request to the program over there, as this Mac. */
export async function askThere(p: Placed, method: string, path: string, body?: unknown, signal: AbortSignal = AbortSignal.timeout(30_000)): Promise<{ status: number; text: string }> {
	const r = await fetch(new URL(`/_capcomd/${path}`, p.url), {
		method, redirect: "manual", signal,
		headers: { "user-agent": "capcomd", authorization: `Bearer ${p.secret}`, ...(p.pass ? { "cf-access-client-id": p.pass.id, "cf-access-client-secret": p.pass.secret } : {}), ...(body ? { "content-type": "application/json" } : {}) },
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	return { status: r.status, text: await r.text() };
}
/** What an app keeps, when that is online: null while it is on this Mac. */
export function dataThere(id: string, env: Env = process.env): null | ((method: string, args: unknown[]) => Promise<unknown>) {
	const k = St.get(id, env);
	if (!k?.data || !k.placed) return null;
	// Until all of it is there, nothing may change here: it would be left behind.
	if (!k.data.moved) return k.stopping ? null : async () => { throw new Away("What it keeps is moving to where it’s shared. Try again in a moment."); };
	if (k.stopping) return async () => { throw new Away("What it keeps is on its way back to this Mac. Try again in a moment."); };
	return async (method, args) => {
		const a = await askThere(k.placed!, "POST", "door", { method, args }).catch(() => null);
		let j: { value?: unknown; error?: string; code?: string } | null = null;
		try { j = JSON.parse(a!.text); } catch { /* below */ }
		if (a?.status === 400 && j?.error) throw Object.assign(new Error(j.error), { code: j.code });
		if (a?.status !== 200 || !j) throw new Away("What it keeps is online, and can’t be reached right now.");
		return j.value;
	};
}
