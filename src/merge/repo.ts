import { identityOf, writerEnv } from "./identity";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";
import type { Git } from "./git";
import { hostGit, hostRepoProblems, initHostRepo, isHostRepo, lsRemote, remoteGit } from "./host-git";
import type { MergeConfig } from "./config";
import { withTargetLock } from "./lock";
import { STALL_MS } from "./transfer";

/** Where a capcomd-owned clone lives: one per (remote, name). */
export function cloneDir(cfg: MergeConfig, name: string): string {
  return join(cfg.workdir, createHash("sha1").update(cfg.remote).digest("hex").slice(0, 12), name.replace(/[^a-zA-Z0-9._-]/g, "_"));
}

/**
 * Serializes what touches a clone's shared state (fetching into it, adding or removing its worktrees) across the
 * verifies and merges that share it, in this process and on this host. Short: a fetch, never checks or a push.
 */
export function withCloneLock<T>(cfg: MergeConfig, name: string, fn: () => Promise<T>): Promise<T> {
  return withTargetLock(join(cfg.workdir, "locks"), cfg.remote, `\0clone\0${name}`, fn);
}

/**
 * A capcomd-owned clone. Disposable cache, never a source of truth: any leftover state from a
 * crash (index.lock, half-done rebase/merge) is wiped, and a broken clone is re-cloned. Git on the
 * remote wins.
 */
export async function openClone(cfg: MergeConfig, name: string, o: { fetch?: boolean } = {}): Promise<Git> {
  return withCloneLock(cfg, name, async () => {
    const dir = cloneDir(cfg, name);
    // Without a fetch (the caller knows the refs it needs are current, and a push's lease checks it): only clean up.
    if (o.fetch === false && existsSync(join(dir, ".git")) && isHostRepo(dir)) { const git = hostGit(dir, writerEnv(identityOf(cfg.sourceEnv))); await clean(git, dir); return git; }
    return fetchClone(cfg, name, true);
  });
}

/** When a fetch into each clone last completed (this process): a verify that asked before then can use it. */
const fetchedAt = new Map<string, number>();

async function fetchClone(cfg: MergeConfig, name: string, cleanMain: boolean): Promise<Git> {
  const dir = cloneDir(cfg, name);
  const git = await fetchInto(cfg, dir, cleanMain);
  fetchedAt.set(dir, Date.now());
  return git;
}

async function fetchInto(cfg: MergeConfig, dir: string, cleanMain: boolean): Promise<Git> {
  for (let attempt = 0; attempt < 2; attempt++) {
    // A host repo (src/merge/host-git.ts): one capcomd made, else (made before host repos, or something changed its
    // settings or hooks) started over. The fetch is by the remote's URL, never `origin`.
    if (!existsSync(join(dir, ".git")) || !isHostRepo(dir)) {
      rmSync(dir, { recursive: true, force: true });
      const git = await initHostRepo(dir);
      await git.ok(["remote", "add", "origin", cfg.remote]);
    }
    const git = hostGit(dir, writerEnv(identityOf(cfg.sourceEnv)));
    try {
      if (cleanMain) await clean(git, dir);
      const f = await remoteGit(git, ["fetch", "-q", "--prune", cfg.remote, "+refs/heads/*:refs/remotes/origin/*"], cfg.remote);
      if (f.code !== 0) throw new Error(`git fetch ${cfg.remote} failed (${f.code}): ${(f.stderr || f.stdout).trim()}`);
      return git;
    } catch (e) {
      if (attempt === 1) throw e;
      rmSync(dir, { recursive: true, force: true });
    }
  }
  throw new Error("unreachable");
}

let worktrees = 0;
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code !== "ESRCH"; } };

/**
 * A private worktree of the clone `name`, after a fresh fetch, detached at `ref` (a remote-tracking ref), for work
 * that only reads the remote: a verify integrates and runs its checks here, so verifies of one target run side by side
 * instead of queueing on the target's merge lock. The commits it makes are in the clone's object store, where the merge
 * that follows finds them. Null when `ref` doesn't exist. Removed afterwards (a crashed process's are removed next time).
 */
export async function withWorktree<T>(cfg: MergeConfig, name: string, ref: string, fn: (git: Git, main: Git) => Promise<T>, o: { has?: { ref: string; sha: string } } = {}): Promise<T | null> {
  const dir = cloneDir(cfg, name);
  const root = `${dir}.wt`;
  const path = join(root, `${process.pid}-${++worktrees}`);
  const asked = Date.now();
  const opened = await withCloneLock(cfg, name, async () => {
    // Verifies that queued behind another's fetch share it: it completed after they asked (so the target is as recent as
    // a fetch of their own would have seen it to within that fetch), and it has the commit they are about to check.
    const shared = (fetchedAt.get(dir) ?? 0) >= asked && o.has && existsSync(join(dir, ".git")) && (await hostGit(dir).revParse(o.has.ref)) === o.has.sha;
    let main = shared ? hostGit(dir, writerEnv(identityOf(cfg.sourceEnv))) : await fetchClone(cfg, name, false);
    if (!(await main.revParse(ref))) {
      if (!shared) return null;
      main = await fetchClone(cfg, name, false);
      if (!(await main.revParse(ref))) return null;
    }
    if (existsSync(root)) for (const e of readdirSync(root)) { const pid = Number(e.split("-")[0]); if (pid && pid !== process.pid && !pidAlive(pid)) rmSync(join(root, e), { recursive: true, force: true }); }
    await main.run(["worktree", "prune"]);
    mkdirSync(root, { recursive: true });
    await main.ok(["worktree", "add", "-q", "--detach", "-f", path, ref]);
    return main;
  });
  if (!opened) return null;
  try {
    return await fn(hostGit(path, opened.extraEnv), opened);
  } finally {
    await withCloneLock(cfg, name, async () => {
      await opened.run(["worktree", "remove", "--force", path]);
      rmSync(path, { recursive: true, force: true });
      await opened.run(["worktree", "prune"]);
    }).catch(() => {});
  }
}

async function clean(git: Git, dir: string): Promise<void> {
  for (const f of ["index.lock", "HEAD.lock"]) rmSync(join(dir, ".git", f), { force: true });
  if (existsSync(join(dir, ".git", "rebase-merge")) || existsSync(join(dir, ".git", "rebase-apply"))) {
    await git.run(["rebase", "--abort"]);
    rmSync(join(dir, ".git", "rebase-merge"), { recursive: true, force: true });
    rmSync(join(dir, ".git", "rebase-apply"), { recursive: true, force: true });
  }
  if (existsSync(join(dir, ".git", "MERGE_HEAD"))) await git.run(["merge", "--abort"]);
  await git.run(["reset", "-q", "--hard"]);
  await git.run(["clean", "-qfdx"]);
}

export interface ExistingMerge { sha: string; how: "ancestor" | "trailer" | "patch-id" }

/**
 * Is this task's change already in `targetRef`? Checked three ways (git wins):
 *  - the task tip is an ancestor of the target (ff / merge commit / rebase that kept the commit);
 *  - a non-merge commit on the target carries `Capcomd-Task: <run>/<task>` (squash, rebase);
 *  - every task commit is patch-equivalent to one already on the target (`git cherry`).
 */
export async function findExistingMerge(git: Git, targetRef: string, taskSha: string | null, key: string): Promise<ExistingMerge | null> {
  const targetSha = await git.revParse(targetRef);
  if (!targetSha) return null;
  // Task tip already reachable from the target (ff, merge commit, rebase that kept the commit).
  // A task with no commits of its own is trivially "merged": there is nothing to land.
  if (taskSha && (await git.isAncestor(taskSha, targetSha))) return { sha: taskSha, how: "ancestor" };
  const byTrailer = await git.run(["log", "--no-merges", "--format=%H", "--fixed-strings", "--grep", `Capcomd-Task: ${key}`, "-1", targetSha]);
  if (byTrailer.stdout.trim()) return { sha: byTrailer.stdout.trim(), how: "trailer" };
  if (taskSha) {
    const cherry = await git.run(["cherry", targetSha, taskSha]);
    const lines = cherry.stdout.split("\n").filter(Boolean);
    if (cherry.code === 0 && lines.length > 0 && lines.every((l) => l.startsWith("-"))) {
      return { sha: targetSha, how: "patch-id" };
    }
  }
  return null;
}

/** Count how many times a task landed on the target (for the doubleMerge invariant). */
export async function countTaskLandings(git: Git, targetRef: string, key: string): Promise<number> {
  const r = await git.run(["log", "--no-merges", "--format=%H", "--fixed-strings", "--grep", `Capcomd-Task: ${key}`, targetRef]);
  return r.stdout.split("\n").filter(Boolean).length;
}

/** Delete a ref on the remote (no clone needed). True when it is gone, including when it never existed. */
export async function deleteRemoteRef(cfg: MergeConfig, ref: string): Promise<boolean> {
  const res = await remoteGit(await refsRepo(cfg), ["push", "--porcelain", cfg.remote, `:${ref}`], cfg.remote);
  return res.code === 0 || /remote ref does not exist|unable to delete .*: remote ref does not exist/.test(res.stdout + res.stderr);
}

/** The commit a branch points at on the remote (no clone needed), or null when it doesn't exist. Throws when git fails. */
export async function remoteBranchSha(cfg: MergeConfig, branch: string, timeoutMs = 30_000): Promise<string | null> {
  const res = await lsRemote(cfg.remote, [`refs/heads/${branch}`], { timeoutMs });
  if (res.code !== 0) throw new Error(`git ls-remote failed${res.timedOut ? " (timed out)" : ""}: ${(res.stderr || res.stdout).trim().slice(-300)}`);
  const sha = res.stdout.trim().split(/\s+/)[0];
  return sha && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/** The scratch host repo per remote that ref-only work runs in (a shallow fetch, a ref push): no clone. Started over
 *  when it isn't one capcomd made, or fails the host repo check. */
async function refsRepo(cfg: MergeConfig): Promise<Git> {
  const dir = join(cfg.workdir, createHash("sha1").update(cfg.remote).digest("hex").slice(0, 12), "_refs");
  if (existsSync(join(dir, ".git")) && isHostRepo(dir) && !(await hostRepoProblems(hostGit(dir))).length) return hostGit(dir);
  rmSync(dir, { recursive: true, force: true });
  return initHostRepo(dir);
}

/** Where each of `branches` points on the remote (null: no such branch), in one `git ls-remote`. Throws when git fails. */
export async function remoteHeads(cfg: MergeConfig, branches: string[], timeoutMs = 20_000): Promise<Record<string, string | null>> {
  const res = await lsRemote(cfg.remote, branches.map((b) => `refs/heads/${b}`), { timeoutMs });
  if (res.code !== 0) throw new Error(`git ls-remote failed${res.timedOut ? " (timed out)" : ""}: ${(res.stderr || res.stdout).trim().slice(-300)}`);
  const out: Record<string, string | null> = Object.fromEntries(branches.map((b) => [b, null]));
  // Patterns match ref suffixes: keep exact names only.
  for (const line of res.stdout.split("\n")) {
    const m = /^([0-9a-f]{40,64})\trefs\/heads\/(.+)$/.exec(line.trim());
    if (m && m[2]! in out) out[m[2]!] = m[1]!;
  }
  return out;
}

/** The end of git's stderr without its progress lines (\r-separated updates), for an error message. */
const lastLine = (text: string) => text.split(/[\r\n]/).map((l) => l.trim()).filter((l) => l && !/^(remote: )?(Enumerating|Counting|Compressing|Receiving|Resolving|Total|Indexing) /.test(l)).join("\n").slice(-300);

/**
 * Point `branch` on the remote at `from`'s commit `sha` without a clone: a shallow fetch of `from` (depth `depth`) and a
 * ref push with a lease (`expect`: the commit `branch` must be at now, null: it must not exist). With `fastForwardFrom`
 * the push only goes ahead when that commit is in `from`'s fetched history (so nothing on `branch` is lost).
 */
export async function pointRemoteBranch(cfg: MergeConfig, branch: string, from: string, sha: string, o: { expect: string | null; fastForwardOnly?: boolean; depth?: number; timeoutMs?: number }): Promise<{ ok: true } | { ok: false; reason: "not_ancestor" | "push"; detail: string }> {
  // Each shallow negotiation owns its locks. Even a killed writer cannot wedge a later run.
  const root = cloneDir(cfg, "_refs");
  mkdirSync(root, { recursive: true });
  const scratch = mkdtempSync(join(root, "fetch-"));
  // Bounded by no progress (STALL_MS of silence from git's --progress), not by a guess at how long a fetch of `from`
  // takes: a slow network that keeps moving runs on. `timeoutMs` caps it only when a caller asks.
  const bound = { stallMs: STALL_MS(), ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) };
  const ref = `refs/capcomd/point-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const git = await initHostRepo(scratch);
    // index-pack (indexPack) reports the bytes received each second, even for a pack of a few big objects.
    const f = await remoteGit(git, ["fetch", "--progress", "--no-tags", `--depth=${o.depth ?? 1}`, cfg.remote, `+refs/heads/${from}:${ref}`], cfg.remote, { ...bound, indexPack: true });
    if (f.code !== 0) return { ok: false, reason: "push", detail: `git fetch ${from} failed${f.timedOut && !f.stalled ? " (timed out)" : ""}: ${lastLine(f.stderr || f.stdout)}` };
    const got = (await git.run(["rev-parse", ref])).stdout.trim();
    if (got !== sha) return { ok: false, reason: "push", detail: `${from} moved while capcomd read it (${sha.slice(0, 12)} → ${got.slice(0, 12)}); try again` };
    if (o.fastForwardOnly && o.expect) {
      const anc = await git.run(["merge-base", "--is-ancestor", o.expect, ref]);
      if (anc.code !== 0) return { ok: false, reason: "not_ancestor", detail: `${branch} (${o.expect.slice(0, 12)}) has commits ${from} doesn't have` };
    }
    const lease = `--force-with-lease=refs/heads/${branch}:${o.expect ?? ""}`;
    const p = await remoteGit(git, ["push", "--porcelain", "--progress", lease, cfg.remote, `${sha}:refs/heads/${branch}`], cfg.remote, bound);
    if (p.code !== 0) return { ok: false, reason: "push", detail: `git push failed${p.timedOut && !p.stalled ? " (timed out)" : ""}: ${(p.stdout + p.stderr).trim().slice(-300)}` };
    return { ok: true };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
