// A consolidator in a repository whose .gitignore ignores the project's memory (`.capcomd/`, as many repositories
// ignore capcomd's local folder). Its changes can't be committed there: git refuses to add an ignored path. The
// consolidator answered, so it ends done, with no branch, and its result says plainly which path is ignored, by which
// rule, and how to un-ignore it (its proposed changes listed); nothing is force-added past the project's .gitignore.
// Once the project un-ignores .capcomd/context/ (`.capcomd/*` then `!.capcomd/context/`), the same answer is staged
// and committed on its branch as usual.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { PROFILES, world, newRun, spawnRoot, waitAll, type World } from "./harness";
import { CONSOLIDATOR_PROFILE } from "../../src/context/consolidate";

let w: World;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "capcomd-ctxign-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ ...PROFILES, agents: {
    ...PROFILES.agents,
    [CONSOLIDATOR_PROFILE]: { provider: "claude", auth: "subscription", maxTurns: 20, allowedTools: ["Read", "Glob", "Grep"], context: { providers: [{ name: "memory" }], review: "human" } },
  } }));
  w = await world("ctxign", { CAPCOMD_AGENTS_FILE: agentsFile });
}, 120_000);
afterAll(async () => { try { await w?.stop(); } finally { if (dir) rmSync(dir, { recursive: true, force: true }); } });

/** Trunk's .gitignore set to `text` (each test sets the one it needs, so they run in any order). */
async function trunkIgnores(text: string) {
  const seed = w.repo.seed;
  await seed.ok(["fetch", "-q", "origin"]);
  await seed.ok(["checkout", "-q", "-B", "ignore", "origin/trunk"]);
  writeFileSync(join(seed.cwd, ".gitignore"), text);
  await seed.ok(["add", ".gitignore"]);
  if ((await seed.run(["diff", "--cached", "--quiet"])).code === 0) return;
  await seed.ok(["commit", "-q", "-m", "gitignore"]);
  await seed.ok(["push", "-q", "origin", "HEAD:trunk"]);
}
beforeEach(async () => { await trunkIgnores("node_modules\n"); });

const sq = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;
const LESSONS = [
  { title: "Squash merge subject", text: "A goal branch's squash merge takes the subject of its last commit; write that subject for the whole change." },
  { title: "Timeouts in untouched files", text: "A test:fast timeout in a file the change does not touch passes when rerun alone; an assertion failure is the change's." },
];
async function consolidator(run: string) {
  const id = await spawnRoot(w, run, CONSOLIDATOR_PROFILE, w.script(`consolidate-${run}`, `capcomd result --summary "proposing two entries" --data ${sq(JSON.stringify({ context: LESSONS }))} >/dev/null`), { task: "Consolidate this run's lessons" });
  return (await waitAll(w, run, [id])).agents[0];
}

test("a project whose .gitignore ignores .capcomd/: the consolidator ends done, no branch, its result names the ignored path and the fix", async () => {
  await trunkIgnores("node_modules\n.capcomd/\n");
  const run = await newRun(w);
  const c = await consolidator(run);
  expect(c.result?.error ?? null).toBeNull();
  expect(c.status).toBe("done");
  expect(c.result).toMatchObject({ branch: null, commit: null });
  // Its own summary first, then the notice: whoever reads it sees that nothing was committed, and why.
  expect(c.result.summary).toStartWith("proposing two entries\n\nNothing was committed: the project ignores .capcomd/context/ (rule \".capcomd/\" in .gitignore:2)");
  const un = c.result.context.unstaged;
  expect(un).toMatchObject({ reason: "ignored", rule: ".capcomd/", source: ".gitignore:2" });
  expect(un.paths).toContain(".capcomd/context/index.md");
  expect(un.proposed.map((x: { op: string }) => x.op)).toEqual(["add", "add"]);
  expect(un.message).toContain(".capcomd/context/");
  expect(un.message).toContain("!.capcomd/context/");
  expect(c.result.context.applied).toEqual([]);
  // Nothing was pushed for it.
  expect((await w.repo.seed.run(["ls-remote", "--exit-code", "origin", `refs/heads/capcomd/${run}/${c.agentId}`])).code).not.toBe(0);
}, 120_000);

test("once the project un-ignores .capcomd/context/, the same answer is committed on the consolidator's branch", async () => {
  await trunkIgnores("node_modules\n.capcomd/*\n!.capcomd/context/\n");
  const run = await newRun(w);
  const c = await consolidator(run);
  expect(c.status).toBe("done");
  expect(c.result).toMatchObject({ branch: `capcomd/${run}/${c.agentId}`, commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
  expect(c.result.context.unstaged).toBeUndefined();
  expect(c.result.context.applied.map((x: { op: string }) => x.op)).toEqual(["add", "add"]);
}, 120_000);
