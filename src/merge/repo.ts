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

/** The trailer a landing capcomd makes (a squash or merge commit, a forge's squash) records the exact task head it
 *  landed with, next to `Capcomd-Task:` (docs/adr-013-git-merge.md, "Landing identity"). */
export const HEAD_TRAILER = "Capcomd-Head";

/** `head`: the task head the landing recorded (trailer matches; null for one made before the head was recorded). */
export interface ExistingMerge { sha: string; how: "ancestor" | "trailer" | "patch-id"; head?: string | null }

/**
 * Is the change of `taskSha` provably in `targetSha`, byte for byte? A three-way merge of the task head into the target
 * (`git merge-tree --write-tree`, git 2.38+, nothing checked out or written to a ref) that is clean and whose tree is
 * the target's own: nothing would change. Never whitespace-insensitive evidence (patch-id, `git cherry`): those take
 * `"two words"` and `"twowords"` for the same change. `unsupported`: this git has no `merge-tree --write-tree`.
 */
export async function containment(git: Git, targetSha: string, taskSha: string): Promise<"contained" | "not" | "unsupported"> {
  const r = await git.run(["merge-tree", "--write-tree", "--no-messages", targetSha, taskSha]);
  if (r.code === 129 || /unknown option|usage: git merge-tree/i.test(r.stderr)) return "unsupported";
  if (r.code !== 0) return "not";
  const tree = r.stdout.split("\n")[0]?.trim();
  const own = (await git.run(["rev-parse", "--verify", "--quiet", `${targetSha}^{tree}`])).stdout.trim();
  return tree && /^[0-9a-f]{40,64}$/.test(tree) && tree === own ? "contained" : "not";
}

/** `containment` as a yes or no: a conflict, an error or an older git is not proven (false). */
export async function changeContained(git: Git, targetSha: string, taskSha: string): Promise<boolean> {
  return (await containment(git, targetSha, taskSha)) === "contained";
}

/** What `git diff --raw --no-abbrev from to` changes, exactly: each path with its status, old and new modes and old
 *  and new blob ids (content-sensitive, and what it changed from), sorted; null when git can't say or nothing changes. */
async function rawChange(git: Git, from: string, to: string): Promise<string | null> {
  const r = await git.run(["diff", "--raw", "--no-abbrev", "--no-renames", "-z", from, to]);
  if (r.code !== 0) return null;
  const parts = r.stdout.split("\0"), out: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(parts[i]!);
    if (!m) return null;
    out.push(`${m[5]} ${m[1]} ${m[2]} ${m[3]} ${m[4]} ${parts[i + 1]}`);
  }
  return out.length ? out.sort().join("\n") : null;
}

/** How many task commits, and commits of the task on the target, the landing evidence compares at most. */
export const PREFIX_CAP = 200;

/** A commit of the task on the target: exact parsed trailers (`Capcomd-Task:`, a merge commit's `Capcomd-Merge:`). */
export interface TaskCommit { sha: string; merge: boolean; heads: string[] }

/** `git log --grep` arguments that match only the whole trailer line of exactly `key` (never `key` as a prefix). */
function trailerGrep(key: string, kinds = "Task|Merge"): string[] {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return ["--extended-regexp", "--grep", `^Capcomd-(${kinds}): ${esc}[[:space:]]*$`];
}

/** The commits of task `key` reachable from `targetSha` (and, with `since`, not from `since`), newest first
 *  (topological order). A non-merge commit counts by `Capcomd-Task:`; a merge commit only as a landing record (the
 *  key and a recorded head). */
async function taskCommitsOn(git: Git, targetSha: string, key: string, since?: string): Promise<TaskCommit[]> {
  const fmt = `%H%x1f%P%x1f%(trailers:key=Capcomd-Task,valueonly,separator=%x1d)%x1f%(trailers:key=Capcomd-Merge,valueonly,separator=%x1d)%x1f%(trailers:key=${HEAD_TRAILER},valueonly,separator=%x1d)%x1e`;
  const log = await git.run(["log", "--topo-order", `--format=${fmt}`, ...trailerGrep(key), targetSha, ...(since ? [`^${since}`] : [])]);
  const values = (v: string | undefined) => (v ?? "").split("\x1d").map((x) => x.trim()).filter(Boolean);
  const out: TaskCommit[] = [];
  for (const rec of log.stdout.split("\x1e")) {
    const [sha, parents, tasks, merges, heads] = rec.replace(/^\s+/, "").split("\x1f");
    if (!sha || !/^[0-9a-f]{40,64}$/.test(sha)) continue;
    const recorded = values(heads), merge = (parents ?? "").trim().split(/\s+/).length > 1;
    if (merge ? recorded.length && (values(merges).includes(key) || values(tasks).includes(key)) : values(tasks).includes(key)) out.push({ sha, merge, heads: recorded });
  }
  return out;
}

/**
 * The task's landing evidence on the target, computed in one place (findExistingMerge, landingFor and landedPrefix
 * read it, so they can't disagree). `keyed`: the task's history on the target, its commits there that are not
 * reachable from merge-base(target, taskSha) (those are the branch's own past, never evidence; with no task head: all
 * of them), and not a landing whose recorded heads are all at or below that merge-base (it landed only that past).
 * Changes compare on the full raw line (`rawChange`). The proven landed prefix of the branch
 * (`boundary`, and `landing`, the target commit that proves it), walked oldest first over merge-base..taskSha:
 *  - a target commit recording `Capcomd-Head: <c>` proves everything up to c;
 *  - otherwise each task commit must match, one to one and in order (each target commit used once), a target commit of
 *    the task that records no head, with the identical raw change (`rawChange`); an empty commit extends a proof;
 *  - a commit that doesn't match breaks the chain; a later headless match after a break, or a match only at an earlier
 *    position (out of order), is `ambiguous`;
 *  - nothing proven commit by commit: one headless commit with exactly the branch's whole change since the merge-base
 *    is a whole-task landing (a squash from before heads were recorded).
 * `full`: the whole branch is proven landed. `capped`: a cap (`PREFIX_CAP`) cut the proof short. `mergesAfter`: merge
 * commits on the branch after the boundary.
 */
export interface LandingEvidence { keyed: TaskCommit[]; boundary: string | null; landing: string | null; full: boolean; ambiguous: string | null; capped: string | null; mergesAfter: boolean }

export async function landingEvidence(git: Git, targetSha: string, taskSha: string | null, key: string): Promise<LandingEvidence> {
  const base = taskSha ? (await git.run(["merge-base", targetSha, taskSha])).stdout.trim() : "";
  // A landing that records a head at or below the merge-base (a merge commit of H1, the branch resumed from H1) landed
  // only the branch's own past: not history.
  const own = async (k: TaskCommit) => k.heads.length > 0 && (await Promise.all(k.heads.map((h) => git.isAncestor(h, base)))).every(Boolean);
  const all = await taskCommitsOn(git, targetSha, key, base || undefined);
  const keyed: TaskCommit[] = [];
  for (const k of all) if (!base || !(await own(k))) keyed.push(k);
  const ev: LandingEvidence = { keyed, boundary: null, landing: null, full: false, ambiguous: null, capped: null, mergesAfter: false };
  if (!taskSha || !keyed.length || !base) return ev;
  if (keyed.length > PREFIX_CAP) { ev.capped = `commits of ${key} on the target`; return ev; }
  const chain = (await git.run(["rev-list", "--reverse", "--topo-order", "--parents", `--max-count=${PREFIX_CAP + 1}`, `${base}..${taskSha}`])).stdout.split("\n").filter(Boolean).map((l) => l.split(" "));
  if (chain.length > PREFIX_CAP) { ev.capped = "commits on the branch since its merge-base with the target"; return ev; }
  const order = [...keyed].reverse(); // oldest first
  const headAt = new Map<string, number>();
  order.forEach((k, i) => { for (const h of k.heads) headAt.set(h, i); });
  const raws = new Map<string, string | null>();
  const raw = async (i: number) => { const k = order[i]!; if (!raws.has(k.sha)) raws.set(k.sha, k.merge || k.heads.length ? null : await rawChange(git, `${k.sha}^`, k.sha)); return raws.get(k.sha)!; };
  const find = async (change: string, from: number) => { for (let i = from; i < order.length; i++) if ((await raw(i)) === change) return i; return -1; };
  let next = 0, broken = false, end = -1;
  for (let n = 0; n < chain.length; n++) {
    const [c, ...parents] = chain[n]!;
    const at = headAt.get(c!);
    if (at !== undefined) { ev.boundary = c!; ev.landing = order[at]!.sha; next = Math.max(next, at + 1); broken = false; end = n; continue; }
    if (parents.length !== 1) { broken = true; continue; }
    const change = await rawChange(git, parents[0]!, c!);
    if (!change) { if (ev.boundary && !broken) { ev.boundary = c!; end = n; } continue; }
    const hit = await find(change, broken ? 0 : next);
    if (broken) { if (hit >= 0) ev.ambiguous = `${c!.slice(0, 12)} matches a landed commit of ${key} after a commit that didn't land`; continue; }
    if (hit < 0) {
      // Not after the last match: one before it is a landing out of order (B', then A'), which can't be told apart.
      if ((await find(change, 0)) >= 0) ev.ambiguous = `${c!.slice(0, 12)} matches a landed commit of ${key} out of order`;
      broken = true;
      continue;
    }
    ev.boundary = c!; ev.landing = order[hit]!.sha; next = hit + 1; end = n;
  }
  if (!ev.boundary && !ev.ambiguous) {
    // Nothing proven commit by commit: one headless commit of the task with exactly the branch's whole change since the
    // merge-base (paths, statuses, new blobs) is a whole-task landing (a squash from before heads were recorded).
    const whole = await rawChange(git, base, taskSha);
    if (whole) for (let i = order.length - 1; i >= 0; i--) if ((await raw(i)) === whole) { ev.boundary = taskSha; ev.landing = order[i]!.sha; end = chain.length - 1; break; }
  }
  ev.full = ev.boundary === taskSha;
  ev.mergesAfter = end >= 0 && chain.slice(end + 1).some(([, ...parents]) => parents.length !== 1);
  return ev;
}

/**
 * Is this task's change already in `targetRef`? A landing is identified by (task key, exact task head), from git only
 * (it holds after a restart), on the evidence `landingEvidence` computes:
 *  - the task tip is an ancestor of the target (ff / merge commit / rebase that kept the commit);
 *  - a commit of the task on the target records `Capcomd-Head: <taskSha>`;
 *  - the whole branch is proven landed (one to one, in order, byte-exact: a rebase landing; or a squash from before
 *    heads were recorded with exactly the branch's whole change);
 *  - nothing to change: the task's change is contained in the target byte for byte (`changeContained`), for a task
 *    with history on the target or whose commits `git cherry` calls upstream (cherry only narrows: it ignores
 *    whitespace).
 * With the task branch gone (`taskSha` null: deleted after its merge), the latest landing for the key is the answer
 * (a replay); its recorded head is returned for the caller to compare with the head it verified (`landingFor`).
 */
export async function findExistingMerge(git: Git, targetRef: string, taskSha: string | null, key: string): Promise<ExistingMerge | null> {
  const targetSha = await git.revParse(targetRef);
  if (!targetSha) return null;
  // A task with no commits of its own is trivially "merged": there is nothing to land.
  if (taskSha && (await git.isAncestor(taskSha, targetSha))) return { sha: taskSha, how: "ancestor" };
  const ev = await landingEvidence(git, targetSha, taskSha, key);
  if (!taskSha) { const k = ev.keyed[0]; return k ? { sha: k.sha, how: "trailer", head: k.heads[0] ?? null } : null; }
  const exact = ev.keyed.find((k) => k.heads.includes(taskSha));
  if (exact) return { sha: exact.sha, how: "trailer", head: taskSha };
  if (ev.full && ev.landing) return { sha: ev.landing, how: "trailer", head: null };
  const cherry = async () => {
    const r = await git.run(["cherry", targetSha, taskSha]);
    const lines = r.stdout.split("\n").filter(Boolean);
    return r.code === 0 && lines.length > 0 && lines.every((l) => l.startsWith("-"));
  };
  if ((ev.keyed.length || (await cherry())) && (await changeContained(git, targetSha, taskSha))) {
    return ev.keyed.length ? { sha: ev.keyed[0]!.sha, how: "trailer", head: null } : { sha: targetSha, how: "patch-id" };
  }
  return null;
}

/**
 * What to integrate of a branch (`landingEvidence`): null, all of it (no history of the task on the target);
 * `boundary`, only boundary..taskSha (the commits up to it landed: what the target did to them since stays); `landed`,
 * nothing (the whole branch is proven landed). `refused` (never a full replay): history that proves nothing, an
 * ambiguous proof, a cap that cut it short, or merge commits after the boundary.
 */
export async function landedPrefix(git: Git, targetSha: string, taskSha: string, key: string): Promise<{ boundary: string } | { landed: string } | { refused: string } | null> {
  const ev = await landingEvidence(git, targetSha, taskSha, key);
  if (!ev.keyed.length) return null;
  const rebase = "Rebase the branch onto the target so only the new work is on top, then verify again (nothing was merged)";
  if (ev.capped) return { refused: `there are more ${ev.capped} than capcomd compares (${PREFIX_CAP}) to tell which of the branch's commits landed on the target already. ${rebase}` };
  if (ev.full && ev.landing) return { landed: ev.landing };
  if (ev.ambiguous) return { refused: `capcomd can't tell which of the branch's commits landed on the target already: ${ev.ambiguous}. ${rebase}` };
  // History on the target that proves nothing about this branch: never integrated over it.
  if (!ev.boundary) return { refused: `the target has commits of ${key} that aren't on this branch, and capcomd can't prove which of the branch's commits they landed. ${rebase}` };
  if (ev.mergesAfter) return { refused: `the branch carries commits of ${key} that landed on the target already (up to ${ev.boundary.slice(0, 12)}) and merge commits after them, which capcomd can't replay exactly. ${rebase}` };
  return { boundary: ev.boundary };
}

/** Why an `already` answer can't stand for the head the caller verified (`expectSha`): the landing found recorded
 *  another head (the branch is gone, so only its trailer says which). Null when it can stand. */
export function otherHeadLanded(existing: ExistingMerge, key: string, expectSha: string | null | undefined): string | null {
  if (!expectSha || !existing.head || existing.head === expectSha) return null;
  return `the landing of ${key} on the target (${existing.sha.slice(0, 12)}) is of head ${existing.head.slice(0, 12)}, not the verified ${expectSha.slice(0, 12)}; nothing was merged. Push the branch again and verify it again`;
}

/**
 * The landing a merge or verify answers `already` with, for the branch's head now (`taskSha`) and the head the caller
 * verified (`expectSha`, compared with `taskSha` by the caller before this). `refused`: a landing exists but can't
 * stand for the verified head (never recorded as merged, never merged again). With the branch gone and `expectSha`
 * known: an exact landing of it (ancestor, its recorded head) stands; a landing recording another head is refused;
 * when the verified commit is in the clone its change must be provably in the target, else refused; when it isn't,
 * only that positive evidence counts: a headless landing of the key is refused (with what to do), never the answer.
 */
export async function landingFor(git: Git, targetRef: string, taskSha: string | null, key: string, expectSha?: string | null): Promise<{ existing: ExistingMerge } | { refused: string } | null> {
  if (taskSha || !expectSha) {
    const e = await findExistingMerge(git, targetRef, taskSha, key);
    if (!e) return null;
    const other = otherHeadLanded(e, key, expectSha);
    return other ? { refused: other } : { existing: e };
  }
  // The branch is gone: the verified head stands in for it (a missing object only matches a recorded head).
  const exact = await findExistingMerge(git, targetRef, expectSha, key);
  if (exact && (exact.how === "ancestor" || exact.head === expectSha)) return { existing: exact };
  const latest = await findExistingMerge(git, targetRef, null, key);
  const other = latest && otherHeadLanded(latest, key, expectSha);
  if (other) return { refused: other };
  if ((await git.run(["cat-file", "-e", `${expectSha}^{commit}`])).code === 0) {
    if (exact) return { existing: exact };
    const targetSha = await git.revParse(targetRef);
    const why = targetSha && (await containment(git, targetSha, expectSha)) === "unsupported"
      ? "this git has no `git merge-tree --write-tree` (git 2.38+ is needed) to compare its change with the target"
      : "no landing records it, and its change isn't contained in the target as the target is now (a later edit of the same lines can hide a landing)";
    return { refused: `capcomd couldn't prove the verified head ${expectSha.slice(0, 12)} is on the target: ${why}; nothing was merged. Push the branch again and verify it again` };
  }
  // The verified commit isn't here (a cold clone, the branch deleted): a headless landing is no proof for that head.
  return latest ? { refused: `capcomd couldn't prove the verified head ${expectSha.slice(0, 12)} is on the target: the commit isn't available here and no landing records it (the latest landing of ${key}, ${latest.sha.slice(0, 12)}, records no head); nothing was merged. Push the branch again and verify it again` } : null;
}

/** Count how many times a task landed on the target (for the doubleMerge invariant). */
export async function countTaskLandings(git: Git, targetRef: string, key: string): Promise<number> {
  const r = await git.run(["log", "--no-merges", "--format=%H", ...trailerGrep(key, "Task"), targetRef]);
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
