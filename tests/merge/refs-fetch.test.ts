// src/merge/repo.ts pointRemoteBranch, the ref-only work a run's start does for --base / --goal-branch (a shallow fetch
// of the base into the per-remote `_refs` scratch repo, then a ref push). A fetch that is stopped mid-way (its stall or
// a caller's cap fired while git held `.git/shallow.lock`) must leave that repo usable: before, git was SIGKILLed, had
// no chance to remove its lock, and every later run failed with "Unable to create …/shallow.lock: File exists". And
// the fetch is bounded by no progress (git's --progress output), not by a fixed minute: a slow transfer that keeps
// moving runs on. The "remote" is an ssh stand-in (GIT_SSH_COMMAND) serving a local bare repo, throttled on demand.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { randomBytes } from "crypto";
import { tmpdir } from "os";
import { join } from "path";
import { bareRepo } from "./gitfixture";
import { Git } from "../../src/merge/git";
import { loadMergeConfig, type MergeConfig } from "../../src/merge/config";
import { cloneDir, pointRemoteBranch } from "../../src/merge/repo";

const KNOBS = ["CAPCOMD_GIT_STALL_SECONDS", "GIT_SSH_COMMAND"];
let saved: Record<string, string | undefined> = {};
const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
beforeEach(() => { saved = Object.fromEntries(KNOBS.map((k) => [k, process.env[k]])); });
afterEach(() => { for (const k of KNOBS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const REMOTE = "ssh://git@example.invalid/acme/slow.git";

/**
 * A remote whose main has a 1 MiB incompressible blob, behind an "ssh" that serves it from a local bare repo. While
 * the file `<bin>/mode` says `slow`, upload-pack's pack passes 32 KiB every 250 ms (about 8 s, with progress all along;
 * the small packets of the handshake go at once); `silent`: the remote never answers; else at full speed. Pushes go straight to receive-pack.
 */
async function remote() {
  const r = await bareRepo();
  dirs.push(r.root);
  writeFileSync(join(r.root, "seed", "big.bin"), randomBytes(1024 * 1024));
  await r.seed.ok(["add", "big.bin"]);
  await r.seed.ok(["commit", "-q", "-m", "one big object"]);
  await r.seed.ok(["push", "-q", "origin", "main"]);
  const bin = tmp("capcomd-refs-ssh-");
  // Full 32 KiB reads (the pack) pass one every 250 ms; the handshake's small packets go at once.
  writeFileSync(join(bin, "throttle.pl"), `$| = 1; while ((my $n = sysread(STDIN, my $b, 32768)) > 0) { syswrite(STDOUT, $b); select(undef, undef, undef, 0.25) if $n == 32768; }\n`);
  writeFileSync(join(bin, "ssh.sh"), [
    "#!/bin/sh",
    // git asks `ssh -G` first which ssh this is: say OpenSSH.
    `case " $* " in *" -G "*) exit 0;; esac`,
    `for a; do cmd="$a"; done`,
    `case "$cmd" in git-receive-pack*) exec git-receive-pack '${r.bare}';; esac`,
    `mode=$(cat '${join(bin, "mode")}' 2>/dev/null)`,
    `if [ "$mode" = silent ]; then exec sleep 60; fi`,
    `if [ "$mode" = slow ]; then git-upload-pack '${r.bare}' | perl '${join(bin, "throttle.pl")}'; else exec git-upload-pack '${r.bare}'; fi`,
    "",
  ].join("\n"));
  chmodSync(join(bin, "ssh.sh"), 0o755);
  process.env.GIT_SSH_COMMAND = join(bin, "ssh.sh");
  const cfg = loadMergeConfig({ ...r.env, CAPCOMD_REPO: REMOTE, CAPCOMD_WORKDIR: join(r.root, "work") }) as MergeConfig;
  const main = (await r.sha("main"))!;
  return { r, cfg, main, mode: (m: "slow" | "silent" | "fast") => writeFileSync(join(bin, "mode"), m), bare: new Git(r.bare) };
}

const shallowLock = (cfg: MergeConfig) => join(cloneDir(cfg, "_refs"), ".git", "shallow.lock");

describe("a stopped fetch into the _refs scratch repo", () => {
  test("leaves no shallow.lock behind, so the next run's fetch and push go through", async () => {
    const { cfg, main, mode, bare } = await remote();
    mode("slow");
    // Stopped mid-pack (git holds shallow.lock from its shallow negotiation until the pack is in).
    const foreign = shallowLock(cfg);
    mkdirSync(join(cloneDir(cfg, "_refs"), ".git"), { recursive: true });
    writeFileSync(foreign, "another writer");
    const scratch = () => readdirSync(cloneDir(cfg, "_refs")).filter(n => n.startsWith("fetch-"));
    let seen = false;
    const watch = setInterval(() => { seen ||= scratch().some(d => existsSync(join(cloneDir(cfg, "_refs"), d, ".git", "shallow.lock"))); }, 20);
    const first = await pointRemoteBranch(cfg, "goal/one", "main", main, { expect: null, timeoutMs: 3_000 }).finally(() => clearInterval(watch));
    expect(first.ok ? "" : first.detail).toContain("timed out");
    expect(seen).toBe(true);
    mode("fast");
    const next = await pointRemoteBranch(cfg, "goal/two", "main", main, { expect: null });
    expect(next).toEqual({ ok: true });
    expect(readFileSync(foreign, "utf8")).toBe("another writer");
    expect(scratch()).toEqual([]);
    expect(await bare.revParse("goal/two")).toBe(main);
  }, 120_000);
});

describe("how the fetch is bounded", () => {
  test("a slow fetch that keeps moving runs on past the stall bound", async () => {
    const { cfg, main, mode, bare } = await remote();
    mode("slow");
    process.env.CAPCOMD_GIT_STALL_SECONDS = "4";
    const t0 = Date.now();
    const res = await pointRemoteBranch(cfg, "goal/slow", "main", main, { expect: null });
    expect(res).toEqual({ ok: true });
    expect(Date.now() - t0).toBeGreaterThan(6_000);
    expect(await bare.revParse("goal/slow")).toBe(main);
  }, 120_000);

  test("a remote that goes quiet ends as a stall, not at a fixed minute, and the repo stays usable", async () => {
    const { cfg, main, mode, bare } = await remote();
    mode("silent");
    process.env.CAPCOMD_GIT_STALL_SECONDS = "1";
    const t0 = Date.now();
    const res = await pointRemoteBranch(cfg, "goal/quiet", "main", main, { expect: null });
    expect(res.ok).toBe(false);
    expect(res.ok ? "" : res.detail).toContain("git fetch made no progress for 1 s");
    expect(Date.now() - t0).toBeLessThan(15_000);
    mode("fast");
    expect(await pointRemoteBranch(cfg, "goal/after", "main", main, { expect: null })).toEqual({ ok: true });
    expect(await bare.revParse("goal/after")).toBe(main);
  }, 120_000);
});
