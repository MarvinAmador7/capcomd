// An agent's background jobs across a sleep (src/jobs/service.ts, plugin API §16.2 rule 2): a job's own `timeoutMs`
// and its owner's `afterTurnMs` count awake time. The host sleeping for an hour jumps the wall clock past both; the
// jobs must not be stopped on wake, before the agent's backlog is drained and its steps are seen again. An hour of
// awake time still stops them. Time is a fake clock (`Date.now()` reads it, and so does the sleep ledger); the job is a
// real process in a machine that is this host, looked at by the service's own loop.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as relay from "../../src/core/relay";
import { attachMachine, noteStep, resetJobs, startJob, type JobMachine, type JobRecord } from "../../src/jobs/service";
import { useHooks } from "../../src/plugins/hooks";
import { createSleepLedger, fakeClock, setSleepLedgerForTests, type FakeClock, type SleepLedger } from "../../src/utils/clock";

const MIN = 60_000, HOUR = 3_600_000;
const PROCESS_MS = 30_000;
const realSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let clock: FakeClock;
let ledger: SleepLedger;
let nowSpy: ReturnType<typeof spyOn>;
let clientSpy: ReturnType<typeof spyOn>;
let records: Map<string, JobRecord>;
let m: JobMachine;
let looks = 0;
let dir: string;
let savedPoll: string | undefined;

beforeAll(() => { savedPoll = process.env.CAPCOMD_JOBS_POLL_MS; process.env.CAPCOMD_JOBS_POLL_MS = "50"; });
afterAll(() => { if (savedPoll === undefined) delete process.env.CAPCOMD_JOBS_POLL_MS; else process.env.CAPCOMD_JOBS_POLL_MS = savedPoll; });

beforeEach(() => {
	clock = fakeClock(Date.now());
	ledger = createSleepLedger({ clock });
	setSleepLedgerForTests(ledger);
	nowSpy = spyOn(Date, "now").mockImplementation(() => clock.now());
	useHooks(null);
	records = new Map();
	// A run in memory, as the jobs service reads and writes it: its agent runs, with the default limits (afterTurnMs 30 min).
	const scope = {
		sendMessage: async () => {},
		kvGet: async ({ k }: { k: string }) => { const r = records.get(k.slice("_jobs/".length)); return r ? { value: r, deleted: false } : null; },
		kvList: async () => [...records.values()].map((value) => ({ value })),
		getAgent: async () => ({ status: "running", spec: {} }),
		jobWrite: async ({ job }: { job: JobRecord }) => { const was = records.get(job.jobId); if (was && !["running", "stopping"].includes(was.state)) return { ended: true }; records.set(job.jobId, job); return { ended: false }; },
	};
	clientSpy = spyOn(relay, "client").mockImplementation(() => ({ scope: { getOrCreate: () => scope } }) as never);
	dir = mkdtempSync(join(tmpdir(), "capcomd-jobs-sleep-"));
	looks = 0;
	m = {
		runId: "run-sleep", agentId: "agt-sleeper", dir: join(dir, "jobs"), cwd: dir, node: Bun.which("node") ?? "node",
		exec: (cmd, o) => {
			if ((cmd[2] ?? "").includes("@@J")) looks++;
			return new Promise((done) => execFile(cmd[0]!, cmd.slice(1), { cwd: o.cwd, timeout: o.timeoutMs, encoding: "utf8" }, (e, stdout, stderr) => done({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0, stdout, stderr })));
		},
	};
});
afterEach(async () => {
	// The real clock again first: ending the agent's jobs waits on it. Its jobs' processes are killed in the machine.
	nowSpy.mockRestore();
	try { await (await attachMachine(m)).detach({ ended: true }); } catch { /* nothing was attached */ }
	resetJobs();
	clientSpy.mockRestore();
	ledger.stop();
	setSleepLedgerForTests(null);
	rmSync(dir, { recursive: true, force: true });
});

/** The service's loop looked at the machine's jobs `n` more times (each look is followed by its limits' check), or
 *  stopped looking because no job of it runs any more (what the caller's next assertion then shows). */
async function looked(n = 3) {
	const from = looks, end = performance.now() + 15_000;
	const running = () => [...records.values()].some((r) => r.state === "running");
	while (looks < from + n && running()) { if (performance.now() > end) throw new Error("the jobs loop didn't look"); await realSleep(20); }
	await realSleep(100);
}
async function stopped(jobId: string): Promise<JobRecord> {
	const end = performance.now() + 15_000;
	for (;;) {
		const r = records.get(jobId);
		if (r && r.state !== "running") return r;
		if (performance.now() > end) throw new Error(`job ${jobId} is still running`);
		await realSleep(20);
	}
}
const exec = (timeoutMs?: number) => ({ kind: "exec" as const, runId: "run-sleep", owner: { agentId: "agt-sleeper" }, cmd: ["sleep 300"], label: "server", foregroundMs: 0, ...(timeoutMs ? { timeoutMs } : {}) });
const start = async (timeoutMs?: number) => {
	await attachMachine(m);
	const job = await startJob(exec(timeoutMs), { by: "agt-sleeper", machine: m });
	expect(job.state).toBe("running");
	return job;
};

test("control: its agent took no step for afterTurnMs of AWAKE time: the job is stopped", async () => {
	const job = await start();
	clock.advance(31 * MIN);
	expect(await stopped(job.jobId)).toMatchObject({ reason: "its agent took no step for 30 min (jobs.afterTurnMs)" });
}, PROCESS_MS);

test("control: its own timeoutMs of AWAKE time passed: the job is stopped", async () => {
	const job = await start(20 * MIN);
	clock.advance(21 * MIN);
	expect(await stopped(job.jobId)).toMatchObject({ reason: "its timeout (20 min) passed" });
}, PROCESS_MS);

test("the host slept for an hour: the job isn't stopped for afterTurnMs on wake; awake time without a step still stops it", async () => {
	const job = await start();
	clock.advance(10 * MIN);
	noteStep("run-sleep", "agt-sleeper");
	clock.advance(5 * MIN);
	clock.sleep(HOUR);
	clock.advance(2000);
	await looked();
	expect(records.get(job.jobId)).toMatchObject({ state: "running", reason: null });

	// 5 awake minutes since its agent's last step when the host went to sleep: 20 more are still within its 30.
	clock.advance(20 * MIN);
	await looked();
	expect(records.get(job.jobId)).toMatchObject({ state: "running", reason: null });
	// Its agent never took another step: past 30 awake minutes it is stopped as before.
	clock.advance(6 * MIN);
	expect(await stopped(job.jobId)).toMatchObject({ reason: "its agent took no step for 30 min (jobs.afterTurnMs)" });
}, PROCESS_MS);

test("the host slept for an hour: the job isn't stopped for its own timeoutMs on wake; awake time past it still stops it", async () => {
	const job = await start(20 * MIN);
	clock.advance(5 * MIN);
	clock.sleep(HOUR);
	clock.advance(2000);
	await looked();
	expect(records.get(job.jobId)).toMatchObject({ state: "running", reason: null });

	clock.advance(16 * MIN);
	expect(await stopped(job.jobId)).toMatchObject({ reason: "its timeout (20 min) passed" });
}, PROCESS_MS);

test("limits all but used up when the host went to sleep: nothing is stopped within the grace after the resume", async () => {
	const job = await start();
	clock.advance(29 * MIN);
	clock.sleep(HOUR);
	clock.advance(3 * MIN); // 32 awake minutes without a step, 3 minutes after the resume
	await looked();
	expect(records.get(job.jobId)).toMatchObject({ state: "running", reason: null });

	// The backlog drained and a step was seen within the grace: the count starts again from it.
	noteStep("run-sleep", "agt-sleeper");
	clock.advance(20 * MIN);
	await looked();
	expect(records.get(job.jobId)).toMatchObject({ state: "running", reason: null });
	clock.advance(11 * MIN);
	expect(await stopped(job.jobId)).toMatchObject({ reason: "its agent took no step for 30 min (jobs.afterTurnMs)" });
}, PROCESS_MS);
