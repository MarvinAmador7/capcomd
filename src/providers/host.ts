// ADR-028: This Mac as a sandbox provider ("host"). A machine is a set of folders and processes on this Mac, under the
// user's own account: no VM, no container, and no sandbox of capcomd's (the owner's decision, 2026-11-30). Its agents
// run their CLI in the CLI's own sandbox and permission mode (Codex's Seatbelt workspace-write, Claude Code's sandbox:
// src/agents/config.ts and the agent providers), with the user's HOME, so their own logins and settings apply. What this
// provider adds is what makes parallel agents safe to run side by side and to clean up after:
//  - a machine's commands get exactly the env they are given (capcomd's own variables never leak in), plus the user's
//    HOME, PATH, USER, SHELL, TMPDIR and LANG, and its name (CAPCOMD_HOST_MACHINE), each in a process group of its own;
//  - `destroy` kills what the machine left running (the agent CLI runs in a session of its own, so the exec's group
//    isn't enough: machinePids), removes the worktrees made for it (src/worktrees: their simulators too) and the
//    folders it used;
//  - each machine has a delete-after time in a ledger, and `sweep` removes the expired ones (the daemon's timer).
// The agent's checkout is a git worktree of the project's checkout (the runner's host path, src/agents/runner.ts).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { homedir, userInfo } from "os";
import { dirname, join, resolve } from "path";
import { capcomdHome } from "../utils/home";
import { SandboxConfigError, SandboxNotFoundError } from "./boxd-errors";
import { machineNameFor } from "./machines";
import { MACHINE_PREFIX, type ExecResult, type SandboxProvider, type VmId, type VmInfo, type VmSpec } from "./sandbox";

type Source = Record<string, string | undefined>;

/** The machine's name in every process's environment it starts (for the agent's own scripts; macOS hides other
 *  processes' environments, so destroy doesn't search for it). */
export const MACHINE_TAG = "CAPCOMD_HOST_MACHINE";

/** Where This Mac keeps its machines' folders: `<CAPCOMD_HOME>/host` (agent work, job machines, the ledger). */
export const hostRoot = (env: Source = process.env) => join(capcomdHome(env), "host");
/** The agents' work folder on This Mac (src/agents/config.ts agentWorkdir): `<CAPCOMD_HOME>/host/work`. */
export const hostWorkdir = (env: Source = process.env) => join(hostRoot(env), "work");
/** The in-VM CLI spools of the agents on this host (src/primitives/ops.ts): `<CAPCOMD_HOME>/host/rpc/<run>/<agent>`. */
export const hostRpcRoot = (env: Source = process.env) => join(hostRoot(env), "rpc");

/** The user's PATH for agents: the daemon's, then the usual places for Homebrew, ~/.local/bin, /usr/local/bin. A
 *  launchd service starts with a short PATH; the agent CLIs (claude, codex) and the developer's tools live there. */
export function userPath(env: Source = process.env): string {
  // CAPCOMD_HOST_PATH: exactly this PATH instead (a user's choice, and tests').
  if (env.CAPCOMD_HOST_PATH) return env.CAPCOMD_HOST_PATH;
  const home = env.HOME || homedir();
  const parts = [...(env.PATH ?? "").split(":"), "/opt/homebrew/bin", "/opt/homebrew/sbin", `${home}/.local/bin`, `${home}/.bun/bin`, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return [...new Set(parts.filter(Boolean))].join(":");
}

/** Who the agents run as: the user's HOME (their Claude Code and Codex logins and settings) and PATH. */
export function hostUser(env: Source = process.env): { home: string; path: string } {
  return { home: env.HOME || homedir(), path: userPath(env) };
}

/** What every command gets from the user's session besides the env it is given (never capcomd's own variables). */
function userBase(env: Source): Record<string, string> {
  const u = (() => { try { return userInfo(); } catch { return null; } })();
  const base: Record<string, string> = { HOME: env.HOME || homedir(), PATH: userPath(env), USER: env.USER || u?.username || "", LOGNAME: env.LOGNAME || u?.username || "", SHELL: env.SHELL || u?.shell || "/bin/zsh", LANG: env.LANG || "en_US.UTF-8" };
  if (env.TMPDIR) base.TMPDIR = env.TMPDIR;
  for (const k of Object.keys(base)) if (!base[k]) delete base[k];
  return base;
}

interface Machine { name: string; idemKey: string; createdAt: number; deleteAt: number; labels: Record<string, string>; dirs: string[]; processDirs?: string[]; parked?: boolean }

export interface HostProviderOptions {
  /** Default <CAPCOMD_HOME>/host. */
  root?: string;
  env?: Source;
  /** The merge work folder, whose `checks-*` folders verify's sandbox uses (default CAPCOMD_WORKDIR or <CAPCOMD_HOME>/work). */
  mergeWork?: string;
}

export class HostProvider implements SandboxProvider {
  readonly root: string;
  private readonly env: Source;
  private readonly ledgerPath: string;
  private readonly tracked: string[];

  constructor(o: HostProviderOptions = {}) {
    this.env = o.env ?? process.env;
    this.root = resolve(o.root ?? hostRoot(this.env));
    this.ledgerPath = join(this.root, "machines.json");
    const { tmpdir } = require("os") as typeof import("os");
    const mergeWork = o.mergeWork ?? (this.env.CAPCOMD_WORKDIR || join(capcomdHome(this.env), "work"));
    // In this order: the agents' work, the job machines, the RPC spools (src/primitives/ops.ts), verify's checks, and
    // the spools' folder in TMPDIR before they moved to capcomd's home (a machine made by an older daemon).
    this.tracked = [join(this.root, "work"), join(this.root, "jobs"), join(this.root, "rpc"), mergeWork, join(tmpdir(), "capcomd-rpc")].map((p) => resolve(p));
  }

  /** Runner's host path (src/agents/runner.ts): the agents run as the user. */
  hostUser(): { home: string; path: string } { return hostUser(this.env); }

  // ---- the ledger -------------------------------------------------------------------------------------------------
  private ledger(): Record<string, Machine> {
    try { return JSON.parse(readFileSync(this.ledgerPath, "utf8")); } catch { return {}; }
  }
  private save(l: Record<string, Machine>): void {
    mkdirSync(this.root, { recursive: true });
    const tmp = `${this.ledgerPath}.${process.pid}.${Math.random().toString(36).slice(2)}`;
    writeFileSync(tmp, JSON.stringify(l, null, 1));
    renameSync(tmp, this.ledgerPath);
  }
  private update(fn: (l: Record<string, Machine>) => void): void { const l = this.ledger(); fn(l); this.save(l); }
  private must(id: VmId): Machine {
    const m = this.ledger()[id];
    if (!m) throw new SandboxNotFoundError(`This Mac machine ${id} not found`, id);
    return m;
  }

  /** A path a machine uses, kept so `destroy` removes it: the folder right under the work root (`<work>/<agent>`), or
   *  two levels under the spool and job-machine roots (`<root>/<run>/<agent>`), or verify's `checks-<tree>` folder in
   *  the merge work folder (nothing else there: the host's mirrors live in it). */
  private track(id: VmId, path: string | undefined): void {
    if (!path) return;
    const p = resolve(path);
    const check = /^(.*\/checks-([a-f0-9]{32}))\/repo$/.exec(p);
    if (check) {
      const m = this.ledger()[id];
      // Check worktrees belong exclusively to the allocator. Only process discovery belongs here.
      if (m?.labels.purpose === "checks" && m.idemKey.endsWith("-" + check[2]) && !m.processDirs?.includes(check[1]!)) {
        this.update(l => { if (l[id]) l[id]!.processDirs = [check[1]!]; });
      }
      return;
    }
    for (const [i, r] of this.tracked.entries()) {
      if (!p.startsWith(r + "/")) continue;
      const rel = p.slice(r.length + 1).split("/");
      const depth = i === 1 || i === 2 || i === 4 ? 2 : 1;
      if (rel.length < depth) return;
      if (i === 3 && !/^checks-[0-9a-f]+(\.tar)?$/.test(rel[0]!)) return;
      const dir = join(r, ...rel.slice(0, depth));
      if (!this.ledger()[id]?.dirs.includes(dir)) this.update((l) => { if (l[id] && !l[id]!.dirs.includes(dir)) l[id]!.dirs.push(dir); });
      return;
    }
  }

  // ---- the seam ---------------------------------------------------------------------------------------------------
  async ensure(spec: VmSpec): Promise<{ id: VmId; created: boolean }> {
    if (process.platform !== "darwin" && this.env.CAPCOMD_HOST_ANY_OS !== "1") throw new SandboxConfigError("This Mac runs agents on macOS only");
    if (!spec.egressAllow?.length) throw new SandboxConfigError("refusing to create a sandbox with an empty egress list (\"*\" means unrestricted)");
    const name = machineNameFor(spec.idemKey);
    if (this.ledger()[name]) return { id: name, created: false };
    const now = Date.now();
    this.update((l) => { l[name] ??= { name, idemKey: spec.idemKey, createdAt: now, deleteAt: now + spec.ttlSeconds * 1000, labels: { ...spec.labels }, dirs: [] }; });
    return { id: name, created: true };
  }

  async waitReady(id: VmId): Promise<void> { this.must(id); }

  /** argv on this Mac, in a process group of its own (killed whole at the deadline), with exactly `opts.env` over the
   *  user's session basics and the machine's tag. */
  async exec(id: VmId, cmd: string[], opts: { env?: Record<string, string>; timeoutMs?: number; cwd?: string } = {}): Promise<ExecResult> {
    this.must(id);
    this.track(id, opts.cwd);
    if (opts.cwd) mkdirSync(opts.cwd, { recursive: true });
    let p: ReturnType<typeof Bun.spawn>;
    try {
      const env: Record<string, string> = { ...userBase(this.env), ...(opts.env ?? {}), [MACHINE_TAG]: id };
      // The runner's scripts use GNU `setsid` and `timeout`, which macOS lacks: the perl stand-ins the host test sandbox
      // uses, last on PATH (whatever PATH the command was given), so the user's own GNU coreutils win.
      const shims = (require("./fake") as typeof import("./fake")).hostShimDir();
      if (shims) env.PATH = [env.PATH, shims].filter(Boolean).join(":");
      p = Bun.spawn(cmd, { ...(opts.cwd ? { cwd: opts.cwd } : {}), env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
    } catch (e) {
      return { code: 127, stdout: "", stderr: `${cmd[0]}: ${(e as Error).message}` };
    }
    let timedOut = false;
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; killGroup(p.pid, "SIGTERM"); setTimeout(() => killGroup(p.pid, "SIGKILL"), 5000).unref?.(); }, opts.timeoutMs) : null;
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout as ReadableStream).text(), new Response(p.stderr as ReadableStream).text(), p.exited]);
    if (timer) clearTimeout(timer);
    return { code: timedOut ? 124 : code, stdout, stderr };
  }

  async upload(id: VmId, path: string, data: Uint8Array): Promise<void> {
    this.must(id);
    this.track(id, path);
    mkdirSync(dirname(path), { recursive: true });
    await Bun.write(path, data);
  }

  async download(id: VmId, path: string): Promise<Uint8Array> {
    this.must(id);
    if (!existsSync(path)) throw new SandboxConfigError(`${path} doesn't exist on This Mac`, id);
    return new Uint8Array(await Bun.file(path).arrayBuffer());
  }

  /** No egress allowlist: the agent's network is its harness's sandbox's business (caps.egressAllowlist false). */
  async setEgress(): Promise<void> {}
  async checkpoint(): Promise<void> { throw new SandboxConfigError("This Mac has no checkpoints"); }
  async restore(): Promise<void> { throw new SandboxConfigError("This Mac has no checkpoints"); }
  async snapshot(): Promise<void> { throw new SandboxConfigError("This Mac has no snapshots"); }
  async suspend(id: VmId): Promise<void> { signalMachine(this.dirsOf(id), "SIGSTOP"); }
  async resume(id: VmId): Promise<void> { signalMachine(this.dirsOf(id), "SIGCONT"); }

  /** ADR-026 §6: a planner whose turn ended keeps its checkout and its CLI, still running, for the next message (the
   *  runner's `rested` CLI, src/agents/warm.ts). Nothing to stop: this only says it isn't at work (`running`). */
  async hibernate(id: VmId): Promise<void> { this.must(id); this.update((l) => { if (l[id]) l[id]!.parked = true; }); }
  async wake(id: VmId): Promise<void> { this.must(id); this.update((l) => { if (l[id]) delete l[id]!.parked; }); }

  /** The folders a machine's processes may run in: the ones it used, and its worktrees'. */
  private dirsOf(id: VmId): string[] {
    const m = this.must(id);
    const { listRecords } = require("../worktrees/service") as typeof import("../worktrees/service");
    return [...m.dirs, ...(m.processDirs ?? []), ...listRecords(this.env).filter((r) => r.links.machine === id).map((r) => r.path)];
  }

  /** Idempotent: its processes killed, its worktrees (and their simulators) and folders removed, its record dropped. */
  async destroy(id: VmId): Promise<void> {
    const m = this.ledger()[id];
    if (!m) return;
    const S = await import("../worktrees/service");
    // A resumed attempt can already own this path when an old destroy is redelivered.
    const released = (dir: string) => !Object.values(this.ledger()).some(other => other.name !== id && other.dirs.includes(dir)) &&
      !S.listRecords(this.env).some(r => r.links.machine !== id && (r.path === dir || r.path.startsWith(dir + "/")));
    const dirs = this.dirsOf(id).filter(released);
    if (signalMachine(dirs, "SIGTERM")) { await Bun.sleep(500); signalMachine(dirs.filter(released), "SIGKILL"); }
    for (const r of S.listRecords(this.env).filter((r) => r.createdBy === "host-sandbox" && r.links.machine === id)) {
      if (released(r.path)) await S.removeWorktree(`id:${r.id}`, { env: this.env }).catch(() => {});
    }
    for (const d of m.dirs) {
      if (!this.tracked.some(r => d.startsWith(r + "/")) || !released(d)) continue;
      if (S.listRecords(this.env).some(r => r.path === d || r.path.startsWith(d + "/"))) continue;
      const repo = join(d, "repo");
      if (existsSync(repo)) {
        const state = await (await import("../merge/host-git")).hostGit(repo).run(["status", "--porcelain"]);
        if (state.code || state.stdout.trim()) continue;
      }
      if (released(d)) rmSync(d, { recursive: true, force: true });
    }
    if (m) this.update((l) => { delete l[id]; });
  }

  async list(prefix: string): Promise<VmInfo[]> {
    return Object.values(this.ledger()).filter((m) => m.name.startsWith(prefix)).map((m) => ({ id: m.name, name: m.name, state: "running", createdAt: m.createdAt, deleteAt: m.deleteAt }));
  }

  async extendTtl(id: VmId, seconds: number): Promise<void> {
    this.must(id);
    this.update((l) => { if (l[id]) l[id]!.deleteAt = Date.now() + seconds * 1000; });
  }

  /** This Mac always answers. */
  async probe(): Promise<void> {}

  /** The machines past their delete-after time, destroyed; their names. */
  async sweep(now = Date.now()): Promise<string[]> {
    const gone: string[] = [];
    for (const m of Object.values(this.ledger())) if (m.deleteAt < now && await this.destroy(m.name).then(() => true, () => false)) gone.push(m.name);
    return gone;
  }

  /** The names of the machines at work now (the capacity's running count): not a planner's between messages. */
  running(): string[] { return Object.values(this.ledger()).filter((m) => m.name.startsWith(MACHINE_PREFIX) && !m.parked).map((m) => m.name); }
}

function killGroup(pid: number, sig: NodeJS.Signals): void {
  try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } }
}

/**
 * The processes a machine left running: the process groups of the pid files in its folders (the runner's `agent.pid` is
 * the agent's session leader: its CLI, the supervisor, the tools they started), and every process of this user whose
 * working directory is inside them (`lsof -d cwd`: a server an agent left running in its worktree). macOS doesn't show
 * another process's environment (`ps -E`, since macOS 26), so the CAPCOMD_HOST_MACHINE tag can't be searched for.
 */
export function machinePids(dirs: string[]): { groups: number[]; pids: number[] } {
  const groups = new Set<number>(), pids = new Set<number>();
  if (!dirs.length) return { groups: [], pids: [] };
  const run = (cmd: string[]) => { try { return Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore" }).stdout.toString(); } catch { return ""; } };
  // Checkout contents are untrusted. Only consider the runner's own receipt, and only if
  // that PID still leads a group whose command names this exact launch path.
  for (const d of dirs) {
    const file = join(d, "agent.pid");
    let pid: number;
    try { pid = Number(readFileSync(file, "utf8").trim()); } catch { continue; }
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) continue;
    const ps = run(["ps", "-ww", "-p", String(pid), "-o", "pgid=", "-o", "command="]).trim();
    if (Number(ps.split(/\s+/, 1)[0]) === pid && (ps.includes(join(d, "run.sh")) || ps.includes(file))) groups.add(pid);
  }
  const lsof = run(["lsof", "-a", "-u", String(process.getuid?.() ?? ""), "-d", "cwd", "-F", "pn"]);
  let pid = 0;
  const roots = dirs.map((d) => resolve(d));
  for (const line of lsof.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid > 1 && pid !== process.pid) {
      const cwd = line.slice(1);
      if (roots.some((r) => cwd === r || cwd.startsWith(r + "/") || cwd.startsWith("/private" + r + "/") || cwd === "/private" + r)) pids.add(pid);
    }
  }
  return { groups: [...groups], pids: [...pids] };
}

/** Every process `machinePids` finds for the machine's folders, signalled. */
function signalMachine(dirs: string[], sig: NodeJS.Signals): number {
  const { groups, pids } = machinePids(dirs);
  for (const g of groups) killGroup(g, sig);
  for (const p of pids) { try { process.kill(p, sig); } catch { /* gone */ } }
  return groups.length + pids.length;
}

/** The engine's sweep (every 5 minutes while This Mac is in use): expired machines destroyed and audited. */
export async function sweepIdleHost(p: Pick<HostProvider, "sweep">, now = Date.now()): Promise<string[]> {
  const gone = await p.sweep(now);
  const { reportMachineDeleted } = await import("./machine-audit");
  for (const name of gone) reportMachineDeleted("host", name, "idle_lifetime");
  return gone;
}
