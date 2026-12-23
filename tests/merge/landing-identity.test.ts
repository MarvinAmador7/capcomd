// A landing is identified by (task key, exact task head): docs/adr-013-git-merge.md, "Landing identity". New work on a
// branch that landed before is checked and lands; the same head is never applied twice; an old landing never answers
// for different work. Isolated bare repos and the local fake GitHub only.
import { describe, expect, test, afterEach } from "bun:test";
import { rmSync } from "fs";
import { bareRepo, withoutEngine } from "./gitfixture";
import { fakeGitHub } from "./fake-github";
import { mergeTask } from "../../src/merge/service";
import { setGitHubApi, HttpGitHub } from "../../src/plugins/forges/github-rest";
import { produceFakeWork } from "../../src/merge/fakework";
import { taskBranch, taskKey } from "../../src/merge/config";
import { Git } from "../../src/merge/git";
import { findExistingMerge, landingFor } from "../../src/merge/repo";

const req = (runId: string, taskId: string, extra: object = {}) => ({ runId, taskId, branch: taskBranch(runId, taskId), target: "main", ...extra });
const roots: string[] = [];
const servers: Array<{ stop(): void }> = [];

withoutEngine();
afterEach(() => {
  setGitHubApi(null);
  while (servers.length) servers.pop()!.stop();
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

async function repo(opts: Parameters<typeof bareRepo>[0] = {}) {
  const r = await bareRepo(opts);
  roots.push(r.root);
  const remote = new Git(r.bare);
  return {
    ...r, remote,
    /** The task branch removed on the remote (as after its merge). */
    deleteBranch: (branch: string) => r.seed.ok(["push", "-q", "origin", `:refs/heads/${branch}`]),
    /** A commit on main made by hand, with `message` (its trailers included). */
    async commitOnMain(message: string, edit: () => Promise<void>) {
      await r.seed.ok(["fetch", "-q", "origin"]);
      await r.seed.ok(["reset", "-q", "--hard", "origin/main"]);
      await edit();
      await r.seed.ok(["commit", "-q", "-m", message]);
      await r.seed.ok(["push", "-q", "origin", "HEAD:main"]);
    },
    headTrailer: (ref: string) => remote.ok(["log", "-1", "--format=%(trailers:key=Capcomd-Head,valueonly)", ref]),
  };
}

describe("direct mode: a landing is (task key, exact head)", () => {
  test("squash: new work on top of the landed goal is checked by verify, lands, and is not applied twice", async () => {
    const r = await repo({ strategy: "squash", test: "test -f tasks/t.md" });
    const key = taskKey("li1", "t");
    const head1 = await produceFakeWork(r.cfg, { ...req("li1", "t"), epoch: 1 });
    expect(await mergeTask(req("li1", "t", { expectSha: head1 }), r.cfg)).toMatchObject({ status: "merged", already: false });
    const first = (await r.sha("main"))!;
    expect(await r.headTrailer("main")).toBe(head1);

    // The worker is resumed: a new commit on the same branch, on top of the goal it landed in.
    const head2 = await produceFakeWork(r.cfg, { ...req("li1", "t"), epoch: 2, rework: true });
    expect(await r.remote.ok(["rev-parse", `${head2}^`])).toBe(first);
    const v = await mergeTask(req("li1", "t", { testOnly: true }), r.cfg);
    expect(v).toMatchObject({ status: "verified", taskSha: head2 });
    expect((v as { already?: boolean }).already).toBeUndefined();
    const again = await mergeTask(req("li1", "t", { testOnly: true }), r.cfg);
    expect(again).toMatchObject({ status: "verified", taskSha: head2 });

    const m = await mergeTask(req("li1", "t", { expectSha: head2 }), r.cfg);
    expect(m).toMatchObject({ status: "merged", already: false });
    const second = (await r.sha("main"))!;
    expect(second).not.toBe(first);
    expect(await r.show("main", "tasks/t.md")).toContain("epoch 2");
    expect(await r.headTrailer("main")).toBe(head2);
    expect(await r.landings(key)).toBe(2);

    // Replays of the same head: recorded, never applied again.
    expect(await mergeTask(req("li1", "t", { expectSha: head2 }), r.cfg)).toMatchObject({ status: "merged", already: true, how: "trailer", sha: second });
    expect(await mergeTask(req("li1", "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "merged", already: true, sha: second });
    await r.deleteBranch(taskBranch("li1", "t"));
    expect(await mergeTask(req("li1", "t", { expectSha: head2 }), r.cfg)).toMatchObject({ status: "merged", already: true, sha: second });
    // The branch gone: the earlier head has its own exact landing; a head that never landed while the latest landing
    // records another is not "merged".
    expect(await mergeTask(req("li1", "t", { expectSha: head1 }), r.cfg)).toMatchObject({ status: "merged", already: true, sha: first });
    const other = await mergeTask(req("li1", "t", { expectSha: "c".repeat(40) }), r.cfg);
    const otherReason = String((other as { reason?: string }).reason);
    expect(other.status).toBe("failed");
    expect(otherReason).toContain(`is of head ${head2.slice(0, 12)}`);
    expect(otherReason).toContain("nothing was merged. Push the branch again and verify it again");
    expect(await r.sha("main")).toBe(second);
    expect(await r.landings(key)).toBe(2);
  }, 60_000);

  test("a failing check on the new head fails the verify and the merge (no ride on the old landing)", async () => {
    const r = await repo({ strategy: "squash" });
    await produceFakeWork(r.cfg, { ...req("li2", "t"), epoch: 1 });
    expect(await mergeTask(req("li2", "t"), r.cfg)).toMatchObject({ status: "merged", already: false });
    const first = await r.sha("main");
    const head2 = await produceFakeWork(r.cfg, { ...req("li2", "t"), epoch: 2, rework: true });
    const failing = { testCommand: "echo broken >&2; exit 1" };
    expect(await mergeTask(req("li2", "t", { testOnly: true, ...failing }), r.cfg)).toMatchObject({ status: "failed" });
    expect(await mergeTask(req("li2", "t", { expectSha: head2, ...failing }), r.cfg)).toMatchObject({ status: "failed" });
    expect(await r.sha("main")).toBe(first);
  }, 60_000);

  for (const strategy of ["rebase", "merge", "squash"] as const) {
    test(`${strategy}: a landed head replays as already (also with the branch deleted); new work lands`, async () => {
      const r = await repo({ strategy });
      const run = `li3${strategy}`;
      const head1 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1 });
      await r.pushToMain("other.txt", "moved\n"); // not a fast-forward: a rebase, a merge commit or a squash
      expect(await mergeTask(req(run, "t", { expectSha: head1 }), r.cfg)).toMatchObject({ status: "merged", already: false });
      const first = await r.sha("main");
      expect(await mergeTask(req(run, "t", { expectSha: head1 }), r.cfg)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(first);

      // New work cut from the goal: a fast-forward for rebase and merge.
      const head2 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 2, rework: true });
      expect(await mergeTask(req(run, "t", { expectSha: head2 }), r.cfg)).toMatchObject({ status: "merged", already: false });
      const second = await r.sha("main");
      expect(second).not.toBe(first);
      expect(await r.show("main", "tasks/t.md")).toContain("epoch 2");
      expect(await mergeTask(req(run, "t", { expectSha: head2 }), r.cfg)).toMatchObject({ status: "merged", already: true });
      await r.deleteBranch(taskBranch(run, "t"));
      expect(await mergeTask(req(run, "t"), r.cfg)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(second);
    }, 60_000);
  }

  test("a squash made before heads were recorded: the same change is still recognised, different work is not", async () => {
    const r = await repo({ strategy: "squash" });
    const key = taskKey("li4", "t"), branch = taskBranch("li4", "t");
    await produceFakeWork(r.cfg, { ...req("li4", "t"), epoch: 1 });
    // An old capcomd's squash: the task's trailer, no head.
    await r.commitOnMain(`old landing\n\nCapcomd-Task: ${key}`, async () => {
      await r.seed.ok(["fetch", "-q", "origin"]);
      await r.seed.ok(["merge", "--squash", `origin/${branch}`]);
    });
    const legacy = await r.sha("main");
    expect(await mergeTask(req("li4", "t"), r.cfg)).toMatchObject({ status: "merged", already: true, how: "trailer", sha: legacy });
    expect(await mergeTask(req("li4", "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "merged", already: true, sha: legacy });
    expect(await r.sha("main")).toBe(legacy);

    await produceFakeWork(r.cfg, { ...req("li4", "t"), epoch: 2, rework: true });
    expect(await mergeTask(req("li4", "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified" });
    expect(await mergeTask(req("li4", "t"), r.cfg)).toMatchObject({ status: "merged", already: false });
    expect(await r.show("main", "tasks/t.md")).toContain("epoch 2");
  }, 60_000);

  test("a commit carrying the task's trailer that is not this landing (a worker's, other work) is not 'merged'", async () => {
    const r = await repo({ strategy: "squash" });
    const key = taskKey("li5", "t");
    // A worker-style commit of the same task, on the target, with another change.
    await r.commitOnMain(`notes\n\nCapcomd-Task: ${key}\nCapcomd-Epoch: 1\nCapcomd-Agent: claude@1`, async () => {
      await Bun.write(`${r.seed.cwd}/notes.txt`, "unrelated\n");
      await r.seed.ok(["add", "notes.txt"]);
    });
    // A squash of another head of this task, recorded with its head.
    await r.commitOnMain(`other head\n\nCapcomd-Task: ${key}\nCapcomd-Head: ${"a".repeat(40)}`, async () => {
      await Bun.write(`${r.seed.cwd}/other.txt`, "other\n");
      await r.seed.ok(["add", "other.txt"]);
    });
    const before = await r.sha("main");
    const head = await produceFakeWork(r.cfg, { ...req("li5", "t"), epoch: 1 });
    const g = new Git(r.bare);
    expect(await findExistingMerge(g, "main", head, key)).toBeNull();
    expect(await mergeTask(req("li5", "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified" });
    expect(await mergeTask(req("li5", "t"), r.cfg)).toMatchObject({ status: "merged", already: false });
    expect(await r.sha("main")).not.toBe(before);
    expect(await r.headTrailer("main")).toBe(head);
  }, 60_000);
});

describe("whitespace-insensitive evidence (patch-id, git cherry) never decides 'already merged'", () => {
  const MSG = (s: string) => `export const s = "${s}";\n`;
  for (const trailer of [true, false]) {
    test(`a change differing only in whitespace inside a literal is not merged (${trailer ? "a headless trailer landing" : "git cherry, no trailer"})`, async () => {
      const r = await repo({ strategy: "squash", test: "test -f msg.ts" });
      const key = taskKey("lw1", "t");
      // The feature, from the base: "twowords".
      const head = await produceFakeWork(r.cfg, { ...req("lw1", "t"), epoch: 1, path: "msg.ts", content: MSG("twowords") });
      // The target, from the same base: "two words" (a squash of an older capcomd, or a commit patch-id calls the same).
      await r.commitOnMain(trailer ? `old landing\n\nCapcomd-Task: ${key}` : "two words", async () => {
        await Bun.write(`${r.seed.cwd}/msg.ts`, MSG("two words"));
        await r.seed.ok(["add", "msg.ts"]);
      });
      const before = await r.sha("main");
      expect((await new Git(r.bare).run(["cherry", "main", head])).stdout.trim()).toStartWith("-"); // what fooled it
      expect(await findExistingMerge(new Git(r.bare), "main", head, key)).toBeNull();
      // Never "already". With the trailer, the target has history of the task this branch doesn't prove: refused (rebase
      // first). Without it, both add msg.ts: a real integration conflicts. Honestly not merged either way.
      for (const extra of [{ testOnly: true }, { expectSha: head }]) {
        const out = await mergeTask(req("lw1", "t", extra), r.cfg);
        if (trailer) {
          expect(out.status).toBe("failed");
          expect(String((out as { reason?: string }).reason)).toContain("Rebase the branch onto the target");
        } else expect(out).toMatchObject({ status: "conflict", files: ["msg.ts"] });
      }
      expect(await r.sha("main")).toBe(before);
      // Reworked from the new tip (what a conflict leads to): checked, and "twowords" lands.
      const head2 = await produceFakeWork(r.cfg, { ...req("lw1", "t"), epoch: 2, rework: true, path: "msg.ts", content: MSG("twowords") });
      expect(await mergeTask(req("lw1", "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: head2 });
      expect(await mergeTask(req("lw1", "t", { expectSha: head2 }), r.cfg)).toMatchObject({ status: "merged", already: false });
      expect(await r.show("main", "msg.ts")).toBe(MSG("twowords").trim());
    }, 60_000);
  }

  test("an indentation-only difference is not merged (trailer and cherry)", async () => {
    const r = await repo({ strategy: "squash" });
    const key = taskKey("lw2", "t");
    const head = await produceFakeWork(r.cfg, { ...req("lw2", "t"), epoch: 1, path: "shared.txt", content: "line 1\nB\nline 3\n" });
    await r.commitOnMain(`old landing\n\nCapcomd-Task: ${key}`, async () => {
      await Bun.write(`${r.seed.cwd}/shared.txt`, "line 1\n    B\nline 3\n");
      await r.seed.ok(["add", "shared.txt"]);
    });
    const before = await r.sha("main");
    expect(await findExistingMerge(new Git(r.bare), "main", head, key)).toBeNull();
    // The target has history of the task this branch doesn't prove: refused, nothing merged (never "already").
    const out = await mergeTask(req("lw2", "t"), r.cfg);
    expect(out.status).toBe("failed");
    expect(String((out as { reason?: string }).reason)).toContain("Rebase the branch onto the target");
    expect(await r.sha("main")).toBe(before);
  }, 60_000);

  test("the same change, with unrelated commits on the target after it, still replays as already (trailer and cherry)", async () => {
    for (const trailer of [true, false]) {
      const r = await repo({ strategy: "squash" });
      const run = `lw3${trailer}`, key = taskKey(run, "t"), branch = taskBranch(run, "t");
      const head = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1 });
      await r.commitOnMain(trailer ? `old landing\n\nCapcomd-Task: ${key}` : "landed by hand", async () => {
        await r.seed.ok(["fetch", "-q", "origin"]);
        await r.seed.ok(["merge", "--squash", `origin/${branch}`]);
      });
      await r.pushToMain("later-1.txt", "later\n");
      await r.pushToMain("shared.txt", "line 1\nline 2\nline 3\nline 4\n");
      const before = await r.sha("main");
      const out = await mergeTask(req(run, "t", { expectSha: head }), r.cfg);
      expect(out).toMatchObject({ status: "merged", already: true, how: trailer ? "trailer" : "patch-id" });
      expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(before);
    }
  }, 60_000);

  test("branch deleted, verified head known but not contained in the target: failed, nothing merged", async () => {
    const r = await repo({ strategy: "squash" });
    const key = taskKey("lw4", "t");
    const head = await produceFakeWork(r.cfg, { ...req("lw4", "t"), epoch: 1 });
    // The merge's clone has seen the head (a verify), then a headless landing of other work, then the branch is deleted.
    expect(await mergeTask(req("lw4", "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: head });
    await r.commitOnMain(`other work\n\nCapcomd-Task: ${key}`, async () => {
      await Bun.write(`${r.seed.cwd}/notes.txt`, "other\n");
      await r.seed.ok(["add", "notes.txt"]);
    });
    await r.deleteBranch(taskBranch("lw4", "t"));
    const before = await r.sha("main");
    const out = await mergeTask(req("lw4", "t", { expectSha: head }), r.cfg);
    const reason = String((out as { reason?: string }).reason);
    expect(out.status).toBe("failed");
    expect(reason).toContain("couldn't prove the verified head");
    // What to do, as on the cold-clone path.
    expect(reason).toContain("nothing was merged. Push the branch again and verify it again");
    expect(await mergeTask(req("lw4", "t", { testOnly: true, expectSha: head }), r.cfg)).toMatchObject({ status: "failed" });
    expect(await r.sha("main")).toBe(before);
    // The verified commit isn't here and the landing records no head: no proof for that head, refused.
    const refused = await landingFor(new Git(r.bare), "main", null, key, "b".repeat(40));
    expect(refused && "refused" in refused ? refused.refused : "").toContain("Push the branch again");
    // No verified head at all: the branch-gone replay stands.
    expect(await landingFor(new Git(r.bare), "main", null, key, null)).toMatchObject({ existing: { how: "trailer", head: null } });
  }, 60_000);
});

describe("the branch deleted with a verified head that never landed (reviewer probes)", () => {
  for (const strategy of ["rebase", "merge", "squash"] as const) {
    test(`${strategy}: land H1 (not a fast-forward), push H2, verify, delete the branch → merging H2 fails, H1 replays`, async () => {
      const r = await repo({ strategy });
      const run = `lg1${strategy}`;
      const h1 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1 });
      await r.pushToMain("other.txt", "moved\n");
      expect(await mergeTask(req(run, "t", { expectSha: h1 }), r.cfg)).toMatchObject({ status: "merged", already: false });
      const landed = await r.sha("main");
      const h2 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 2, rework: true });
      expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: h2 });
      await r.deleteBranch(taskBranch(run, "t"));
      expect(await mergeTask(req(run, "t", { expectSha: h2 }), r.cfg)).toMatchObject({ status: "failed", reason: expect.stringContaining("is gone") });
      expect(await mergeTask(req(run, "t", { testOnly: true, expectSha: h2 }), r.cfg)).toMatchObject({ status: "failed" });
      expect(await r.sha("main")).toBe(landed);
      // H1 did land: its replay still stands.
      expect(await mergeTask(req(run, "t", { expectSha: h1 }), r.cfg)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(landed);
    }, 60_000);
  }

  test("pr mode, a forge without the PR's head: H1 merged by PR #1, H2 pushed and verified, branch deleted → H2 is not merged", async () => {
    const r = await repo({ mode: "pr", strategy: "squash" });
    const gh = fakeGitHub(r.bare, { noHeadSha: true });
    servers.push(gh);
    setGitHubApi(new HttpGitHub(gh.url, "fake-token"));
    const h1 = await produceFakeWork(r.cfg, { ...req("lg2", "t"), epoch: 1 });
    expect(await mergeTask(req("lg2", "t", { expectSha: h1 }), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 1 });
    const landed = await r.sha("main");
    const h2 = await produceFakeWork(r.cfg, { ...req("lg2", "t"), epoch: 2, rework: true });
    expect(await mergeTask(req("lg2", "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: h2 });
    await r.deleteBranch(taskBranch("lg2", "t"));
    expect(await mergeTask(req("lg2", "t", { expectSha: h2 }), r.cfg)).toMatchObject({ status: "failed", reason: expect.stringContaining("is gone") });
    expect(await mergeTask(req("lg2", "t", { expectSha: h1 }), r.cfg)).toMatchObject({ status: "merged", already: true });
    expect(await r.sha("main")).toBe(landed);
    expect(gh.calls.filter((c) => c.endsWith("/merge")).length).toBe(1);
  }, 60_000);
});

describe("second review: exact evidence in the rebase, a reverted legacy landing, honest reasons", () => {
  test("rebase: a whitespace-different commit already upstream is not dropped as a no-op (literal and indentation)", async () => {
    for (const [run, path, mine, theirs] of [
      ["lr1a", "f.txt", 'export const s = "twowords";\n', 'export const s = "two words";\n'],
      ["lr1b", "shared.txt", "line 1\nB\nline 3\n", "line 1\n    B\nline 3\n"],
    ] as const) {
      const r = await repo({ strategy: "rebase" });
      const h = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1, path, content: mine });
      await r.pushToMain("unrelated.txt", "u\n");
      await r.commitOnMain("the same, give or take a space", async () => {
        await Bun.write(`${r.seed.cwd}/${path}`, theirs);
        await r.seed.ok(["add", path]);
      });
      const before = await r.sha("main");
      const out = await mergeTask(req(run, "t", { expectSha: h }), r.cfg);
      expect(out).toMatchObject({ status: "conflict", files: [path] });
      expect(await r.sha("main")).toBe(before);
      // Reworked from the new tip: the task's own content lands.
      const h2 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 2, rework: true, path, content: mine });
      expect(await mergeTask(req(run, "t", { expectSha: h2 }), r.cfg)).toMatchObject({ status: "merged", already: false });
      expect(await r.show("main", path)).toBe(mine.trimEnd());
    }
  }, 60_000);

  test("a legacy headless squash of the same head, later reverted on the target: a replay is still already, not re-applied", async () => {
    const r = await repo({ strategy: "squash" });
    const key = taskKey("lr2", "t"), branch = taskBranch("lr2", "t");
    const h = await produceFakeWork(r.cfg, { ...req("lr2", "t"), epoch: 1 });
    await r.commitOnMain(`old landing\n\nCapcomd-Task: ${key}`, async () => {
      await r.seed.ok(["fetch", "-q", "origin"]);
      await r.seed.ok(["merge", "--squash", `origin/${branch}`]);
    });
    const legacy = await r.sha("main");
    await r.seed.ok(["revert", "--no-edit", "HEAD"]);
    await r.seed.ok(["push", "-q", "origin", "HEAD:main"]);
    await r.pushToMain("later.txt", "later\n");
    const before = await r.sha("main");
    expect(await mergeTask(req("lr2", "t", { expectSha: h }), r.cfg)).toMatchObject({ status: "merged", already: true, how: "trailer", sha: legacy });
    expect(await r.sha("main")).toBe(before);
  }, 60_000);

  test("branch deleted, a rebase landing the target later edited: refused as not provable, saying so", async () => {
    const r = await repo({ strategy: "rebase" });
    const lines = (first: string, sixth: string) => `${first}\n2\n3\n4\n5\n${sixth}\n7\n`;
    await r.pushToMain("big.txt", lines("1", "6"));
    const h = await produceFakeWork(r.cfg, { ...req("lr3", "t"), epoch: 1, path: "big.txt", content: lines("1", "A") });
    await r.pushToMain("big.txt", lines("X", "6")); // the rebased commit's blob differs from the task's
    expect(await mergeTask(req("lr3", "t", { expectSha: h }), r.cfg)).toMatchObject({ status: "merged", already: false, how: "rebase" });
    await r.pushToMain("big.txt", lines("X", "C")); // the same lines edited since
    await r.deleteBranch(taskBranch("lr3", "t"));
    const before = await r.sha("main");
    const out = await mergeTask(req("lr3", "t", { expectSha: h }), r.cfg);
    const reason = String((out as { reason?: string }).reason);
    expect(out.status).toBe("failed");
    expect(reason).toContain("couldn't prove the verified head");
    expect(reason).toContain("isn't contained in the target as the target is now");
    expect(await r.sha("main")).toBe(before);
  }, 60_000);
});

describe("a legacy landing judged against its own parent, and a cold clone (reviewer and operator checks)", () => {
  for (const later of ["removal", "adjacent edit"] as const) {
    test(`a legacy headless squash of the same head, then a later ${later} on the target: the replay is already`, async () => {
      const r = await repo({ strategy: "squash" });
      const run = later === "removal" ? "lc1r" : "lc1a", key = taskKey(run, "t"), branch = taskBranch(run, "t");
      const path = later === "removal" ? `tasks/t.md` : "shared.txt";
      const h = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1, ...(later === "removal" ? {} : { path, content: "line 1\nA\nline 3\n" }) });
      await r.commitOnMain(`old landing\n\nCapcomd-Task: ${key}`, async () => {
        await r.seed.ok(["fetch", "-q", "origin"]);
        await r.seed.ok(["merge", "--squash", `origin/${branch}`]);
      });
      const legacy = await r.sha("main");
      if (later === "removal") await r.commitOnMain("drop it", async () => { await r.seed.ok(["rm", "-q", path]); });
      else await r.pushToMain(path, "line 1\nA\nline 3 edited\n");
      const before = await r.sha("main");
      expect(await mergeTask(req(run, "t", { expectSha: h }), r.cfg)).toMatchObject({ status: "merged", already: true, how: "trailer", sha: legacy });
      expect(await r.sha("main")).toBe(before);
    }, 60_000);
  }

  for (const mode of ["direct", "pr"] as const) {
    test(`${mode}: a cold clone, H1 landed by a legacy squash, H2 verified but never landed, branch deleted → failed with what to do`, async () => {
      const r = await repo({ mode, strategy: "squash" });
      if (mode === "pr") {
        const gh = fakeGitHub(r.bare);
        servers.push(gh);
        setGitHubApi(new HttpGitHub(gh.url, "fake-token"));
      }
      const run = `lc2${mode}`, key = taskKey(run, "t"), branch = taskBranch(run, "t");
      await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1 });
      await r.commitOnMain(`old landing\n\nCapcomd-Task: ${key}`, async () => {
        await r.seed.ok(["fetch", "-q", "origin"]);
        await r.seed.ok(["merge", "--squash", `origin/${branch}`]);
      });
      const h2 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 2, rework: true });
      await r.deleteBranch(branch);
      const before = await r.sha("main");
      // A fresh merge workdir: H2 was never fetched there and the branch is gone, so its object is absent.
      const cold = { ...r.cfg, workdir: `${r.root}/cold-work` };
      const out = await mergeTask(req(run, "t", { expectSha: h2 }), cold);
      const reason = String((out as { reason?: string }).reason);
      expect(out.status).toBe("failed");
      expect(reason).toContain("couldn't prove the verified head");
      expect(reason).toContain("Push the branch again");
      expect(await r.sha("main")).toBe(before);
      // Safe replay kept: the branch gone and no verified head asked for.
      expect(await mergeTask(req(run, "t"), cold)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(before);
    }, 60_000);
  }
});

describe("a rebase landing of several commits, judged commit by commit (an exact git cherry)", () => {
  /** A task branch with worker commits A (adds f.txt) and B (adds g.txt), each with the task's trailer. */
  async function twoCommits(r: Awaited<ReturnType<typeof repo>>, run: string) {
    const key = taskKey(run, "t");
    await r.seed.ok(["fetch", "-q", "origin"]);
    await r.seed.ok(["checkout", "-q", "-B", "work", "origin/main"]);
    for (const [file, name] of [["f.txt", "A"], ["g.txt", "B"]] as const) {
      await Bun.write(`${r.seed.cwd}/${file}`, `${name}\n`);
      await r.seed.ok(["add", file]);
      await r.seed.ok(["commit", "-q", "-m", `${name}\n\nCapcomd-Task: ${key}`]);
    }
    await r.seed.ok(["push", "-q", "origin", `HEAD:refs/heads/${taskBranch(run, "t")}`]);
    return r.seed.ok(["rev-parse", "HEAD"]);
  }
  const subjects = async (r: Awaited<ReturnType<typeof repo>>, s: string) => (await r.remote.ok(["log", "--format=%s", "main"])).split("\n").filter((x) => x === s).length;

  for (const later of ["revert", "edit"] as const) {
    test(`A and B landed by a rebase, then a later ${later} on the target: the replay is already, nothing applied twice`, async () => {
      const r = await repo({ strategy: "rebase" });
      const run = `lm1${later}`;
      const h = await twoCommits(r, run);
      await r.pushToMain("unrelated.txt", "u\n"); // not a fast-forward
      expect(await mergeTask(req(run, "t", { expectSha: h }), r.cfg)).toMatchObject({ status: "merged", already: false, how: "rebase" });
      if (later === "revert") await r.commitOnMain("revert both", async () => { await r.seed.ok(["rm", "-q", "f.txt", "g.txt"]); });
      else await r.pushToMain("f.txt", "A edited\n");
      const before = await r.sha("main");
      expect(await mergeTask(req(run, "t", { expectSha: h }), r.cfg)).toMatchObject({ status: "merged", already: true, how: "trailer" });
      expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(before);
      expect(await subjects(r, "A")).toBe(1);
      expect(await subjects(r, "B")).toBe(1);
    }, 60_000);
  }

  test("the branch resumed with a third commit C: C is checked and lands, A and B are not applied again", async () => {
    const r = await repo({ strategy: "rebase", test: "test -f h.txt" });
    const run = "lm2", key = taskKey(run, "t");
    const h = await twoCommits(r, run);
    await r.pushToMain("unrelated.txt", "u\n");
    expect(await mergeTask(req(run, "t", { expectSha: h, testCommand: "true" }), r.cfg)).toMatchObject({ status: "merged", already: false });
    await r.seed.ok(["checkout", "-q", "-B", "work", h]);
    await Bun.write(`${r.seed.cwd}/h.txt`, "C\n");
    await r.seed.ok(["add", "h.txt"]);
    await r.seed.ok(["commit", "-q", "-m", `C\n\nCapcomd-Task: ${key}`]);
    await r.seed.ok(["push", "-q", "origin", `HEAD:refs/heads/${taskBranch(run, "t")}`]);
    const hc = await r.seed.ok(["rev-parse", "HEAD"]);
    const landed = await r.sha("main");
    expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: hc });
    expect(await mergeTask(req(run, "t", { expectSha: hc }), r.cfg)).toMatchObject({ status: "merged", already: false });
    expect(await r.sha("main")).not.toBe(landed);
    expect(await r.show("main", "h.txt")).toBe("C");
    expect(await subjects(r, "A")).toBe(1);
    expect(await subjects(r, "B")).toBe(1);
    expect(await subjects(r, "C")).toBe(1);
  }, 60_000);
});

describe("a branch not rebased after its landing: only the work after the landed prefix is integrated", () => {
  /** The operator's repro: A adds a, B adds b (the task's trailer); main gets u, cherry-picks of A and B, then `git rm
   *  a b`; the same branch, not rebased, adds C. */
  async function revertedPrefix(r: Awaited<ReturnType<typeof repo>>, run: string, o: { empties?: number; targetExtras?: number; prefixExtras?: number } = {}) {
    const key = taskKey(run, "t"), branch = taskBranch(run, "t"), g = r.seed;
    await g.ok(["fetch", "-q", "origin"]);
    await g.ok(["checkout", "-q", "-B", "work", "origin/main"]);
    const commit = async (file: string, name: string) => {
      await Bun.write(`${g.cwd}/${file}`, `${name}\n`);
      await g.ok(["add", file]);
      await g.ok(["commit", "-q", "-m", `${name}\n\nCapcomd-Task: ${key}`]);
      return g.ok(["rev-parse", "HEAD"]);
    };
    const a = await commit("a", "A"), b = await commit("b", "B");
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    await r.pushToMain("u", "u\n"); // the seed is reset to main here
    await g.ok(["cherry-pick", a, b]);
    await g.ok(["rm", "-q", "a", "b"]);
    await g.ok(["commit", "-q", "-m", "remove a and b"]);
    for (let i = 0; i < (o.targetExtras ?? 0); i++) await g.ok(["commit", "-q", "--allow-empty", "-m", `extra ${i}\n\nCapcomd-Task: ${key}`]);
    // Another task whose key has this one's as a prefix (`<run>/t1`): never this task's history, never counted in its cap.
    for (let i = 0; i < (o.prefixExtras ?? 0); i++) await g.ok(["commit", "-q", "--allow-empty", "-m", `other ${i}\n\nCapcomd-Task: ${key}1`]);
    await g.ok(["push", "-q", "origin", "HEAD:main"]);
    const beforeC = await r.sha("main");
    await g.ok(["checkout", "-q", "-B", "work", b]);
    for (let i = 0; i < (o.empties ?? 0); i++) await g.ok(["commit", "-q", "--allow-empty", "-m", `empty ${i}`]);
    const c = await commit("c", "C");
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    return { b, c, beforeC };
  }
  const has = async (r: Awaited<ReturnType<typeof repo>>, path: string) => (await r.remote.run(["cat-file", "-e", `main:${path}`])).code === 0;

  for (const strategy of ["rebase", "squash"] as const) {
    test(`${strategy}: the operator's repro lands only C; the reverted a and b stay removed`, async () => {
      const r = await repo({ strategy });
      const run = `lb1${strategy}`;
      const { b, c, beforeC } = await revertedPrefix(r, run);
      expect(await findExistingMerge(new Git(r.bare), "main", b, taskKey(run, "t"))).not.toBeNull();
      expect(await findExistingMerge(new Git(r.bare), "main", c, taskKey(run, "t"))).toBeNull();
      expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: c });
      expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: false });
      expect(await r.sha("main")).not.toBe(beforeC);
      expect(await has(r, "c")).toBe(true);
      expect(await has(r, "u")).toBe(true);
      expect(await has(r, "a")).toBe(false);
      expect(await has(r, "b")).toBe(false);
      expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: true });
    }, 60_000);
  }

  // The chain is A, B, the empty commits, C; the target has A', B' and the extras of the task: PREFIX_CAP (200) each.
  for (const [name, o, lands] of [
    ["task chain exactly at the cap", { empties: 197 }, true],
    ["task chain one over the cap", { empties: 198 }, false],
    ["task chain at the operator's 199 empty commits", { empties: 199 }, false],
    ["target's task commits exactly at the cap", { targetExtras: 198 }, true],
    ["target's task commits one over the cap", { targetExtras: 199 }, false],
  ] as const) {
    test(`caps: ${name} → ${lands ? "only C lands" : "refused, nothing merged, never a full replay"}`, async () => {
      const r = await repo({ strategy: "rebase" });
      const run = `lb5${o.empties ?? 0}x${(o as { targetExtras?: number }).targetExtras ?? 0}`;
      const { c, beforeC } = await revertedPrefix(r, run, o);
      const out = await mergeTask(req(run, "t", { expectSha: c }), r.cfg);
      if (lands) {
        expect(out).toMatchObject({ status: "merged", already: false });
        expect(await has(r, "c")).toBe(true);
      } else {
        expect(out.status).toBe("failed");
        expect(String((out as { reason?: string }).reason)).toContain("Rebase the branch onto the target");
        expect(await r.sha("main")).toBe(beforeC);
      }
      expect(await has(r, "a")).toBe(false);
      expect(await has(r, "b")).toBe(false);
    }, 120_000);
  }

  test("caps count only this task's exact key: 201 newer commits of `<key>1` don't hide the landing (only C lands)", async () => {
    const r = await repo({ strategy: "rebase" });
    const { c } = await revertedPrefix(r, "lb6", { prefixExtras: 201 });
    expect(await mergeTask(req("lb6", "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: false });
    expect(await has(r, "c")).toBe(true);
    expect(await has(r, "a")).toBe(false);
    expect(await has(r, "b")).toBe(false);
  }, 120_000);

  test("merge strategy: refused with what to do, nothing merged", async () => {
    const r = await repo({ strategy: "merge" });
    const { c, beforeC } = await revertedPrefix(r, "lb2");
    for (const extra of [{ testOnly: true }, { expectSha: c }]) {
      const out = await mergeTask(req("lb2", "t", extra), r.cfg);
      const reason = String((out as { reason?: string }).reason);
      expect(out.status).toBe("failed");
      expect(reason).toContain("Rebase the branch onto the target");
    }
    expect(await r.sha("main")).toBe(beforeC);
  }, 60_000);

  test("pr mode: refused before any pull request (the forge would merge the whole branch)", async () => {
    const r = await repo({ mode: "pr", strategy: "squash" });
    const gh = fakeGitHub(r.bare);
    servers.push(gh);
    setGitHubApi(new HttpGitHub(gh.url, "fake-token"));
    const { c, beforeC } = await revertedPrefix(r, "lb3");
    const out = await mergeTask(req("lb3", "t", { expectSha: c }), r.cfg);
    expect(out.status).toBe("failed");
    expect(String((out as { reason?: string }).reason)).toContain("Rebase the branch onto main");
    expect(gh.pulls.length).toBe(0);
    expect(await r.sha("main")).toBe(beforeC);
  }, 60_000);

  test("no landed prefix (a branch whose work never landed): integrated as before", async () => {
    for (const strategy of ["rebase", "squash", "merge"] as const) {
      const r = await repo({ strategy });
      const run = `lb4${strategy}`;
      const h = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1 });
      await r.pushToMain("u", "u\n");
      expect(await mergeTask(req(run, "t", { expectSha: h }), r.cfg)).toMatchObject({ status: "merged", already: false });
      expect(await r.show("main", "tasks/t.md")).toContain("epoch 1");
    }
  }, 60_000);
});

describe("a landing that records a head proves only that head", () => {
  test("squash: H1 landed, its squash reverted, the task redone with the same change (H2) → H2 is checked and lands", async () => {
    const r = await repo({ strategy: "squash", test: "test -f a.txt" });
    const run = "lrd";
    const h1 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1, path: "a.txt", content: "A\n" });
    await r.pushToMain("unrelated.txt", "u\n"); // not a fast-forward
    expect(await mergeTask(req(run, "t", { expectSha: h1 }), r.cfg)).toMatchObject({ status: "merged", already: false, how: "squash" });
    expect(await r.headTrailer("main")).toBe(h1);
    await r.seed.ok(["fetch", "-q", "origin"]);
    await r.seed.ok(["reset", "-q", "--hard", "origin/main"]);
    await r.seed.ok(["revert", "--no-edit", "HEAD"]);
    await r.seed.ok(["push", "-q", "origin", "HEAD:main"]);
    const reverted = await r.sha("main");
    expect((await r.remote.run(["cat-file", "-e", "main:a.txt"])).code).not.toBe(0);
    const h2 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 2, rework: true, path: "a.txt", content: "A\n" });
    expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: h2 });
    expect(await mergeTask(req(run, "t", { expectSha: h2 }), r.cfg)).toMatchObject({ status: "merged", already: false });
    expect(await r.sha("main")).not.toBe(reverted);
    expect(await r.show("main", "a.txt")).toBe("A");
    expect(await r.headTrailer("main")).toBe(h2);
    // And the landed H2 replays as already.
    expect(await mergeTask(req(run, "t", { expectSha: h2 }), r.cfg)).toMatchObject({ status: "merged", already: true });
  }, 60_000);
});

describe("one evidence for every answer (reviewer probes on a896848)", () => {
  async function commitOn(g: Git, key: string, file: string, content: string, name: string) {
    await Bun.write(`${g.cwd}/${file}`, content);
    await g.ok(["add", file]);
    await g.ok(["commit", "-q", "-m", `${name}\n\nCapcomd-Task: ${key}`]);
    return g.ok(["rev-parse", "HEAD"]);
  }

  test("rebase landing of A (f=v1), B (f=v2); an un-rebased C setting f=v1 is new work: it lands, f=v1", async () => {
    const r = await repo({ strategy: "rebase" });
    const run = "le1", key = taskKey(run, "t"), branch = taskBranch(run, "t"), g = r.seed;
    await g.ok(["fetch", "-q", "origin"]);
    await g.ok(["checkout", "-q", "-B", "work", "origin/main"]);
    await commitOn(g, key, "f.txt", "v1\n", "A");
    const b = await commitOn(g, key, "f.txt", "v2\n", "B");
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    await r.pushToMain("u", "u\n");
    expect(await mergeTask(req(run, "t", { expectSha: b }), r.cfg)).toMatchObject({ status: "merged", already: false, how: "rebase" });
    expect(await r.show("main", "f.txt")).toBe("v2");
    await g.ok(["checkout", "-q", "-B", "work", b]);
    const c = await commitOn(g, key, "f.txt", "v1\n", "C");
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    expect(await findExistingMerge(new Git(r.bare), "main", c, key)).toBeNull();
    expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: false });
    expect(await r.show("main", "f.txt")).toBe("v1");
  }, 60_000);

  test("a squash of B (recording B), reverted; then C landed by rebase from the prefix: a replay of C is already, a and b stay removed", async () => {
    const r = await repo({ strategy: "rebase" });
    const run = "le2", key = taskKey(run, "t"), branch = taskBranch(run, "t"), g = r.seed;
    await g.ok(["fetch", "-q", "origin"]);
    await g.ok(["checkout", "-q", "-B", "work", "origin/main"]);
    await commitOn(g, key, "a", "A\n", "A");
    const b = await commitOn(g, key, "b", "B\n", "B");
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    await r.pushToMain("u", "u\n");
    await g.ok(["merge", "--squash", `origin/${branch}`]);
    await g.ok(["commit", "-q", "-m", `S\n\nCapcomd-Task: ${key}\nCapcomd-Head: ${b}`]);
    await g.ok(["revert", "--no-edit", "HEAD"]);
    await g.ok(["push", "-q", "origin", "HEAD:main"]);
    await g.ok(["checkout", "-q", "-B", "work", b]);
    await g.ok(["commit", "-q", "--allow-empty", "-m", "empty"]);
    const c = await commitOn(g, key, "c", "C\n", "C");
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    const has = async (path: string) => (await r.remote.run(["cat-file", "-e", `main:${path}`])).code === 0;
    expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: false });
    const landed = await r.sha("main");
    expect([await has("c"), await has("a"), await has("b")]).toEqual([true, false, false]);
    expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: true });
    expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "merged", already: true });
    expect(await r.sha("main")).toBe(landed);
    expect([await has("a"), await has("b")]).toEqual([false, false]);
  }, 60_000);
});

describe("several task commits landed as one old squash, or out of order (reviewer probes on eca7078)", () => {
  /** A task branch with A (adds a.txt) and B (adds b.txt), each with the task's trailer; returns both shas. */
  async function ab(r: Awaited<ReturnType<typeof repo>>, run: string) {
    const key = taskKey(run, "t"), g = r.seed;
    await g.ok(["fetch", "-q", "origin"]);
    await g.ok(["checkout", "-q", "-B", "work", "origin/main"]);
    const one = async (file: string, name: string) => {
      await Bun.write(`${g.cwd}/${file}`, `${name}\n`);
      await g.ok(["add", file]);
      await g.ok(["commit", "-q", "-m", `${name}\n\nCapcomd-Task: ${key}`]);
      return g.ok(["rev-parse", "HEAD"]);
    };
    const a = await one("a.txt", "A"), b = await one("b.txt", "B");
    await g.ok(["push", "-q", "origin", `HEAD:refs/heads/${taskBranch(run, "t")}`]);
    await g.ok(["checkout", "-q", "-B", "main", "origin/main"]);
    return { key, a, b };
  }
  /** What happens on the target afterwards. */
  async function later(r: Awaited<ReturnType<typeof repo>>, what: "revert" | "edit" | "none") {
    if (what === "revert") { await r.seed.ok(["rm", "-q", "a.txt", "b.txt"]); await r.seed.ok(["commit", "-q", "-m", "remove a and b"]); }
    if (what === "edit") { await Bun.write(`${r.seed.cwd}/a.txt`, "A edited\n"); await r.seed.ok(["commit", "-q", "-am", "edit a"]); }
    await r.seed.ok(["push", "-q", "origin", "HEAD:main"]);
  }

  for (const what of ["revert", "edit", "none"] as const) {
    test(`an old squash of A and B (no recorded head), then ${what} on the target: the replay is already, the target unchanged`, async () => {
      const r = await repo({ strategy: "squash" });
      const run = `lg9${what}`;
      const { key, b } = await ab(r, run);
      await r.seed.ok(["merge", "--squash", `origin/${taskBranch(run, "t")}`]);
      await r.seed.ok(["commit", "-q", "-m", `old landing\n\nCapcomd-Task: ${key}`]);
      await later(r, what);
      const before = await r.sha("main");
      expect(await mergeTask(req(run, "t", { expectSha: b }), r.cfg)).toMatchObject({ status: "merged", already: true, how: "trailer" });
      expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(before);
    }, 60_000);
  }

  for (const what of ["revert", "none"] as const) {
    test(`rebase: A and B landed out of order (B', then A'), then ${what}: ${what === "revert" ? "refused, nothing merged" : "already"}`, async () => {
      const r = await repo({ strategy: "rebase" });
      const run = `lo1${what}`;
      const { a, b } = await ab(r, run);
      await r.seed.ok(["cherry-pick", b]);
      await r.seed.ok(["cherry-pick", a]);
      await later(r, what);
      const before = await r.sha("main");
      const out = await mergeTask(req(run, "t", { expectSha: b }), r.cfg);
      if (what === "revert") {
        expect(out.status).toBe("failed");
        expect(String((out as { reason?: string }).reason)).toContain("Rebase the branch onto the target");
        expect((await r.remote.run(["cat-file", "-e", "main:b.txt"])).code).not.toBe(0);
      } else {
        expect(out).toMatchObject({ status: "merged", already: true });
      }
      expect(await r.sha("main")).toBe(before);
    }, 60_000);
  }
});

describe("history is only what isn't the branch's own past, compared on the full raw change (reviewer R1)", () => {
  for (const strategy of ["rebase", "squash", "merge"] as const) {
    test(`${strategy}: W1 (f o→a) landed, the target sets f=b, a resumed W2 (f b→a) is checked and lands`, async () => {
      const r = await repo({ strategy, test: "grep -q a f" });
      const run = `lr1${strategy}`;
      await r.pushToMain("f", "o\n");
      const w1 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1, path: "f", content: "a\n" });
      expect(await mergeTask(req(run, "t", { expectSha: w1 }), r.cfg)).toMatchObject({ status: "merged", already: false });
      await r.pushToMain("f", "b\n");
      const w2 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 2, rework: true, path: "f", content: "a\n" });
      expect(await findExistingMerge(new Git(r.bare), "main", w2, taskKey(run, "t"))).toBeNull();
      expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: w2 });
      expect(await mergeTask(req(run, "t", { expectSha: w2 }), r.cfg)).toMatchObject({ status: "merged", already: false });
      expect(await r.show("main", "f")).toBe("a");
    }, 60_000);
  }
});

describe("a branch resumed after a merge-commit landing: the landing is the branch's own past (reviewer on da9346d)", () => {
  /** A and B on the branch; main moves (not a fast-forward); A..B lands as a merge commit recording B; the branch, not
   *  rebased, adds C. */
  async function resumed(r: Awaited<ReturnType<typeof repo>>, run: string, land: () => Promise<unknown>) {
    const key = taskKey(run, "t"), branch = taskBranch(run, "t"), g = r.seed;
    await g.ok(["fetch", "-q", "origin"]);
    await g.ok(["checkout", "-q", "-B", "work", "origin/main"]);
    const commit = async (file: string, name: string) => {
      await Bun.write(`${g.cwd}/${file}`, `${name}\n`);
      await g.ok(["add", file]);
      await g.ok(["commit", "-q", "-m", `${name}\n\nCapcomd-Task: ${key}`]);
      await g.ok(["push", "-q", "-f", "origin", `HEAD:refs/heads/${branch}`]);
      return g.ok(["rev-parse", "HEAD"]);
    };
    await commit("a", "A");
    const b = await commit("b", "B");
    await r.pushToMain("u", "u\n");
    await land();
    expect(await r.headTrailer("main")).toBe(b);
    expect((await r.remote.ok(["rev-list", "--parents", "-1", "main"])).split(" ").length).toBe(3);
    await g.ok(["checkout", "-q", "-B", "work", b]);
    const c = await commit("c", "C");
    expect(await findExistingMerge(new Git(r.bare), "main", c, key)).toBeNull();
    return { b, c, landed: (await r.sha("main"))! };
  }
  const subjects = async (r: Awaited<ReturnType<typeof repo>>, s: string) => (await r.remote.ok(["log", "--format=%s", "main"])).split("\n").filter((x) => x === s).length;
  const lands = async (r: Awaited<ReturnType<typeof repo>>, landed: string) => {
    expect(await r.sha("main")).not.toBe(landed);
    expect(await r.show("main", "c")).toBe("C");
    for (const s of ["A", "B", "C"]) expect(await subjects(r, s)).toBe(1);
  };

  test("direct merge strategy: only C is merged, A and B are not applied again; the replay is already", async () => {
    const r = await repo({ strategy: "merge", test: "test -f b" });
    const run = "lmc1";
    const { b, c, landed } = await resumed(r, run, async () =>
      expect(await mergeTask(req(run, "t", { expectSha: (await r.sha(taskBranch(run, "t")))! }), r.cfg)).toMatchObject({ status: "merged", already: false, how: "merge-commit" }));
    expect(b).not.toBe(c);
    expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: c });
    expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: false });
    await lands(r, landed);
    const after = await r.sha("main");
    expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: true });
    expect(await r.sha("main")).toBe(after);
  }, 60_000);

  test("pr mode, GitHub merge commits (with capcomd's trailers): a new PR merges only C; the replay is already", async () => {
    const r = await repo({ mode: "pr", strategy: "merge" });
    const gh = fakeGitHub(r.bare);
    servers.push(gh);
    setGitHubApi(new HttpGitHub(gh.url, "fake-token"));
    const run = "lmc2";
    const { c, landed } = await resumed(r, run, async () =>
      expect(await mergeTask(req(run, "t", { expectSha: (await r.sha(taskBranch(run, "t")))! }), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 1 }));
    expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: c });
    expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 2 });
    await lands(r, landed);
    expect(await r.headTrailer("main")).toBe(c);
    expect(await mergeTask(req(run, "t", { expectSha: c }), r.cfg)).toMatchObject({ status: "merged", already: true });
    expect(gh.pulls.length).toBe(2);
  }, 60_000);
});

describe("pr mode: a merged pull request is the landing of its own head only", () => {
  async function setup(opts: Parameters<typeof fakeGitHub>[1] = {}, strategy: "squash" | "rebase" | "merge" = "squash") {
    const r = await repo({ mode: "pr", strategy });
    const gh = fakeGitHub(r.bare, opts);
    servers.push(gh);
    setGitHubApi(new HttpGitHub(gh.url, "fake-token"));
    return { r, gh };
  }
  const merges = (gh: ReturnType<typeof fakeGitHub>) => gh.calls.filter((c) => c.endsWith("/merge")).length;

  for (const strategy of ["squash", "rebase", "merge"] as const) {
    test(`${strategy}: an old merged PR for the branch + a new head → a new PR and merge; the same head replays as already`, async () => {
      const { r, gh } = await setup({}, strategy);
      const run = `lp1${strategy}`;
      await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1 });
      expect(await mergeTask(req(run, "t"), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 1 });
      const head2 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 2, rework: true });
      expect(await mergeTask(req(run, "t", { testOnly: true }), r.cfg)).toMatchObject({ status: "verified", taskSha: head2 });
      const m = await mergeTask(req(run, "t", { expectSha: head2 }), r.cfg);
      expect(m).toMatchObject({ status: "merged", already: false, pr: 2 });
      expect(gh.pulls.length).toBe(2);
      expect(await r.show("main", "tasks/t.md")).toContain("epoch 2");
      const landed = await r.sha("main");
      expect(await mergeTask(req(run, "t", { expectSha: head2 }), r.cfg)).toMatchObject({ status: "merged", already: true, how: "pr-already-merged", pr: 2 });
      await r.deleteBranch(taskBranch(run, "t"));
      expect(await mergeTask(req(run, "t"), r.cfg)).toMatchObject({ status: "merged", already: true });
      expect(await r.sha("main")).toBe(landed);
      expect(gh.pulls.length).toBe(2);
      expect(merges(gh)).toBe(2);
    }, 60_000);
  }

  test("a forge that doesn't report the PR's head: git decides (same head already, new head merged)", async () => {
    const { r, gh } = await setup({ noHeadSha: true });
    const head1 = await produceFakeWork(r.cfg, { ...req("lp2", "t"), epoch: 1 });
    expect(await mergeTask(req("lp2", "t"), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 1 });
    expect(await r.headTrailer("main")).toBe(head1);
    expect(await mergeTask(req("lp2", "t"), r.cfg)).toMatchObject({ status: "merged", already: true, how: "trailer" });
    await produceFakeWork(r.cfg, { ...req("lp2", "t"), epoch: 2, rework: true });
    expect(await mergeTask(req("lp2", "t"), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 2 });
    expect(merges(gh)).toBe(2);
  }, 60_000);

  test("rebase: PR #1 merged H1, H2 (an empty commit on top) verified, branch deleted → refused with what to do", async () => {
    const { r, gh } = await setup({}, "rebase");
    const run = "lp5", key = taskKey(run, "t"), branch = taskBranch(run, "t");
    const h1 = await produceFakeWork(r.cfg, { ...req(run, "t"), epoch: 1 });
    await r.pushToMain("u", "u\n"); // not a fast-forward: the forge's rebase copies H1, recording no head
    expect(await mergeTask(req(run, "t", { expectSha: h1 }), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 1 });
    await r.seed.ok(["fetch", "-q", "origin"]);
    await r.seed.ok(["checkout", "-q", "-B", "work", h1]);
    await r.seed.ok(["commit", "-q", "--allow-empty", "-m", `more\n\nCapcomd-Task: ${key}`]);
    await r.seed.ok(["push", "-q", "-f", "origin", `HEAD:refs/heads/${branch}`]);
    const h2 = await r.seed.ok(["rev-parse", "HEAD"]);
    await mergeTask(req(run, "t", { testOnly: true, expectSha: h2 }), r.cfg); // the clone has seen H2
    await r.deleteBranch(branch);
    const landed = await r.sha("main");
    const out = await mergeTask(req(run, "t", { expectSha: h2 }), r.cfg);
    const reason = String((out as { reason?: string }).reason);
    expect(out.status).toBe("failed");
    expect(reason).toContain(`PR #1 merged head ${h1.slice(0, 12)}, not the verified ${h2.slice(0, 12)}`);
    expect(reason).toContain("nothing was merged. Push the branch again and verify it again");
    expect(await r.sha("main")).toBe(landed);
    expect(merges(gh)).toBe(1);
  }, 60_000);

  test("the PR lookup failing is a retryable error: no PR, no second merge", async () => {
    const { r, gh } = await setup();
    await produceFakeWork(r.cfg, { ...req("lp3", "t"), epoch: 1 });
    expect(await mergeTask(req("lp3", "t"), r.cfg)).toMatchObject({ status: "merged", pr: 1 });
    const landed = await r.sha("main");
    // A replay of the merged head, and new work, while GitHub fails the lookup.
    for (const rework of [false, true]) {
      if (rework) await produceFakeWork(r.cfg, { ...req("lp3", "t"), epoch: 2, rework: true });
      gh.failLookups(99);
      const err = await mergeTask(req("lp3", "t"), r.cfg).then(() => null, (e: Error) => e);
      expect(err?.name).toBe("MergeRetryableError");
      expect(err?.message).toContain("nothing was merged");
      gh.failLookups(0);
      expect(await r.sha("main")).toBe(landed);
      expect(gh.pulls.length).toBe(1);
      expect(merges(gh)).toBe(1);
    }
    // GitHub answers again: the new work lands once.
    expect(await mergeTask(req("lp3", "t"), r.cfg)).toMatchObject({ status: "merged", already: false, pr: 2 });
    expect(merges(gh)).toBe(2);
  }, 60_000);
});
