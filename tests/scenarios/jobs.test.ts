// Background jobs (plugin API §16.2, §17.2 step 7): a scripted agent starts a 10 s command with `capcomd job start
// --foreground-ms 1000`, gets `running` at once, keeps working, and the command's result arrives in its inbox as a
// message; a quick command answers with its result in the foreground. The run's stream has job.started / job.ended, the
// run's kv the record, and a plugin listening to job.changed hears started and ended. A daemon that crashes while a
// job runs settles it when it comes back (the agent's machine kept running it). An agent's own kill stops its job; its
// jobs end when it does, and when it fails (its jobs never stay running on record); an orchestrate agent starts none. A
// big job's record fits the kv's 64 KB. A run-owned job (`job start --run`) runs in the run's job machine (ensured
// through sandbox.ensuring with purpose `job`, here the host test sandbox): it outlives the agent that started it and
// is killed when the run ends, its machine destroyed. An agent's job is stopped afterTurnMs after its agent's last
// step, not after its own start.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { PROFILES, trajectory, world, newRun, spawnRoot, waitAll, type World } from "./harness";
import type { Recorded } from "../plugins/fixtures/hook-recorder/index";

const RECORDER = join(import.meta.dir, "..", "plugins", "fixtures", "hook-recorder");
const STARTER = join(import.meta.dir, "..", "plugins", "fixtures", "job-starter");
let w: World;
let dir: string;
let log: string;
let jobLog: string;
/** This file's runs: their scripted agents' and jobs' processes are named by them. */
const runs: string[] = [];
const pidFiles: string[] = [];
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "capcomd-scn-jobs-"));
  log = join(dir, "hooks.ndjson");
  jobLog = join(dir, "jobs.ndjson");
  const agents = join(dir, "agents.json");
  writeFileSync(agents, JSON.stringify({ ...PROFILES, agents: { ...PROFILES.agents, router: { ...PROFILES.agents.planner, toolMode: "orchestrate" } } }));
  // The run's job machine is a "VM" of the host test sandbox (scripted agents don't use the sandbox).
  w = await world("jobs", { CAPCOMD_AGENTS_FILE: agents, CAPCOMD_JOBS_POLL_MS: "200", CAPCOMD_SANDBOX: "fake-host", CAPCOMD_MACHINES_LEDGER: join(dir, "machines"), CAPCOMD_TEST_PLUGINS: `${RECORDER}:${STARTER}`, CAPCOMD_TEST_HOOK_LOG: log, CAPCOMD_TEST_JOB_LOG: jobLog, NODE_ENV: "test" });
}, 120_000);
afterAll(async () => {
  // The engine first, whatever failed: the kills below name the world's dir, the engine's data dir with it, and a
  // rivet-engine killed under a running serve is started again by serve's watchdog.
  try { await w?.stop(); } finally {
    // A scenario that failed may leave a scripted agent (its "VM" outlives a crashed daemon) or a job behind: stop them.
    const mine = Bun.spawnSync(["ps", "-A", "-o", "pid=,command="]).stdout.toString().split("\n").filter((l) => w && (l.includes(w.dir) || runs.some((r) => l.includes(`/${r}/`)))).map((l) => Number(l.trim().split(/\s+/)[0]));
    for (const pid of mine) if (pid > 1 && pid !== process.pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    // A run job's process on the host test sandbox names no run: it wrote its pid.
    for (const f of pidFiles) { const pid = existsSync(f) ? Number(readFileSync(f, "utf8").trim()) : 0; if (pid > 1) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const calls = (): Recorded[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Recorded) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logsOf = async (run: string, agent: string) => (await w.cj(["logs", run, agent, "--tail", "2000"])).j.lines.map((l: any) => l.line).join("\n");

/** Wait in the script until a message whose text contains $1 is in the inbox; print its text. */
const WAIT_MSG = `wait_msg() { end=$(( $(date +%s) + 150 )); while :; do m=$(capcomd inbox); case "$m" in *"$1"*) printf "%s" "$m" | $S/jget messages | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const m of JSON.parse(s))if(m.body.text.includes(process.argv[1]))console.log("msg-from: "+m.from+"\\nmsg: "+JSON.stringify(m.body.text))})' "$1"; return 0;; esac; [ $(date +%s) -gt $end ] && return 1; sleep 0.2; done; }`;

test("a 10 s job answers running and its result arrives as a message; a quick one answers in the foreground", async () => {
  const run = await newRun(w);
  runs.push(run);
  const t0 = Date.now();
  const agent = await spawnRoot(w, run, "worker", w.script("long-job", `${WAIT_MSG}
r=$(capcomd job start --label build --foreground-ms 1000 -- 'sleep 10; echo built-ok; echo a-warning >&2')
echo "start-state: $(printf "%s" "$r" | $S/jget state) at $(date +%s)"
j=$(printf "%s" "$r" | $S/jget jobId)
echo "job: $j"
q=$(capcomd job start --label quick -- echo quick-ok)
echo "quick: $(printf "%s" "$q" | $S/jget state) $(printf "%s" "$q" | $S/jget stdout)"
echo "listed: $(capcomd job list | $S/jget jobs.1.state)"
echo "output-so-far: $(capcomd job output $j | $S/jget state)"
wait_msg built-ok || exit 9
echo "done-at: $(date +%s)"
capcomd result --summary "built" >/dev/null`));
  const done = (await waitAll(w, run, [agent], 120_000)).agents[0];
  const logs = await logsOf(run, agent);
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  // `running` came back after the foreground wait, long before the job ended.
  expect(logs).toMatch(/start-state: running/);
  const started = Number(/start-state: running at (\d+)/.exec(logs)![1]) * 1000;
  expect(started - t0).toBeLessThan(30_000);
  const job = /job: (job-\S+)/.exec(logs)![1]!;
  expect(logs).toContain("quick: done quick-ok");
  expect(logs).toContain("listed: running");
  expect(logs).toContain("output-so-far: running");
  // The message: from the job, with its output and how it ended.
  expect(logs).toContain(`msg-from: ${job}`);
  expect(logs).toMatch(/msg: ".*finished \(exit 0\) after.*built-ok.*a-warning.*capcomd job output job-/);
  expect(Number(/done-at: (\d+)/.exec(logs)![1]) * 1000 - started).toBeGreaterThanOrEqual(8_000);
  // The record on the run's kv, written by the kernel.
  const kv = await w.cj(["kv", "get", run, `_jobs/${job}`]);
  expect(kv.j.value).toMatchObject({ jobId: job, state: "done", plugin: null, by: agent, spec: { kind: "exec", owner: { agentId: agent }, cmd: ["sleep 10; echo built-ok; echo a-warning >&2"], label: "build" }, result: { code: 0, truncated: false } });
  expect(kv.j.value.result.stdout).toBe("built-ok\n");
  expect(kv.j.value.result.stderr).toBe("a-warning\n");
  expect(kv.j.writer).toBe("capcomd");
  // The run's stream: started and ended for both, on the agent; the result went to its inbox.
  const evs = await trajectory(w, run, (e) => e.type.startsWith("JOB_") || (e.type === "MESSAGE_SENT" && e.data.to === agent));
  const mine = evs.filter((e) => e.data.jobId === job || e.agentId === job);
  expect(mine.map((e) => e.type)).toEqual(["JOB_STARTED", "JOB_ENDED", "MESSAGE_SENT"]);
  expect(mine[0]).toMatchObject({ agentId: agent, data: { jobId: job, kind: "exec", owner: agent, label: "build", plugin: null } });
  expect(mine[1]).toMatchObject({ agentId: agent, data: { jobId: job, state: "done", code: 0, reason: null } });
  expect(mine[1]!.data.ms).toBeGreaterThanOrEqual(9_000);
  expect(evs.filter((e) => e.type === "JOB_ENDED").length).toBe(2);
  // A plugin listening to job.changed heard each job start and end (the quick one too: it went to its caller).
  for (let i = 0; i < 50 && calls().filter((c) => c.hook === "job.changed" && c.change === "ended").length < 2; i++) await sleep(100);
  const jc = calls().filter((c) => c.hook === "job.changed" && c.subject === job);
  expect(jc.map((c) => c.change)).toEqual(["started", ...jc.slice(1, -1).map(() => "output"), "ended"]);
  expect(jc[0]).toMatchObject({ runId: run, agentId: agent, principal: "agent" });
}, 180_000);

test("a daemon that crashes while a job runs settles it when it comes back: the result still arrives", async () => {
  const run = await newRun(w);
  runs.push(run);
  const mark = join(dir, `started-${Date.now()}`);
  const agent = await spawnRoot(w, run, "worker", w.script("restart-job", `${WAIT_MSG}
r=$(capcomd job start --label slow --foreground-ms 500 -- 'sleep 8; echo survived-restart')
j=$(printf "%s" "$r" | $S/jget jobId)
echo "job: $j $(printf "%s" "$r" | $S/jget state)"
echo "$j $(printf "%s" "$r" | $S/jget state)" > ${JSON.stringify(mark)}
wait_msg survived-restart || exit 9
capcomd result --summary "survived" >/dev/null`));
  for (let i = 0; i < 300 && !existsSync(mark); i++) await sleep(100);
  expect(existsSync(mark)).toBe(true);
  const [job, state] = readFileSync(mark, "utf8").trim().split(" ");
  expect(state).toBe("running");
  await w.restart(1500);
  const done = (await waitAll(w, run, [agent], 120_000)).agents[0];
  const logs = await logsOf(run, agent);
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  expect(logs).toContain(`msg-from: ${job}`);
  const kv = await w.cj(["kv", "get", run, `_jobs/${job}`]);
  expect(kv.j.value).toMatchObject({ state: "done", result: { code: 0, stdout: "survived-restart\n" } });
  const ended = await trajectory(w, run, (e) => e.type === "JOB_ENDED");
  expect(ended.map((e) => e.data.jobId)).toEqual([job]);
  // It may have ended while the daemon was away: its record says when it exited, not when capcomd looked again.
  expect(ended[0]!.data.ms).toBeGreaterThanOrEqual(7_500);
  expect(ended[0]!.data.ms).toBeLessThan(15_000);
}, 240_000);

test("an agent kills its own job; its jobs end with it; an orchestrate agent starts none", async () => {
  const run = await newRun(w);
  runs.push(run);
  const pidFile = join(dir, `orphan-${Date.now()}`);
  const agent = await spawnRoot(w, run, "worker", w.script("kill-job", `
r=$(capcomd job start --label forever --foreground-ms 300 -- 'trap "echo got-term; exit 7" TERM; while :; do sleep 0.1; done')
j=$(printf "%s" "$r" | $S/jget jobId)
k=$(capcomd job kill $j --reason "not needed")
echo "kill: $(printf "%s" "$k" | $S/jget state)"
i=0; while [ "$(capcomd job output $j | $S/jget state)" != killed ] && [ $i -lt 100 ]; do i=$((i+1)); sleep 0.1; done
echo "after: $(capcomd job output $j | $S/jget state) $(capcomd job list | $S/jget jobs.0.reason)"
l=$(capcomd job start --label left-running --foreground-ms 300 -- 'echo $$ > ${pidFile}; exec sleep 600')
echo "left: $(printf "%s" "$l" | $S/jget jobId)"
capcomd result --summary "killed" >/dev/null`));
  const done = (await waitAll(w, run, [agent], 120_000)).agents[0];
  const logs = await logsOf(run, agent);
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  expect(logs).toMatch(/kill: (stopping|killed)/);
  expect(logs).toContain(`after: killed by ${agent}: not needed`);
  // The job it left running ended with it: killed, its process gone.
  const left = /left: (job-\S+)/.exec(logs)![1]!;
  let rec: any = null;
  for (let i = 0; i < 100; i++) { rec = (await w.cj(["kv", "get", run, `_jobs/${left}`])).j.value; if (rec?.state !== "running" && rec?.state !== "stopping") break; await sleep(100); }
  expect(rec).toMatchObject({ state: "killed", reason: "its agent ended" });
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) { try { process.kill(pid, 0); await sleep(100); } catch { alive = false; } }
  expect(alive).toBe(false);
  // Its result went nowhere: it ended with its agent.
  expect((await trajectory(w, run, (e) => e.type === "MESSAGE_SENT")).length).toBe(0);

  const router = await spawnRoot(w, run, "router", w.script("router-job", `echo "refused: $(capcomd job start -- npm test | $S/jget error.message)"
capcomd result --summary routed >/dev/null`), { task: "route" });
  const r = (await waitAll(w, run, [router], 60_000)).agents[0];
  const rlogs = await logsOf(run, router);
  expect(rlogs).toContain("refused: an orchestrate agent runs nothing, in the background either");
  void r;
}, 180_000);

test("a plugin's jobs for an agent: a command in its machine answers in the foreground; its timer ends with the agent", async () => {
  const run = await newRun(w);
  runs.push(run);
  const agent = await spawnRoot(w, run, "worker", w.script("plugin-jobs", `capcomd title "plugin jobs" >/dev/null
i=0; while [ $i -lt 150 ]; do l=$(capcomd job list); case "$l" in *from-plugin*) break;; esac; i=$((i+1)); sleep 0.2; done
echo "listed: $(printf "%s" "$l" | $S/jget jobs.0.label) $(printf "%s" "$l" | $S/jget jobs.1.label)"
sleep 3
capcomd result --summary "ticked" >/dev/null`), { task: "[plugin-jobs] tick" });
  const done = (await waitAll(w, run, [agent], 120_000)).agents[0];
  const logs = await logsOf(run, agent);
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  expect(logs).toMatch(/listed: (agent tick plugin exec|plugin exec agent tick)/);
  const got = () => (existsSync(jobLog) ? readFileSync(jobLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  // The plugin's command ran in the agent's machine and answered in the foreground; no message went to the agent.
  const exec = got().find((x) => x.what === "exec");
  expect(exec).toMatchObject({ state: "done", result: { code: 0, stdout: "from-plugin\n" } });
  expect((await trajectory(w, run, (e) => e.type === "MESSAGE_SENT")).length).toBe(0);
  // Its timer fired while the agent ran, and ended with it (§16.2 rule 4): no fire after.
  const timer = got().find((x) => x.what === "timer")!;
  let rec: any = null;
  for (let i = 0; i < 50; i++) { rec = (await w.cj(["kv", "get", run, `_jobs/${timer.jobId}`])).j.value; if (rec?.state !== "running") break; await sleep(100); }
  expect(rec).toMatchObject({ state: "killed", reason: "its agent ended", spec: { kind: "timer", owner: { agentId: agent } } });
  const fires = () => got().filter((x) => x.what === "changed" && x.jobId === timer.jobId && x.change.kind === "fired").length;
  expect(fires()).toBeGreaterThanOrEqual(2);
  const n = fires();
  await sleep(2500);
  expect(fires()).toBe(n);
  expect(got().filter((x) => x.what === "changed" && x.jobId === timer.jobId).at(-1)?.change).toEqual({ kind: "ended", state: "killed" });
}, 180_000);

test("an agent that fails leaves no running jobs on record: killed in its machine, or lost once its attempt let go of it", async () => {
  const run = await newRun(w);
  runs.push(run);
  const { client } = await import("../../src/core/relay");
  const s = client().scope.getOrCreate([run]);
  const pidFile = join(dir, `failed-${Date.now()}`);
  // A scripted agent fails with two background jobs running: they end with it, killed, their processes gone. Its
  // profile's afterTurnMs is a limit: a start asking for longer gets that (§16.2 rule 2).
  const agent = await spawnRoot(w, run, "worker", w.script("fail-with-jobs", `
a=$(capcomd job start --label server --foreground-ms 300 --timeout-ms 3600000 -- 'echo $$ > ${pidFile}; exec sleep 600')
b=$(capcomd job start --label watcher --foreground-ms 300 -- 'sleep 600')
echo "started: $(printf "%s" "$a" | $S/jget state) $(printf "%s" "$b" | $S/jget state)"
exit 3`), { args: ["--set", "jobs.afterTurnMs=600000"] });
  const done = (await waitAll(w, run, [agent], 120_000)).agents[0];
  expect(done.status).toBe("failed");
  expect(await logsOf(run, agent)).toContain("started: running running");
  const jobs = ((await s.kvList({ prefix: "_jobs/" })) as Array<{ value: any }>).map((r) => r.value);
  expect(jobs).toHaveLength(2);
  for (const j of jobs) expect(j).toMatchObject({ state: "killed", reason: "its agent ended", afterTurnMs: 600_000, spec: { owner: { agentId: agent } } });
  // Its own timeout is the one asked for, cut to the limit; one that asked for none is bounded by afterTurnMs alone.
  expect(Object.fromEntries(jobs.map((j) => [j.spec.label, j.timeoutMs]))).toEqual({ server: 600_000, watcher: null });
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) { try { process.kill(pid, 0); await sleep(100); } catch { alive = false; } }
  expect(alive).toBe(false);

  // A real agent's failed attempt lets go of its machine (it may run again there), leaving its job running on record;
  // when it fails for good the job settles at once (its machine goes with it), not when someone next reads it.
  const left = (await w.cj(["spawn", run, "--profile", "worker", "--task", "fails for good", "--no-start", "--contract", JSON.stringify({ script: w.script("never", "exit 0") })])).j.agentId as string;
  const jobId = `job-left${Date.now()}`;
  const rec = { jobId, plugin: null, spec: { kind: "exec", runId: run, owner: { agentId: left }, cmd: ["sleep 600"], label: "left by its attempt" }, state: "running", startedAt: new Date().toISOString(), endedAt: null, result: null, reason: null, by: left, timeoutMs: 1_800_000, paramsHash: "h" };
  await s.jobWrite({ job: rec, event: "JOB_STARTED", agentId: left, data: { jobId, kind: "exec", owner: left, label: rec.spec.label, plugin: null } });
  const { finishFailed } = await import("../../src/primitives/ops");
  const a = await s.getAgent({ agentId: left });
  expect((await finishFailed(run, left, a!.epoch, { message: "its attempts ran out" })).status).toBe("failed");
  expect((await s.kvGet({ k: `_jobs/${jobId}` }))!.value).toMatchObject({ state: "lost", reason: "its agent failed" });
  const ended = await trajectory(w, run, (e) => e.type === "JOB_ENDED" && e.data.jobId === jobId);
  expect(ended.map((e) => e.data.state)).toEqual(["lost"]);
  expect(((await s.kvList({ prefix: "_jobs/" })) as Array<{ value: any }>).filter((r) => ["running", "stopping"].includes(r.value.state))).toEqual([]);
}, 180_000);

test("a job with 48 KB of output and a 16 KB command keeps a record within the kv's 64 KB", async () => {
  const run = await newRun(w);
  runs.push(run);
  // Its stdout is lines of quotes (each two bytes in JSON), so its 48 KB tail alone is over 64 KB as stored.
  const cmd = `yes '"quoted" line' | head -c 49140; echo last-line; yes e | head -c 16384 >&2; : ${"p".repeat(16_100)}`;
  expect(Buffer.byteLength(JSON.stringify([cmd]))).toBeGreaterThan(16_000);
  const cmdFile = join(dir, `big-cmd-${Date.now()}`);
  writeFileSync(cmdFile, cmd);
  // Its answer (with all of the output) goes to a file: node's stdout into a pipe on macOS can end before all of it is out.
  const agent = await spawnRoot(w, run, "worker", w.script("big-job", `c=$(cat ${JSON.stringify(cmdFile)})
capcomd job start --label big -- "$c" > big.json
echo "job: $($S/jget jobId < big.json) $($S/jget state < big.json)"
capcomd result --summary "big" >/dev/null`));
  const done = (await waitAll(w, run, [agent], 120_000)).agents[0];
  const logs = await logsOf(run, agent);
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  const [, job, state] = /job: (job-\S+) (\S+)/.exec(logs)!;
  expect(state).toBe("done");
  const { client } = await import("../../src/core/relay");
  const v = (await client().scope.getOrCreate([run]).kvGet({ k: `_jobs/${job}` }))!.value as any;
  expect(Buffer.byteLength(JSON.stringify(v))).toBeLessThanOrEqual(64 * 1024);
  expect(v).toMatchObject({ state: "done", spec: { cmd: [cmd] }, result: { code: 0, truncated: true } });
  // The oldest output went; its end, and all of stderr, stayed.
  expect(v.result.stdout).toEndWith('"quoted" line\nlast-line\n');
  expect(v.result.stderr).toBe("e\n".repeat(8192));
}, 180_000);

test("a run-owned job outlives the agent that started it, in the run's job machine, and is killed when the run ends", async () => {
  const run = await newRun(w);
  runs.push(run);
  const pidFile = join(dir, `run-job-${Date.now()}`);
  pidFiles.push(pidFile, `${pidFile}-2`);
  const release = join(dir, `release-${Date.now()}`);
  // Another agent keeps the run going until the test lets it end.
  const keeper = await spawnRoot(w, run, "worker", w.script("keeper", `i=0; while [ ! -f ${JSON.stringify(release)} ] && [ $i -lt 900 ]; do sleep 0.2; i=$((i+1)); done
capcomd result --summary kept >/dev/null`), { task: "keep the run going" });
  const starter = await spawnRoot(w, run, "worker", w.script("run-job", `
r=$(capcomd job start --run --label server --foreground-ms 300 -- 'echo $$ > ${pidFile}; echo serving; exec sleep 600')
j=$(printf "%s" "$r" | $S/jget jobId)
echo "job: $j $(printf "%s" "$r" | $S/jget state) $(printf "%s" "$r" | $S/jget run)"
echo "listed: $(capcomd job list | $S/jget jobs.0.jobId)"
i=0; while [ "$(capcomd job output $j | $S/jget stdout)" != serving ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done
echo "output: $(capcomd job output $j | $S/jget stdout)"
r2=$(capcomd job start --run --label watcher --foreground-ms 300 --timeout-ms 18000000 -- 'echo $$ > ${pidFile}-2; exec sleep 600')
echo "second: $(printf "%s" "$r2" | $S/jget jobId) $(printf "%s" "$r2" | $S/jget state)"
capcomd result --summary "started the server" >/dev/null`), { task: "start a server" });
  const done = (await waitAll(w, run, [starter], 120_000)).agents[0];
  const logs = await logsOf(run, starter);
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  const [, job] = /job: (job-\S+) running true/.exec(logs) ?? [];
  if (!job) console.log(logs);
  expect(job).toBeDefined();
  // Its own job: it lists it and reads its output from the run's machine.
  expect(logs).toContain(`listed: ${job}`);
  expect(logs).toContain("output: serving");
  // The run's job machine was ensured like the checks machine: through sandbox.ensuring, purpose job (once; the
  // agents' own machines are purpose agent).
  const ensured = calls().filter((c) => c.hook === "sandbox.ensuring" && c.runId === run && c.machine?.purpose !== "agent");
  expect(ensured.map((c) => c.machine?.purpose)).toEqual(["job"]);
  expect(ensured[0]).toMatchObject({ agentId: null, machine: { provider: "fake-host" } });
  // Its agent ended; the job runs on, owned by the run.
  const { client } = await import("../../src/core/relay");
  const s = client().scope.getOrCreate([run]);
  await sleep(1500);
  const rec = (await s.kvGet({ k: `_jobs/${job}` }))!.value as any;
  expect(rec).toMatchObject({ state: "running", by: starter, timeoutMs: 1_800_000, afterTurnMs: null, spec: { kind: "exec", owner: { run: true }, label: "server" } });
  expect(rec.machine.vmId).toBeTruthy();
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(() => process.kill(pid, 0)).not.toThrow();
  // A second run job shares the machine, which now lives as long as it may run (5 hours, and 10 minutes to settle it):
  // the machine made for the first lived 1 hour (the run's idle lifetime; the first's own 30 minutes are less).
  const [, second] = /second: (job-\S+) running/.exec(logs) ?? [];
  expect(second).toBeDefined();
  const rec2 = (await s.kvGet({ k: `_jobs/${second}` }))!.value as any;
  expect(rec2).toMatchObject({ state: "running", timeoutMs: 18_000_000, machine: { vmId: rec.machine.vmId } });
  const { liveJobMachines } = await import("../../src/providers/machines");
  expect(liveJobMachines({ CAPCOMD_MACHINES_LEDGER: join(dir, "machines") })).toMatchObject([{ kind: "job", runId: run, ttlSeconds: 18_600 }]);
  const started = await trajectory(w, run, (e) => e.type === "JOB_STARTED" && e.data.jobId === job);
  expect(started[0]).toMatchObject({ agentId: null, data: { owner: "run", label: "server" } });

  // The run ends (its last agent does): the job is killed, its machine destroyed.
  writeFileSync(release, "");
  expect((await waitAll(w, run, [keeper], 60_000)).agents[0].status).toBe("done");
  let ended: any = null;
  for (let i = 0; i < 150; i++) { ended = (await s.kvGet({ k: `_jobs/${job}` }))!.value; if (ended.state !== "running" && ended.state !== "stopping") break; await sleep(100); }
  expect(ended).toMatchObject({ state: "killed", reason: "its run ended" });
  for (let i = 0; i < 100; i++) { if (!["running", "stopping"].includes(((await s.kvGet({ k: `_jobs/${second}` }))!.value as any).state)) break; await sleep(100); }
  expect((await s.kvGet({ k: `_jobs/${second}` }))!.value).toMatchObject({ state: "killed", reason: "its run ended" });
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) { try { process.kill(pid, 0); await sleep(100); } catch { alive = false; } }
  expect(alive).toBe(false);
  expect((await trajectory(w, run, (e) => e.type === "JOB_ENDED" && e.data.jobId === job)).map((e) => e.data.state)).toEqual(["killed"]);
  const destroyed = () => calls().some((c) => c.hook === "sandbox.changed" && c.change === "destroyed" && c.subject === rec.machine.vmId);
  for (let i = 0; i < 50 && !destroyed(); i++) await sleep(100);
  expect(destroyed()).toBe(true);
  expect(liveJobMachines({ CAPCOMD_MACHINES_LEDGER: join(dir, "machines") })).toEqual([]);
  // Nobody was told: its starter had ended, and the run's end isn't news to anyone.
  expect((await trajectory(w, run, (e) => e.type === "MESSAGE_SENT")).length).toBe(0);
  // The run is over: a run job started now is refused before any machine is made for it.
  const { startJob } = await import("../../src/jobs/service");
  await expect(startJob({ kind: "exec", runId: run, owner: { run: true }, cmd: ["sleep 60"], label: "late" }, { by: "operator" })).rejects.toMatchObject({ code: "conflict", reason: "not_running" });
  expect(calls().filter((c) => c.hook === "sandbox.ensuring" && c.runId === run && c.machine?.purpose === "job")).toHaveLength(1);
}, 240_000);

test("an agent's job is stopped afterTurnMs after its agent's last step, not after its own start", async () => {
  const run = await newRun(w);
  runs.push(run);
  // afterTurnMs 3 s: the agent keeps taking steps (reading the task board) for 7 s, then stops; its job runs on until
  // 3 s after its last step.
  const agent = await spawnRoot(w, run, "worker", w.script("turn-job", `
r=$(capcomd job start --label lingering --foreground-ms 300 -- 'sleep 600')
j=$(printf "%s" "$r" | $S/jget jobId)
echo "job: $j"
# Pace seven steps from one start time. RPC latency counts toward each second.
node <<'JS' || exit 1
const { execFileSync } = require("node:child_process");
const start = performance.now();
function step(n) {
  if (n === 7) return;
  execFileSync("capcomd", ["task", "list"], { stdio: ["ignore", "ignore", "inherit"] });
  setTimeout(() => step(n + 1), Math.max(0, start + (n + 1) * 1000 - performance.now()));
}
step(0);
JS
echo "while-working: $(capcomd job output $j | $S/jget state)"
i=0; while [ "$(capcomd job output $j | $S/jget state)" != killed ] && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done
echo "idle: $(capcomd job output $j | $S/jget state)"
capcomd result --summary waited >/dev/null`), { args: ["--set", "jobs.afterTurnMs=3000"] });
  const done = (await waitAll(w, run, [agent], 120_000)).agents[0];
  const logs = await logsOf(run, agent);
  if (done.status !== "done") console.log(logs);
  expect(done.status).toBe("done");
  const job = /job: (job-\S+)/.exec(logs)![1]!;
  // Past afterTurnMs from its start, it still ran: its agent was working.
  expect(logs).toContain("while-working: running");
  expect(logs).toContain("idle: killed");
  const { client } = await import("../../src/core/relay");
  const rec = (await client().scope.getOrCreate([run]).kvGet({ k: `_jobs/${job}` }))!.value as any;
  expect(rec).toMatchObject({ state: "killed", reason: "its agent took no step for 3.0 s (jobs.afterTurnMs)", timeoutMs: null, afterTurnMs: 3000 });
  const ended = await trajectory(w, run, (e) => e.type === "JOB_ENDED" && e.data.jobId === job);
  // 6 s of steps after it started, then 3 s without: never stopped 3 s after its start.
  expect(ended[0]!.data.ms).toBeGreaterThanOrEqual(8_500);
}, 180_000);
