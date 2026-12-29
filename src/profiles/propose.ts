// Profile proposals (capability profiles.propose): an agent can't write a profile, and still can't; it can propose one
// (`capcomd profile propose` and `capcomd_profile_propose` in its machine) with the values PUT /v1/profiles/{name} takes,
// a persona (its SOUL.md) and the profile it extends. The proposal is a question owed to the user, never to an agent
// (src/actors/questions.ts, kind profile). This file is what the profiles side of it does: read and check what the agent
// sent, resolve the profile it would be (as GET /v1/profiles would show it, without writing anything), say what it could
// do beyond its proposer (network, secrets, where it runs, spend, children), and, once the user creates it, write it in
// the place they picked (the project's profiles, or All projects: the user's) and trust its persona and skills in the
// same step, so its proposer can spawn it at once.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { agentSeam } from "../plugins/agents";
import { BUNDLED_PROFILES, agentsFilePath, profileLayers, readProfiles, writeAtomic, type ProfileSet, type ResolvedProfile } from "./load";
import { costTier } from "./describe";
import { decodeFieldValue, fieldSpec, withAvatar } from "./fields";
import { pinnedRuntime, type ProfileRuntime } from "./runtime";
import { starterSoul } from "./soul";
import { trustProfile } from "./trust";
import { NAME, AgentConfigError, type AgentSpec } from "./v1";
import { PROFILE_SCHEMA } from "./v2";
import { addProfileFile, checked, current, profileFileText, ProfileWriteError, type ProfileEdit } from "./write";
import { NEW_PERSONA_FILE, personaTextProblem } from "./persona-edit";
import { userProfilesDir } from "../utils/home";

type Env = Record<string, string | undefined>;
export type ProposalPlace = "project" | "user";

/** What an agent may send in a proposal (characters). */
export const PROPOSAL_LIMITS = { values: 40, value: 2000, persona: 32 * 1024 } as const;

/** What an agent proposed, checked: the profile's name, the one it extends, its values (PUT's encoding), its persona. */
export interface ProposalInput {
  name: string;
  extends: string | null;
  values: Record<string, string | null>;
  persona: string | null;
  place: ProposalPlace | null;
}

/** A proposal that can't be taken as sent: `field` names the part (name, extends, values.<id>, persona, place). */
export class ProposalError extends Error {
  constructor(message: string, readonly field?: string) { super(message); this.name = "ProposalError"; }
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * What an agent sent (the RPC's args) as a proposal, or a ProposalError saying what to fix. `values` is PUT's: a row id
 * (`limits.maxTurns`) to its encoded value (a number in decimal, a toggle "true"/"false", a list as a JSON array of
 * strings). A value the agent sent as a JSON number, boolean or array is encoded for it.
 */
export function parseProposal(v: Record<string, unknown>): ProposalInput {
  const name = String(v.name ?? "").trim();
  if (!name) throw new ProposalError("a proposal needs the profile's name", "name");
  if (!NAME.test(name) || name.length > 64) throw new ProposalError(`name "${name.slice(0, 80)}": lowercase letters, digits, ., _ and -, starting with a letter or digit, at most 64 characters`, "name");
  const ext = v.extends === undefined || v.extends === null || v.extends === "" ? null : String(v.extends).trim();
  if (ext !== null && !NAME.test(ext)) throw new ProposalError(`extends "${ext.slice(0, 80)}" isn't a profile name`, "extends");
  const raw = v.values ?? {};
  if (!isMap(raw)) throw new ProposalError("values: a map of field ids to values ({\"limits.maxTurns\": \"20\"})", "values");
  const values: Record<string, string | null> = {};
  for (const [id, x] of Object.entries(raw)) {
    if (Object.keys(values).length >= PROPOSAL_LIMITS.values) throw new ProposalError(`values: at most ${PROPOSAL_LIMITS.values}`, "values");
    const f = fieldSpec(id);
    if (!f) throw new ProposalError(`values.${id}: not a profile field (limits.maxTurns, harness.model, tools.allowed, sandbox.egress, …)`, `values.${id}`);
    if (f.type === "info") throw new ProposalError(`values.${id}: can't be proposed${id === "extends" ? " (use extends)" : ""}`, `values.${id}`);
    if (x === null) { values[id] = null; continue; }
    const enc = typeof x === "string" ? x : Array.isArray(x) ? JSON.stringify(x.map(String)) : typeof x === "number" || typeof x === "boolean" ? String(x) : null;
    if (enc === null) throw new ProposalError(`values.${id}: a string, number, true/false or a list of strings`, `values.${id}`);
    if (enc.length > PROPOSAL_LIMITS.value) throw new ProposalError(`values.${id}: at most ${PROPOSAL_LIMITS.value} characters`, `values.${id}`);
    const d = decodeFieldValue(f, enc);
    if ("message" in d) throw new ProposalError(`values.${d.message}`, `values.${id}`);
    values[id] = enc;
  }
  const persona = v.persona === undefined || v.persona === null || v.persona === "" ? null : String(v.persona);
  if (persona !== null) {
    const bad = personaTextProblem(persona);
    if (bad) throw new ProposalError(`persona: ${bad.replace(/^text: /, "")}`, "persona");
  }
  const place = v.place === undefined || v.place === null || v.place === "" ? null : v.place === "project" || v.place === "user" ? v.place : (() => { throw new ProposalError(`place: project or user (All projects)`, "place"); })();
  return { name, extends: ext, values, persona, place };
}

/** The edit a proposal's values make on a new profile file (src/profiles/write.ts ProfileEdit). */
export function proposalEdit(p: Pick<ProposalInput, "extends" | "values">): ProfileEdit {
  const edit: ProfileEdit = {};
  if (p.extends) edit.extends = p.extends;
  for (const [id, raw] of Object.entries(p.values)) {
    const f = fieldSpec(id);
    if (!f) throw new ProposalError(`values.${id}: not a profile field`, `values.${id}`);
    // Unset, or the choice that means unset (This Mac's "default"): the file doesn't set it.
    if (raw === null || (f.unsetChoice !== undefined && raw === f.unsetChoice)) continue;
    const d = decodeFieldValue(f, raw);
    if ("message" in d) throw new ProposalError(d.message, `values.${id}`);
    edit[d.key] = d.value;
  }
  return withAvatar(edit);
}

/** The user's agents file (its profiles are All projects'), beside ~/.capcomd/profiles. */
export const userAgentsFile = (source: Env = process.env) => join(dirname(userProfilesDir(source)), "agents.json");

/** Where a proposal can go from a run whose profiles resolve from `agentsFile`: the project (its name), or only All projects. */
export function proposalProject(agentsFile: string, source: Env = process.env): string | null {
  const l = profileLayers(agentsFile, source)[0]!;
  return l.layer === "project" ? basename(dirname(dirname(l.dir))) : null;
}

/** The agents file a place's profiles are written with: the run's own (its project), or the user's. */
const fileFor = (place: ProposalPlace, agentsFile: string, source: Env) => (place === "user" ? userAgentsFile(source) : agentsFile);

/**
 * The profile a proposal would be, resolved as if it were written (nothing is): its file laid over the place's
 * profiles. Throws a ProposalError when it wouldn't resolve (an unknown `extends`, a missing provider, a value the
 * profile can't take), in words the agent can act on. `set`: the profiles it was resolved with.
 */
export function previewProposal(p: ProposalInput, o: { agentsFile?: string; source?: Env; place: ProposalPlace }): { profile: ResolvedProfile; set: ProfileSet } {
  const source = o.source ?? process.env, agentsFile = o.agentsFile ?? agentsFilePath(source);
  const path = fileFor(o.place, agentsFile, source);
  // A name the run already resolves (its project's, the user's, capcomd's) is taken.
  let here: ProfileSet;
  try { here = readProfiles(agentsFile, source); } catch (e) {
    if (e instanceof AgentConfigError) throw new ProposalError(`the run's profiles can't be read: ${e.message}`);
    throw e;
  }
  if (Object.hasOwn(here.profiles, p.name)) throw new ProposalError(`profile "${p.name}" already exists: spawn it, or propose another name`, "name");
  const dir = profileLayers(path, source)[0]!.dir;
  const file = join(dir, `${p.name}.yaml`);
  const edit = proposalEdit(p);
  // A persona needs a profile directory: the preview names one, as the written profile will (its text is checked above).
  const text = profileFileText({ ...applyEdit({ schema: PROFILE_SCHEMA, name: p.name, version: 1 }, edit) });
  let set: ProfileSet;
  try { set = readProfiles(path, source, BUNDLED_PROFILES, new Map([[file, text]])); } catch (e) {
    if (e instanceof AgentConfigError) throw new ProposalError(`the profile wouldn't resolve: ${e.message.replaceAll(file, `${p.name}.yaml`)}`);
    throw e;
  }
  const profile = set.profiles[p.name];
  if (!profile) throw new ProposalError(`the profile wouldn't resolve${o.place === "user" && p.extends && Object.hasOwn(here.profiles, p.extends) && !Object.hasOwn(set.profiles, p.extends) ? `: ${p.extends} is the project's, which a profile for All projects can't extend` : ""}`, "extends");
  return { profile, set };
}

/** The edits laid on a plain manifest (one block deep), as write.ts lays them on a new file. */
function applyEdit(doc: Record<string, unknown>, edit: ProfileEdit): Record<string, unknown> {
  const out = structuredClone(doc);
  for (const [k, v] of Object.entries(edit)) {
    const [a, b] = k.split(".");
    if (b === undefined) { if (v !== null) out[a!] = v; continue; }
    const block = isMap(out[a!]) ? (out[a!] as Record<string, unknown>) : {};
    if (v !== null) block[b] = v;
    out[a!] = block;
  }
  return out;
}

/** One thing a proposed profile could do beyond its proposer, in words the card shows in amber. */
export interface ProposalPower { kind: "network" | "secret" | "place" | "spend" | "children"; text: string }

/** Its proposer, as the comparison needs it: its pinned spec (with its runtime keys), its limits and its budget. */
export interface Proposer { spec: unknown; limits?: { allowSpawn: boolean; maxChildren?: number; allowedChildProfiles: string[] } | null; budget?: { usd?: number } | null }

const HOST = "host";
const placeName = (provider: string | undefined) => (provider === HOST ? "This Mac" : provider ? `the ${provider} sandbox` : null);
const list = (xs: string[], max = 3) => (xs.length > max ? `${xs.slice(0, max).join(", ")} and ${xs.length - max} more` : xs.join(", "));

/**
 * What the proposed profile could do beyond what its proposer has: reach hosts its proposer can't (or any), use a secret
 * it doesn't (an API key, an MCP server's), run somewhere else (This Mac, full access there, another sandbox), spend
 * more (a bigger budget, a pricier model), or spawn agents it can't. Empty when it asks for nothing more.
 */
export function proposalPowers(proposer: Proposer, proposed: { spec: AgentSpec; runtime: ProfileRuntime }): ProposalPower[] {
  const out: ProposalPower[] = [];
  const mine = (isMap(proposer.spec) ? proposer.spec : {}) as Partial<AgentSpec> & Record<string, unknown>;
  const rt = pinnedRuntime(proposer.spec), next = proposed.spec as AgentSpec & Record<string, unknown>;
  // Network: its egress allow-list (unset: any host).
  const egress = Array.isArray(mine.egress) ? (mine.egress as string[]) : null;
  if (egress) {
    if (!next.egress) out.push({ kind: "network", text: "network to any host" });
    else { const extra = next.egress.filter((h) => !egress.includes(h)); if (extra.length) out.push({ kind: "network", text: `network to ${list(extra)}` }); }
  }
  // Secrets: an API key where its proposer has a plan login, an MCP server it doesn't run (its command may carry one).
  if (next.auth === "apikey" && mine.auth !== "apikey") {
    const secret = agentSeam(next.provider)?.describe().secretName;
    out.push({ kind: "secret", text: secret ? `the ${secret} secret` : "an API key" });
  }
  const servers = new Set((rt.mcp ?? []).map((m) => m.name));
  const newServers = (proposed.runtime.mcp ?? []).filter((m) => !servers.has(m.name)).map((m) => m.name);
  if (newServers.length) out.push({ kind: "secret", text: `the ${list(newServers)} MCP server${newServers.length > 1 ? "s" : ""}` });
  // Where it runs: another sandbox (This Mac above all), and full access on This Mac (capability sandbox host, ADR-028).
  const there = proposed.runtime.sandboxProvider;
  if (there && there !== rt.sandboxProvider) out.push({ kind: "place", text: placeName(there)! });
  if (next.hostSandbox === "full" && mine.hostSandbox !== "full") out.push({ kind: "place", text: "full access on This Mac" });
  if (next.sandbox === "danger-full-access" && mine.sandbox !== "danger-full-access") out.push({ kind: "place", text: "full access in its sandbox" });
  // Spend: a budget over its proposer's (or none where its proposer has one), a pricier model.
  const cap = typeof proposer.budget?.usd === "number" ? proposer.budget.usd : typeof mine.maxBudgetUsd === "number" ? mine.maxBudgetUsd : null;
  if (cap !== null) {
    if (next.maxBudgetUsd === undefined) out.push({ kind: "spend", text: "no spending limit" });
    else if (next.maxBudgetUsd > cap) out.push({ kind: "spend", text: `up to $${next.maxBudgetUsd} a run` });
  }
  const rank = { low: 0, medium: 1, high: 2 } as const;
  const a = costTier(typeof mine.model === "string" ? mine.model : null), b = costTier(next.model);
  if (b && (a ? rank[b] > rank[a] : b === "high")) out.push({ kind: "spend", text: `a ${b === "high" ? "high" : "medium"}-cost model` });
  // Children: spawning at all, more at once, profiles its proposer can't spawn.
  const L = proposer.limits ?? null, nc = next.children ?? {};
  if (nc.allowSpawn) {
    if (!L?.allowSpawn) out.push({ kind: "children", text: "spawns agents" });
    else {
      if (nc.maxChildren === undefined && L.maxChildren !== undefined) out.push({ kind: "children", text: "any number of agents at once" });
      else if (nc.maxChildren !== undefined && L.maxChildren !== undefined && nc.maxChildren > L.maxChildren) out.push({ kind: "children", text: `${nc.maxChildren} agents at once` });
      const kids = (nc.allowedChildProfiles ?? []).filter((x) => !L.allowedChildProfiles.includes(x));
      if (kids.length) out.push({ kind: "children", text: `spawns ${list(kids)}` });
    }
  }
  return out;
}

/** What the user changed when they created it: another name, values or persona. */
export interface ProposalChanges { name?: string; values?: Record<string, string | null>; persona?: string | null }

/** The proposal as the user created it: theirs over the agent's, and whether anything differs. */
export function asCreated(p: ProposalInput, c: ProposalChanges | undefined): { input: ProposalInput; edited: boolean } {
  const name = c?.name !== undefined ? c.name.trim() : p.name;
  const values = c?.values !== undefined ? c.values : p.values;
  const persona = c?.persona !== undefined ? (c.persona === null || c.persona === "" ? null : c.persona) : p.persona;
  const input = parseProposal({ name, extends: p.extends, values, persona, place: p.place });
  const same = (x: Record<string, string | null>, y: Record<string, string | null>) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(y).sort());
  return { input, edited: input.name !== p.name || !same(input.values, p.values) || input.persona !== p.persona };
}

/** A created proposal: the profile, where it was written, and what was trusted with it. */
export interface CreatedProfile {
  name: string; place: ProposalPlace; layer: "project" | "user"; file: string; version: number;
  trusted: { skills: string[]; persona: string | null; machine: string[] };
  after: ProfileSet;
}

/**
 * Write a proposed profile where the user picked (`place`): the project's profiles (beside the run's agents file), or
 * the user's (All projects); a new profile file, its persona a SOUL.md beside it (the file then a `<name>/` package).
 * Then trust its persona, its skills and the files that set its machine, as they are now (`by`: the person), so its
 * proposer's spawn of it isn't refused as untrusted. Throws ProfileWriteError (conflict: the name is taken now) or
 * ProposalError.
 */
export function createProposedProfile(p: ProposalInput, o: { place: ProposalPlace; agentsFile: string; source?: Env; by: string }): CreatedProfile {
  const source = o.source ?? process.env;
  if (o.place === "project" && proposalProject(o.agentsFile, source) === null) throw new ProposalError("this run's project has no profiles of its own: create it for All projects", "place");
  // Checked as the run sees its profiles first: a name it resolves is taken, wherever it is.
  previewProposal(p, { agentsFile: o.agentsFile, source, place: o.place });
  const path = fileFor(o.place, o.agentsFile, source);
  // One that says nothing of who it is gets a first soul, the user's to rewrite; one that extends another has that one's.
  const edit = proposalEdit(p), leads = (edit.children as { allowSpawn?: unknown } | undefined)?.allowSpawn === true || edit["children.allowSpawn"] === true;
  const title = edit["identity.title"], called = typeof title === "string" ? title.split(" · ")[0]!.trim() : p.name;
  const soul = p.persona ?? (p.extends || edit["prompt.append"] || edit["prompt.system"] || edit.appendSystemPrompt || edit.systemPrompt ? null : starterSoul(called || p.name, leads));
  p = { ...p, persona: soul };
  const w = p.persona === null ? addProfileFile(p.name, proposalEdit(p), { path, source }) : addPackage(p.name, proposalEdit(p), p.persona, { path, source });
  const after = w.after, file = w.file;
  const r = (o.place === "project" ? current(path, source) : current(o.agentsFile, source)).profiles[p.name] ?? after.profiles[p.name];
  if (!r) throw new ProfileWriteError("invalid", `profile "${p.name}" was written to ${file} but doesn't resolve from the run's profiles`);
  const t = trustProfile(r.skills, r.persona, { by: o.by, env: source, machine: r.machineFiles });
  return {
    name: p.name, place: o.place, layer: o.place, file, version: r.version, after,
    trusted: { skills: t.skills.map((s) => s.name), persona: t.persona?.file ?? null, machine: t.machine.map((m) => m.file) },
  };
}

/**
 * A new profile with a persona: a `<name>/` package in the place's profiles, its profile.yaml (version 1) naming the
 * SOUL.md beside it. Written, then checked as every write is (all the profiles still resolve); taken back if not.
 */
function addPackage(name: string, edit: ProfileEdit, persona: string, o: { path: string; source: Env }): { file: string; after: ProfileSet } {
  const before = current(o.path, o.source);
  if (Object.hasOwn(before.profiles, name)) throw new ProfileWriteError("conflict", `profile "${name}" already exists (${before.profiles[name]!.path ?? "bundled with capcomd"})`);
  const layerDir = profileLayers(o.path, o.source)[0]!.dir, dir = join(layerDir, name);
  for (const f of [dir, ...["yaml", "yml", "json"].map((x) => join(layerDir, `${name}.${x}`))]) if (existsSync(f)) throw new ProfileWriteError("conflict", `${f} already exists`);
  const file = join(dir, "profile.yaml");
  const text = profileFileText(applyEdit({ schema: PROFILE_SCHEMA, name, version: 1, identity: { persona: NEW_PERSONA_FILE } }, edit));
  mkdirSync(dir, { recursive: true });
  try {
    writeAtomic(join(dir, NEW_PERSONA_FILE), persona);
    writeAtomic(file, text);
    return { file, after: checked(o.path, o.source, new Map(), before) };
  } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
}
