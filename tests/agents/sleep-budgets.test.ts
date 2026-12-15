// The laptop sleeping while an agent runs (src/utils/clock.ts): the wall clock jumps an hour ahead in which this
// process ran nothing. That hour is not the agent's wall time (its wallSeconds budget), does not bring its timeout
// closer and is not a provider outage. An hour (or ten minutes of failures) spent AWAKE still counts: the control rows.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { bareRepo } from "../merge/gitfixture";
import { FakeProvider } from "../../src/providers/fake";
import { resilientProvider, withOutageListener, type Outage } from "../../src/providers/resilient";
import { SandboxUnreachableError } from "../../src/providers/boxd-errors";
import { stopStaleRun } from "../../src/agents/runner";
import { runClaudeCode } from "../../src/agents/claude-code";
import { loadAgentConfig, AGENT_EGRESS } from "../../src/agents/config";
import { resetSpans } from "../../src/utils/tracing-simple";
import { taskBranch } from "../../src/merge/config";
import { createSleepLedger, fakeClock, setSleepLedgerForTests, type FakeClock, type SleepLedger } from "../../src/utils/clock";

const FAKE_CLAUDE = new URL("./fake-claude.sh", import.meta.url).pathname;
const KEY = "sk-ant-api03-TESTKEY-0123456789abcdefghijklmnopqrstuvwxyz";
const HOUR = 3_600_000, TEN_MIN = 10 * 60_000;
const saved = { o: process.env.CAPCOMD_SANDBOX_OUTAGE_MS, b: process.env.CAPCOMD_SANDBOX_RETRY_BASE_MS };
setDefaultTimeout(90_000);

let clock: FakeClock, ledger: SleepLedger, ticker: ReturnType<typeof setInterval>;
let dateNow: ReturnType<typeof spyOn> | null = null;
let dirs: string[] = [];
const attempts = new Set<string>();

beforeEach(() => {
  resetSpans();
  dirs = [];
  delete process.env.CAPCOMD_SANDBOX_OUTAGE_MS; // the default window: 10 minutes
  process.env.CAPCOMD_SANDBOX_RETRY_BASE_MS = "50";
  // The runner's clock: awake time passes on it as real time does (`advance`, so the ledger's ticks fire); a test
  // then jumps it by hand, asleep (`sleep`) or awake (`advance`).
  clock = fakeClock();
  ledger = createSleepLedger({ clock });
  setSleepLedgerForTests(ledger);
  let last = performance.now();
  ticker = setInterval(() => { const t = performance.now(); clock.advance(t - last); last = t; }, 20);
});
afterEach(async () => {
  clearInterval(ticker);
  dateNow?.mockRestore(); dateNow = null;
  setSleepLedgerForTests(null);
  ledger.stop();
  if (saved.o === undefined) delete process.env.CAPCOMD_SANDBOX_OUTAGE_MS; else process.env.CAPCOMD_SANDBOX_OUTAGE_MS = saved.o;
  if (saved.b === undefined) delete process.env.CAPCOMD_SANDBOX_RETRY_BASE_MS; else process.env.CAPCOMD_SANDBOX_RETRY_BASE_MS = saved.b;
  // During an outage the runner deliberately loses access to the fake machine. Stop that
  // fixture's still-live session before removing its PID and launch script.
  try {
    for (const work of attempts) {
      const child = Bun.spawn(["sh", "-c", stopStaleRun(work)], { stderr: "pipe" });
      expect(await child.exited).toBe(0);
    }
  } finally {
    attempts.clear();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
});

async function setup(goal: string, cfgOver: Record<string, string> = {}) {
  const r = await bareRepo();
  const workdir = mkdtempSync(join(tmpdir(), "capcomd-agent-"));
  dirs.push(r.root, workdir);
  const raw = new FakeProvider({ hostExec: true });
  const provider = resilientProvider(raw, { name: "boxd" });
  const { id } = await provider.ensure({ idemKey: `t-${Math.random()}`, isolated: true, ttlSeconds: 60, egressAllow: AGENT_EGRESS, labels: {} });
  await provider.waitReady(id, 1000);
  const cfg = loadAgentConfig({ CAPCOMD_AGENT_WORKDIR: workdir, CAPCOMD_AGENT_CLAUDE_BIN: FAKE_CLAUDE, CAPCOMD_AGENT_POLL_MS: "50", ...cfgOver });
  const task = { runId: "r1", taskId: "task-1", epoch: 1, branch: taskBranch("r1", "task-1"), target: "main", repoUrl: r.bare, goal };
  attempts.add(join(workdir, `${task.taskId}-e${task.epoch}`));
  return { r, raw, provider, id, cfg, task };
}
type Spent = { usd: number; turns: number; wallSeconds: number };
/** Runs the agent (about 5 s of work) on the test's clock; `jump` happens once, at its first event. With `budget`, the
 *  engine's side of a wallSeconds budget of 30 minutes is played by onSpend. A limit that ends it is answered either
 *  way it comes (kept work: the result's `limit`; nothing changed: the error's message). */
async function run(s: Awaited<ReturnType<typeof setup>>, jump: () => void, budget = true) {
  const reports: Spent[] = [];
  let jumped = false, after = 0;
  const out = await runClaudeCode(s.provider, s.id, s.task, s.cfg, {
    apiKey: KEY, now: clock.now, sleepLedger: ledger, spendEveryMs: 100,
    onEvent: () => { if (!jumped) { jumped = true; jump(); } },
    onSpend: async (spent: Spent) => { reports.push(spent); if (jumped) after++; return { stop: budget && spent.wallSeconds > 1800 ? "max_wall_seconds" : null }; },
  }).then((res) => ({ limit: res.limit ?? null, stopReason: res.stopReason }), (e) => ({ limit: /stopped at its (\w+) limit|(timeout)/.exec(String(e?.message))?.slice(1).find(Boolean) ?? `error: ${e?.message}`, stopReason: null }));
  return { ...out, reports, after, jumped, wallMax: Math.max(0, ...reports.map((x) => x.wallSeconds)) };
}

describe("an agent's wall time and timeout across a machine sleep", () => {
  test("1 h asleep is not charged to wallSeconds, and no wallSeconds budget stops the agent on the wake", async () => {
    const s = await setup("[slow] steady work");
    const res = await run(s, () => clock.sleep(HOUR));
    expect(res.jumped).toBe(true);
    expect(res.after).toBeGreaterThan(0); // spend was reported after the jump
    expect(res.wallMax).toBeLessThan(120); // the run takes seconds
    expect(res.limit).toBeNull();
    expect(res.stopReason).toBe("success");
  });

  test("control: 1 h awake is charged to wallSeconds, and the budget stops the agent", async () => {
    const s = await setup("[slow] steady work");
    const res = await run(s, () => clock.advance(HOUR));
    expect(res.wallMax).toBeGreaterThanOrEqual(3600);
    expect(res.limit).toBe("max_wall_seconds");
  });

  test("1 h asleep doesn't reach the agent's timeout (10 min)", async () => {
    const s = await setup("[slow] steady work", { CAPCOMD_AGENT_TIMEOUT_MS: String(TEN_MIN) });
    const res = await run(s, () => clock.sleep(HOUR), false); // no budget: only the timeout could stop it
    expect(res.jumped).toBe(true);
    expect(res.limit).toBeNull();
    expect(res.stopReason).toBe("success");
  });

  test("control: 1 h awake passes the agent's timeout (10 min)", async () => {
    const s = await setup("[slow] steady work", { CAPCOMD_AGENT_TIMEOUT_MS: String(TEN_MIN) });
    const res = await run(s, () => clock.advance(HOUR), false);
    expect(res.limit).toBe("timeout");
  });
});

describe("the runner's outage window across a machine sleep", () => {
  // The runner's look at the agent fails (the provider is down), the machine sleeps, and the look after the wake fails
  // once more before the provider answers again.
  // Only the looks (exec) fail: the lease renewal the jump brings due has its own 90 s of retries.
  async function outage(jump: () => void, recover: boolean) {
    // On the unmodified runner the outage window read Date.now(): it follows the test's clock too.
    dateNow = spyOn(Date, "now").mockImplementation(() => clock.now());
    const s = await setup("[slow] steady work");
    const heard: Array<Outage | null> = [];
    let hit = false, watch: ReturnType<typeof setInterval> | undefined;
    const out = await withOutageListener((o) => {
      heard.push(o);
      if (!o || heard.length > 1) return;
      const failedBefore = s.raw.faulted.exec ?? 0;
      jump();
      // The provider answers again only after one more look has failed, after the jump.
      if (recover) watch = setInterval(() => { if ((s.raw.faulted.exec ?? 0) > failedBefore) { s.raw.faults = null; clearInterval(watch); } }, 10);
    }, () => runClaudeCode(s.provider, s.id, s.task, s.cfg, {
      apiKey: KEY, now: clock.now, sleepLedger: ledger,
      onEvent: () => { if (!hit) { hit = true; s.raw.faults = { until: Infinity, error: "unavailable", ops: ["exec"] }; } },
    })).catch((e) => e).finally(() => { clearInterval(watch); s.raw.faults = null; });
    return { out, heard, hit };
  }

  test("a look that fails right after a 1 h sleep is not an outage of 1 h: the runner keeps looking and the agent finishes", async () => {
    const { out, heard, hit } = await outage(() => clock.sleep(HOUR), true);
    expect(hit).toBe(true);
    expect(out).not.toBeInstanceOf(Error);
    expect(out.stopReason).toBe("success");
    expect(heard[0]).toMatchObject({ provider: "boxd", what: "exec" });
    expect(heard.at(-1)).toBeNull();
  });

  test("control: 10 min of failed looks while awake still is an outage", async () => {
    const { out } = await outage(() => clock.advance(TEN_MIN), false);
    expect(out).toBeInstanceOf(SandboxUnreachableError);
    expect(out.message).toMatch(/^the sandbox provider \(boxd\) didn't answer for 10(\.\d)? min \(exec: /);
  });
});
