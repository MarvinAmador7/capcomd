// `capcomd artifact` as an agent calls it (src/subagents/rpc.ts): its answers and refusals, in its own words.
import { join } from "node:path";
import { RelayError } from "../core/errors";
import { client } from "../core/relay";
import { ConnectionError } from "../connections/client";
import { KINDS } from "../connections/store";
import guide from "./guide.md.txt" with { type: "text" };
import * as H from "./host";
import * as A from "./service";
import * as S from "./store";

/** Where a run's artifacts belong: its project's folder. */
export async function projectOf(runId: string): Promise<string | null> {
	const { recentRuns } = await import("../primitives/ops");
	return recentRuns(100_000).find((r) => r.runId === runId)?.repo ?? null;
}
/** Who it is, as the person knows them. */
export async function whoIs(runId: string, agentId: string): Promise<{ name: string; epoch?: number }> {
	const a = await client().scope.getOrCreate([runId]).getAgent({ agentId }).catch(() => null);
	const { teamFor } = await import("../primitives/team"), { called } = await import("../profiles/team");
	const me = a && teamFor(a)?.members.find((m) => m.profile === a.profile);
	return { name: me ? called(me) : a?.profile ?? "agent", ...(a ? { epoch: a.epoch } : {}) };
}
const MOST = 60_000;
/** An answer an agent can take in: what is over it is cut, and says so. */
function fit(v: unknown) { const t = JSON.stringify(v ?? null); return t.length <= MOST ? v : { cut: `${t.length} characters, the first ${MOST} are here: ask for fewer records or fields`, start: t.slice(0, MOST) }; }

export const filesOf = (id: string, n: number): S.SourceFile[] => S.readSource(join(S.versionDir(id, n), "source"));
/** The version each agent last read, or made: a copy from before a person's own changes must not undo them. */
const has = new Map<string, number>();

export async function artifactOp(runId: string, agentId: string, args: Record<string, any>): Promise<unknown> {
	const action = String(args.action ?? "guide");
	if (action === "guide") return { guide };
	const project = await projectOf(runId);
	if (!project) throw new RelayError("usage", "this work has no project to keep an artifact in", "Say so to the person.");
	const mine = (id: unknown) => { const a = S.get(String(id ?? "")); if (!a?.current || a.deletedAt || a.project !== project) throw new RelayError("not_found", `this project has no artifact ${id}`, "capcomd artifact list shows them."); return a; };
	try {
		if (action === "list") return { artifacts: A.all().filter((a) => a.project === project).map(({ id, name, version, kind, changedAt, uses, problem }) => ({ id, name, version, kind, changedAt, uses: uses.map((u) => u.id), problem })), connections: Object.keys(KINDS).map((id) => ({ id, name: KINDS[id]!.name, allowed: A.allowed(id, project) })) };
		if (action === "get") { const a = mine(args.id); has.set(`${agentId} ${a.id}`, a.current); return { id: a.id, name: a.name, version: a.current, files: filesOf(a.id, a.current) }; }
		if (action === "connect") {
			const r = A.ask({ runId, agentId, agent: agentId, project }, String(args.service ?? ""), String(args.why ?? ""));
			return "allowed" in r ? { allowed: true, hint: `Go on: capcomd artifact read ${args.service}` } : { ...r, hint: "The person sees it in the chat with a button. Say in one sentence what you'll make once it's connected, then end your turn: their answer starts your next one." };
		}
		if (action === "read") { const r = await A.readFrom(project, String(args.service ?? ""), args.tool ? String(args.tool) : undefined, args.input); return "tools" in r ? r : { value: fit(r.value) }; }
		const { name: who, epoch } = await whoIs(runId, agentId);
		if (action === "use") { const a = mine(args.id), r = await H.use(a.id, a.current, String(args.name ?? ""), args.input, { kind: "agent", name: who }); if ("error" in r) throw new RelayError("usage", r.error, "capcomd artifact get shows what it has."); return { value: fit(r.value) }; }
		if (action === "make" && args.id) mine(args.id);
		if (action === "make") return await A.make({ runId, agentId, agent: who, project, epoch }, { files: args.files, ...(args.name ? { name: String(args.name) } : {}), ...(args.id ? { id: String(args.id) } : {}), ...(args.note ? { note: String(args.note) } : {}), had: (id) => has.get(`${agentId} ${id}`) ?? 0 });
	} catch (e) {
		if (e instanceof A.ArtifactError) throw new RelayError("usage", e.message, e.hint);
		if (e instanceof ConnectionError) throw new RelayError("usage", e.message, e.code === "signin" ? `Ask the person to sign in again: capcomd artifact connect ${args.service ?? "zoho"} --why "…", then end your turn.` : "Check the tool's input with capcomd artifact read.");
		throw e;
	}
	throw new RelayError("usage", `artifact ${action}?`, "guide | make | get | list | connect | read | use");
}

/** A person's answer to a connection reaches the agent that asked, and starts its next turn. */
export const tell = async (runId: string, agentId: string, body: string, key: string) => { await client().scope.getOrCreate([runId]).sendMessage({ to: agentId, from: "operator", body, key, internal: true }); };

/** A change too big for a quick one goes to whoever made it, as the person's own message in its thread. */
export const hand = async (a: S.Artifact, c: { id: string; part: { where: string; words: string } | null; want: string }) => {
	const v = a.versions.find((x) => x.n === a.current)!, words = (c.part?.words ?? "").replace(/[“”]/g, "'").slice(0, 80) || a.name;
	const on = `on “${words}” in the artifact “${a.name}” (${a.id}${c.part ? `, ${c.part.where}` : ""}): `;
	await client().scope.getOrCreate([v.runId]).sendMessage({ to: v.agentId, from: "operator", body: on + c.want, key: `artifact-change:${c.id}` });
};
