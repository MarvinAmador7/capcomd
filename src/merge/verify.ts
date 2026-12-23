import { allocateCheck } from "./check-workspace";
import { randomUUID } from "crypto";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Git } from "./git";
import type { ManagedCheck } from "../verification/bun-recovery";
import { asHostGit, copyCheckCommit, hostGit } from "./host-git";
import { realSandbox } from "../providers/registry";
import { HOST_CHECK_DROP_NAMES, hostCheckDropPrefixes } from "../plugins/env-families";

/**
 * Where verify's check command runs. The tree under test is agent-written code, so with real agents (a provider
 * that isolates them: a VM or a container) it runs in a throwaway sandbox of that provider ("vm"), never on the
 * orchestrator host. The test fakes run it on the host. CAPCOMD_CHECKS=vm|host overrides.
 */
export type ChecksMode = "vm" | "host";
export function checksMode(source: Record<string, string | undefined> = process.env): ChecksMode {
  const m = (source.CAPCOMD_CHECKS ?? "").toLowerCase();
  if (m === "vm" || m === "host") return m;
  return realSandbox(source) ? "vm" : "host";
}

/**
 * How a check run ended. `passed`, `output` (the output's end), `where`, `stage` and `fix` are as they always were.
 * `code`: the command's exit code (0 with no command; 124 when it was stopped at the limit), null when
 * it never started (`stage`). `timedOut`: it was stopped at CAPCOMD_CHECKS_TIMEOUT_MS. `outputFile`: a temporary file
 * with the whole output, written only when asked for (`keepOutput`); the caller deletes it.
 */
export interface ChecksResult { passed: boolean; output: string; where?: ChecksMode | "reused"; stage?: ChecksStage; fix?: string; code: number | null; timedOut: boolean; outputFile?: string; caseFile?: string }

/** Run the repo's test command in the merged worktree. No command configured = pass (reported). `outputChars`: how much
 *  of the output's end is kept (default 4000). `beforeRun`: called just before the command really runs (only with a command), with where it will run; it may wait (`capcomd check` takes a machine
 *  slot there) and returns what to call after. */
export async function runTests(git: Git, command: string, env: Record<string, string>, o: { managed?: ManagedCheck; outputChars?: number; beforeRun?: (where: ChecksMode, source: Record<string, string | undefined>) => Promise<() => void>; keepOutput?: boolean } = {}): Promise<ChecksResult> {
  // `whole`: all of the output, where there is more than `output` keeps.
  const done = (r: ChecksResult, whole = r.output): ChecksResult => (o.keepOutput ? { ...r, outputFile: outputFile(whole) } : r);
  if (!command.trim() && !o.managed) return done({ passed: true, output: "(no test command configured)", code: 0, timedOut: false });
  const keep = o.outputChars ?? 4000;
  let r: ChecksResult, whole: string | undefined;
  // The run's own sandbox, if it was started on one (`capcomd run --sandbox`), else this process's.
  const source = await (await import("../providers/run-sandbox")).runSandboxEnv(env.CAPCOMD_RUN_ID);
  const where = checksMode(source);
  if (o.managed && (where !== "vm" || source.CAPCOMD_SANDBOX !== "host" ||
    command !== (await import("../verification/bun-recovery")).recipeCommand(o.managed.recipe))) {
    return done({ passed: false, code: null, stage: "setup", timedOut: false, where,
      output: "Managed Bun cases require the host sandbox and the exact pinned bun test --isolate file list." });
  }
  const after = o.beforeRun ? await o.beforeRun(where, source) : () => {};
  try {
    if (where === "vm") {
      const { whole: all, ...v } = await runInVm(git, command, env, source, keep, o.managed);
      r = { code: null, timedOut: false, ...v, where: "vm" };
      whole = all;
    }
    else {
      const hostEnv = { ...hostCheckEnv(), ...env };
      const program = firstProgram(command);
      if (program && !(await onPath(program, hostEnv.PATH ?? ""))) r = { passed: false, stage: "setup", output: cantStart(program, command), where: "host", code: null, timedOut: false };
      else {
        // The host has a limit only when one is set (CAPCOMD_CHECKS_TIMEOUT_MS): then the command runs in a process
        // group of its own, which is stopped at the limit. With none it runs as it always did, until it ends.
        const limitMs = process.env.CAPCOMD_CHECKS_TIMEOUT_MS ? CHECKS_TIMEOUT_MS() : 0;
        const bounded = limitMs > 0;
        const proc = Bun.spawn(["sh", "-c", command], { ...(bounded ? { detached: true } : {}), cwd: git.cwd, env: hostEnv, stdout: "pipe", stderr: "pipe" });
        const read = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
        let timedOut = false;
        const timer = bounded ? setTimeout(() => { timedOut = true; try { process.kill(-proc.pid, "SIGKILL"); } catch { proc.kill("SIGKILL"); } }, limitMs) : undefined;
        const code = await proc.exited;
        clearTimeout(timer);
        // Stopped: what it wrote until then, without waiting on a pipe a process outside the group still holds.
        const [out, err] = timedOut ? await Promise.race([read, new Promise<[string, string]>((res) => setTimeout(() => res(["", ""]), 2000))]) : await read;
        whole = out + err;
        if (timedOut) {
          const said = ranTooLong("checks", command, limitMs);
          r = { passed: false, output: `${whole.slice(-Math.max(0, keep - 400))}\n${said}`.slice(-keep), where: "host", code: 124, timedOut: true };
          whole = `${whole}\n${said}`;
        } else r = { passed: code === 0, output: whole.slice(-keep), where: "host", code, timedOut: false };
      }
    }
  } finally { after(); }
  return done(r, whole);
}

/** A temporary file with a check's whole output (the caller's to delete), readable by this user only: a check may print
 *  what it should not. */
function outputFile(whole: string): string {
  const file = join(tmpdir(), `capcomd-check-output-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.txt`);
  writeFileSync(file, whole, { mode: 0o600 });
  return file;
}

/** What a check stopped at its limit says after its output. */
function ranTooLong(tag: string, command: string, limitMs: number): string {
  const took = limitMs % 60_000 ? `${Math.max(1, Math.ceil(limitMs / 1000))} s` : `${limitMs / 60_000} min`;
  return `${tag}: \`${command}\` didn't finish within ${took} (CAPCOMD_CHECKS_TIMEOUT_MS), so it was stopped. A check must end on its own: name a faster command for it (the project's \`run.checks\`), or raise the limit.`;
}

const CREDENTIAL_NAMED = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i;
/**
 * The environment a check gets on the host (fake sandboxes, or CAPCOMD_CHECKS=host): the operator's, minus what could
 * act as them: capcomd's own settings, every agent provider's families (`describe().envPrefixes`) and GitHub's keys,
 * anything named like a key, token, secret, password or credential, git credential config and the SSH agent
 * (src/plugins/env-families.ts), whatever their case. Toolchain variables (PATH, HOME, BUN_INSTALL, …) stay, so
 * checks run as they would in the operator's shell. (The VM path passes only the run, task and target ids.)
 */
export function hostCheckEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const prefixes = hostCheckDropPrefixes();
  const drop = (k: string) => { const n = k.toUpperCase(); return HOST_CHECK_DROP_NAMES.has(n) || prefixes.some((p) => n.startsWith(p)) || CREDENTIAL_NAMED.test(k); };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) if (v !== undefined && !drop(k)) out[k] = v;
  return out;
}

const CHECKS_TIMEOUT_MS = () => {
  const limit = Number(process.env.CAPCOMD_CHECKS_TIMEOUT_MS);
  return Number.isFinite(limit) && limit > 0 ? limit : 0;
};

/** An exec that ran past the deadline it was given (the sandbox kept answering): the command's doing, never an outage.
 *  boxd's SDK rejects such an exec ("exec timed out after N ms") where the seam contract says exit 124 (seam.ts). */
export function execTimedOut(e: unknown): boolean {
  const kind = (e as { kind?: string } | null)?.kind;
  return kind === "exec_timeout" || ((kind === "timeout" || e instanceof Error) && /exec timed out after \d+ ?ms/.test(String((e as Error)?.message ?? "")));
}

/**
 * The VM path: a fresh VM from the env snapshot (CLIs and baked deps, no credentials: never an auth
 * snapshot), only the package registries as egress, the exact tree under test (`git archive` of HEAD,
 * no .git), deps reused from the snapshot when the lockfile matches (else installed), the command with
 * only the run/task/target ids in its env, and the VM always destroyed.
 *
 * This Mac (the host sandbox, ADR-028) has no VM: its checks run as its agents do (src/agents/runner.ts), with the
 * user's own HOME and PATH, in a real git checkout of that tree (a private Git repository, so the project's own
 * git commands work), removed afterwards. Nothing is installed for them but the branch's dependencies, with the
 * package manager the user has.
 */
/** Why checks didn't pass when it wasn't the check command: the sandbox couldn't be set up (`setup`: a missing tool, an
 *  upload), or the branch's dependencies didn't install (`deps`). Absent: the command ran and failed. */
export type ChecksStage = "setup" | "deps";

/**
 * The first program a check command runs, when it is a plain name looked up on PATH (`bun` of `bun run typecheck &&
 * bun run test:fast`; leading `NAME=value` assignments are skipped). null when it isn't one: a path (`./check.sh`), a
 * subshell or a group, a quoted or computed word. A shell builtin or keyword comes back as it is; `command -v` knows it.
 */
export function firstProgram(command: string): string | null {
  const rest = command.replace(/^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s'"`$\\;&|()<>]*\s+)*/, "");
  return /^([A-Za-z0-9_.+-]+)(?=$|[\s;&|])/.exec(rest)?.[1] ?? null;
}

/** Whether `sh` finds `program` on `path` (a builtin or a keyword is found too). */
async function onPath(program: string, path: string): Promise<boolean> {
  const p = Bun.spawn(["/bin/sh", "-c", 'command -v "$1" >/dev/null 2>&1', "sh", program], { env: { PATH: path }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  return (await p.exited) === 0;
}

/** What a check that couldn't start says: nothing of the branch was run. */
const cantStart = (program: string, command: string) => `checks: ${program} isn't on the PATH the checks run with, so \`${command.length > 300 ? `${command.slice(0, 300)}…` : command}\` couldn't start (the checks didn't run). Install ${program} where the checks find it, or name another command for the check.`;

/** The agent home and the PATH a check's commands get in its sandbox (a VM, a container; not This Mac, whose checks
 *  run as the user: runInVm). */
async function checksHome(source: Record<string, string | undefined>) {
  const { loadAgentConfig } = await import("../agents/config");
  const { agentHome, agentPath } = await import("../agents/runner");
  const cfg = loadAgentConfig({ ...source, CAPCOMD_CREDENTIALS: "auto", CAPCOMD_AGENT: "fake" });
  const home = agentHome(cfg);
  return { cfg, home, path: agentPath(home) };
}

/** The PATH a run's checks get on This Mac (the host sandbox): the user's own, as its agents' (src/providers/host.ts
 *  hostUser), then the stand-ins This Mac's machines get last (its exec). */
export async function hostChecksPath(source: Record<string, string | undefined> = process.env): Promise<string> {
  const { path } = (await import("../providers/host")).hostUser(source);
  const shims = (await import("../providers/fake")).hostShimDir();
  return [path, shims].filter(Boolean).join(":");
}

/**
 * The named checks whose first program `sh` doesn't find on `path`: what `capcomd run` asks of the project's checks
 * before a run starts on This Mac, so a check that could never start is said then, not after the agents' work.
 * `installable`: programs the checks sandbox installs itself when missing (a bun project's bun, src/env/build.ts).
 */
export async function missingCheckPrograms(checks: Record<string, string>, path: string, installable: string[] = []): Promise<Array<{ check: string; program: string; command: string }>> {
  const out: Array<{ check: string; program: string; command: string }> = [];
  for (const [check, command] of Object.entries(checks)) {
    const program = typeof command === "string" ? firstProgram(command) : null;
    if (program && !installable.includes(program) && !(await onPath(program, path))) out.push({ check, program, command });
  }
  return out;
}

/** This Mac's checks: the project checks that can't start there (missingCheckPrograms on the checks' PATH). Nothing
 *  is installed for them: they run with what the user has. */
export async function hostChecksMissing(checks: Record<string, string>, source: Record<string, string | undefined> = process.env) {
  return missingCheckPrograms(checks, await hostChecksPath(source));
}

type HostAware = { hostUser?: () => { home: string; path: string } | Promise<{ home: string; path: string }> };

async function runInVm(git: Git, command: string, env: Record<string, string>, source: Record<string, string | undefined> = process.env, keep = 4000, managed?: ManagedCheck): Promise<{ caseFile?: string; passed: boolean; output: string; stage?: ChecksStage; fix?: string; code?: number | null; timedOut?: boolean; whole?: string }> {
  const { providerNamed } = await import("../dependencies");
  const { BASE_EGRESS } = await import("../agents/config");
  const { templateDir, sq } = await import("../agents/runner");
  const { resolveEnvSnapshot } = await import("../env/resolve");
  const provider = providerNamed(source.CAPCOMD_SANDBOX);
  const { cfg, home, path } = await checksHome(source);
  // This Mac: who its agents run as (the runner's own rule), and what its messages call the place.
  const user = typeof (provider as HostAware).hostUser === "function" ? await (provider as HostAware).hostUser!() : null;
  const tag = user ? "checks on This Mac" : "checks VM";
  const commit = (await git.ok(["rev-parse", "HEAD"])).trim();
  const tree = (await git.ok(["rev-parse", commit + "^{tree}"])).trim();
  const workspaceId = randomUUID().replaceAll("-", "");
  let W = `${cfg.workdir}/checks-${workspaceId}`;
  let allocation: ReturnType<typeof allocateCheck> | undefined;
  const snap = resolveEnvSnapshot(source);
  const idemKey = `capcomd-checks-${env.CAPCOMD_RUN_ID ?? "run"}-${env.CAPCOMD_TASK_ID ?? "task"}-${workspaceId}`;
  // capcomd's own job: recorded so the place's Machines list shows it as the run's checks, not as left behind.
  const { recordJobMachine } = await import("../providers/machines");
  const { sandboxName } = await import("../providers/registry");
  let place: string | null = source.CAPCOMD_SANDBOX ?? null;
  if (!place) { try { place = sandboxName(source); } catch { /* unknown: recorded as such */ } }
  const release = recordJobMachine({ idemKey, sandbox: place, kind: "check", purpose: "checks", runId: env.CAPCOMD_RUN_ID ?? null, taskId: env.CAPCOMD_TASK_ID ?? null, ttlSeconds: 3600 });
  let id: string;
  try {
    ({ id } = await provider.ensure({
      idemKey, isolated: true, ttlSeconds: 3600, egressAllow: [...BASE_EGRESS], labels: { purpose: "checks", ...(env.CAPCOMD_RUN_ID ? { run: env.CAPCOMD_RUN_ID } : {}) },
      ...(snap ? { fromSnapshot: snap } : {}),
    }));
  } catch (e) { release(); throw e; }
  // An exec past its deadline is exit 124 here, whatever the provider does (boxd's rejects): a check that never ends must
  // fail the verification, not throw out of it (the verifier then re-runs it, forever: every poll starts it again).
  const sh = (script: string, timeoutMs = 300_000) => provider.exec(id, ["sh", "-c", script], { ...(allocation ? { cwd: allocation.repo } : {}), env: user ? { PATH: user.path, HOME: user.home, ...(allocation ? { TMPDIR: allocation.tmp } : {}) } : { PATH: path, HOME: home }, timeoutMs })
    .catch((e): { code: number; stdout: string; stderr: string } => { if (execTimedOut(e)) return { code: 124, stdout: "", stderr: `timed out after ${timeoutMs} ms` }; throw e; });
  try {
    await provider.waitReady(id, 120_000);
    // Under the host repo policy (src/merge/host-git.ts): LFS files as real files, every other file as git stores it (a
    // filter of the user's such as git-crypt would hand the checks, and so the agent, what it decrypts).
    if (user) {
      allocation = allocateCheck(cfg.workdir, { workspaceId, subject: tree, runId: env.CAPCOMD_RUN_ID, taskId: env.CAPCOMD_TASK_ID });
      W = allocation.repo;
    }
    const tarFile = allocation?.archive ?? join(tmpdir(), `capcomd-checks-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.tar`);
    try {
      const archive = await asHostGit(git).run(["archive", "--format=tar", "-o", tarFile, commit]);
      if (archive.code !== 0) return { passed: false, stage: "setup", output: `${tag}: git archive failed: ${archive.stderr.slice(-500)}` };
      if (!allocation) await provider.upload(id, `${W}.tar`, new Uint8Array(readFileSync(tarFile)));
    } finally { if (!allocation) rmSync(tarFile, { force: true }); }
    // The env image may carry the context bundles of the project it was built for (`capcomd env build`: its mapped
    // brains, ADR-025 step 4), and this image is every project's: the tree under test is agent-written code, so they go
    // before it runs (an agent's runner does the same for the bundles its brief doesn't cite).
    // Linked worktrees share the merge repository's config, refs and hooks. A dependency's postinstall
    // can change those with ordinary git commands. Give checks their own Git directory and history,
    // with no origin or shared object files. Only the local checkout supplies objects, never a URL.
    if (allocation) {
      const local = hostGit(W);
      const init = await local.run(["init", "-q", "--template=", "--object-format=" + (commit.length === 64 ? "sha256" : "sha1")]);
      if (init.code !== 0) return { passed: false, stage: "setup", output: `${tag}: initializing the check repository failed: ${init.stderr.slice(-500)}` };
      const fetch = await copyCheckCommit(git, local, commit);
      if (fetch.code !== 0) return { passed: false, stage: "setup", output: `${tag}: copying the check commit failed: ${fetch.stderr.slice(-500)}` };
      const head = await local.run(["update-ref", "--no-deref", "HEAD", commit]);
      if (head.code !== 0) return { passed: false, stage: "setup", output: `${tag}: setting the check commit failed: ${head.stderr.slice(-500)}` };
    }
    const unpack = await sh(allocation ? `tar -xf ${sq(tarFile)} -C ${sq(W)}` : `rm -rf ${sq(`${cfg.workdir}/context`)} ${sq(W)} && mkdir -p ${sq(W)} && tar -xf ${sq(`${W}.tar`)} -C ${sq(W)} && rm -f ${sq(`${W}.tar`)}`);
    if (unpack.code !== 0) return { passed: false, stage: "setup", output: `${tag}: unpacking the tree failed: ${(unpack.stderr || unpack.stdout).slice(-500)}` };
    if (user) {
      const index = await hostGit(W, git.extraEnv).run(["reset", "-q"]);
      if (index.code !== 0) return { passed: false, stage: "setup", output: `${tag}: making the checkout failed: ${(index.stderr || index.stdout).slice(-500)}` };
    }
    // Deps: the snapshot's node_modules when the lockfile matches; else a frozen install with the package manager the
    // project pins, put in the agent home first when the image lacks it (as `capcomd env build` does).
    const T = templateDir(cfg);
    const found = await sh(`cd ${sq(W)} || exit 1
L=; F=; for f in bun.lock bun.lockb package-lock.json pnpm-lock.yaml yarn.lock; do [ -f "$f" ] && { F=$f; L=$(sha256sum "$f" | cut -c1-64); break; }; done
if [ -z "$F" ]; then echo "deps: none"; exit 0; fi
if [ -d ${sq(T)}/node_modules ] && [ "$(cat ${sq(T)}/.capcomd-lockhash 2>/dev/null || cat ${sq(T)}/.git/capcomd-lockhash 2>/dev/null)" = "$L" ]; then cp -a ${sq(T)}/node_modules node_modules && echo "deps: reused"; exit 0; fi
echo "deps: install $F"`);
    if (found.code !== 0) return { passed: false, stage: "setup", output: `${tag}: reading the lockfile failed: ${(found.stdout + found.stderr).slice(-500)}` };
    const lock = /^deps: install (\S+)$/m.exec(found.stdout)?.[1];
    if (lock) {
      const { packageManager, defaultInstall } = await import("../env/build");
      const notes: string[] = [];
      // This Mac: the project's bun is the user's, never one installed for the checks (a VM image's npm does that).
      const cmd = (user && lock.startsWith("bun") ? null : await packageManager(sh, W, lock, home, (l) => notes.push(l)).catch(() => null)) ?? defaultInstall(lock);
      const tool = cmd.split(" ")[0]!;
      const rebuild = `capcomd env build --sandbox ${place ?? "docker"}`;
      const present = (await sh(`command -v ${tool} >/dev/null && echo yes; true`)).stdout.includes("yes");
      // This Mac has no agent environment image to rebuild: what is missing is a program of the user's.
      if (user && !present) return { passed: false, stage: "setup", output: `${tag}: ${tool} isn't on your PATH, so ${lock}'s dependencies weren't installed (the checks didn't run). Install ${tool} on this Mac, then verify again: the checks run with your own PATH (capcomd's, then /opt/homebrew/bin, ~/.local/bin, ~/.bun/bin and /usr/local/bin; or exactly CAPCOMD_HOST_PATH when that is set).` };
      if (!present)
        return { passed: false, stage: "setup", fix: rebuild, output: `checks VM: ${tool} isn't in the agent environment image and couldn't be installed, so ${lock}'s dependencies weren't installed (the checks didn't run). Run \`${rebuild}\`, then verify again.${notes.length ? `\n${notes.join("\n")}` : ""}` };
      const deps = await sh(`cd ${sq(W)} && ${cmd}`, 900_000);
      if (deps.code !== 0) return { passed: false, stage: deps.code === 127 ? "setup" : "deps", ...(deps.code === 127 && !user ? { fix: rebuild } : {}), output: `${tag}: installing dependencies failed (\`${cmd}\`, exit ${deps.code})${deps.code !== 127 ? "" : user ? ": a command it runs isn't on your PATH; install it on this Mac" : `: a command is missing from the agent environment image; run \`${rebuild}\``}: ${(deps.stdout + deps.stderr).slice(-1500)}` };
    }
    // The check's own program must be there for it to start: missing, nothing of the branch ran (not a failed check).
    const program = firstProgram(command);
    if (program && !(await sh(`command -v ${sq(program)} >/dev/null 2>&1 && echo yes; true`)).stdout.includes("yes")) return { passed: false, stage: "setup", output: cantStart(program, command) };
    if (managed) {
      const bun = user && Bun.which("bun", { PATH: user.path });
      if (!bun || !user || !allocation || tree !== managed.tree || realpathSync(bun) !== realpathSync(process.execPath))
        return { passed: false, stage: "setup", output: "Managed cases need the daemon's Bun runtime and the integrated host checkout." };
      const { report, log } = await (await import("../verification/bun-recovery")).runManaged(managed, {
        cwd: W, tmp: allocation.tmp, bun, env: { PATH: user.path, HOME: user.home, ...env },
      }, CHECKS_TIMEOUT_MS());
      const whole = log + "\nManaged Bun cases " + report.status;
      return { passed: report.status === "pass", code: report.status === "pass" ? 0 : report.status === "fail" ? 1 : null,
        timedOut: report.status === "hold" && report.files.some(f => f.reasons.includes("timeout")),
        output: whole.slice(-keep), whole, caseFile: outputFile(JSON.stringify(report)) };
    }
    const ids = Object.entries(env).map(([k, v]) => `${k}=${sq(v)}`).join(" ");
    // The command's own limit runs in the VM (GNU timeout, its process group), so a check that runs too long still ends
    // with its output; the exec's deadline, a minute later, is the backstop.
    const limitMs = CHECKS_TIMEOUT_MS();
    const secs = Math.max(1, Math.ceil(limitMs / 1000));
    const r0 = Date.now();
    const run = limitMs
      ? await sh(`T=; command -v timeout >/dev/null 2>&1 && T="timeout -k 10 ${secs}"; cd ${sq(W)} && env ${ids} $T sh -c ${sq(command)}`, limitMs + 60_000)
      : await sh(`cd ${sq(W)} && env ${ids} sh -c ${sq(command)}`, 0);
    const out = run.stdout + run.stderr;
    // 124 is timeout's (or the backstop's) only when the limit was reached: a command may exit 124 of its own.
    if (limitMs && run.code === 124 && Date.now() - r0 >= limitMs - 1000) {
      const said = ranTooLong(tag, command, limitMs);
      return { passed: false, output: `${out.slice(-Math.max(0, keep - 400))}\n${said}`.slice(-keep), code: 124, timedOut: true, whole: `${out}\n${said}` };
    }
    return { passed: run.code === 0, output: out.slice(-keep), code: run.code, timedOut: false, whole: out };
  } finally {
    // This Mac's machine is its folders and processes: the processes first (destroy), then the checkout.
    try {
      await provider.destroy(id);
      allocation?.retire();
    } catch (err) {
      console.warn(`Check workspace ${workspaceId} retained after cleanup error: ${String(err)}`);
    } finally { release(); }
  }
}

/** Checks that didn't pass, as a verify's or a merge's outcome: why (checksFailReason), the output, and, when they
 *  couldn't start (`setup`), that stage with the command that fixes it where one is known. */
export function checksFailure(t: { stage?: ChecksStage; output: string; fix?: string }): { status: "failed"; reason: string; output: string; stage?: ChecksStage; fix?: string } {
  return { status: "failed", reason: checksFailReason(t), output: t.output, ...(t.stage ? { stage: t.stage } : {}), ...(t.stage === "setup" && t.fix ? { fix: t.fix } : {}) };
}

/** A failed checks result's reason: the tests, or the setup/install before them (not the branch's tests). */
export function checksFailReason(t: { stage?: ChecksStage }): string {
  return t.stage === "setup" ? "checks couldn't run: setting up the checks sandbox failed (not the branch's tests)"
    : t.stage === "deps" ? "installing dependencies failed on branch merged with latest target"
    : "tests failed on branch merged with latest target";
}
