// `capcomd vault` as an agent calls it (src/subagents/rpc.ts). Its token says which run and agent it is, and stops with
// them (src/subagents/token.ts); what that agent may use is read again here for every request.
import { RelayError } from "../core/errors";
import { projectOf, whoIs } from "../artifacts/op";
import guide from "./guide.md.txt" with { type: "text" };
import { prepare, send, type Answer } from "./call";
import * as K from "./keys";
import { begun, change, log, unseal, VaultError } from "./store";

/** Answers of requests that change something, for the same request asked again (its caller lost the first answer). */
const answered = new Map<string, Promise<Answer>>();
export const variable = (id: string) => `${id.toUpperCase().replace(/-/g, "_").replace(/^(?=\d)/, "_")}${/(token|secret|key)$/.test(id) ? "" : "_API_KEY"}`;

export async function vaultOp(runId: string, agentId: string, args: Record<string, any>, request: string): Promise<unknown> {
	const project = await projectOf(runId);
	if (!project && String(args.action ?? "guide") !== "guide") throw new RelayError("usage", "this work has no project, and keys belong to one", "Say so to the person.");
	return vaultFor({ runId, agentId, project: project ?? "", who: () => whoIs(runId, agentId) }, args, request);
}
export async function vaultFor(me: { runId: string; agentId: string; project: string; who: () => Promise<{ name: string; epoch?: number }> }, args: Record<string, any>, request: string): Promise<unknown> {
	const { runId, agentId, project } = me, action = String(args.action ?? "guide");
	if (action === "guide") return { guide };
	const about = { sites: args.sites, does: args.does, readable: args.command === true };
	try {
		if (action === "list") return { keys: K.usable(project).map((k) => ({ name: k.id, does: k.does, sites: k.sites, ...(k.readable ? { command: true, env: variable(k.id) } : {}), ...(k.refusedAt ? { refused: "the service said no to it last time" } : {}) })) };
		if (action === "ask") {
			const r = K.ask({ runId, agentId, project }, { ...about, name: String(args.name ?? ""), why: args.why, again: args.again === true });
			return "allowed" in r ? { allowed: true, key: r.key, hint: "You have it: capcomd vault list." } : { ...r, hint: "The person sees it in the chat with a place for the key. Say in one sentence what you'll do with it, then end your turn: their answer starts your next one." };
		}
		const { name: by, epoch } = await me.who();
		if (action === "save") {
			const k = K.keep({ name: by, runId, agentId }, project, { ...about, name: String(args.name ?? ""), value: String(args.value ?? "") });
			return { saved: k.id, sites: k.sites, hint: "Delete the file it was in." };
		}
		const k = K.find(String(args.name ?? ""), project), id = `${runId} ${agentId} ${request}`;
		const note = (step: "start" | "end", what: string, status?: number) => log({ at: new Date().toISOString(), request: id, step, key: k.id, project, runId, agentId, epoch, by, what, ...(status === undefined ? {} : { status }) });
		const used = (status?: number) => change((f) => { const x = f.keys.find((y) => y.id === k.id); if (!x) return; x.uses++; x.last = { at: new Date().toISOString(), by, runId }; if (status === 401) x.refusedAt ??= x.last.at; else if (status && status < 400) x.refusedAt = null; });
		if (action === "run") {
			if (!k.readable) throw new VaultError(`the ${k.name} key may not be read by a command`, `Use capcomd vault call, or ask: capcomd vault ask ${k.id} --command --why "<which tool, and why>", then end your turn.`);
			const value = unseal(k);
			note("start", `command ${String(args.program ?? "").slice(0, 80)}`);
			used();
			return { env: args.env ? String(args.env) : variable(k.id), value, name: k.name };
		}
		if (action === "call") {
			const r = prepare(args.request ?? {}, k.sites), what = `${r.method} ${r.url.hostname}`, safe = r.method === "GET" || r.method === "HEAD";
			let going = answered.get(id);
			if (!going) {
				// Taken again after a restart: whether the first was done can't be known, so it isn't done twice.
				if (!safe && begun(id)) throw new VaultError("capcomd stopped while this was being sent: it may have been done", "Check at the service before you send it again.");
				const key = unseal(k);
				if (!/^[\x21-\x7e]+$/.test(key)) throw new VaultError(`the ${k.name} key can't go in a request: it has several lines or special characters`, "It is for a command: capcomd vault run.");
				note("start", what);
				going = send(r, key, k.name).then((a) => { note("end", what, a.status); used(a.status); return a; });
				answered.set(id, going);
				going.catch(() => {}).finally(() => setTimeout(() => answered.delete(id), 10 * 60_000).unref());
			}
			const a = await going;
			return a.status === 401 ? { ...a, hint: `The service refused the key. If the request is right: capcomd vault ask ${k.id} --again --why "<what stopped>", then end your turn.` } : a;
		}
	} catch (e) {
		if (e instanceof VaultError) throw new RelayError("usage", e.message, e.hint);
		throw e;
	}
	throw new RelayError("usage", `vault ${action.slice(0, 20)}?`, "guide | list | call | ask | run | save");
}
