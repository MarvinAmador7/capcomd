// Worktrees for agents (ADR-028 §2): the pure half. A worktree is a `git worktree` of a project's checkout, outside it
// (`<CAPCOMD_HOME>/worktrees/<project>/<name>` by default), with what an agent needs beside the checkout: a branch
// named from the repository's conventions, the ref it started from, links to the run, agent, goal and pull request it
// serves, a status, notes kept as checkpoints (each with the commit it was written at), a parent, its own block of
// ports and environment, Apple defaults (DerivedData, a simulator set), and a lifetime the sweep enforces without ever
// deleting a branch whose commits aren't merged. Its record is JSON in the state folder (`worktrees/<id>.json`).
// This file decides; ./service.ts does (git through hostGit, the filesystem, the setup script).

export const WORKTREE_SCHEMA = 1;
/** What an operator or agent sets; the bridge sets `verified` and `merged` (./service.ts verify, merge). */
export const SET_STATUSES = ["active", "blocked", "review", "done"] as const;
export const STATUSES = [...SET_STATUSES, "verified", "merged", "archived"] as const;
export type WorktreeStatus = (typeof STATUSES)[number];

/** The folder inside a worktree that holds its own data (DerivedData, simulators, caches, its env file): excluded from
 *  git through the repository's info/exclude, and inside the worktree so a harness sandbox that writes only there (Codex
 *  workspace-write, Claude Code's sandbox) can use it. */
export const DATA_DIR = ".capcomd-worktree";

export interface WorktreeNote { at: number; text: string; sha: string | null; by: string | null }
/** `machine`: the sandbox machine an agent's worktree was made for (This Mac, ADR-028: removed with the machine). */
export interface WorktreeLinks { runId?: string; agentId?: string; goal?: string; pr?: string; issue?: string; machine?: string }

export interface WorktreeRecord {
  schema: typeof WORKTREE_SCHEMA;
  id: string;
  name: string;
  /** The project's main checkout (the repository the worktree belongs to), and its name. */
  project: { name: string; path: string };
  path: string;
  branch: string;
  /** The ref it started from as given (`origin/main`, a parent's branch) and the commit that was. */
  base: { ref: string; sha: string };
  status: WorktreeStatus;
  createdAt: number;
  updatedAt: number;
  /** The sweep may act on it after this (ms epoch); null: never. Every change moves it. */
  expiresAt: number | null;
  parent: string | null;
  links: WorktreeLinks;
  notes: WorktreeNote[];
  ports: { base: number; count: number };
  env: Record<string, string>;
  /** Folders cloned (APFS clonefile, a reflink elsewhere) from the main checkout, and files copied from it. */
  shared: string[];
  copied: string[];
  setup: { ran: boolean; ok: boolean; code: number | null; ms: number; tail: string } | null;
  /** The bridge's last push, verify and merge (./service.ts): the commit each was of. */
  pushed?: { sha: string; at: number; runId: string } | null;
  verify?: { id: string; runId: string; sha: string; state: string; pass: boolean | null } | null;
  merge?: { id: string; runId: string; state: string } | null;
  /** What made it: a person or driver at the CLI or MCP, or the This Mac sandbox for an agent. */
  createdBy: "cli" | "mcp" | "host-sandbox" | (string & {});
}

/** A project's `worktrees` settings (.capcomd/config.json; `dir` also in the user config, CAPCOMD_WORKTREES_DIR wins). */
export interface WorktreeSettings {
  dir?: string;
  /** Git-ignored folders cloned from the main checkout into each new worktree (dependencies, build caches). */
  shared?: string[];
  /** Git-ignored files copied (patterns, git pathspec globs): env files. `.worktreeinclude` lines add to it. */
  copy?: string[];
  /** A shell command run in a new worktree, with its environment (ports, Apple paths). */
  setup?: string;
  /** A shell command run in a worktree before it is removed. */
  teardown?: string;
  ports?: { base?: number; size?: number };
  /** Hours a worktree is kept after its last change before the sweep looks at it (default 168: a week); 0: never. */
  ttlHours?: number;
  /** Apple defaults (DerivedData, simulator set): on by default on macOS. */
  apple?: boolean;
}

export const DEFAULTS = { shared: ["node_modules"], copy: [".env", ".env.*"], portBase: 41000, portSize: 10, maxBlocks: 400, ttlHours: 168, setupTimeoutMs: 15 * 60_000 } as const;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const strs = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : undefined);
const int = (v: unknown, min: number, max: number): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined);

/** The settings as given, each value checked (a wrong one is dropped, so its default applies). */
export function parseSettings(raw: unknown): WorktreeSettings {
  const r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const ports = (r.ports && typeof r.ports === "object" ? r.ports : {}) as Record<string, unknown>;
  const out: WorktreeSettings = {};
  if (str(r.dir)) out.dir = str(r.dir)!;
  if (strs(r.shared)) out.shared = strs(r.shared)!.filter(safeRelPath);
  if (strs(r.copy)) out.copy = strs(r.copy)!.filter(safeRelPath);
  if (str(r.setup)) out.setup = str(r.setup)!;
  if (str(r.teardown)) out.teardown = str(r.teardown)!;
  const base = int(ports.base, 1024, 65000), size = int(ports.size, 1, 100);
  if (base !== undefined || size !== undefined) out.ports = { ...(base !== undefined ? { base } : {}), ...(size !== undefined ? { size } : {}) };
  if (int(r.ttlHours, 0, 24 * 365) !== undefined) out.ttlHours = int(r.ttlHours, 0, 24 * 365)!;
  if (typeof r.apple === "boolean") out.apple = r.apple;
  return out;
}

/** A path inside the repository: relative, no `..`, not into `.git`. */
export function safeRelPath(p: string): boolean {
  const s = p.replace(/^\.\/+/, "");
  return !!s && !s.startsWith("/") && !s.split("/").some((x) => x === ".." || x === ".git") && !s.includes("\0");
}

/** `.worktreeinclude`: one pattern a line, `#` comments, blank lines skipped (Orca's file, read the same way). */
export function parseInclude(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).filter(safeRelPath);
}

/** A worktree's name: what the agent (or person) called it, kept as the folder name and the default branch. */
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
export function nameProblem(name: string): string | null {
  if (!NAME_RE.test(name)) return `"${name}" isn't a worktree name: letters, digits, '.', '_', '-' and '/', starting with a letter or digit, at most 100`;
  if (name.includes("..") || name.endsWith("/") || name.endsWith(".lock") || name.includes("//")) return `"${name}" isn't a worktree name (no "..", "//", a trailing "/" or ".lock")`;
  return null;
}
/** The folder a name gets under the project's worktrees (a branch's slashes become dashes). */
export const folderOf = (name: string) => name.replace(/\//g, "-");

/** The lowest port block no other worktree holds. */
export function allocatePorts(taken: Array<{ base: number; count: number }>, s: WorktreeSettings): { base: number; count: number } {
  const base = s.ports?.base ?? DEFAULTS.portBase, size = s.ports?.size ?? DEFAULTS.portSize;
  const overlaps = (b: number) => taken.some((t) => b < t.base + t.count && t.base < b + size);
  for (let i = 0; i < DEFAULTS.maxBlocks; i++) {
    const b = base + i * size;
    if (b + size > 65535) break;
    if (!overlaps(b)) return { base: b, count: size };
  }
  throw new Error(`no free block of ${size} ports from ${base}: remove worktrees you don't need (capcomd worktree rm)`);
}

export interface EnvInput { id: string; name: string; path: string; project: string; ports: { base: number; count: number }; apple: boolean }

/** A worktree's own environment: who it is, its ports and, for Apple projects, its DerivedData, simulator set and the
 *  device name `xcodebuild test` should use. Offered (the env file, `capcomd worktree env`, an agent's environment on
 *  This Mac), never enforced. */
export function worktreeEnv(i: EnvInput): Record<string, string> {
  const data = `${i.path}/${DATA_DIR}`;
  const env: Record<string, string> = {
    CAPCOMD_WORKTREE: i.id, CAPCOMD_WORKTREE_NAME: i.name, CAPCOMD_WORKTREE_PATH: i.path, CAPCOMD_WORKTREE_DATA: data,
    PORT: String(i.ports.base), CAPCOMD_PORT_BASE: String(i.ports.base), CAPCOMD_PORT_COUNT: String(i.ports.count),
  };
  if (i.apple) {
    Object.assign(env, {
      CAPCOMD_DERIVED_DATA: `${data}/DerivedData`,
      // `xcrun simctl --set "$CAPCOMD_SIM_SET" …`: devices only this worktree sees (boot, install, launch, screenshots).
      CAPCOMD_SIM_SET: `${data}/simulators`,
      // xcodebuild test runs only on a device in the default set (ADR-028 §3.3): this worktree's, by this name.
      CAPCOMD_SIM_DEVICE: `capcomd-${simSafe(i.project)}-${simSafe(i.name)}`,
      // SwiftPM writes its module cache under ~/.cache otherwise, which a harness sandbox refuses.
      CLANG_MODULE_CACHE_PATH: `${data}/ModuleCache`,
    });
  }
  return env;
}
const simSafe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 60);

/** The env file a shell sources (`. .capcomd-worktree/env`). */
export function envFileText(env: Record<string, string>): string {
  return Object.entries(env).map(([k, v]) => `export ${k}='${v.replace(/'/g, `'\\''`)}'`).join("\n") + "\n";
}

export type Selector = { by: "id" | "name" | "branch" | "path"; value: string } | { by: "current" } | { by: "any"; value: string };

/** `id:…`, `name:…`, `branch:…`, `path:…`, `current` (or `active`: the worktree the caller is in), else an id, name or
 *  branch, in that order. */
export function parseSelector(s: string): Selector {
  if (s === "current" || s === "active") return { by: "current" };
  const m = /^(id|name|branch|path):(.+)$/.exec(s);
  if (m) return { by: m[1] as "id" | "name" | "branch" | "path", value: m[2]! };
  return { by: "any", value: s };
}

/** The records a selector names (more than one: ambiguous, the caller says so). `cwd` and `real` resolve `current` and
 *  `path:`. */
export function select(records: WorktreeRecord[], sel: Selector, o: { cwd: string; real: (p: string) => string }): WorktreeRecord[] {
  const inside = (dir: string, p: string) => { const d = o.real(dir), x = o.real(p); return x === d || x.startsWith(d + "/"); };
  switch (sel.by) {
    case "current": return records.filter((r) => inside(r.path, o.cwd));
    case "path": return records.filter((r) => inside(r.path, sel.value));
    case "id": return records.filter((r) => r.id === sel.value);
    case "name": return records.filter((r) => r.name === sel.value);
    case "branch": return records.filter((r) => r.branch === sel.value);
    case "any": {
      for (const k of ["id", "name", "branch"] as const) { const hit = records.filter((r) => r[k] === sel.value); if (hit.length) return hit; }
      return [];
    }
  }
}

/** What the sweep does with a worktree past its lifetime (`now`), from what git says of it. */
export type SweepAction = { do: "keep"; why: string } | { do: "remove"; deleteBranch: boolean; why: string };
export function sweepDecision(r: Pick<WorktreeRecord, "expiresAt" | "status">, facts: { exists: boolean; dirty: boolean | null; unmerged: number | null }, now: number): SweepAction {
  if (r.expiresAt === null || r.expiresAt > now) return { do: "keep", why: "within its lifetime" };
  if (!facts.exists) return { do: "remove", deleteBranch: facts.unmerged === 0, why: "its folder is gone" };
  if (facts.dirty !== false) return { do: "keep", why: facts.dirty ? "it has uncommitted changes" : "git couldn't say whether it has uncommitted changes" };
  if (facts.unmerged === null) return { do: "keep", why: "git couldn't say whether its branch is merged" };
  // A clean worktree goes; its branch only when every commit on it is merged (in its base, or on a remote).
  return facts.unmerged > 0
    ? { do: "remove", deleteBranch: false, why: `past its lifetime; its branch keeps ${facts.unmerged} unmerged commit(s)` }
    : { do: "remove", deleteBranch: true, why: "past its lifetime, its branch merged" };
}

export const expiry = (now: number, ttlHours: number) => (ttlHours > 0 ? now + ttlHours * 3600_000 : null);

/** One line for a person (`capcomd worktree list` without --json). */
export function line(r: WorktreeRecord): string {
  const links = [r.links.runId, r.links.agentId, r.links.pr].filter(Boolean).join(" ");
  return `${r.id}  ${r.name}  ${r.branch}  ${r.status}  :${r.ports.base}  ${r.path}${links ? `  ${links}` : ""}`;
}
