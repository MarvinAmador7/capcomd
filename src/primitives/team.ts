// A run's team, live (src/profiles/team.ts): the profiles its project has now, and what each is doing in this run.
import { basename, dirname } from "node:path";
import { credentialReady } from "../agents/run-driver";
import type { ScopeAgent } from "../actors/scope";
import { agentsFilePath, readProfiles } from "../profiles/load";
import { called, teamNews, teamOf, type Team } from "../profiles/team";
import { fence } from "../subagents/results";
import { agentActivity } from "../api/describe";
import { TERMINAL_AGENT } from "./policy";

const known = (agentId: string) => `_team/${agentId}`;
const scopeOf = async (runId: string) => (await import("../core/relay")).client().scope.getOrCreate([runId]);

/** The project's folder name, when its profiles are its own (`<project>/.capcomd/agents.json`). */
function projectName(file: string): string | null {
  const at = dirname(file);
  return basename(at) === ".capcomd" && !!dirname(at) ? basename(dirname(at)) || null : null;
}

/** The team as `a` sees it; null when its profiles can't be read (the spawn that needs one says why). */
export function teamFor(a: Pick<ScopeAgent, "limits">): Team | null {
  try {
    const file = agentsFilePath();
    return teamOf(readProfiles(file), { project: projectName(file), allowed: a.limits.allowSpawn ? a.limits.allowedChildProfiles : [] });
  } catch { return null; }
}

/** What the leader was told, for what to say when it changes. */
export async function rememberTeam(runId: string, agentId: string, team: Team): Promise<void> {
  await (await import("./state")).kvWrite(runId, { k: known(agentId), value: team, writer: "operator" });
}

/**
 * `a` with whom its profile lets it bring in now: the run's own planner follows its profile while the thread runs, so a
 * profile added to the project (and to its list) is usable at once. Not one started with a narrower list than its
 * profile's, nor a lead under it, which keeps what it was given.
 */
export async function followed(runId: string, a: ScopeAgent): Promise<ScopeAgent> {
  if (a.parent || !a.limits.allowSpawn || !a.profile) return a;
  const pinned = (a.spec as { children?: { allowedChildProfiles?: string[] } } | null)?.children?.allowedChildProfiles;
  const now = (() => { try { return readProfiles(agentsFilePath()).agents[a.profile!]?.children?.allowedChildProfiles; } catch { return undefined; } })();
  if (!pinned || !now || (pinned.length === now.length && pinned.every((p) => now.includes(p)))) return a;
  const r = await (await scopeOf(runId)).followProfile({ agentId: a.agentId, was: pinned, now }).catch(() => null);
  return r?.allowed ? { ...a, limits: { ...a.limits, allowedChildProfiles: r.allowed } } : a;
}

/** What changed in a leader's team since it was last told, for its next turn: a conversation keeps the instructions it
 *  started with, so this is how it hears of someone new. */
export async function newsFor(runId: string, agent: ScopeAgent): Promise<string | null> {
  if (!agent.limits.allowSpawn) return null;
  const a = await followed(runId, agent);
  const team = teamFor(a);
  if (!team) return null;
  const was = (await (await scopeOf(runId)).kvGet({ k: known(a.agentId) }).catch(() => null))?.value as Team | undefined;
  if (was && JSON.stringify(was) === JSON.stringify(team)) return null;
  await rememberTeam(runId, a.agentId, team).catch(() => {});
  return was ? teamNews(was, team) : null;
}

/** Whom `me` means by a name or a profile (`@Nova`, `nova`): someone brought in by the same leader; null for anything else. */
export async function teammate(runId: string, me: ScopeAgent, said: string): Promise<{ agentId: string; name: string } | null> {
  const word = said.replace(/^@/, "").trim().toLowerCase();
  if (!me.parent || !word || word === "parent") return null;
  const mates = ((await (await scopeOf(runId)).listAgents({})) as ScopeAgent[]).filter((a) => a.parent === me.parent && a.agentId !== me.agentId && !(a.contract as { review?: unknown } | null)?.review);
  const team = teamFor(me);
  const named = (a: ScopeAgent) => team?.members.find((m) => m.profile === a.profile);
  const hits = mates.filter((a) => a.agentId === said || a.profile === word || named(a)?.name?.toLowerCase() === word);
  const one = hits.find((a) => !TERMINAL_AGENT.has(a.status)) ?? hits.at(-1);
  if (!one) return null;
  const m = named(one);
  return { agentId: one.agentId, name: m ? called(m) : one.agentId };
}

/** `capcomd team`: everyone, and what each is on among the agents the caller may see. */
export async function teamNow(runId: string, agent: ScopeAgent, visible: ScopeAgent[]) {
  const me = await followed(runId, agent);
  const team = teamFor(me);
  const [{ agentSandboxEnv }, { runReviewer }, { shownTitle }] = await Promise.all([import("../providers/run-sandbox"), import("./ops"), import("./agent-title")]);
  const [source, reviewer] = await Promise.all([agentSandboxEnv(runId, null), runReviewer(runId)]);
  const specs = (() => { try { return readProfiles(agentsFilePath()).agents; } catch { return {}; } })();
  const names = new Map(visible.map((a) => [a.agentId, team?.members.find((m) => m.profile === a.profile)]));
  const nameOf = (id: string | null | undefined) => { const m = id ? names.get(id) : undefined; return m ? called(m) : null; };
  const doing = (a: ScopeAgent) => (TERMINAL_AGENT.has(a.status) ? null : agentActivity(a.activity as never, a.status)?.text);
  const on = (a: ScopeAgent) => ({
    agentId: a.agentId, on: shownTitle(a.titleState, a.task).title, status: a.status,
    ...(a.parent && a.parent !== me.agentId ? { broughtInBy: nameOf(a.parent) ?? a.parent } : {}),
    ...(doing(a) ? { doing: doing(a) } : {}),
    ...(a.asked ? { asks: fence(a.agentId, a.asked.question) } : {}),
    ...(a.status === "running" && a.notice ? { stuck: fence(a.agentId, String(a.notice.detail)) } : {}),
    ...(TERMINAL_AGENT.has(a.status) && a.result ? { result: fence(a.agentId, String(a.result.summary ?? a.result.error ?? "").slice(0, 400)) } : {}),
  });
  const members = (team?.members ?? []).map((m) => {
    const work = visible.filter((a) => a.profile === m.profile);
    const live = work.filter((a) => !TERMINAL_AGENT.has(a.status));
    const spec = specs[m.profile];
    const ready = spec ? credentialReady(spec.provider, spec.auth, source) : { ready: false, reason: "its profile can't be read" };
    return {
      ...m, ...(m.profile === me.profile ? { you: true } : {}), ...(m.profile === reviewer ? { reviewsEveryChange: true } : {}),
      state: live.some((a) => a.asked) ? "asks a question" : live.some((a) => a.notice) ? "stuck" : live.length ? "working" : "free",
      ready: ready.ready, ...(ready.ready ? {} : { why: ready.reason }), ...(work.length ? { work: work.slice(-20).map(on) } : {}),
    };
  });
  return { project: team?.project ?? null, you: nameOf(me.agentId) ?? me.profile, lead: nameOf(me.parent), members };
}
