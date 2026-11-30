// ADR-028 §2.4: a worktree's bridge to verify and merge, through the CLI and a private engine. A worktree of the
// fixture's checkout, linked to a run, gets a commit; `worktree verify` pushes its branch through the host's mirror
// and verifies it; `worktree merge` lands exactly that commit on the target, and refuses once the worktree moved on.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "fs";
import { join } from "path";
import { newRun, world, type World } from "./harness";

let w: World;
beforeAll(async () => { w = await world("worktree"); }, 120_000);
afterAll(async () => { await w?.stop(); });

const sh = (cwd: string, cmd: string) => {
  const r = Bun.spawnSync(["sh", "-c", cmd], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

test("verify pushes the worktree's commit and checks it; merge lands exactly that commit", async () => {
  const run = await newRun(w);
  const seed = w.repo.seed.cwd;
  sh(seed, "git fetch -q origin");
  const c = await w.cj(["worktree", "create", "feat/bridge", "--checkout", seed, "--base", "origin/trunk", "--run-id", run]);
  expect(c.code).toBe(0);
  const wt = c.j.worktree;
  expect(wt).toMatchObject({ branch: "feat/bridge", links: { runId: run }, status: "active" });
  writeFileSync(join(wt.path, "bridge.txt"), "from a worktree\n");
  sh(wt.path, "git add bridge.txt && git commit -qm 'bridge: add a file'");
  const head = sh(wt.path, "git rev-parse HEAD");

  const v = await w.cj(["worktree", "verify", wt.id, "--timeout-ms", "90000"]);
  expect(v.code).toBe(0);
  expect(v.j.verify.verify.state).toBe("passed");
  expect(v.j.verify.worktree).toMatchObject({ status: "verified", verify: { sha: head, pass: true } });
  expect(sh(seed, `git ls-remote origin refs/heads/feat/bridge`).split(/\s/)[0]).toBe(head);

  const m = await w.cj(["worktree", "merge", wt.id, "--timeout-ms", "90000"]);
  expect(m.code).toBe(0);
  expect(m.j.merge.merge.state).toBe("merged");
  expect(m.j.merge.worktree.status).toBe("merged");
  sh(seed, "git fetch -q origin");
  expect(sh(seed, "git show origin/trunk:bridge.txt")).toBe("from a worktree");

  // A commit after the verify: merge refuses until it is verified again.
  writeFileSync(join(wt.path, "later.txt"), "later\n");
  sh(wt.path, "git add later.txt && git commit -qm later");
  const again = await w.cj(["worktree", "merge", wt.id, "--timeout-ms", "1000"]);
  expect(again.code).not.toBe(0);
  expect(again.stdout + again.stderr).toContain("moved since its verify");

  const rm = await w.cj(["worktree", "rm", wt.id]);
  expect(rm.code).toBe(0);
  expect(rm.j.removed).toMatchObject({ removed: true, branchDeleted: false });
}, 240_000);
