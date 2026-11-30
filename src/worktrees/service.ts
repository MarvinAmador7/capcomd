// Worktrees for agents (ADR-028 §2): what ./model.ts decides, done. Every git command capcomd runs in the user's
// checkout or one of its worktrees goes through hostGit (src/merge/host-git.ts: no hooks, no fsmonitor, none of the
// user's global config), and nothing here talks to a remote: the bridge to verify and merge (`push`) hands the
// worktree's commit to the host's mirror as a bundle (src/merge/transfer.ts pushFromSandbox, receiveBundle's checks)
// and pushes it from there. The agent's own git calls in its worktree are its business (its harness's sandbox, the
// user's hooks), as when the user runs Claude Code or Codex there themselves.
import { randomBytes } from "crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { RelayError } from "../core/errors";
import { capcomdHome, stateDir } from "../utils/home";
import {
  DATA_DIR, DEFAULTS, STATUSES, WORKTREE_SCHEMA, allocatePorts, envFileText, expiry, folderOf, nameProblem, parseInclude, parseSelector, parseSettings,
  safeRelPath, select, sweepDecision, worktreeEnv, type WorktreeLinks, type WorktreeRecord, type WorktreeSettings, type WorktreeStatus,
} from "./model";

type Source = Record<string, string | undefined>;
const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const git = async (dir: string) => (await import("../merge/host-git")).hostGit(dir);

// ---- records ------------------------------------------------------------------------------------------------------

export const recordsDir = (env: Source = process.env) => join(stateDir(env), "worktrees");
const recordPath = (id: string, env: Source) => join(recordsDir(env), `${id}.json`);

export function listRecords(env: Source = process.env): WorktreeRecord[] {
  const dir = recordsDir(env);
  if (!existsSync(dir)) return [];
  const out: WorktreeRecord[] = [];
  for (const f of readdirSync(dir)) {
    if (!/^wt-[0-9a-f]+\.json$/.test(f)) continue;
    try { const r = JSON.parse(readFileSync(join(dir, f), "utf8")); if (r?.schema === WORKTREE_SCHEMA && typeof r.id === "string") out.push(r); } catch { /* a torn write: skipped */ }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

function writeRecord(r: WorktreeRecord, env: Source): void {
  mkdirSync(recordsDir(env), { recursive: true });
  const p = recordPath(r.id, env), tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, p);
}
const dropRecord = (id: string, env: Source) => rmSync(recordPath(id, env), { force: true });

/** One process at a time allocates ports and names (a lock folder; a stale one, older than a minute, is taken over). */
async function withLock<T>(env: Source, fn: () => Promise<T>): Promise<T> {
  const lock = join(recordsDir(env), ".lock");
  mkdirSync(recordsDir(env), { recursive: true });
  for (let i = 0; ; i++) {
    try { mkdirSync(lock); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 60_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (i > 600) throw new RelayError("conflict", "another capcomd is creating a worktree", "Try again in a moment.");
      await Bun.sleep(100);
    }
  }
  try { return await fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

// ---- the project ----------------------------------------------------------------------------------------------------

/** The main checkout of the repository `dir` is in (a linked worktree's own main checkout, too). */
export async function mainCheckout(dir: string): Promise<string> {
  if (!existsSync(dir)) throw new RelayError("not_found", `${dir} doesn't exist`, "Pass a project's checkout (--project PATH, or run it there).");
  const r = await (await git(dir)).run(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const common = r.stdout.trim();
  if (r.code !== 0 || !common) throw new RelayError("usage", `${dir} isn't in a git repository`, "Run it in a project's checkout, or pass --project.");
  if (!common.endsWith("/.git")) throw new RelayError("usage", `${dir} is in a bare repository (${common})`, "Worktrees are made from a checkout with a working tree.");
  return real(dirname(common));
}

/** The project's `worktrees` settings: its .capcomd/config.json, with `dir` from the user config or CAPCOMD_WORKTREES_DIR. */
export function settingsOf(main: string, env: Source = process.env): WorktreeSettings {
  const { readConfig, userConfigPath } = require("../config/store") as typeof import("../config/store");
  const proj = parseSettings((readConfig(join(main, ".capcomd", "config.json")) as { worktrees?: unknown }).worktrees);
  const user = parseSettings((readConfig(userConfigPath(env)) as { worktrees?: unknown }).worktrees);
  const dir = env.CAPCOMD_WORKTREES_DIR || proj.dir || user.dir;
  return { ...proj, ...(dir ? { dir } : {}) };
}

/** Where a project's worktrees go: `<dir>/<project>`, `dir` defaulting to `<CAPCOMD_HOME>/worktrees`. */
export function worktreesRoot(project: string, s: WorktreeSettings, env: Source = process.env): string {
  const base = s.dir ? resolve(s.dir.replace(/^~(?=$|\/)/, env.HOME ?? "~")) : join(capcomdHome(env), "worktrees");
  return join(base, project.replace(/[^A-Za-z0-9._-]+/g, "-"));
}

const projectName = (main: string, env: Source) => (require("../config/projects") as typeof import("../config/projects")).projectNameOf(main, env);
const appleProject = (main: string) => { try { return readdirSync(main).some((f) => /\.(xcodeproj|xcworkspace)$/.test(f) || f === "Package.swift"); } catch { return false; } };

/** The project's target branch, as `run new` defaults it: the project config's run.target, CAPCOMD_MERGE_TARGET, main. */
function targetOf(main: string, env: Source): string {
  const { readConfig } = require("../config/store") as typeof import("../config/store");
  const c = readConfig(join(main, ".capcomd", "config.json"));
  return c.run?.target ?? c.env?.CAPCOMD_MERGE_TARGET ?? env.CAPCOMD_MERGE_TARGET ?? "main";
}

// ---- create -------------------------------------------------------------------------------------------------------

export interface CreateOptions {
  name: string;
  /** Default: the name. */
  branch?: string;
  /** Default: the parent's branch, else origin/<target>, else <target>, else HEAD. */
  base?: string;
  /** A checkout (or a folder in one) of the project; default: the current directory. */
  project?: string;
  parent?: string;
  links?: WorktreeLinks;
  status?: WorktreeStatus;
  note?: string;
  /** Where to put it instead of the project's worktrees root (the This Mac sandbox puts an agent's under its machine). */
  path?: string;
  /** Skip the project's setup script. */
  noSetup?: boolean;
  createdBy?: WorktreeRecord["createdBy"];
  cwd?: string;
  env?: Source;
  now?: number;
}

export async function createWorktree(o: CreateOptions): Promise<WorktreeRecord> {
  const env = o.env ?? process.env, now = o.now ?? Date.now(), cwd = o.cwd ?? process.cwd();
  const bad = nameProblem(o.name);
  if (bad) throw new RelayError("usage", bad, "Name it from the repository's branch conventions, e.g. fix/login-timeout.");
  const branch = o.branch ?? o.name;
  const parent = o.parent ? findWorktree(o.parent, { cwd, env }) : null;
  const main = parent ? parent.project.path : await mainCheckout(o.project ? resolve(o.project) : cwd);
  const g = await git(main);
  if ((await g.run(["check-ref-format", "--branch", branch])).code !== 0) throw new RelayError("usage", `"${branch}" isn't a valid branch name`, "Pick a branch name git accepts (git check-ref-format --branch).");
  const s = settingsOf(main, env);
  const project = projectName(main, env);
  const path = resolve(o.path ?? join(worktreesRoot(project, s, env), folderOf(o.name)));
  return withLock(env, async () => {
    const all = listRecords(env);
    if (all.some((r) => r.project.path === main && r.name === o.name)) throw new RelayError("conflict", `project ${project} already has a worktree named ${o.name}`, `capcomd worktree show name:${o.name}; pick another name or remove it (capcomd worktree rm).`);
    if (existsSync(path)) throw new RelayError("conflict", `${path} already exists`, "Pick another name, or remove that folder.");
    // The base: what was asked, a parent's branch, else the target as the checkout last fetched it.
    const target = targetOf(main, env);
    const candidates = o.base ? [o.base] : parent ? [parent.branch] : [`origin/${target}`, target, "HEAD"];
    let base: { ref: string; sha: string } | null = null;
    for (const ref of candidates) {
      const r = await g.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      if (r.code === 0 && r.stdout.trim()) { base = { ref, sha: r.stdout.trim() }; break; }
    }
    if (!base) throw new RelayError("not_found", `${o.base ? `"${o.base}"` : "no base (the target, HEAD)"} isn't a commit in ${main}`, "Pass --base with a branch or commit the checkout has (fetch it first).");
    const exists = (await g.run(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
    mkdirSync(dirname(path), { recursive: true });
    const add = await g.run(exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, base.sha]);
    if (add.code !== 0) throw new RelayError("conflict", `git worktree add failed: ${(add.stderr || add.stdout).trim().slice(-400)}`, exists ? `Branch ${branch} exists and may be checked out elsewhere: pick another name or branch.` : "See git's message.");
    excludeDataDir(main);
    const id = `wt-${randomBytes(5).toString("hex")}`;
    const ports = allocatePorts(all.map((r) => r.ports), s);
    const apple = s.apple ?? (process.platform === "darwin" && appleProject(path));
    const wenv = worktreeEnv({ id, name: o.name, path, project, ports, apple });
    const shared = cloneShared(main, path, s.shared ?? [...DEFAULTS.shared]);
    const copied = await copyIncluded(main, path, s);
    mkdirSync(join(path, DATA_DIR), { recursive: true });
    writeFileSync(join(path, DATA_DIR, "env"), envFileText(wenv));
    const rec: WorktreeRecord = {
      schema: WORKTREE_SCHEMA, id, name: o.name, project: { name: project, path: main }, path, branch, base, status: o.status ?? "active",
      createdAt: now, updatedAt: now, expiresAt: expiry(now, s.ttlHours ?? DEFAULTS.ttlHours), parent: parent?.id ?? null, links: { ...(o.links ?? {}) },
      notes: o.note ? [{ at: now, text: o.note, sha: base.sha, by: null }] : [], ports, env: wenv, shared, copied, setup: null, createdBy: o.createdBy ?? "cli",
    };
    writeRecord(rec, env);
    if (s.setup && !o.noSetup) {
      rec.setup = await runScript(s.setup, path, wenv);
      writeRecord(rec, env);
    }
    return rec;
  });
}

/** `.capcomd-worktree/` never shows in git status: the repository's info/exclude (shared by its worktrees). */
function excludeDataDir(main: string): void {
  const f = join(main, ".git", "info", "exclude");
  try {
    const have = existsSync(f) ? readFileSync(f, "utf8") : "";
    if (!have.split("\n").includes(`/${DATA_DIR}/`)) { mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, `${have && !have.endsWith("\n") ? "\n" : ""}/${DATA_DIR}/\n`); }
  } catch { /* best effort: the folder would show as untracked */ }
}

/** The shared folders the main checkout has, cloned into the new worktree: APFS clonefile on macOS (`cp -c`, no extra
 *  disk until a file changes), a reflink where the filesystem has one, else a copy. Returns the ones cloned. */
export function cloneShared(main: string, path: string, dirs: string[]): string[] {
  const done: string[] = [];
  for (const d of dirs.filter(safeRelPath)) {
    const from = join(main, d), to = join(path, d);
    if (!existsSync(from) || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    const cmd = process.platform === "darwin" ? ["cp", "-c", "-R", from, to] : ["cp", "-R", "--reflink=auto", from, to];
    const r = Bun.spawnSync(cmd, { stdout: "ignore", stderr: "pipe" });
    if (r.exitCode !== 0 && process.platform === "darwin") Bun.spawnSync(["cp", "-R", from, to]); // not APFS: a copy
    if (existsSync(to)) done.push(d);
  }
  return done;
}

/** The files the copy patterns (and `.worktreeinclude`) name that git ignores in the main checkout (env files): copied,
 *  never cloned, since they're small and each worktree may change its own. */
async function copyIncluded(main: string, path: string, s: WorktreeSettings): Promise<string[]> {
  const inc = join(main, ".worktreeinclude");
  const patterns = [...(s.copy ?? []), ...(existsSync(inc) ? parseInclude(readFileSync(inc, "utf8")) : [])];
  const use = patterns.length ? patterns : [...DEFAULTS.copy];
  const r = await (await git(main)).run(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...use.map((p) => `:(glob)${p}`)]);
  if (r.code !== 0) return [];
  const out: string[] = [];
  for (const f of r.stdout.split("\0").filter(Boolean)) {
    if (!safeRelPath(f) || f.startsWith(`${DATA_DIR}/`)) continue;
    const to = join(path, f);
    if (existsSync(to)) continue;
    try { mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, readFileSync(join(main, f)), { mode: statSync(join(main, f)).mode & 0o777 }); out.push(f); } catch { /* unreadable: skipped */ }
  }
  return out;
}

/** The project's setup or teardown command, in the worktree with its environment: its result, the output's tail. */
async function runScript(cmd: string, cwd: string, wenv: Record<string, string>): Promise<NonNullable<WorktreeRecord["setup"]>> {
  const t0 = Date.now();
  const p = Bun.spawn(["sh", "-c", cmd], { cwd, env: { ...process.env, ...wenv }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => p.kill("SIGKILL"), DEFAULTS.setupTimeoutMs);
  const [o, e, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { ran: true, ok: code === 0, code, ms: Date.now() - t0, tail: (o + e).trim().slice(-2000) };
}

// ---- find, change -----------------------------------------------------------------------------------------------------

/** The one worktree `sel` names (./model.ts parseSelector), or a not_found or ambiguous error. */
export function findWorktree(sel: string, o: { cwd?: string; env?: Source } = {}): WorktreeRecord {
  const all = listRecords(o.env);
  const hit = select(all, parseSelector(sel), { cwd: o.cwd ?? process.cwd(), real });
  if (hit.length === 1) return hit[0]!;
  if (!hit.length) throw new RelayError("not_found", `no worktree ${sel === "current" || sel === "active" ? "here" : `matches "${sel}"`}`, "capcomd worktree list shows them (select with id:, name:, branch: or path:).");
  throw new RelayError("usage", `"${sel}" matches ${hit.length} worktrees (${hit.map((r) => `${r.id} ${r.project.name}/${r.name}`).join(", ")})`, "Select one with id:<id>.");
}

export interface SetPatch { status?: WorktreeStatus; links?: WorktreeLinks; ttlHours?: number; name?: never }

export function setWorktree(sel: string, p: SetPatch, o: { cwd?: string; env?: Source; now?: number } = {}): WorktreeRecord {
  const env = o.env ?? process.env, now = o.now ?? Date.now();
  const r = findWorktree(sel, { ...o, env });
  if (p.status !== undefined && !(STATUSES as readonly string[]).includes(p.status)) throw new RelayError("usage", `status "${p.status}" isn't one of ${STATUSES.join(", ")}`, "Pass one of them.");
  if (p.status) r.status = p.status;
  if (p.links) for (const [k, v] of Object.entries(p.links)) { if (v === "" || v === null) delete (r.links as Record<string, unknown>)[k]; else if (typeof v === "string") (r.links as Record<string, string>)[k] = v; }
  r.updatedAt = now;
  r.expiresAt = p.ttlHours !== undefined ? expiry(now, p.ttlHours) : r.expiresAt === null ? null : expiry(now, ttlOf(r, env));
  writeRecord(r, env);
  return r;
}
const ttlOf = (r: WorktreeRecord, env: Source) => settingsOf(r.project.path, env).ttlHours ?? DEFAULTS.ttlHours;

/** A note, as a checkpoint: the commit the worktree was at when it was written. */
export async function noteWorktree(sel: string, text: string, o: { cwd?: string; env?: Source; now?: number; by?: string } = {}): Promise<WorktreeRecord> {
  const env = o.env ?? process.env, now = o.now ?? Date.now();
  if (!text.trim()) throw new RelayError("usage", "an empty note", "Say what changed, what's next or what's blocking.");
  const r = findWorktree(sel, { ...o, env });
  const head = existsSync(r.path) ? (await (await git(r.path)).run(["rev-parse", "HEAD"])).stdout.trim() : "";
  r.notes.push({ at: now, text: text.slice(0, 4000), sha: head || null, by: o.by ?? null });
  if (r.notes.length > 200) r.notes = r.notes.slice(-200);
  r.updatedAt = now;
  if (r.expiresAt !== null) r.expiresAt = expiry(now, ttlOf(r, env));
  writeRecord(r, env);
  return r;
}

// ---- what git says of one -----------------------------------------------------------------------------------------

export interface GitFacts { exists: boolean; head: string | null; dirty: boolean | null; unmerged: number | null; ahead: number | null }

/** Its HEAD, uncommitted changes, and its branch's commits that are neither in its base nor on any remote (unmerged). */
export async function factsOf(r: WorktreeRecord): Promise<GitFacts> {
  const exists = existsSync(r.path);
  const g = await git(exists ? r.path : r.project.path);
  const head = exists ? (await g.run(["rev-parse", "HEAD"])).stdout.trim() || null : null;
  const st = exists ? await g.run(["status", "--porcelain", "--untracked-files=normal"]) : null;
  const dirty = st ? (st.code === 0 ? st.stdout.split("\n").some((l) => l.trim() && !l.slice(3).startsWith(`${DATA_DIR}/`)) : null) : false;
  const tip = await g.run(["rev-parse", "--verify", "--quiet", `refs/heads/${r.branch}^{commit}`]);
  let unmerged: number | null = 0, ahead: number | null = null;
  if (tip.code === 0) {
    const n = await g.run(["rev-list", "--count", `refs/heads/${r.branch}`, "--not", r.base.sha, "--remotes"]);
    unmerged = n.code === 0 ? Number(n.stdout.trim()) : null;
    const a = await g.run(["rev-list", "--count", `${r.base.sha}..refs/heads/${r.branch}`]);
    ahead = a.code === 0 ? Number(a.stdout.trim()) : null;
  }
  return { exists, head, dirty, unmerged, ahead };
}

// ---- remove, sweep ----------------------------------------------------------------------------------------------

export interface RemoveResult { id: string; path: string; removed: boolean; branch: string; branchDeleted: boolean; why: string; teardown: WorktreeRecord["setup"] }

/**
 * The worktree removed: the project's teardown first, then its simulators, the folder (refused with uncommitted
 * changes unless `force`) and the record. Its branch is deleted only when every commit on it is merged; `deleteBranch`
 * with `force` deletes an unmerged one too.
 */
export async function removeWorktree(sel: string, o: { force?: boolean; deleteBranch?: boolean; cwd?: string; env?: Source; quiet?: boolean } = {}): Promise<RemoveResult> {
  const env = o.env ?? process.env;
  const r = findWorktree(sel, { ...o, env });
  return removeRecord(r, { ...o, env });
}

async function removeRecord(r: WorktreeRecord, o: { force?: boolean; deleteBranch?: boolean; env: Source }): Promise<RemoveResult> {
  const f = await factsOf(r);
  if (f.exists && f.dirty !== false && !o.force) throw new RelayError("conflict", `${r.name} (${r.path}) has uncommitted changes`, "Commit or stash them, or pass --force to throw them away.");
  if (o.deleteBranch && f.unmerged && !o.force) throw new RelayError("conflict", `branch ${r.branch} has ${f.unmerged} unmerged commit(s)`, "Merge it first (capcomd worktree merge), or pass --force with --delete-branch.");
  const s = settingsOf(r.project.path, o.env);
  const teardown = f.exists && s.teardown ? await runScript(s.teardown, r.path, r.env) : null;
  if (f.exists) await removeSimulators(r);
  const g = await git(r.project.path);
  if (f.exists) {
    const rm = await g.run(["worktree", "remove", "--force", r.path]);
    if (rm.code !== 0 && existsSync(r.path)) rmSync(r.path, { recursive: true, force: true });
  }
  await g.run(["worktree", "prune"]);
  const del = (f.unmerged === 0 || (o.deleteBranch && o.force)) ? await g.run(["branch", "-D", r.branch]) : null;
  dropRecord(r.id, o.env);
  const branchDeleted = del?.code === 0;
  return { id: r.id, path: r.path, removed: true, branch: r.branch, branchDeleted, teardown,
    why: branchDeleted ? "removed, its branch merged and deleted" : f.unmerged ? `removed; branch ${r.branch} kept (${f.unmerged} unmerged commit(s))` : `removed; branch ${r.branch} kept` };
}

/** Its simulator devices go with it: every device in its private set, and the default-set device named for it. */
async function removeSimulators(r: WorktreeRecord): Promise<void> {
  if (process.platform !== "darwin" || !r.env.CAPCOMD_SIM_SET) return;
  const set = r.env.CAPCOMD_SIM_SET;
  if (existsSync(set)) {
    Bun.spawnSync(["xcrun", "simctl", "--set", set, "shutdown", "all"], { stdout: "ignore", stderr: "ignore" });
    Bun.spawnSync(["xcrun", "simctl", "--set", set, "delete", "all"], { stdout: "ignore", stderr: "ignore" });
  }
  const name = r.env.CAPCOMD_SIM_DEVICE;
  if (!name) return;
  const l = Bun.spawnSync(["xcrun", "simctl", "list", "devices", "-j"], { stdout: "pipe", stderr: "ignore" });
  if (l.exitCode !== 0) return;
  try {
    const devs = Object.values(JSON.parse(l.stdout.toString()).devices ?? {}).flat() as Array<{ name: string; udid: string }>;
    for (const d of devs.filter((d) => d.name === name)) {
      Bun.spawnSync(["xcrun", "simctl", "shutdown", d.udid], { stdout: "ignore", stderr: "ignore" });
      Bun.spawnSync(["xcrun", "simctl", "delete", d.udid], { stdout: "ignore", stderr: "ignore" });
    }
  } catch { /* nothing to remove */ }
}

/** Every worktree past its lifetime that ./model.ts sweepDecision lets go: removed (its branch kept unless merged). */
export async function sweepWorktrees(o: { env?: Source; now?: number; dryRun?: boolean } = {}): Promise<Array<{ id: string; name: string; action: "removed" | "kept"; why: string }>> {
  const env = o.env ?? process.env, now = o.now ?? Date.now();
  const out: Array<{ id: string; name: string; action: "removed" | "kept"; why: string }> = [];
  for (const r of listRecords(env)) {
    if (r.expiresAt === null || r.expiresAt > now) continue;
    const f = await factsOf(r);
    const d = sweepDecision(r, f, now);
    if (d.do === "keep" || o.dryRun) { out.push({ id: r.id, name: r.name, action: "kept", why: d.why }); continue; }
    const res = await removeRecord(r, { force: false, deleteBranch: d.deleteBranch, env }).catch((e: Error) => ({ removed: false, why: e.message }));
    out.push({ id: r.id, name: r.name, action: res.removed ? "removed" : "kept", why: res.removed ? d.why : res.why });
  }
  return out;
}

// ---- the bridge to verify and merge -------------------------------------------------------------------------------

/** The worktree as a "sandbox" for src/merge/transfer.ts: commands on this host in its folder, git under the host repo
 *  policy (its settings through GIT_CONFIG_COUNT, which beat every config file but the command line's). */
function localBox(env: Source, genv: Record<string, string>) {
  const base: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "TMPDIR", "LANG"]) if (env[k]) base[k] = env[k]!;
  return {
    exec: async (cmd: string[], o?: { cwd?: string; timeoutMs?: number }) => {
      const p = Bun.spawn(cmd, { ...(o?.cwd ? { cwd: o.cwd } : {}), env: { ...base, ...genv }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      const timer = o?.timeoutMs ? setTimeout(() => p.kill("SIGKILL"), o.timeoutMs) : null;
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      if (timer) clearTimeout(timer);
      return { code, stdout, stderr };
    },
    upload: async (path: string, data: Uint8Array) => { await Bun.write(path, data); },
    download: async (path: string) => new Uint8Array(await Bun.file(path).arrayBuffer()),
  };
}

/** The run a bridge call acts on: `runId`, else the worktree's own. */
function runOf(r: WorktreeRecord, runId?: string): string {
  const id = runId ?? r.links.runId;
  if (!id) throw new RelayError("usage", `worktree ${r.name} isn't linked to a run`, `Pass --run-id (a run made with \`capcomd run new\` for this project), or link it: capcomd worktree set ${r.id} --run-id RUN.`);
  return id;
}

/**
 * The worktree's committed branch tip pushed to the run's repository as `refs/heads/<branch>`, through the host's mirror
 * (bundled here, checked by receiveBundle, pushed from the mirror by URL). Uncommitted changes are refused: verify tests
 * commits. A plain push: a branch that moved on the remote is a conflict, never overwritten.
 */
export async function pushWorktree(sel: string, o: { runId?: string; cwd?: string; env?: Source; now?: number; remote?: { remote: string; workdir: string } } = {}): Promise<WorktreeRecord & { sha: string }> {
  const env = o.env ?? process.env;
  const r = findWorktree(sel, { ...o, env });
  const runId = o.remote ? (o.runId ?? r.links.runId ?? "") : runOf(r, o.runId);
  const f = await factsOf(r);
  if (!f.exists) throw new RelayError("not_found", `${r.path} is gone`, "capcomd worktree rm it.");
  if (f.dirty) throw new RelayError("conflict", `${r.name} has uncommitted changes`, "Commit them first: verify tests a commit.");
  const sha = f.head!;
  const h = o.remote ?? await runRemote(runId, env);
  const T = await import("../merge/transfer");
  try {
    await T.pushFromSandbox(h, localBox(env, (await import("../merge/host-git")).hostPolicyEnv()), r.path, { sha, ref: `refs/heads/${r.branch}` });
  } catch (e) {
    throw new RelayError("conflict", `pushing ${r.branch} (${sha.slice(0, 12)}) failed: ${(e as Error).message.slice(-400)}`, "A branch that moved on the remote isn't overwritten: rebase onto it, or use another branch.");
  }
  r.pushed = { sha, at: o.now ?? Date.now(), runId };
  if (runId && !r.links.runId) r.links.runId = runId;
  r.updatedAt = o.now ?? Date.now();
  writeRecord(r, env);
  return { ...r, sha };
}

async function runRemote(runId: string, env: Source): Promise<{ remote: string; workdir: string }> {
  const { runRepoEnv } = await import("../merge/run-config");
  const { loadMergeConfig } = await import("../merge/config");
  const cfg = loadMergeConfig({ ...env, ...(await runRepoEnv(runId)) });
  if (!cfg) throw new RelayError("config", `run ${runId} has no repository`, "Make the run in the project's checkout (capcomd run new), so it records its repository.");
  return { remote: cfg.remote, workdir: cfg.workdir };
}

/** Push, then verify the branch with the run's checks and reviewer (capcomd verify): its vfy-… id, kept on the record. */
export async function verifyWorktree(sel: string, o: { runId?: string; check?: string; timeoutMs?: number; cwd?: string; env?: Source } = {}) {
  const env = o.env ?? process.env;
  const pushed = await pushWorktree(sel, o);
  const runId = pushed.pushed!.runId;
  const D = await import("../mcp/driver");
  const v: any = await D.verify({ runId, ref: pushed.branch, ...(o.check ? { check: o.check } : {}), timeoutMs: o.timeoutMs ?? 0 });
  const r = findWorktree(`id:${pushed.id}`, { env });
  const pass = v?.state === "passed" ? true : v?.state === "failed" ? false : null;
  r.verify = { id: v.id, runId, sha: pushed.sha, state: String(v.state ?? "running"), pass };
  if (pass) r.status = "verified";
  r.updatedAt = Date.now();
  writeRecord(r, env);
  return { worktree: r, verify: v };
}

/** Land exactly the commit its passing verify tested (capcomd merge --require). New commits since that verify refuse. */
export async function mergeWorktree(sel: string, o: { runId?: string; require?: string; id?: string; timeoutMs?: number; cwd?: string; env?: Source } = {}) {
  const env = o.env ?? process.env;
  const r = findWorktree(sel, { ...o, env });
  const runId = runOf(r, o.runId ?? r.verify?.runId);
  const D = await import("../mcp/driver");
  if (o.id) {
    const m: any = await D.merge({ runId, id: o.id, timeoutMs: o.timeoutMs ?? 0 });
    return { worktree: settleMerge(r, m, runId, env), merge: m };
  }
  const require = o.require ?? r.verify?.id;
  if (!require) throw new RelayError("usage", `${r.name} has no verify to merge`, `capcomd worktree verify ${r.id} first.`);
  const f = await factsOf(r);
  if (r.verify && f.head && f.head !== r.verify.sha && !o.require) throw new RelayError("conflict", `${r.name} moved since its verify (${r.verify.sha.slice(0, 12)} → ${f.head.slice(0, 12)})`, `Verify it again: capcomd worktree verify ${r.id}.`);
  const m: any = await D.merge({ runId, ref: r.branch, require, timeoutMs: o.timeoutMs ?? 0 });
  return { worktree: settleMerge(r, m, runId, env), merge: m };
}

function settleMerge(r: WorktreeRecord, m: any, runId: string, env: Source): WorktreeRecord {
  r.merge = { id: String(m?.id ?? ""), runId, state: String(m?.state ?? "running") };
  if (m?.state === "merged") r.status = "merged";
  r.updatedAt = Date.now();
  writeRecord(r, env);
  return r;
}

/** A record with what git says of it now (show, list --facts). */
export async function describe(r: WorktreeRecord) {
  return { ...r, git: await factsOf(r) };
}
