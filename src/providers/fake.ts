import type {
  SandboxProvider,
  VmId,
  VmSpec,
  ExecResult,
  VmInfo,
} from "./sandbox";
import { lstatSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "fs";
import { SandboxAuthError, SandboxNotFoundError, SandboxNotReadyError, SandboxTimeoutError, SandboxUnavailableError } from "./boxd-errors";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { capcomdHome } from "../utils/home";

/**
 * hostExec runs VM scripts on this host. They target Ubuntu VMs and use GNU `timeout` and `setsid`,
 * which macOS lacks: on non-Linux hosts, put minimal perl stand-ins (and the host's node directory) first on PATH.
 * They live in capcomd's own home (`<CAPCOMD_HOME>/host/shims`), not in TMPDIR: a daemon runs for days, and a temp
 * folder it made at its start is gone by then (a `capcomd-*` cleanup of TMPDIR, the OS's own) while every agent launch
 * still needs `setsid` (2026-12-14: run.sh never ran, no agent.pid, until the daemon was restarted). Each call puts back
 * a stand-in that is missing, so a folder deleted under a running daemon is there again for the next command.
 */
const SHIMS: Record<string, string> = {
  // setsid CMD…: new session, then exec.
  setsid: `#!/bin/sh\nexec perl -MPOSIX -e 'POSIX::setsid(); exec { $ARGV[0] } @ARGV or exit 127' -- "$@"\n`,
  // timeout [-k KILL] SECS CMD…: TERM the command's process group after SECS, exit 124 like GNU. As GNU's, it returns
  // once the command ends: KILL only if it still runs KILL seconds after the TERM (never a fixed KILL-second wait).
  timeout: `#!/bin/sh
k=0; if [ "$1" = "-k" ]; then k=$2; shift 2; fi
s=$1; shift
exec perl -MPOSIX=:sys_wait_h -e '
  my ($k, $s) = (shift, shift);
  my $p = fork; if (!$p) { setpgrp(0, 0); exec { $ARGV[0] } @ARGV or exit 127 }
  $SIG{ALRM} = sub {
    kill "TERM", -$p;
    my $t = $k * 10; select(undef, undef, undef, 0.1) while $t-- > 0 && waitpid($p, WNOHANG) == 0;
    kill "KILL", -$p if $k && $t < 0; waitpid($p, 0); exit 124 };
  alarm $s; waitpid($p, 0); exit($? & 127 ? 128 + ($? & 127) : $? >> 8)' "$k" "$s" "$@"
`,
};
export function hostShimDir(): string | null {
  if (process.platform === "linux") return null;
  const d = join(capcomdHome(), "host", "shims");
  for (const [name, body] of Object.entries(SHIMS)) {
    const f = join(d, name);
    let have: string | null = null;
    try { const info = lstatSync(f); if (info.isFile() && (info.mode & 0o777) === 0o755 && info.size === Buffer.byteLength(body)) have = readFileSync(f, "utf8"); } catch { /* missing */ }
    if (have !== body) {
      mkdirSync(d, { recursive: true });
      // Whole or not at all: a command started meanwhile never runs half a stand-in.
      const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2)}`;
      writeFileSync(tmp, body, { mode: 0o755 });
      chmodSync(tmp, 0o755);
      renameSync(tmp, f);
    }
  }
  return d;
}
/**
 * PATH entry `dir` without `hide`'s tools. Decided once per directory, the first time it is seen: a tool the "VM" itself
 * installs into a directory later (an npm prefix) is not the host's, and stays visible.
 */
const pathEntries = new Map<string, string>();
function visibleDir(dir: string, hide: string[]): string {
  const key = `${dir}\0${hide.join(",")}`;
  const have = pathEntries.get(key);
  // A mirror in TMPDIR that was cleaned away since is made again.
  if (have && (have === dir || existsSync(have))) return have;
  let out = dir;
  try {
    const names = readdirSync(dir);
    if (names.some((f) => hide.includes(f))) {
      out = mkdtempSync(join(tmpdir(), "capcomd-pathmirror-"));
      for (const f of names) if (!hide.includes(f)) try { symlinkSync(join(dir, f), join(out, f)); } catch { /* raced */ }
    }
  } catch { /* no such directory */ }
  pathEntries.set(key, out);
  return out;
}
function hidePathTools(env: Record<string, string>, hide: string[] | undefined): Record<string, string> {
  if (!hide?.length || !env.PATH) return env;
  return { ...env, PATH: env.PATH.split(":").map((dir) => visibleDir(dir, hide)).join(":") };
}
function withHostShims(env: Record<string, string>, hide?: string[]): Record<string, string> {
  const d = hostShimDir();
  if (!d) return hidePathTools(env, hide);
  // VM scripts call node (and npm next to it); the host's may live outside the minimal PATH (Homebrew, nvm):
  // add its directory, never a link to node alone (scripts derive npm from `dirname $(command -v node)`).
  const node = Bun.which("node", { PATH: process.env.PATH ?? "" });
  const nodeDir = node ? dirname(node) : null;
  // Last, as a fallback only: a script's own node (e.g. a VM image's) must win. The hide list applies to the whole
  // PATH, this fallback included: Homebrew's node shares /opt/homebrew/bin with codex, bun and the rest, so adding
  // that directory back as it is would bring a hidden tool back.
  return hidePathTools({ ...env, PATH: [d, env.PATH ?? process.env.PATH ?? "/usr/bin:/bin", nodeDir].filter(Boolean).join(":") }, hide);
}

interface FakeVm {
  id: VmId;
  name: string;
  state: "creating" | "ready" | "suspended" | "hibernated" | "destroyed";
  spec: VmSpec;
  files: Map<string, Uint8Array>;
  checkpoints: Map<string, any>;
  createTime: number;
  /** Set by extendTtl; otherwise the deadline is createTime + ttlSeconds. */
  deleteAt?: number;
}

/**
 * Test hook: the provider fails like a real one in an outage. Until `until` (ms epoch), every call (or only `ops`:
 * ensure, waitReady, exec, upload, download, setEgress, destroy, list, extendTtl, probe) throws `error`: "timeout" (boxd's
 * "Deadline exceeded", the default), "unavailable" (connection refused), "not_found" or "auth" (permanent), or
 * "not_ready" (a machine slow to boot: boxd's waitReady giving up).
 */
export interface FakeFault { until: number; fromFirstCallMs?: number; error?: "timeout" | "unavailable" | "not_found" | "auth" | "not_ready"; ops?: string[] }

export interface FakeProviderOptions {
  /** A JSON file holding a FakeFault, read at every call (engine-process tests: CAPCOMD_FAKE_OUTAGE_FILE). */
  faultFile?: string;
  /**
   * Run exec/upload/download for real on this host (tests of the agent adapter with a fake
   * `claude` binary). Paths are host paths; env is the given env only (plus `inheritEnv`).
   */
  hostExec?: boolean;
  /** Host env names passed through in hostExec mode (e.g. GIT_* fixtures). */
  inheritEnv?: string[];
  /** TEST DOUBLE ONLY, no product behavior: tools of this host (e.g. `bun`, `codex`) a hostExec "VM" must not find on
   *  PATH, whatever the machine running the test has installed, so an image "without bun" is one on every machine. */
  hideTools?: string[];
  /** Records every exec (cmd + env names, never values) for assertions. */
  log?: Array<{ cmd: string[]; envKeys: string[]; env?: Record<string, string> }>;
  /** Test hook: make ensure() fail like boxd does for a bad key ("auth"). */
  failEnsure?: "auth";
  /** Machine env every VM sees (exec env overrides it), e.g. simulated boxd secret placeholders. */
  vmEnv?: Record<string, string>;
  /** ADR-026 §6: model a provider that parks machines (`hibernate`/`wake`, as boxd and Docker have). Off by default, so
   *  agents on the fakes are destroyed when they end, as before (`CAPCOMD_FAKE_HIBERNATE=1` turns it on). */
  hibernate?: boolean;
  /** Test hook: ensure() is held until this file exists (at most 2 minutes), so a test sees an agent while its machine
   *  is being made for as long as it needs, however slow the host (CAPCOMD_FAKE_ENSURE_GATE). */
  ensureGate?: string;
}

export class FakeProvider implements SandboxProvider {
  private vms = new Map<string, FakeVm>();
  private nextId = 1;
  public clock: number = Date.now();
  public egress = new Map<VmId, string[]>();
  /** Simulated boxd snapshots and host-bound secrets (values kept only to assert they never leak). */
  public snapshots = new Map<string, { name: string; status: "pending" | "ready" | "failed"; fromVm: VmId; polls: number }>();
  public secrets = new Map<string, { value: string; scope: string; domains: string[]; placeholder: string }>();
  /** Polls of snapshotGet before a snapshot reports ready (simulates boxd's async build). */
  public snapshotReadyAfter = 1;
  /** Injected outage (tests); `faultFile` is read when this is null. */
  public faults: FakeFault | null = null;
  /** Calls that failed by injection, by method. */
  public faulted: Record<string, number> = {};
  /** Hibernate and wake calls made, in order (tests). */
  public parkLog: Array<{ op: "hibernate" | "wake"; id: VmId }> = [];
  /** ADR-026 §6: present only with `opts.hibernate` (the kernel parks machines only on a provider that has them). */
  hibernate?: (id: VmId) => Promise<void>;
  wake?: (id: VmId) => Promise<void>;
  constructor(readonly opts: FakeProviderOptions = {}) {
    if (opts.hibernate) {
      // Like boxd's hibernate: the machine keeps its files, runs nothing (exec refuses) until woken.
      this.hibernate = async (id) => {
        this.fault("hibernate", id);
        const vm = this.vms.get(id);
        if (!vm || vm.state === "destroyed") throw new SandboxNotFoundError(`VM ${id} not found`, id);
        this.parkLog.push({ op: "hibernate", id });
        vm.state = "hibernated";
      };
      this.wake = async (id) => {
        this.fault("wake", id);
        const vm = this.vms.get(id);
        if (!vm || vm.state === "destroyed") throw new SandboxNotFoundError(`VM ${id} not found`, id);
        this.parkLog.push({ op: "wake", id });
        if (vm.state === "hibernated" || vm.state === "suspended") vm.state = "ready";
      };
    }
  }

  private faultStart: { id: number; at: number } | null = null;
  private fault(op: string, id?: VmId): void {
    let f = this.faults;
    if (!f && this.opts.faultFile) { try { f = JSON.parse(readFileSync(this.opts.faultFile, "utf8")); } catch { f = null; } }
    if (!f || (f.ops && !f.ops.includes(op))) return;
    // The test clock for a short outage starts when the provider is first contacted. Process startup
    // before the first request must not consume the outage. "until" still bounds abandoned fixtures.
    if (Date.now() >= Number(f.until)) return;
    if (f.fromFirstCallMs !== undefined) {
      if (this.faultStart?.id !== f.until) this.faultStart = { id: f.until, at: Date.now() };
      if (Date.now() - this.faultStart.at >= f.fromFirstCallMs) return;
    }
    this.faulted[op] = (this.faulted[op] ?? 0) + 1;
    const where = `machines.${op} failed${id ? ` (vm ${id})` : ""}`;
    switch (f.error ?? "timeout") {
      case "unavailable": throw new SandboxUnavailableError(`${where}: connect ECONNREFUSED 127.0.0.1:9443`, id);
      case "not_found": throw new SandboxNotFoundError(`${where}: machine not found`, id);
      case "auth": throw new SandboxAuthError(`${where}: BOXD_API_KEY was rejected by boxd (AuthenticationError: invalid or expired api key)`, id);
      case "not_ready": throw new SandboxNotReadyError(`VM ${id} not ready within 90000ms`, id);
      default: throw new SandboxTimeoutError(`${where}: Deadline exceeded after 60.000s,remote_addr=127.0.0.1:9443`, id);
    }
  }

  /** Answers unless an injected outage covers "probe". */
  async probe(id?: VmId): Promise<void> { this.fault("probe", id); }

  /** What a VM's own environment holds: vmEnv plus a bxds_ placeholder per bound secret (never the value). */
  machineEnv(): Record<string, string> {
    const env: Record<string, string> = { ...(this.opts.vmEnv ?? {}) };
    for (const [name, s] of this.secrets) env[name] = s.placeholder;
    return env;
  }

  async snapshotCreate(vmId: VmId, name: string) {
    const vm = this.vms.get(vmId);
    if (!vm || vm.state !== "ready") throw new Error(`VM ${vmId} must be running to snapshot`);
    this.snapshots.set(name, { name, status: "pending", fromVm: vmId, polls: 0 });
    return { name, status: "pending" as const, id: `snap-${name}` };
  }
  async snapshotGet(name: string) {
    const s = this.snapshots.get(name);
    if (!s) return null;
    if (s.status === "pending" && ++s.polls >= this.snapshotReadyAfter) s.status = "ready";
    return { name, status: s.status, id: `snap-${name}` };
  }
  async snapshotList() { return [...this.snapshots.values()].map((s) => ({ name: s.name, status: s.status, id: `snap-${s.name}` })); }
  async snapshotDelete(name: string) { this.snapshots.delete(name); }
  async secretSet(name: string, value: string, o: { domains: string[]; scope: string }) {
    if (this.secretsDenied) { const { mapBoxdError } = await import("./boxd-errors"); class PermissionDeniedError extends Error {} throw mapBoxdError(new PermissionDeniedError("secrets require a member credential"), undefined, "secrets.set"); }
    const h = new Bun.CryptoHasher("sha256").update(name + value).digest("hex").slice(0, 24);
    this.secrets.set(name, { value, scope: o.scope, domains: [...o.domains], placeholder: `bxds_${h}` });
  }
  async secretDelete(name: string) { this.secrets.delete(name); }
  /** Test hook: make secrets.* fail like an org-scoped boxd key does. */
  public secretsDenied = false;
  /** Interactive exec: host process with piped stdio (hostExec mode). */
  streamExec(id: VmId, cmd: string[], opts: { env?: Record<string, string> } = {}) {
    const vm = this.vms.get(id);
    if (!vm || vm.state !== "ready") throw new Error(`VM ${id} not ready`);
    if (!this.opts.hostExec) throw new Error("FakeProvider.streamExec needs hostExec");
    this.opts.log?.push({ cmd, envKeys: Object.keys(opts.env ?? {}), env: opts.env });
    const env: Record<string, string> = {};
    for (const k of this.opts.inheritEnv ?? []) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    Object.assign(env, this.machineEnv(), opts.env ?? {});
    const proc = Bun.spawn(cmd, { env: withHostShims(env, this.opts.hideTools), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    async function* merged() { for await (const c of proc.stdout as any) yield c as Uint8Array; }
    return {
      write: (d: string | Uint8Array) => { proc.stdin.write(d); proc.stdin.flush(); },
      end: () => proc.stdin.end(), close: () => proc.kill(), output: merged(), wait: () => proc.exited,
    };
  }

  async secretList() { if (this.secretsDenied) throw new Error("PermissionDenied: secrets require a member credential"); return [...this.secrets.entries()].map(([name, s]) => ({ name, scope: s.scope, domains: s.domains })); }
  specOf(id: VmId): VmSpec | undefined { return this.vms.get(id)?.spec; }

  async ensure(spec: VmSpec): Promise<{ id: VmId; created: boolean }> {
    const gate = this.opts.ensureGate;
    if (gate) for (const t = Date.now(); !existsSync(gate) && Date.now() - t < 120_000;) await new Promise((r) => setTimeout(r, 50));
    this.fault("ensure");
    if (this.opts.failEnsure === "auth") {
      const { mapBoxdError } = await import("./boxd-errors");
      class AuthenticationError extends Error {}
      throw mapBoxdError(new AuthenticationError("invalid or expired API key"), undefined, "machines.create");
    }
    const existing = Array.from(this.vms.values()).find(
      (vm) => vm.name === spec.idemKey && vm.state !== "destroyed"
    );

    if (existing) {
      // A parked machine is woken by an ensure with its key, as boxd's and Docker's are.
      if (existing.state === "hibernated") existing.state = "ready";
      return { id: existing.id, created: false };
    }

    const id = `vm-${this.nextId++}`;
    const vm: FakeVm = {
      id,
      name: spec.idemKey,
      state: "creating",
      spec,
      files: new Map(),
      checkpoints: new Map(),
      createTime: this.clock,
    };
    this.vms.set(id, vm);
    this.egress.set(id, [...spec.egressAllow]);

    setTimeout(() => {
      if (this.vms.get(id)?.state === "creating") {
        this.vms.get(id)!.state = "ready";
      }
    }, 10);

    return { id, created: true };
  }

  async waitReady(id: VmId, timeoutMs: number): Promise<void> {
    this.fault("waitReady", id);
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);

    const start = Date.now();
    while (vm.state === "creating") {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`VM ${id} not ready within ${timeoutMs}ms`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async exec(
    id: VmId,
    cmd: string[],
    opts?: {
      env?: Record<string, string>;
      timeoutMs?: number;
      cwd?: string;
    }
  ): Promise<ExecResult> {
    this.fault("exec", id);
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    if (vm.state !== "ready") throw new Error(`VM ${id} not ready`);
    this.opts.log?.push({ cmd, envKeys: Object.keys(opts?.env ?? {}), env: opts?.env });

    if (this.opts.hostExec) {
      const env: Record<string, string> = {};
      for (const k of this.opts.inheritEnv ?? []) if (process.env[k] !== undefined) env[k] = process.env[k]!;
      Object.assign(env, this.machineEnv(), opts?.env ?? {});
      const proc = Bun.spawn(cmd, { cwd: opts?.cwd, env: withHostShims(env, this.opts.hideTools), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      const timer = opts?.timeoutMs ? setTimeout(() => proc.kill("SIGKILL"), opts.timeoutMs) : null;
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      if (timer) clearTimeout(timer);
      return { code, stdout, stderr };
    }

    if (cmd[0] === "git" && cmd[1] === "commit") {
      return { code: 0, stdout: "[main abc1234] test commit\n", stderr: "" };
    }

    if (cmd[0] === "git" && cmd[1] === "push") {
      return { code: 0, stdout: "", stderr: "" };
    }

    return {
      code: 0,
      stdout: `Executed: ${cmd.join(" ")}`,
      stderr: "",
    };
  }

  async upload(id: VmId, path: string, data: Uint8Array): Promise<void> {
    this.fault("upload", id);
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    if (this.opts.hostExec) { await Bun.write(path, data); return; }
    vm.files.set(path, data);
  }

  async download(id: VmId, path: string): Promise<Uint8Array> {
    this.fault("download", id);
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    if (this.opts.hostExec) return new Uint8Array(await Bun.file(path).arrayBuffer());
    const data = vm.files.get(path);
    if (!data) throw new Error(`File ${path} not found in VM ${id}`);
    return data;
  }

  async setEgress(id: VmId, allow: string[]): Promise<void> {
    this.fault("setEgress", id);
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    this.egress.set(id, [...allow]);
  }

  async checkpoint(id: VmId, name: string): Promise<void> {
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    vm.checkpoints.set(name, { state: vm.state, files: new Map(vm.files) });
  }

  async restore(id: VmId, name: string): Promise<void> {
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    const checkpoint = vm.checkpoints.get(name);
    if (!checkpoint) throw new Error(`Checkpoint ${name} not found`);
    vm.state = checkpoint.state;
    vm.files = new Map(checkpoint.files);
  }

  async snapshot(id: VmId, name: string): Promise<void> {
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    this.snapshots.set(name, { name, status: "ready", fromVm: id, polls: 0 });
  }

  async suspend(id: VmId): Promise<void> {
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    vm.state = "suspended";
  }

  async resume(id: VmId): Promise<void> {
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    if (vm.state === "suspended") {
      vm.state = "ready";
    }
  }

  async extendTtl(id: VmId, seconds: number): Promise<void> {
    this.fault("extendTtl", id);
    const vm = this.vms.get(id);
    if (!vm) throw new Error(`VM ${id} not found`);
    vm.deleteAt = this.clock + seconds * 1000;
  }

  async destroy(id: VmId): Promise<void> {
    this.fault("destroy", id);
    const vm = this.vms.get(id);
    if (!vm) return;
    vm.state = "destroyed";
  }

  async list(prefix: string): Promise<VmInfo[]> {
    this.fault("list");
    const result: VmInfo[] = [];
    for (const vm of this.vms.values()) {
      if (vm.name.startsWith(prefix) && vm.state !== "destroyed") {
        const shouldReap =
          vm.spec.ttlSeconds > 0 &&
          this.clock > (vm.deleteAt ?? vm.createTime + vm.spec.ttlSeconds * 1000);
        if (!shouldReap) {
          result.push({
            id: vm.id,
            name: vm.name,
            state: vm.state,
          });
        }
      }
    }
    return result;
  }

  advanceClock(ms: number): void {
    this.clock += ms;
  }
}
