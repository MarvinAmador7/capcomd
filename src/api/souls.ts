// Capability profiles.soul: who an agent is and how it works, as one text (src/profiles/soul.ts). GET, PUT and
// POST …/approve /v1/profiles/{name}/soul, what an agent of it reads (GET …/reads), a project's move of its prompts into
// souls (GET, POST /v1/profile-souls), and the soul a thread's agent started with (GET …/agents/{agentId}/soul).
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { z } from "zod";
import { AgentConfigError, agentsFilePath, approvedWords, approveSoul, moveSouls, ProfileWriteError, readProfiles, soulMove, soulView, writeSoul, type ProfileSet, type ResolvedProfile, type SoulWrite } from "../profiles";
import { selfLine, teamOf, teamText } from "../profiles/team";
import type { AgentSoul, ProfileReads, ProfileSoul, SoulMovePlan } from "./contract";
import { profileWrite, sourceFor, type ProfileRefusal, type PersonaEvent } from "./profiles";

type Env = Record<string, string | undefined>;
type Answer<T> = { ok: true; body: T; event?: PersonaEvent | null } | ProfileRefusal;
const no = (status: ProfileRefusal["status"], code: string, message: string, extra: { field?: string; rev?: string } = {}): ProfileRefusal => ({ ok: false, status, code, message, ...extra });

function refusal(e: unknown, rev?: () => string | undefined): ProfileRefusal {
	if (e instanceof AgentConfigError) return no(422, "invalid", e.message);
	if (!(e instanceof ProfileWriteError)) throw e;
	if (e.code === "conflict") { const r = rev?.(); return no(409, "conflict", e.message, r ? { rev: r } : {}); }
	return no(e.code === "not_found" ? 404 : 422, e.code === "not_found" ? "not_found" : "invalid", e.message, e.field ? { field: e.field } : {});
}
const read = (source: Env) => readProfiles(agentsFilePath(source), source);
const find = (set: ProfileSet, name: string): ResolvedProfile => {
	const r = Object.hasOwn(set.profiles, name) ? set.profiles[name]! : undefined;
	if (!r) throw new ProfileWriteError("not_found", `profile "${name}" not found`);
	return r;
};

export async function soulFor(name: string, repo?: string, base: Env = process.env): Promise<Answer<z.infer<typeof ProfileSoul>>> {
	const source = await sourceFor(repo, base);
	try { return { ok: true, body: soulView(find(read(source), name), source) }; } catch (e) { return refusal(e); }
}

const eventOf = (name: string, w: SoulWrite, text: string): PersonaEvent => ({
	entity: `profile:${name}`, text,
	data: { name, version: w.after.version, previousVersion: w.before.version, layer: w.after.persona?.source ?? w.after.source, path: w.file, changes: [{ path: w.after.persona ? "identity.persona" : "prompt.append", from: null, to: null }],
		...(w.after.persona ? { persona: { file: w.after.persona.file, hash: `sha256:${w.after.persona.hash}`, created: w.created } } : {}) },
});

async function change(name: string, repo: string | undefined, base: Env, said: string, act: (path: string, source: Env) => SoulWrite): Promise<Answer<z.infer<typeof ProfileSoul>>> {
	const source = await sourceFor(repo, base), path = agentsFilePath(source);
	try {
		const w = await profileWrite(async () => act(path, source));
		return { ok: true, body: soulView(w.after, source), event: w.changed ? eventOf(name, w, said) : null };
	} catch (e) { return refusal(e, () => { try { return soulView(find(read(source), name), source).rev; } catch { return undefined; } }); }
}
/** Write it: what a client with the configure scope writes is a person's, and approved with it. */
export const updateSoulFor = (name: string, repo: string | undefined, b: { text: string; rev: string }, by: string, base: Env = process.env) =>
	change(name, repo, base, `Profile ${name}'s soul changed.`, (path, source) => writeSoul(name, b.text, { rev: b.rev, by, path, source }));
export const approveSoulFor = (name: string, repo: string | undefined, b: { rev: string }, by: string, base: Env = process.env) =>
	change(name, repo, base, `Profile ${name}'s soul was approved.`, (path, source) => approveSoul(name, { rev: b.rev, by, path, source }));

export async function soulMoveFor(repo?: string, base: Env = process.env): Promise<Answer<z.infer<typeof SoulMovePlan>>> {
	const source = await sourceFor(repo, base);
	try { return { ok: true, body: soulMove({ path: agentsFilePath(source), source }) }; } catch (e) { return refusal(e); }
}
export async function moveSoulsFor(repo: string | undefined, b: { rev: string }, by: string, base: Env = process.env): Promise<Answer<z.infer<typeof SoulMovePlan>>> {
	const source = await sourceFor(repo, base), path = agentsFilePath(source);
	try {
		const m = await profileWrite(async () => moveSouls({ rev: b.rev, by, path, source })), set = read(source);
		const first = m.items[0] ? find(set, m.items[0].name) : null;
		return { ok: true, body: m, event: first ? { entity: `profile:${first.name}`, text: `${m.items.length} profile${m.items.length > 1 ? "s" : ""} got a soul of their own (SOUL.md): ${m.items.map((i) => i.name).join(", ")}.`,
			data: { name: first.name, version: first.version, previousVersion: first.version - 1, layer: first.source, path: first.persona?.path ?? first.path ?? "", changes: [{ path: "identity.persona", from: null, to: null }] } } : null };
	} catch (e) { return refusal(e, () => { try { return soulMove({ path, source }).rev; } catch { return undefined; } }); }
}

// ---- What it reads ----

const MAX = 128 * 1024;
const small = (file: string): string | null => { try { return existsSync(file) && statSync(file).size <= MAX ? readFileSync(file, "utf8") : null; } catch { return null; } };

/** Everything an agent of the profile is given before its task, in the order it reads it. */
export async function readsFor(name: string, repo?: string, base: Env = process.env): Promise<Answer<z.infer<typeof ProfileReads>>> {
	const source = await sourceFor(repo, base);
	try {
		const file = agentsFilePath(source), set = read(source), r = find(set, name), v = soulView(r, source);
		const now = approvedWords(r, source), items: z.infer<typeof ProfileReads>["items"] = [];
		const leads = r.spec.children?.allowSpawn === true, project = repo ? basename(repo) : null;
		const add = (id: string, title: string, by: "you" | "capcomd" | "project", text: string | null | undefined) => { if (text?.trim()) items.push({ id, title, by, text }); };
		const whose = (layer: string | undefined) => (layer === "project" ? "project" as const : "you" as const);
		if (r.spec.systemPrompt) add("system", "System prompt", whose(r.source), r.spec.systemPrompt);
		const soul = now.persona?.text ?? now.spec.appendSystemPrompt;
		add("soul", v.kind === "file" ? v.file ?? "SOUL.md" : "Soul", v.waiting || v.blocked ? "project" : "you", soul);
		if (now.persona) add("prompt", "Prompt", whose(r.source), now.spec.appendSystemPrompt);
		const team = teamOf(set, { project, allowed: leads ? r.spec.children?.allowedChildProfiles ?? [] : [] });
		const { orchestrationSkill, workerSkill } = await import("../subagents/skill");
		add("team", "Team", "capcomd", leads ? teamText(team, { profile: name }) : selfLine(team, name));
		add("rules", "capcomd’s rules", "capcomd", leads
			? orchestrationSkill({ agentId: "agt-…", limits: { budgetShare: 0.5, ...r.spec.children, allowSpawn: true, allowedChildProfiles: r.spec.children?.allowedChildProfiles ?? [] }, budget: {}, mcp: true, goal: null, team: "", root: true, orchestrate: r.spec.toolMode === "orchestrate", wake: r.spec.provider !== "codex" })
			: workerSkill({ mcp: true, jobs: false, team: "" }));
		const root = repo ?? null;
		if (root) for (const f of r.spec.provider === "claude" ? ["CLAUDE.md", "AGENTS.md"] : ["AGENTS.md"]) {
			// Claude Code reads AGENTS.md only where CLAUDE.md brings it in.
			if (f === "AGENTS.md" && r.spec.provider === "claude" && !/^@AGENTS\.md\s*$/m.test(small(join(root, "CLAUDE.md")) ?? "")) continue;
			add(f, f, "project", small(join(root, f)));
		}
		for (const s of r.skills) add(`skill:${s.name}`, s.name, s.source === "project" ? "project" : s.source === "builtin" ? "capcomd" : "you", s.text);
		return { ok: true, body: { items } };
	} catch (e) { return refusal(e); }
}

// ---- The one a thread's agent started with ----

const same = (a: string | null, b: string | null) => (a ?? "").trim() === (b ?? "").trim();
/** `started`: the words the agent was pinned with; what the profile's new agents get now, and whether they differ. */
export async function agentSoulOf(a: { profile: string | null; text: string | null; at: string }, repo?: string, base: Env = process.env): Promise<z.infer<typeof AgentSoul>> {
	let now: string | null = null, known = false;
	try {
		const source = await sourceFor(repo, base), r = a.profile ? read(source).profiles[a.profile] : undefined;
		if (r) { const w = approvedWords(r, source); now = w.persona?.text ?? w.spec.appendSystemPrompt ?? null; known = true; }
	} catch { /* its project isn't here any more: what it started with still shows */ }
	return { text: a.text, at: a.at, now: known ? now : null, changed: known && !same(a.text, now) };
}
