// An agent's soul: who it is and how it works, one text whatever file holds it. It is the profile's SOUL.md
// (`identity.persona`, ./persona.ts) or, in a profile not moved yet, its `prompt.append`. A project's files are changed
// by git and by agents, so the words are approved by a person: what they write or approve here is kept
// (<capcomd home>/souls/<sha256>.md, beside trust.json, which no project can write), and once a profile's soul has been
// approved, a change from anywhere else waits while new agents keep the last approved text. A prompt nobody approved yet
// runs as it always did; a SOUL.md nobody approved yet holds its agents back, as before (./trust.ts).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { parse as parseYaml, parseDocument } from "yaml";
import { recordTrust, trustState } from "../install/trust";
import { agentsFilePath, LOOKS_LIKE_FILE, profileLayers, writeAtomic, type ProfileSet, type ResolvedProfile } from "./load";
import { PERSONA_MAX_BYTES, type ProfilePersona } from "./persona";
import { NEW_PERSONA_FILE, personaEditable, personaTextProblem, writePersona } from "./persona-edit";
import { keepSoul, keptSoul } from "./soul-store";
import { PROFILE_TRUST_KIND } from "./trust";
import type { AgentSpec } from "./v1";
import type { ProfileDoc } from "./v2";
import { checked, current, editedManifest, ProfileWriteError } from "./write";

type Env = Record<string, string | undefined>;
const hex = (text: string) => createHash("sha256").update(text).digest("hex");
const PACKAGE = /^profile\.(ya?ml|json)$/;

// ---- What a profile says of its agents ----

const own = (r: ResolvedProfile) => r.applied.findIndex((a) => a.as === "profile");
const appendOf = (r: ResolvedProfile) => r.spec.appendSystemPrompt ?? "";
const layerOf = (r: ResolvedProfile, key: string) => r.applied[r.setBy[key] ?? -1]?.layer;
const realOf = (path: string) => { try { return realpathSync(path); } catch { return path; } };
type Words = "prompt" | "system";
/** Where a profile's prompt text is approved: its project and name, so moving the text to another file isn't a way around. */
function promptPlace(r: ResolvedProfile, words: Words = "prompt"): string | null {
  const path = r.applied[own(r)]?.path;
  if (!path || r.source !== "project") return null;
  return `${realOf(PACKAGE.test(basename(path)) ? dirname(dirname(path)) : dirname(path))}#${r.name}#${words}`;
}
/** What was approved there; approvals made before went by the profile's own file. */
function approvalOf(r: ResolvedProfile, words: Words, text: string, env: Env) {
  const at = promptPlace(r, words)!, hash = `sha256:${hex(text)}`, t = trustState(PROFILE_TRUST_KIND, at, hash, env);
  if (t.entry || words !== "prompt") return t;
  const old = trustState(PROFILE_TRUST_KIND, `${realOf(r.applied[own(r)]!.path!)}#prompt`, hash, env);
  // From now on it goes with the profile, wherever its file moves.
  if (old.entry) recordTrust({ kind: PROFILE_TRUST_KIND, name: `${r.name} ${words}`, dir: at, hash: old.entry.hash, by: old.entry.by }, env);
  return old;
}

type Held = { state: "free" | "unseen" | "approved" | "waiting"; approved: string | null };
function personaHeld(p: ProfilePersona | null, env: Env): Held {
  if (!p || p.source !== "project") return { state: "free", approved: null };
  const t = trustState(PROFILE_TRUST_KIND, p.path, `sha256:${p.hash}`, env);
  if (t.state === "trusted") return { state: "approved", approved: p.text };
  return { state: t.state === "changed" ? "waiting" : "unseen", approved: t.entry ? keptSoul(t.entry.hash, env) : null };
}
/** `system`: the prompt that replaces the agent's own. It is approved with the soul, and waits like it. */
function promptHeld(r: ResolvedProfile, env: Env, words: Words = "prompt"): Held {
  const text = words === "prompt" ? appendOf(r) : r.spec.systemPrompt ?? "";
  // No words, or words the user's own file wrote, need nobody's approval.
  if (!promptPlace(r) || !text || layerOf(r, words === "prompt" ? "prompt.append" : "prompt.system") !== "project") return { state: "free", approved: null };
  const t = approvalOf(r, words, text, env);
  if (t.state === "trusted") return { state: "approved", approved: text };
  // Approved before capcomd looked at system prompts, or without this one shown: it was never read, so it waits.
  if (words === "system" && !t.entry && (approvalOf(r, "prompt", appendOf(r), env).entry || personaHeld(r.persona, env).state !== "free" && personaHeld(r.persona, env).state !== "unseen")) return { state: "waiting", approved: "" };
  return { state: t.state === "changed" ? "waiting" : "unseen", approved: t.entry ? keptSoul(t.entry.hash, env) : null };
}

/**
 * The words an agent of `r` is started with now: the profile's, or, where a change waits, the last approved ones.
 * `problem`: a change waits and the approved text isn't kept (it was approved before capcomd kept them, or removed).
 */
export function approvedWords(r: ResolvedProfile, env: Env = process.env): { spec: AgentSpec; persona: ProfilePersona | null; problem: string | null } {
  let persona = r.persona, spec = r.spec;
  const p = personaHeld(persona, env), a = promptHeld(r, env);
  if (persona && p.state === "approved") keepSoul(persona.text, env);
  if (persona && p.state === "waiting" && p.approved !== null) persona = { ...persona, text: p.approved, hash: hex(p.approved) };
  if (a.state === "waiting") {
    if (a.approved === null) return { spec, persona, problem: `profile ${r.name} can't be spawned: its prompt changed since you approved it, and the approved text isn't kept any more` };
    const { appendSystemPrompt: _, ...rest } = spec;
    spec = a.approved ? { ...rest, appendSystemPrompt: a.approved } : rest;
  }
  const s = promptHeld(r, env, "system");
  if (s.state === "waiting") {
    if (s.approved === null) return { spec, persona, problem: `profile ${r.name} can't be spawned: its system prompt changed since you approved it, and the approved text isn't kept any more` };
    const { systemPrompt: _, ...rest } = spec;
    spec = s.approved ? { ...rest, systemPrompt: s.approved } : rest;
  }
  return { spec, persona, problem: null };
}

/** Approve the profile's words as they are now (`by`: the person's client, or `operator`). */
function approve(r: ResolvedProfile, by: string, env: Env, read = true) {
  if (r.persona?.source === "project") {
    keepSoul(r.persona.text, env);
    recordTrust({ kind: PROFILE_TRUST_KIND, name: r.persona.file, dir: r.persona.path, hash: `sha256:${r.persona.hash}`, by }, env);
  }
  approvePrompt(r, by, env, read);
}
/** `read`: they were shown the system prompt too. Writing the soul isn't that, so one that waits goes on waiting. */
export function approvePrompt(r: ResolvedProfile, by: string, env: Env = process.env, read = true) {
  for (const [words, text] of [["prompt", appendOf(r)], ["system", r.spec.systemPrompt ?? ""]] as const) {
    const at = promptPlace(r, words);
    if (!at) return;
    if (words === "system" && text && !read) continue;
    keepSoul(text, env);
    recordTrust({ kind: PROFILE_TRUST_KIND, name: `${r.name} ${words}`, dir: at, hash: `sha256:${hex(text)}`, by }, env);
  }
}

export interface SoulView {
  /** Where it is: a file of its own (SOUL.md), its profile's `prompt`, or nowhere yet. */
  kind: "file" | "prompt" | "none";
  file: string | null;
  text: string | null;
  /** What it was read at: a write's and an approval's `rev`. */
  rev: string;
  /** The profile whose soul this is, when it isn't its own. */
  from: string | null;
  editable: boolean;
  why: string | null;
  /** A change waits for a person. */
  waiting: boolean;
  /** The system prompt that waits with it: new, or changed since it was approved. */
  system: string | null;
  /** Nothing of it was ever approved, so no agent of it starts. */
  blocked: boolean;
  /** What new agents get while a change waits. */
  approved: string | null;
  /** Prompt text beside its SOUL.md. */
  also: string | null;
  /** A first draft for one that has none. */
  starter: string | null;
}

/** Can its agents not write files? By the tools it lists or refuses. */
const readsOnly = (s: AgentSpec) => (s.disallowedTools ?? []).includes("Edit") || (!!s.allowedTools?.length && !s.allowedTools.some((t) => /^(\*|Edit|Write|\*Edit)$/.test(t)));
/** A first soul: short, true of any agent of its kind, and the user's to rewrite. */
export function starterSoul(name: string, leads: boolean, reads = false): string {
  const does = leads
    ? "Split the goal into outcomes someone can check, hand each to the person it suits, and answer for the whole. Never take a claim for a result: look at the evidence. Bring back decisions that aren't yours."
    : reads ? "You read and judge; you don't change files. Look for what nobody checked, say what you looked at and what you couldn't, and never call something proven when it is only likely."
    : "Make the smallest change that does the job. Say plainly what you did, what you checked and what you're unsure of. Ask when a choice isn't yours.";
  return `You are ${name}, ${leads ? "who leads the work" : "a careful colleague"} on this project.\n\n${does}\n`;
}

const revOf = (r: ResolvedProfile) => `sha256:${hex(JSON.stringify([r.persona?.text ?? null, r.spec.appendSystemPrompt ?? null, ...(r.spec.systemPrompt ? [r.spec.systemPrompt] : [])]))}`;
const titleOf = (r: ResolvedProfile) => { const t = (r.manifest.identity as { title?: unknown } | undefined)?.title; return typeof t === "string" ? t : null; };
const nameOf = (r: ResolvedProfile) => (titleOf(r) ?? r.name).split(" · ")[0]!.trim() || r.name;

export function soulView(r: ResolvedProfile, env: Env = process.env): SoulView {
  const append = r.spec.appendSystemPrompt?.trim() ? r.spec.appendSystemPrompt : null;
  const kind = r.persona ? "file" : append ? "prompt" : "none";
  const by = kind === "none" ? undefined : r.applied[r.setBy[kind === "file" ? "identity.persona" : "prompt.append"] ?? -1];
  const p = personaHeld(r.persona, env), a = promptHeld(r, env), sys = promptHeld(r, env, "system");
  const e = personaEditable(r), at = r.setBy["prompt.append"];
  const after = e.editable && at !== undefined && at > own(r) ? { editable: false, why: `${r.applied[at]!.path ?? "A later file"} sets its prompt after the profile's own file: change it there` } : e;
  return {
    kind, file: kind === "file" ? r.persona!.file : kind === "prompt" ? basename(by?.path ?? "") || null : null,
    text: r.persona?.text ?? append, rev: revOf(r), from: by && by.as === "extends" ? by.name : null, ...after,
    waiting: p.state === "waiting" || a.state === "waiting" || sys.state === "waiting", system: sys.state === "waiting" ? r.spec.systemPrompt! : null, blocked: p.state !== "free" && p.state !== "approved" && p.approved === null,
    approved: kind === "file" ? (p.state === "waiting" ? p.approved : null) : a.state === "waiting" ? a.approved : null,
    also: r.persona ? append : null, starter: kind === "none" ? starterSoul(nameOf(r), r.spec.children?.allowSpawn === true, readsOnly(r.spec)) : null,
  };
}

function known(set: ProfileSet, name: string): ResolvedProfile {
  const r = Object.hasOwn(set.profiles, name) ? set.profiles[name]! : undefined;
  if (!r) throw new ProfileWriteError("not_found", `profile "${name}" not found`);
  return r;
}
const stale = (name: string) => new ProfileWriteError("conflict", `profile "${name}"'s soul changed since it was read: read it again, then retry`);

export interface SoulWrite { changed: boolean; created: boolean; file: string; before: ResolvedProfile; after: ResolvedProfile }

/** Approve what the files say now. */
export function approveSoul(name: string, o: { rev: string; by: string; path?: string; source?: Env }): SoulWrite {
  const source = o.source ?? process.env, r = known(current(o.path ?? agentsFilePath(source), source), name);
  if (revOf(r) !== o.rev) throw stale(name);
  const v = soulView(r, source);
  approve(r, o.by, source);
  return { changed: v.waiting || v.blocked, created: false, file: r.persona?.path ?? r.path ?? "", before: r, after: r };
}

/** The value `prompt.append` is written with in a profile file: its text, or the name of the file that has it. */
const rawAppend = (file: string): unknown => ((parseYaml(readFileSync(file, "utf8")) as ProfileDoc | null)?.prompt as { append?: unknown } | undefined)?.append;

/** `prompt.append: null`, written out: an inherited prompt isn't this profile's any more. */
function withoutInherited(file: string, text: string): string {
  if (file.endsWith(".json")) { const d = JSON.parse(text); d.prompt = { ...(d.prompt ?? {}), append: null }; return JSON.stringify(d, null, 2) + "\n"; }
  const d = parseDocument(text);
  d.setIn(["prompt", "append"], null);
  return String(d);
}

/**
 * Write profile `name`'s soul where it is: its SOUL.md, or its profile file's prompt while it hasn't moved. One it takes
 * from another profile, or none, becomes a SOUL.md of its own. What a person writes here is approved with it.
 */
export function writeSoul(name: string, text: string, o: { rev: string; by: string; path?: string; source?: Env }): SoulWrite {
  const source = o.source ?? process.env, path = o.path ?? agentsFilePath(source);
  const before = current(path, source), r = known(before, name), v = soulView(r, source);
  if (revOf(r) !== o.rev) throw stale(name);
  if (!v.editable) throw new ProfileWriteError("read_only", `profile "${name}"'s soul can't be changed here: ${v.why}`);
  const bad = personaTextProblem(text);
  if (bad) throw new ProfileWriteError("invalid", bad.replace("a persona", "a soul"), "text");
  const file = r.applied[own(r)]!.path!;
  const done = (created: boolean, at: string): SoulWrite => {
    const after = known(current(path, source), name);
    approve(after, o.by, source, false);
    return { changed: true, created, file: at, before: r, after };
  };
  if (v.text === text && !v.from) { approve(r, o.by, source, false); return { changed: v.waiting || v.blocked, created: false, file: r.persona?.path ?? file, before: r, after: r }; }
  if (v.kind === "prompt" && !v.from) {
    const raw = rawAppend(file);
    if (typeof raw === "string" && LOOKS_LIKE_FILE.test(raw)) { const at = join(dirname(file), raw); writeAtomic(at, text); return done(false, at); }
    if (LOOKS_LIKE_FILE.test(text)) throw new ProfileWriteError("invalid", "text: one word ending in .md or .txt would be read as a file's name", "text");
    const m = editedManifest(file, readFileSync(file, "utf8"), { "prompt.append": text });
    checked(path, source, new Map([[file, m.text]]), before);
    writeAtomic(file, m.text);
    return done(false, file);
  }
  const w = writePersona(name, text, { path, source });
  if (w.created && !r.persona && w.after.profiles[name]!.spec.appendSystemPrompt) writeAtomic(w.manifest, withoutInherited(w.manifest, readFileSync(w.manifest, "utf8")));
  return done(w.created, w.file);
}

// ---- Moving a project's prompts into souls ----

export interface SoulMove {
  /** What the plan was made from: the move is refused when a file changed since. */
  rev: string;
  items: Array<{ name: string; title: string | null; text: string; now: { file: string; text: string }; after: Array<{ file: string; text: string }> }>;
  left: Array<{ name: string; why: string }>;
}
type Step = { name: string; from: string; to: string; soul: string; text: string; manifest: string };

/** What an agent reads of its profile, in the order it reads it. */
const words = (r: ResolvedProfile) => [r.persona?.text, r.spec.appendSystemPrompt].filter((t): t is string => !!t?.trim()).map((t) => t.trim()).join("\n\n");

function plan(path: string, source: Env): { set: ProfileSet; steps: Step[]; view: SoulMove } {
  const set = current(path, source), { layer } = profileLayers(path, source)[0]!;
  const left: SoulMove["left"] = [], moving: ResolvedProfile[] = [];
  for (const r of Object.values(set.profiles)) {
    const at = own(r), file = r.applied[at]?.path;
    if (r.source !== layer || !file || !r.spec.appendSystemPrompt?.trim()) continue;
    const mine = r.setBy["prompt.append"] === at;
    // Its parent's words stay its parent's; only one with a soul of its own beside them needs them written in.
    if (!mine && r.setBy["identity.persona"] !== at) continue;
    const no = r.format === "v1" ? { why: "it is an agents.json entry: capcomd profiles migrate makes it a profile file first" } : soulView(r, source);
    if (no.why) left.push({ name: r.name, why: no.why }); else moving.push(r);
  }
  const names = new Set(moving.map((r) => r.name));
  const steps = moving.map((r): Step => {
    const from = r.applied[own(r)]!.path!, single = !PACKAGE.test(basename(from));
    const to = single ? join(dirname(from), r.name, `profile${extname(from)}`) : from;
    const parent = typeof r.manifest.extends === "string" ? set.profiles[r.manifest.extends] : undefined;
    const e = editedManifest(from, readFileSync(from, "utf8"), { "prompt.append": null, "identity.persona": r.setBy["identity.persona"] === own(r) ? r.persona!.file : NEW_PERSONA_FILE });
    return { name: r.name, from, to, soul: join(dirname(to), r.setBy["identity.persona"] === own(r) ? r.persona!.file : NEW_PERSONA_FILE), text: `${words({ ...r, persona: r.setBy["identity.persona"] === own(r) ? r.persona : null })}\n`,
      manifest: parent?.spec.appendSystemPrompt && !names.has(parent.name) ? withoutInherited(to, e.text) : e.text };
  });
  const base = profileLayers(path, source)[0]!.dir, short = (p: string) => (p.startsWith(`${base}/`) ? p.slice(base.length + 1) : p);
  const items = steps.map((s) => ({ name: s.name, title: titleOf(set.profiles[s.name]!), text: s.text, now: { file: short(s.from), text: readFileSync(s.from, "utf8") }, after: [{ file: short(s.soul), text: s.text }, { file: short(s.to), text: s.manifest }] }));
  for (const s of steps) if (Buffer.byteLength(s.text) > PERSONA_MAX_BYTES) throw new ProfileWriteError("invalid", `profile ${s.name}'s words are over the ${PERSONA_MAX_BYTES} bytes a soul may have`);
  return { set, steps, view: { rev: `sha256:${hex(JSON.stringify(items))}`, items, left } };
}

export const soulMove = (o: { path?: string; source?: Env } = {}): SoulMove => { const source = o.source ?? process.env; return plan(o.path ?? agentsFilePath(source), source).view; };

/** Do the move as it was shown. Every profile must read as it did before; if one wouldn't, every file is put back. */
export function moveSouls(o: { rev: string; by: string; path?: string; source?: Env }): SoulMove {
  const source = o.source ?? process.env, path = o.path ?? agentsFilePath(source);
  const { set, steps, view } = plan(path, source);
  if (view.rev !== o.rev) throw new ProfileWriteError("conflict", "a profile changed since the move was shown: look at it again, then retry");
  for (const s of steps) {
    if (s.from !== s.to && existsSync(s.to)) throw new ProfileWriteError("conflict", `${s.to} already exists beside ${s.from}: keep one`);
    if (existsSync(s.soul) && set.profiles[s.name]!.persona?.path !== s.soul) throw new ProfileWriteError("conflict", `${s.soul} already exists and ${s.name} doesn't name it: move or remove it first`);
  }
  const undo: Array<() => void> = [];
  let after: ProfileSet;
  try {
    for (const s of steps) {
      const old = readFileSync(s.from, "utf8"), soulWas = existsSync(s.soul) ? readFileSync(s.soul, "utf8") : null, made = !existsSync(dirname(s.to));
      mkdirSync(dirname(s.to), { recursive: true });
      undo.unshift(() => {
        if (soulWas === null) rmSync(s.soul, { force: true }); else writeAtomic(s.soul, soulWas);
        if (s.from !== s.to) rmSync(s.to, { force: true });
        writeAtomic(s.from, old);
        if (made) try { rmdirSync(dirname(s.to)); } catch { /* something else is in it */ }
      });
      if (s.from !== s.to) renameSync(s.from, s.to);
      writeAtomic(s.soul, s.text);
      writeAtomic(s.to, s.manifest);
    }
    after = current(path, source);
    const other = Object.keys(set.profiles).filter((n) => !after.profiles[n] || words(after.profiles[n]!) !== words(set.profiles[n]!));
    if (other.length) throw new ProfileWriteError("invalid", `the move would change what ${other.join(", ")} read${other.length > 1 ? "" : "s"}, so nothing was moved`);
  } catch (e) { for (const f of undo) f(); throw e; }
  for (const s of steps) approve(after.profiles[s.name]!, o.by, source, false);
  return view;
}

