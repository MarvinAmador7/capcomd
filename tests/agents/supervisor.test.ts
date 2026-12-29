// ADR-019 §1, §3: the in-VM supervisor runs the agent, reports heartbeats to its outbox, and checkpoints the workspace
// without touching the agent's working tree, index or history. Run directly with node against a scratch repo.
import { afterEach, expect, test } from "bun:test";
import { rmSync, symlinkSync, unlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Git } from "../../src/merge/git";

const SUPERVISOR = new URL("../../src/agents/supervisor.mjs", import.meta.url).pathname;

const dirs = new Set<string>();
const children = new Set<ReturnType<typeof Bun.spawn>>();
const timers = new Set<ReturnType<typeof setTimeout>>();
function schedule(fn: () => void, ms: number) { timers.add(setTimeout(fn, ms)); }

afterEach(async () => {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  await Promise.allSettled([...children].map(child => child.exited));
  children.clear();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.clear();
});

async function setup(agent: string, o: { checkpointEveryMs?: number; input?: boolean; stay?: number; jobs?: boolean; wakes?: boolean; reportTree?: true | "progress"; treeShare?: number; env?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "capcomd-sup-"));
  dirs.add(dir);
  const repo = join(dir, "repo");
  const g = new Git(dir);
  await g.ok(["init", "-q", "-b", "main", repo]);
  const r = new Git(repo);
  writeFileSync(join(repo, "a.txt"), "one\n");
  await r.ok(["add", "-A"]);
  await r.ok(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
  const jsonl = join(dir, "agent.jsonl"), outbox = join(dir, "outbox.jsonl");
  writeFileSync(join(dir, "agent.sh"), `JSONL=${jsonl}\n${agent}\n`);
  writeFileSync(join(dir, "sup.json"), JSON.stringify({
    script: join(dir, "agent.sh"), dir, repo, jsonl, outbox, ref: "refs/capcomd/checkpoints/agt-1", agentId: "agt-1",
    heartbeatMs: 150, checkpointEveryMs: o.checkpointEveryMs ?? 400,
    ...(o.input ? { input: { prompt: join(dir, "prompt.txt"), inbox: join(dir, "inbox.jsonl"), ...(o.stay ? { stay: true, owner: o.stay } : {}) } } : {}),
    ...(o.jobs ? { jobs: join(dir, "jobs") } : {}),
    ...(o.wakes ? { wakes: join(dir, "wakes") } : {}),
    ...(o.reportTree ? { reportTree: o.reportTree } : {}),
    ...(o.treeShare ? { treeShare: o.treeShare } : {}),
  }));
  if (o.input) writeFileSync(join(dir, "prompt.txt"), "do the thing");
  const run = async () => {
    const p = Bun.spawn(["node", SUPERVISOR, join(dir, "sup.json")], { cwd: repo, stdout: "pipe", stderr: "pipe", ...(o.env ? { env: { ...process.env, ...o.env } } : {}) });
    children.add(p);
    const code = await p.exited;
    const reports = readFileSync(outbox, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    return { code, reports };
  };
  return { dir, repo, r, run };
}

/** An agent's shell step: wait (at most a minute) until `n` more heartbeats than now are in the outbox: with "tree", ones
 *  that carry the workspace's tree or fingerprint. A test then counts on heartbeats, not on how many fit in a sleep. */
const afterBeats = (what: "heartbeat" | "tree", n: number) => {
  const count = `c=$(grep -c '${what === "tree" ? '"tree":' : '"type":"heartbeat"'}' "$(dirname "$JSONL")/outbox.jsonl" 2>/dev/null); echo \${c:-0}`;
  return `k=$(( $(${count}) + ${n} )); for i in $(seq 1 1200); do [ "$(${count})" -ge "$k" ] && break; sleep 0.05; done`;
};

test("heartbeats while the agent runs, a checkpoint of its changes, and its exit code passed through", async () => {
  // Keep the agent alive through multiple checkpoint intervals, even when Git delays a heartbeat.
  const s = await setup(`echo '{"e":1}' >> $JSONL; echo two >> a.txt; echo new > b.txt; ${afterBeats("heartbeat", 6)}; echo '{"e":2}' >> $JSONL; exit 3`);
  const { code, reports } = await s.run();
  expect(code).toBe(3);
  const types = reports.map((x) => x.type);
  expect(types[0]).toBe("start");
  expect(types.at(-1)).toBe("exit");
  expect(types.filter((t) => t === "heartbeat").length).toBeGreaterThanOrEqual(3);
  expect(reports.at(-1)).toMatchObject({ code: 3, events: 2 });
  const cps = reports.filter((x) => x.type === "checkpoint");
  expect(cps.length).toBe(1); // later intervals saw the same tree: no new checkpoint
  expect(cps[0]).toMatchObject({ reason: "interval", files: 2 });
  // The checkpoint holds the work; the agent's tree, index and history are as it left them.
  const ref = (await s.r.ok(["rev-parse", "refs/capcomd/checkpoints/agt-1"])).trim();
  expect(ref).toBe(cps[0].sha);
  expect(await s.r.ok(["show", `${ref}:b.txt`])).toBe("new");
  expect(await s.r.ok(["show", `${ref}:a.txt`])).toBe("one\ntwo");
  expect((await s.r.ok(["rev-list", "--count", "HEAD"])).trim()).toBe("1");
  expect((await s.r.ok(["diff", "--cached", "--name-only"])).trim()).toBe("");
  expect((await s.r.run(["status", "--porcelain"])).stdout.split("\n").filter(Boolean).sort()).toEqual([" M a.txt", "?? b.txt"]);
}, 30_000);

test("a commit by the agent is checkpointed at once, not at the next interval", async () => {
  const s = await setup(`echo x > c.txt; git add c.txt; git -c user.name=a -c user.email=a@a commit -qm agent; ${afterBeats("heartbeat", 2)}`, { checkpointEveryMs: 0 });
  const { code, reports } = await s.run();
  expect(code).toBe(0);
  const cps = reports.filter((x) => x.type === "checkpoint");
  expect(cps.map((c) => c.reason)).toEqual(["commit"]);
  expect((await s.r.ok(["rev-parse", `${cps[0].sha}^`])).trim()).toBe((await s.r.ok(["rev-parse", "HEAD"])).trim());
}, 30_000);

test("progress (plugin API §16.4): heartbeats carry the workspace's fingerprint, a new one as files change, writing nothing; less often where taking it is slow", async () => {
  // (treeShare 1: at every heartbeat that isn't still taking the last one.) The agent changes its files at heartbeats,
  // not at times: each change waits for two more heartbeats with a fingerprint (the second taken after the change), so
  // a loaded machine, slow to take one, sees each state. b.txt appears whole (written next to the repository, then
  // moved in): `echo new > b.txt` creates it empty, then writes, and a heartbeat between the two would see a fifth state.
  const s = await setup(`${afterBeats("tree", 2)}; echo two >> a.txt; ${afterBeats("tree", 2)}; echo three >> a.txt; ${afterBeats("tree", 2)}; echo new > ../b.new; mv ../b.new b.txt; ${afterBeats("tree", 2)}`, { checkpointEveryMs: 0, reportTree: "progress", treeShare: 1 });
  // A tracked file whose time changed but not its content: a git status that may write would refresh the index for it.
  writeFileSync(join(s.repo, "c.txt"), "same\n");
  await s.r.ok(["add", "c.txt"]);
  await s.r.ok(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c"]);
  utimesSync(join(s.repo, "c.txt"), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
  const index = readFileSync(join(s.repo, ".git", "index"));
  const { reports } = await s.run();
  const indexAfter = readFileSync(join(s.repo, ".git", "index"));
  const trees = reports.filter((x) => x.type === "heartbeat" && typeof x.tree === "string").map((x) => x.tree);
  // HEAD's, then a.txt changed, changed again (git status says the same of it), then b.txt too: what the runner reads
  // as its files changing.
  expect([...new Set(trees)]).toHaveLength(4);
  // Nothing written to the repository: no object for the new file (a big file changing at each heartbeat would fill the
  // object store), and its index as it was.
  const blob = (await s.r.ok(["hash-object", "b.txt"])).trim();
  expect((await s.r.run(["cat-file", "-e", blob])).code).not.toBe(0);
  expect((await s.r.ok(["diff", "--cached", "--name-only"])).trim()).toBe("");
  // Nor its index refreshed (the agent's own git would find it locked): byte for byte as it was.
  expect(indexAfter.equals(index)).toBe(true);
  // A git that takes 0.2 s a call: taking it takes over half a second, so the next one waits 20 times that.
  const bin = join(s.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\nsleep 0.2\nexec ${Bun.which("git")} "$@"\n`, { mode: 0o755 });
  const slow = await setup(afterBeats("heartbeat", 3), { checkpointEveryMs: 0, reportTree: "progress", env: { PATH: `${bin}:${process.env.PATH}` } });
  const beats = (await slow.run()).reports.filter((x) => x.type === "heartbeat");
  expect(beats.length).toBeGreaterThanOrEqual(3);
  expect(beats.filter((x) => typeof x.tree === "string")).toHaveLength(1);
  // `reportTree: true` (no change in the workspace, ADR-019 §2) hashes it at every heartbeat, however slow.
  const every = await setup(afterBeats("heartbeat", 2), { checkpointEveryMs: 0, reportTree: true, env: { PATH: `${bin}:${process.env.PATH}` } });
  const all = (await every.run()).reports.filter((x) => x.type === "heartbeat");
  expect(all.length).toBeGreaterThanOrEqual(2);
  expect(all.every((x) => typeof x.tree === "string")).toBe(true);
}, 30_000);

test("progress while Git scans are deferred requires a real edit to a known path", async () => {
  const bin = mkdtempSync(join(tmpdir(), "capcomd-slow-status-"));
  dirs.add(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh
if [ "$1" = status ]; then echo scan >> "${bin}/calls"; sleep 0.2; fi
exec "${Bun.which("git")}" "$@"
`, { mode: 0o755 });
  // One full scan. Hold the file steady, change its length, then hold it steady again.
  const s = await setup(`echo first >> a.txt
while ! grep -q '"tree":' ../outbox.jsonl; do sleep 0.05; done
${afterBeats("heartbeat", 2)}
echo second >> a.txt
${afterBeats("heartbeat", 3)}`, {
    checkpointEveryMs: 0, reportTree: "progress", treeShare: 100000,
    env: { PATH: `${bin}:${process.env.PATH}` },
  });
  const { code, reports } = await s.run();
  expect(code).toBe(0);
  const prints = reports.filter(x => x.type === "heartbeat" && x.tree).map(x => x.tree);
  expect(readFileSync(join(bin, "calls"), "utf8")).toBe("scan\n");
  expect(prints).toHaveLength(2);
  expect(prints[1]).not.toBe(prints[0]);
}, 30_000);

test("an untouched workspace makes no checkpoint", async () => {
  const s = await setup(afterBeats("heartbeat", 6));
  const { reports } = await s.run();
  expect(reports.filter((x) => x.type === "checkpoint")).toEqual([]);
}, 30_000);

test("input: the prompt and each inbox message go to the CLI's stdin; after a result with nothing new, stdin closes", async () => {
  // A CLI that logs what it reads, answers the first message after a second (letting a message arrive meanwhile),
  // then answers each later one, and exits when its input ends.
  const s = await setup(`IFS= read -r p; echo "$p" > seen.txt; sleep 1; echo '{"type":"result"}' >> $JSONL
while IFS= read -r m; do echo "$m" >> seen.txt; echo '{"type":"result"}' >> $JSONL; done; exit 0`, { input: true, checkpointEveryMs: 0 });
  schedule(() => writeFileSync(join(s.dir, "inbox.jsonl"), JSON.stringify({ seq: 7, text: "also this" }) + "\n"), 300);
  const { code, reports } = await s.run();
  expect(code).toBe(0); // it ended: the supervisor closed its input after the last result
  const seen = readFileSync(join(s.repo, "seen.txt"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(seen).toEqual([
    { type: "user", message: { role: "user", content: "do the thing" } },
    { type: "user", message: { role: "user", content: "also this" } },
  ]);
  expect(reports.filter((x) => x.type === "delivered")).toEqual([expect.objectContaining({ seq: 7 })]);
}, 30_000);

test("jobs: its input stays open while a background job runs and until the job's result message reaches it", async () => {
  // A CLI that answers each message at once, and exits when its input ends; a job of its runs (a live runner, no exit
  // code) when its first turn ends.
  const s = await setup(`IFS= read -r p; echo "$p" > seen.txt; echo '{"type":"result"}' >> $JSONL
while IFS= read -r m; do echo "$m" >> seen.txt; echo '{"type":"result"}' >> $JSONL; done; exit 0`, { input: true, checkpointEveryMs: 0, jobs: true });
  const job = join(s.dir, "jobs", "job-ktest1");
  mkdirSync(job, { recursive: true });
  const runner = Bun.spawn(["sleep", "30"]);
  children.add(runner);
  writeFileSync(join(job, "rpid"), String(runner.pid));
  const t0 = Date.now();
  // The job ends after 2.5 s; its result message comes 1.5 s later (capcomd's poll and delivery).
  schedule(() => { writeFileSync(join(job, "exit"), "0"); runner.kill(); }, 2500);
  schedule(() => writeFileSync(join(s.dir, "inbox.jsonl"), JSON.stringify({ seq: 3, from: "job-ktest1", text: "your job finished" }) + "\n"), 4000);
  const { code, reports } = await s.run();
  expect(code).toBe(0);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(4000);
  const seen = readFileSync(join(s.repo, "seen.txt"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(seen.map((m) => m.message.content)).toEqual(["do the thing", "your job finished"]);
  // Its heartbeats said a job ran, then none.
  const beats = reports.filter((x) => x.type === "heartbeat").map((x) => x.jobs);
  expect(beats).toContain(1);
  expect(beats.at(-1)).toBe(0);
}, 30_000);

test("jobs: no wait for a job capcomd marked quiet, nor for one whose runner never started", async () => {
  const s = await setup(`IFS= read -r p; echo "$p" > seen.txt; echo '{"type":"result"}' >> $JSONL
while IFS= read -r m; do echo "$m" >> seen.txt; echo '{"type":"result"}' >> $JSONL; done; exit 0`, { input: true, checkpointEveryMs: 0, jobs: true });
  // One ended just now that answered its caller in the foreground (quiet: no message comes); one launched a minute ago
  // whose runner never wrote its pid.
  const quick = join(s.dir, "jobs", "job-kquiet1"), stale = join(s.dir, "jobs", "job-kstale1");
  for (const d of [quick, stale]) mkdirSync(d, { recursive: true });
  writeFileSync(join(quick, "exit"), `0:${Date.now()}`);
  writeFileSync(join(quick, "quiet"), "");
  writeFileSync(join(stale, "spec.json"), "{}");
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(stale, "spec.json"), old, old);
  const t0 = Date.now();
  const { code, reports } = await s.run();
  expect(code).toBe(0);
  expect(Date.now() - t0).toBeLessThan(10_000);
  expect(reports.filter((x) => x.type === "heartbeat").map((x) => x.jobs).every((n) => n === 0)).toBe(true);
}, 30_000);

test("job wakes: a deadline marker (40 min ahead) goes with its job's message, or when the agent killed the job: the CLI ends at once", async () => {
  // `job start --deadline 40m` left a marker naming its job. The job ends, and its one message (from the job) reaches the
  // CLI: nothing is pending any more, though the deadline is 40 minutes away. A second job the agent killed itself (no
  // message comes for it) holds nothing either; a plain check-in the agent asked for still would (not armed here).
  const s = await setup(`IFS= read -r p; echo "$p" > seen.txt; echo '{"type":"result"}' >> $JSONL
while IFS= read -r m; do echo "$m" >> seen.txt; echo '{"type":"result"}' >> $JSONL; done; exit 0`, { input: true, checkpointEveryMs: 0, jobs: true, wakes: true });
  mkdirSync(join(s.dir, "wakes"), { recursive: true });
  const marker = (id: string, job: string) => writeFileSync(join(s.dir, "wakes", id), JSON.stringify({ at: Date.now() + 40 * 60_000, kind: "job", armedAt: Date.now(), job }));
  marker("wk-deadline1", "job-kdone1");
  marker("wk-deadline2", "job-kkill1");
  const done = join(s.dir, "jobs", "job-kdone1"), killed = join(s.dir, "jobs", "job-kkill1");
  for (const d of [done, killed]) mkdirSync(d, { recursive: true });
  writeFileSync(join(killed, "exit"), `143:${Date.now()}`);
  writeFileSync(join(killed, "killed"), "by agt-1");
  const runner = Bun.spawn(["sleep", "30"]);
  children.add(runner);
  writeFileSync(join(done, "rpid"), String(runner.pid));
  const t0 = Date.now();
  schedule(() => { writeFileSync(join(done, "exit"), `0:${Date.now()}`); runner.kill(); }, 1500);
  schedule(() => writeFileSync(join(s.dir, "inbox.jsonl"), JSON.stringify({ seq: 4, from: "job-kdone1", text: "your job finished" }) + "\n"), 2500);
  const { code, reports } = await s.run();
  expect(code).toBe(0);
  const took = Date.now() - t0;
  expect(took).toBeGreaterThanOrEqual(2500);
  expect(took).toBeLessThan(10_000);
  const seen = readFileSync(join(s.repo, "seen.txt"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(seen.map((m) => m.message.content)).toEqual(["do the thing", "your job finished"]);
  // Both markers are gone, and the heartbeats said a wake was pending, then none.
  expect(readdirSync(join(s.dir, "wakes"))).toEqual([]);
  const beats = reports.filter((x) => x.type === "heartbeat").map((x) => x.wakes);
  expect(beats).toContain(1);
  expect(beats.at(-1)).toBe(0);
}, 30_000);

test("a supervisor receipts the child and preserves materialized symlinks in a project-authored checkpoint", async () => {
  const s = await setup(`echo two > a.txt; echo notice > ../checkpoint.request; ${afterBeats("heartbeat", 2)}`, { checkpointEveryMs: 0 });
  try {
    const file = join(s.dir, "sup.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    const receipt = join(s.dir, "child.json");
    const { writerEnv } = await import("../../src/merge/identity");
    writeFileSync(file, JSON.stringify({ ...config, launchReceipt: { path: receipt, token: "launch-1" }, materializedLinks: true,
      commitEnv: writerEnv({ name: "Project Owner", email: "owner@example.test" }) }));
    const link = join(s.repo, "skill");
    symlinkSync("a.txt", link);
    await s.r.ok(["add", "skill"]);
    await s.r.ok(["commit", "-qm", "link"]);
    unlinkSync(link);
    writeFileSync(link, "a.txt");
    const { reports, code } = await s.run();
    expect(code).toBe(0);
    const start = reports.find(r => r.type === "start");
    expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual({ token: "launch-1", supervisor: start.pid, child: start.agentPid });
    const snapshots = reports.filter(r => r.type === "checkpoint");
    expect(snapshots).toHaveLength(1);
    const sha = snapshots[0].sha;
    expect(await s.r.ok(["ls-tree", sha, "skill"])).toStartWith("120000 ");
    expect(await s.r.ok(["diff", "--name-only", "HEAD", sha])).toBe("a.txt");
    expect(await s.r.ok(["log", "-1", "--format=%an %ae %cn %ce", sha])).toBe("Project Owner owner@example.test Project Owner owner@example.test");
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
}, 30_000);

test("a CLI that stays: rested after each answer with its input open, the next message its next turn, and it ends once capcomd is gone", async () => {
  const owner = Bun.spawn(["sleep", "60"]);
  children.add(owner);
  // Answers each line it reads with a result, as claude does with --input-format stream-json.
  const s = await setup(`while IFS= read -r line; do echo "{\\"type\\":\\"result\\"}" >> $JSONL; done; echo closed > ended.txt`, { input: true, stay: owner.pid, checkpointEveryMs: 0 });
  const outbox = join(s.dir, "outbox.jsonl");
  const rested = () => { try { return readFileSync(outbox, "utf8").split("\n").filter((l) => l.includes('"rested"')).map((l) => JSON.parse(l).seq); } catch { return []; } };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 600 && !ok(); i++) await Bun.sleep(50); expect(ok()).toBe(true); };
  const done = s.run();
  await until(() => rested().length === 1);
  await Bun.sleep(600);
  expect(rested()).toEqual([0]);
  writeFileSync(join(s.dir, "inbox.jsonl"), JSON.stringify({ seq: 7, from: "operator", text: "and now?" }) + "\n");
  await until(() => rested().length === 2);
  expect(rested()).toEqual([0, 7]);
  owner.kill("SIGKILL");
  await owner.exited;
  const { code } = await done;
  expect(code).toBe(0);
  expect(readFileSync(join(s.repo, "ended.txt"), "utf8")).toBe("closed\n");
}, 60_000);
