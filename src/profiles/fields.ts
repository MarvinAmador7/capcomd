// A profile as the rows a client renders and edits (ADR-024 §3 "UI surfaces", §7 step 6): GET /v1/profiles/{name}
// serves them and PUT /v1/profiles/{name} takes their values, typed like a place's settings rows (ADR-021: `type`,
// `label`, `value`, `display`, `choices`, `editable`, `source`), so a new block shows up without an app release. Every
// value is a string in one encoding both ways (a list is a JSON array). Labels, help and `display` are written here,
// except for the free text a profile's file holds (`description`, `identity.title`, a value outside the catalog). No
// prompt text is ever served: a prompt row says only whether it is set.
import { catalog, findSkill } from "../agents/skill-catalog";
import { REDACTED, Redactor, SECRET_KEY, withoutUrlCredentials } from "../agents/redact";
import { agentSeams } from "../plugins/agents";
import { facePartsProblem } from "./face";
import { defaultModel, defaultModelNote, profileValues } from "./describe";
import type { ResolvedProfile } from "./load";
import { providerEfforts } from "./v1";
import { v1Field } from "./write";

/** How a row is rendered and what PUT takes for it. A client renders a type it doesn't know as a read-only `info` row. */
export type FieldType = "choice" | "toggle" | "number" | "text" | "list" | "info";
export interface ProfileField {
  /** The value's v2 path (`limits.maxTurns`): what PUT's `values` names it by. */
  id: string;
  type: FieldType;
  label: string;
  help: string | null;
  /** The value as PUT takes it (a number in decimal, a toggle "true"/"false", a list as a JSON array of strings);
   *  null when unset, and for a prompt and a row outside the catalog. */
  value: string | null;
  /** The value as a short sentence: what the row shows. */
  display: string;
  choices: Array<{ value: string; label: string }>;
  /** Which file sets it: unset (none), inherited (a profile it extends), profile (its own file), override (an override.yaml laid over it). */
  source: "unset" | "inherited" | "profile" | "override";
  /** The index of that file in the profile's `applied`; null when unset. */
  from: number | null;
  /** PUT can change it: a catalog row whose value the profile's own file can hold and no later file sets. */
  editable: boolean;
  /** The text is the profile file's own, not capcomd's (`description`, `identity.title`, a row outside the catalog). */
  untrusted: boolean;
}

type Unit = "turns" | "usd" | "ms" | "count" | "share" | "repeats";
export interface ProfileFieldSpec {
  id: string; type: FieldType; label: string; help?: string; unit?: Unit;
  /** What unset means, as `display` says it (for the profile, when it depends on it). */
  unset: string | ((p: ResolvedProfile) => string);
  choices?: (p: ResolvedProfile) => Array<{ value: string; label: string }>;
  untrusted?: boolean;
  /** A prompt: its text is never served. */
  prompt?: boolean;
  /** A choice that means unset: PUT of it removes the value, and an unset row shows that choice's label. */
  unsetChoice?: string;
  /** A choice row with no choices for this profile: it doesn't apply, and says so. */
  noChoices?: string;
}

const minutes = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000} min` : ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The rows of a profile's bot face (capability profiles.avatar), written together as the `identity.avatar` block: the
 *  seed it is drawn from, and the parts chosen for it by hand. */
export const AVATAR_SEED = "identity.avatar.seed", AVATAR_PARTS = "identity.avatar.parts";

/** The rows, in the order a details screen shows them. */
export const PROFILE_FIELDS: readonly ProfileFieldSpec[] = [
  { id: "identity.title", type: "text", label: "Title", help: "What the app calls it; its name when unset", unset: "Its name", untrusted: true },
  { id: "identity.avatar.seed", type: "text", label: "Bot", help: "Any text: its agents' bot face is drawn from it, so they all look the same; unset: each agent's own", unset: "Each agent's own", untrusted: true },
  { id: "identity.avatar.parts", type: "text", label: "Bot parts", help: "The parts chosen for its face, as a JSON object ({\"eyes\":\"happy\"}); any it doesn't name are drawn from the seed", unset: "Drawn from the seed", untrusted: true },
  { id: "description", type: "text", label: "Description", help: "What it is for, in your words: a planner reads it when it picks a profile", unset: "None", untrusted: true },
  { id: "tags", type: "list", label: "Tags", help: "Lowercase words a planner matches on (review, security)", unset: "None" },
  { id: "extends", type: "info", label: "Extends", help: "The profile it is laid over; change it in its file", unset: "Nothing" },
  { id: "harness.provider", type: "choice", label: "Agent", unset: "Not set", choices: () => agentSeams().map((p) => ({ value: p.describe().name, label: p.describe().label })) },
  { id: "harness.auth", type: "choice", label: "Login", help: "Exactly one: a plan login (capcomd auth login) or an API key", unset: "Not set", choices: () => [{ value: "subscription", label: "Plan login" }, { value: "apikey", label: "API key" }] },
  // Any id the CLI takes; the choices offer the model capcomd runs when it is unset, where capcomd picks one (fx's).
  { id: "harness.model", type: "text", label: "Model", unset: (p) => { const d = defaultModel(p.spec); return d ? `${d.name} (${defaultModelNote(d)})` : "The agent's default"; }, choices: (p) => { const d = defaultModel(p.spec); return d ? [{ value: d.id, label: d.name }] : []; } },
  // ADR-028 §4: how its agents run on This Mac only (its own key, harness.hostSandbox: VMs never read it). Unset is the
  // Default choice: the user's setting (Settings › This Mac › Agent permissions).
  { id: "harness.hostSandbox", type: "choice", label: "On This Mac", unset: "Default", unsetChoice: "default",
    help: "Only on This Mac (VMs are unchanged). Agent's sandbox: Codex workspace-write, Claude Code acceptEdits in its sandbox. Full access: the agent runs as you with no sandbox; Codex's sandbox can't use the iOS Simulator, so pick it for Codex agents that must run simulator tests. Default: your setting in Settings › This Mac. fx has no sandbox of its own and always runs with full access",
    choices: (p) => (p.spec.provider === "fx" ? [] : [{ value: "default", label: `Default (${hostDefaultLabel()})` }, { value: "agent", label: "Agent's sandbox" }, { value: "full", label: "Full access" }]),
    noChoices: "Doesn't apply: fx always runs with full access" },
  { id: "harness.effort", type: "choice", label: "Effort", unset: "The agent's default", choices: (p) => providerEfforts(p.spec.provider).map((e) => ({ value: e, label: capital(e) })) },
  { id: "tools.mode", type: "choice", label: "Works by", help: "Orchestrating needs it to be allowed to spawn agents", unset: "Executing", choices: () => [{ value: "execute", label: "Executing: edits and runs code" }, { value: "orchestrate", label: "Orchestrating: sees everything, runs nothing" }] },
  { id: "tools.allowed", type: "list", label: "Allowed tools", help: "The agent CLI's tools it may use (Read, \"Bash(git diff:*)\", Web*); * or unset: every tool", unset: "The agent's own" },
  { id: "tools.disallowed", type: "list", label: "Denied tools", help: "Taken away even when allowed (Edit, Web*)", unset: "None" },
  { id: "prompt.system", type: "info", label: "System prompt", help: "Replaces the agent's system prompt; change it in the profile's file", unset: "The agent's own", prompt: true },
  { id: "prompt.append", type: "info", label: "Added to the prompt", help: "Change it in the profile's file", unset: "Nothing", prompt: true },
  { id: "limits.maxTurns", type: "number", label: "Turns", unit: "turns", unset: "No limit" },
  { id: "limits.maxBudgetUsd", type: "number", label: "Budget", unit: "usd", help: "In US dollars", unset: "No limit" },
  { id: "limits.timeoutMs", type: "number", label: "Time limit", unit: "ms", help: "In milliseconds", unset: "No limit" },
  { id: "limits.idleAfterMs", type: "number", label: "Stopped when silent for", unit: "ms", help: "In milliseconds: no output from the agent for this long", unset: "30 min" },
  { id: "limits.stuckRepeats", type: "number", label: "Stuck after", unit: "repeats", help: "The same step this many times in a row", unset: "capcomd's default" },
  { id: "limits.noChangeAfterMs", type: "number", label: "Spinning after", unit: "ms", help: "In milliseconds: working with no change to its files for this long", unset: "Off" },
  { id: "sandbox.egress", type: "list", label: "Network", help: "The hosts it may reach (github.com); unset: any", unset: "Open" },
  { id: "sandbox.codex", type: "choice", label: "Codex sandbox", help: "Codex only", unset: "Codex's default", choices: () => [{ value: "read-only", label: "Read only" }, { value: "workspace-write", label: "Writes its workspace" }, { value: "danger-full-access", label: "Full access" }] },
  { id: "lifecycle.checkpointEveryMs", type: "number", label: "Saves its work every", unit: "ms", help: "In milliseconds", unset: "10 min" },
  { id: "permissions.report", type: "toggle", label: "May answer with a report", help: "Spawned with report: read-only, its result is its final message", unset: "Yes" },
  { id: "children.allowSpawn", type: "toggle", label: "May spawn agents", unset: "No" },
  { id: "skills", type: "list", label: "Always uses", help: "Skills it starts every task with: ids from `capcomd skills`", unset: "None" },
  { id: "children.allowedChildProfiles", type: "list", label: "Profiles it may spawn", unset: "None" },
  { id: "children.maxChildren", type: "number", label: "Agents at once", unit: "count", unset: "No limit" },
  { id: "children.maxDepth", type: "number", label: "Levels below it", unit: "count", unset: "No limit" },
  { id: "children.maxTotalDescendants", type: "number", label: "Agents in all", unit: "count", unset: "No limit" },
  { id: "children.budgetShare", type: "number", label: "Budget share per agent", unit: "share", help: "Of its own budget, from 0 to 1", unset: "All of it" },
  { id: "jobs.foregroundMs", type: "number", label: "A job's wait for its result", unit: "ms", help: "In milliseconds", unset: "capcomd's default" },
  { id: "jobs.max", type: "number", label: "Jobs at once", unit: "count", unset: "capcomd's default" },
  { id: "jobs.afterTurnMs", type: "number", label: "A job's time limit", unit: "ms", help: "In milliseconds, counted from the agent's last step", unset: "capcomd's default" },
];
const BY_ID = new Map(PROFILE_FIELDS.map((f) => [f.id, f]));
/** Lists of named things a row outside the catalog shows by their names only. */
const BY_NAME = new Set(["tools.mcp", "context.providers"]);
/** Said by the profile's summary row, not as a field; `identity.avatar` is its seed's and its parts' rows. */
const NOT_A_ROW = new Set(["name", "version", "default", "identity.avatar"]);

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A value by its row id: `block.key`, or `identity.avatar.seed` one level further down. */
const get = (doc: Record<string, unknown>, path: string): unknown => {
  let v: unknown = doc;
  for (const k of path.split(".")) v = isMap(v) ? v[k] : undefined;
  return v;
};
/** The SetBy key of a row: a value is recorded by its block and key (`identity.avatar` for identity.avatar.seed). */
const setByKey = (id: string) => id.split(".").slice(0, 2).join(".");

/** A value as a row shows it. */
function displayOf(f: ProfileFieldSpec, v: unknown, choices: ProfileField["choices"], unset: string): string {
  if (v === undefined || v === null) return unset;
  if (f.id === AVATAR_PARTS) return "Chosen part by part";
  if (f.prompt) return `Set (${String(v).length} characters)`;
  if (f.type === "toggle") return v ? "Yes" : "No";
  if (f.type === "choice") return choices.find((c) => c.value === v)?.label ?? String(v);
  if (f.type === "list") return Array.isArray(v) && v.length ? v.join(", ") : "None";
  if (typeof v === "number") {
    switch (f.unit) {
      case "turns": return `${v} turns`;
      case "usd": return `$${v}`;
      case "ms": return minutes(v);
      case "share": return `${Math.round(v * 100)}%`;
      case "repeats": return `${v} repeats`;
      default: return String(v);
    }
  }
  return String(v);
}

/** A value in the rows' encoding (PUT's): null for unset and for a prompt. */
function encode(f: ProfileFieldSpec, v: unknown): string | null {
  if (v === undefined || v === null || f.prompt) return null;
  if (f.id === "skills") return JSON.stringify((v as unknown[]).map(skillId));
  if (f.type === "list") return JSON.stringify(v);
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** A value outside the catalog, shown as the file has it: one line, at most 80 characters. */
/**
 * A value of the file as a reading client may see it: the token shapes the redactor knows taken out, a value under a
 * key named like a secret (`password`, `apiKey`, `token`, …; the row's own last key too) replaced whole, and a URL's
 * credentials (its `user:password@`, a query parameter named like one: redact.ts withoutUrlCredentials, as
 * describe.ts profileFacts shows `sharing.source`). It is still text from the file: a secret with no such shape or key shows.
 */
function withoutSecrets(path: string, v: unknown): string {
  if (SECRET_KEY.test(path.slice(path.lastIndexOf(".") + 1)) && v !== null && v !== undefined) return REDACTED;
  const r = new Redactor().value(v);
  return withoutUrlCredentials(typeof r === "string" ? r : JSON.stringify(r));
}

function shown(v: unknown): string {
  const t = typeof v === "string" ? v : JSON.stringify(v);
  const line = t.split("\n")[0]!;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line === t ? line : `${line}…`;
}

/** This Mac's default agent permissions as the profile row's Default choice says them. */
function hostDefaultLabel(): string {
  const { currentAgentPermissions } = require("../providers/settings") as typeof import("../providers/settings");
  return currentAgentPermissions("host").value === "full" ? "Full access" : "Agent's sandbox";
}

/** A row as `unsetChoice` and `noChoices` say it: unset shows that choice's label; no choices, that it doesn't apply. */
function shownAs(f: ProfileFieldSpec, r: ProfileField): ProfileField {
  if (f.noChoices && !r.choices.length) return { ...r, value: null, display: f.noChoices };
  if (f.unsetChoice && r.value === null) return { ...r, display: r.choices.find((c) => c.value === f.unsetChoice)?.label ?? r.display };
  return r;
}

/** Can a write to the profile's own file hold this path? (A v2 file holds every path; an agents.json entry its v1 fields.) */
function holds(p: ResolvedProfile, id: string): boolean {
  if (p.format === "v2") return true;
  return v1Field(id.split(".")) !== null;
}

/** Every row of a resolved profile: the catalog's, then each other value it sets (read-only, as its file has it). */
export function profileFields(p: ResolvedProfile): ProfileField[] {
  const own = p.applied.findIndex((a) => a.as === "profile");
  const writable = own >= 0 && p.applied[own]!.path !== null;
  const row = (f: ProfileFieldSpec, v: unknown): ProfileField => {
    const from = p.setBy[setByKey(f.id)] ?? null;
    const as = from === null ? null : p.applied[from]?.as;
    const choices = f.choices?.(p) ?? [];
    let editable = f.type !== "info" && writable && holds(p, f.id) && !(from !== null && from > own) && !(f.noChoices && !choices.length);
    let help = f.help ?? null;
    if (f.type !== "info" && !editable) {
      const why = f.noChoices && !choices.length ? "It doesn't apply to this agent"
        : !writable ? "It is bundled with capcomd, which a write doesn't change"
        : !holds(p, f.id) ? "An agents.json entry can't hold it: move the profile to a profile file to set it"
        : `${p.applied[from!]!.path ?? "A later file"} sets it after the profile's own file: change it there`;
      help = help ? `${help}. ${why}` : why;
      editable = false;
    }
    return {
      id: f.id, type: f.type, label: f.label, help, value: encode(f, v), display: displayOf(f, v, choices, typeof f.unset === "function" ? f.unset(p) : f.unset), choices,
      source: as === undefined || as === null ? "unset" : as === "extends" ? "inherited" : as, from, editable, untrusted: !!f.untrusted,
    };
  };
  const rows = PROFILE_FIELDS.map((f) => shownAs(f, row(f, get(p.manifest, f.id))));
  for (const v of profileValues(p)) {
    if (BY_ID.has(v.path) || NOT_A_ROW.has(v.path)) continue;
    const r = row({ id: v.path, type: "info", label: v.path, help: "capcomd shows it as the profile's file has it; change it there", unset: "Not set", untrusted: true }, v.value);
    // An MCP server or a context provider by its name: a server's command line, or a provider's own settings, may
    // carry a token, and the rows are served to any reading client. Any other value (an `x-` field, `sharing.source`)
    // is shown without what looks secret, before it is cut to one line.
    const value = BY_NAME.has(v.path) && Array.isArray(v.value) ? v.value.map((s) => (s && typeof s === "object" && typeof (s as { name?: unknown }).name === "string" ? (s as { name: string }).name : "?")).join(", ") : withoutSecrets(v.path, v.value);
    rows.push({ ...r, value: null, display: shown(value) });
  }
  return rows;
}

/**
 * One row's value in PUT's encoding as the value a profile's file holds (`key`: the path it is written at), or why it
 * can't be: a number, a toggle "true"/"false", a list as a JSON array of strings, a face's parts as a JSON object. A
 * choice is taken as written (its choices depend on the profile: the caller checks them, or the profile's resolution).
 */
export function decodeFieldValue(f: ProfileFieldSpec, raw: string): { key: string; value: unknown } | { message: string } {
  const id = f.id;
  switch (f.type) {
    case "number": {
      if (!/^-?\d+(\.\d+)?$/.test(raw.trim())) return { message: `${id}: must be a number` };
      // Past 2^53 a number isn't the one sent (it would be written as 1e+23).
      if (Math.abs(Number(raw)) > Number.MAX_SAFE_INTEGER) return { message: `${id}: must be at most ${Number.MAX_SAFE_INTEGER}` };
      return { key: id, value: Number(raw) };
    }
    case "toggle":
      if (raw !== "true" && raw !== "false") return { message: `${id}: must be "true" or "false"` };
      return { key: id, value: raw === "true" };
    case "list": {
      let v: unknown;
      try { v = JSON.parse(raw); } catch { v = undefined; }
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return { message: `${id}: must be a JSON array of strings` };
      return { key: id, value: v };
    }
    default:
      if (id === AVATAR_SEED && !raw.trim()) return { message: `${id}: must not be blank (null removes it)` };
      if (id === AVATAR_PARTS) {
        let v: unknown;
        try { v = JSON.parse(raw); } catch { v = undefined; }
        const problem = facePartsProblem(v);
        return problem ? { message: `${id}: ${problem}` } : { key: id, value: v };
      }
      return { key: id, value: raw };
  }
}

/** An edit with its face's rows as the one block a file holds, over the block it has now. A new seed is a new face: the
 *  parts chosen for the old one go, unless the edit names them too. */
export function withAvatar(edit: Record<string, unknown>, now?: unknown): Record<string, unknown> {
  const { [AVATAR_SEED]: seed, [AVATAR_PARTS]: parts, ...rest } = edit;
  if (seed === undefined && parts === undefined) return edit;
  const block: Record<string, unknown> = isMap(now) ? { ...now } : {};
  if (seed !== undefined) { delete block.parts; if (seed === null) delete block.seed; else block.seed = seed; }
  if (parts !== undefined) { if (parts === null) delete block.parts; else block.parts = parts; }
  return { ...rest, "identity.avatar": Object.keys(block).length ? block : null };
}

/** A `skills` entry by the id a person picks it by: its name, or `user/<name>` where the project has another. */
const skillId = (e: unknown): string => (isMap(e) ? `${e.source === "user" ? "user/" : ""}${String(e.name)}` : String(e));
/** The ids of a PUT as a profile's file names them. One already there stays as it is written (its own package's, a
 *  pinned hash); one there is no skill for is left to the profile's own check, which says so. */
function skillEntries(p: ResolvedProfile, ids: string[]): unknown[] {
  const now = Array.isArray(p.manifest.skills) ? p.manifest.skills as unknown[] : [], list = catalog(p.project ?? null);
  return [...new Set(ids)].map((id) => {
    const have = now.find((e) => skillId(e) === id);
    if (have) return have;
    const name = id.replace(/^user\//, ""), s = findSkill(list, id) ?? list.find((x) => x.name === name && x.source === "user");
    return { name, source: s?.source ?? "user" };
  });
}

/** A catalog row by its id (PROFILE_FIELDS), or undefined. */
export const fieldSpec = (id: string): ProfileFieldSpec | undefined => BY_ID.get(id);

/**
 * PUT's `values` (row id → its encoded value, or null to unset) as an edit (./write.ts ProfileEdit): each must be an
 * editable row of this profile with a value of its type. The rest (ranges, a provider's efforts, narrowing) is checked
 * on the profiles the write would leave. Returns the problem, or the edit.
 */
export function editOf(p: ResolvedProfile, values: Record<string, string | null>): { edit: Record<string, unknown> } | { field: string; message: string } {
  const rows = new Map(profileFields(p).map((r) => [r.id, r]));
  const edit: Record<string, unknown> = {};
  for (const [id, raw] of Object.entries(values)) {
    const r = rows.get(id), f = BY_ID.get(id);
    if (!r || !f) return { field: id, message: `${id}: not a field of this profile (GET /v1/profiles/{name} lists them)` };
    if (!r.editable) return { field: id, message: `${id}: can't be changed here (${r.help ?? "read-only"})` };
    if (raw === null || (f.unsetChoice !== undefined && raw === f.unsetChoice && r.choices.some((c) => c.value === raw))) { edit[id] = null; continue; }
    if (f.type === "choice" && !r.choices.some((c) => c.value === raw)) return { field: id, message: `${id}: must be one of ${r.choices.map((c) => c.value).join(", ") || "its choices"}` };
    const v = decodeFieldValue(f, raw);
    if ("message" in v) return { field: id, message: v.message };
    edit[v.key] = id === "skills" ? skillEntries(p, v.value as string[]) : v.value;
  }
  return { edit: withAvatar(edit, get(p.manifest, "identity.avatar")) };
}
