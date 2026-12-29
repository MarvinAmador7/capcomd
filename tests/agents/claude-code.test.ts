import { describe, expect, test, beforeEach, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { bareRepo } from "../merge/gitfixture";
import { FakeProvider } from "../../src/providers/fake";
import { runClaudeCode, AgentError, parseStreamLine, buildPrompt, installScript } from "../../src/agents/claude-code";
import type { SupervisorReport } from "../../src/agents/runner";
import { loadAgentConfig, agentFromEnv, AGENT_EGRESS, CLAUDE_CODE_VERSION } from "../../src/agents/config";
import { Redactor, REDACTED } from "../../src/agents/redact";
import { hostCredentialEnv } from "../../src/merge/host-git";
import { getFinishedSpans, resetSpans } from "../../src/utils/tracing-simple";
import { taskBranch } from "../../src/merge/config";
import { Git } from "../../src/merge/git";

const FAKE_CLAUDE = new URL("./fake-claude.sh", import.meta.url).pathname;
const KEY = "sk-ant-api03-TESTKEY-0123456789abcdefghijklmnopqrstuvwxyz";

async function setup(goal: string, cfgOver: Record<string, string> = {}) {
  const r = await bareRepo();
  const workdir = mkdtempSync(join(tmpdir(), "capcomd-agent-"));
  const log: Array<{ cmd: string[]; envKeys: string[]; env?: Record<string, string> }> = [];
  const provider = new FakeProvider({ hostExec: true, log });
  const { id } = await provider.ensure({ idemKey: `t-${Math.random()}`, isolated: true, ttlSeconds: 60, egressAllow: AGENT_EGRESS, labels: {} });
  await provider.waitReady(id, 1000);
  const cfg = loadAgentConfig({ CAPCOMD_AGENT_WORKDIR: workdir, CAPCOMD_AGENT_CLAUDE_BIN: FAKE_CLAUDE, CAPCOMD_AGENT_POLL_MS: "50", ...cfgOver });
  const task = { runId: "r1", taskId: "task-1", epoch: 1, branch: taskBranch("r1", "task-1"), target: "main", repoUrl: r.bare, goal };
  return { r, provider, id, cfg, task, log, workdir, W: join(workdir, "task-1-e1") };
}
const traceText = () => JSON.stringify(getFinishedSpans());
// Most tests here run a whole agent on the host (a clone, the fake CLI, a commit and a push; review and idempotency
// tests two): 2-3 s on a laptop, more on a loaded CI runner, so not the 5 s default. The long ones set their own.
setDefaultTimeout(30_000);

beforeEach(() => resetSpans());

describe("claude-code adapter (fake claude in FakeProvider)", () => {
  test("runs headless with guards, streams events into the trace, commits with trailers, pushes the task branch", async () => {
    const s = await setup("make the failing test pass");
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    expect(res).toMatchObject({ already: false, turns: 3, stopReason: "success" });
    expect(res.costUsd).toBeCloseTo(0.123);
    expect(await s.r.sha(`refs/heads/${s.task.branch}`)).toBe(res.sha);
    const msg = await new Git(s.r.bare).ok(["log", "-1", "--format=%B", s.task.branch]);
    expect(msg).toStartWith("Fix sum\n");  // what it did (its summary, "fixed sum", as a subject); the task is in the trailer
    expect(msg).toContain("Capcomd-Task: r1/task-1");
    expect(msg).toContain("Capcomd-Epoch: 1");
    expect(msg).toContain(`Capcomd-Agent: claude-code@${CLAUDE_CODE_VERSION}`);
    expect(await s.r.show(s.task.branch, "src/sum.ts")).toContain("a + b");

    const argv = readFileSync(join(s.W, "argv.txt"), "utf8").split("\n");
    for (const flag of ["--output-format", "stream-json"]) expect(argv).toContain(flag);
    // No restrictions by default: every tool, no permission prompts, nothing disallowed (the VM is the boundary).
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("bypassPermissions");
    expect(argv).not.toContain("--allowedTools");
    expect(argv).not.toContain("--disallowedTools");
    // No limits unless a profile sets them (ADR-019): no turn or budget flags, no `timeout` wrapper.
    expect(argv).not.toContain("--max-turns");
    expect(argv).not.toContain("--max-budget-usd");
    expect(readFileSync(join(s.W, "agent.sh"), "utf8")).not.toContain("timeout "); // run under the supervisor
    expect(argv).toContain("KEY_PRESENT");

    const span = getFinishedSpans().find((x) => x.name === "agent.claude_code")!;
    expect(span.attributes["agent.cost_usd"]).toBeCloseTo(0.123);
    // The model claude's init named, and its cache reads (none in a result without usage): the context eval reads both.
    expect([span.attributes["gen_ai.response.model"], span.attributes["gen_ai.usage.cache_read.input_tokens"]]).toEqual(["fake", 0]);
    const names = span.events.map((e) => e.name);
    expect(names.filter((n) => !n.startsWith("agent.supervisor."))).toEqual(["agent.system.init", "agent.assistant", "agent.user", "agent.result.success"]);
    expect(names).toContain("agent.supervisor.start");
    expect(names).toContain("agent.supervisor.exit");
    expect(span.events.find((e) => e.name === "agent.assistant")!.attributes!["agent.tool"]).toBe("Edit");

    // The key went into exactly one exec env (the claude start), never into git execs.
    const withKey = s.log.filter((l) => l.envKeys.includes("ANTHROPIC_API_KEY"));
    expect(withKey.length).toBe(1);
    expect(withKey[0]!.cmd.join(" ")).toContain("setsid nohup");
    expect(s.log.filter((l) => l.cmd[0] === "git").every((l) => !l.envKeys.includes("ANTHROPIC_API_KEY"))).toBe(true);
    expect(s.log.every((l) => !l.cmd.join(" ").includes(KEY))).toBe(true);
    expect(readFileSync(join(s.W, "prompt.txt"), "utf8")).not.toContain(KEY);
  });

  test("review mode: detached at the reviewed commit, review prompt, final message returned, nothing pushed", async () => {
    const s = await setup("make the failing test pass");
    const pushed = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    const review = { sha: pushed.sha, branch: s.task.branch, target: s.task.target };
    const rv = { ...s.task, taskId: "rev-1", goal: "Acceptance criteria:\n- sum adds", review };
    const res = await runClaudeCode(s.provider, s.id, rv, s.cfg, { apiKey: KEY });
    expect(res).toMatchObject({ sha: "", already: false, stopReason: "success", resultText: "fixed sum" });
    expect(await s.r.sha(`refs/heads/${s.task.branch}`)).toBe(pushed.sha); // the fake edited a file; nothing was pushed
    const W = join(s.workdir, "rev-1-e1");
    const prompt = readFileSync(join(W, "prompt.txt"), "utf8");
    expect(prompt).toContain(`You are reviewing a change. The repository is checked out at commit ${pushed.sha}`);
    expect(prompt).toContain("Acceptance criteria:\n- sum adds");
    expect(prompt).toContain('{"passed": true|false, "requirements": [{"text": "...", "state": "met|unproven|not met", "proof": "..."}], "findings": [{"severity": "blocker|major|minor|nit"');
    expect((await new Git(join(W, "repo")).ok(["rev-parse", "HEAD"])).trim()).toBe(pushed.sha);
    expect(getFinishedSpans().some((x) => x.name === "agent.claude_code" && x.attributes["agent.review"] === true)).toBe(true);
  });

  test("report mode: read-only prompt, final message returned, nothing committed or pushed", async () => {
    const s = await setup("Find where sum is defined and report");
    const res = await runClaudeCode(s.provider, s.id, { ...s.task, report: true }, s.cfg, { apiKey: KEY });
    expect(res).toMatchObject({ sha: "", already: false, stopReason: "success", resultText: "fixed sum" });
    expect(await s.r.sha(`refs/heads/${s.task.branch}`)).toBeNull(); // the fake edited a file; no branch was pushed
    const prompt = readFileSync(join(s.W, "prompt.txt"), "utf8");
    expect(prompt).toContain("read-only git checkout of the repository at main");
    expect(prompt).toContain("Your final message is your report");
    expect(getFinishedSpans().some((x) => x.name === "agent.claude_code" && x.attributes["agent.report"] === true)).toBe(true);
  });

  test("a persona (ADR-024 identity.persona) is the first text of its instructions: before what is appended, or the profile's own system prompt", async () => {
    // From the attempt's spec, as agent.preparing leaves it (src/primitives/ops.ts agentPreparing).
    expect(loadAgentConfig({}, null, { provider: "claude", auth: "apikey", personaPrompt: "# You are Vera" }).persona).toBe("# You are Vera");
    const s = await setup("make the failing test pass");
    await runClaudeCode(s.provider, s.id, s.task, { ...s.cfg, persona: "# You are Vera", appendSystemPrompt: "Review the diff." }, { apiKey: KEY });
    expect(readFileSync(join(s.W, "append-system.txt"), "utf8")).toBe("# You are Vera\n\nReview the diff.");
    expect(existsSync(join(s.W, "system.txt"))).toBe(false); // Claude Code's own system prompt stays
    const o = await setup("make the failing test pass");
    await runClaudeCode(o.provider, o.id, o.task, { ...o.cfg, persona: "# You are Vera", systemPrompt: "You review code.", appendSystemPrompt: "Review the diff." }, { apiKey: KEY });
    expect(readFileSync(join(o.W, "system.txt"), "utf8")).toBe("# You are Vera\n\nYou review code.");
    expect(readFileSync(join(o.W, "append-system.txt"), "utf8")).toBe("Review the diff.");
  });

  test("redaction: a leaking agent never puts the key into trace, events, commit or errors", async () => {
    const s = await setup("[leak] do it");
    const events: any[] = [];
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, onEvent: (e) => events.push(e) });
    expect(traceText()).not.toContain(KEY);
    expect(traceText()).toContain(REDACTED);
    expect(JSON.stringify(events)).not.toContain(KEY);
    const msg = await new Git(s.r.bare).ok(["log", "-1", "--format=%B", res.sha]);
    expect(msg).not.toContain(KEY);
    expect(msg).toContain(REDACTED);

    const f = await setup("[leak] [fail] boom");
    const err = await runClaudeCode(f.provider, f.id, f.task, f.cfg, { apiKey: KEY }).catch((e) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain(KEY);
    expect(err.message).toContain(REDACTED);
    expect(traceText()).not.toContain(KEY);
  });

  test("idempotent: same epoch after a crash post-push reuses the pushed commit without rerunning claude", async () => {
    const s = await setup("make it pass");
    const first = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    const before = s.log.filter((l) => l.envKeys.includes("ANTHROPIC_API_KEY")).length;
    const again = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    expect(again).toMatchObject({ already: true, sha: first.sha });
    expect(s.log.filter((l) => l.envKeys.includes("ANTHROPIC_API_KEY")).length).toBe(before);
    // A new epoch (rework) does run the agent again from the latest target.
    const rework = await runClaudeCode(s.provider, s.id, { ...s.task, epoch: 2, rework: true }, s.cfg, { apiKey: KEY });
    expect(rework.already).toBe(false);
    expect(rework.sha).not.toBe(first.sha);
  }, 20_000);

  test("limits a profile sets reach the CLI: --max-turns, --max-budget-usd, the timeout wrapper and its tool lists", async () => {
    const s = await setup("make the failing test pass", { CAPCOMD_AGENT_MAX_TURNS: "30", CAPCOMD_AGENT_MAX_BUDGET_USD: "2", CAPCOMD_AGENT_TIMEOUT_MS: "60000", CAPCOMD_AGENT_ALLOWED_TOOLS: "Read,Edit,Bash(npm test:*)", CAPCOMD_AGENT_DISALLOWED_TOOLS: "WebFetch" });
    await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    const argv = readFileSync(join(s.W, "argv.txt"), "utf8").split("\n");
    expect(argv[argv.indexOf("--max-turns") + 1]).toBe("30");
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe("2");
    expect(argv[argv.indexOf("--allowedTools") + 1]).toBe("Read,Edit,Bash(npm test:*)");
    expect(argv[argv.indexOf("--disallowedTools") + 1]).toBe("WebFetch");
    expect(argv).not.toContain("--permission-mode");
    expect(readFileSync(join(s.W, "agent.sh"), "utf8")).toContain("timeout -k 10 60 ");
  });

  test("an agent whose CLI goes silent is noticed as idle, then stopped after a second window, and keeps its work", async () => {
    const s = await setup("[wip] long job", { CAPCOMD_AGENT_IDLE_MS: "1500" });
    const notices: Array<{ kind: string; detail: string } | null> = [];
    const t0 = Date.now();
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, onNotice: (n) => notices.push(n) });
    expect(res.limit).toBe("idle");
    expect(notices).toEqual([{ kind: "idle", detail: expect.stringMatching(/^no output from the agent for \d+s$/) }]);
    expect(Date.now() - t0).toBeGreaterThan(3000); // stopped after twice the window, not at the first
    const msg = (await new Git(s.r.bare).run(["log", "-1", "--format=%B", s.task.branch])).stdout;
    expect(msg).toContain("Capcomd-Stop: idle");
    expect(await s.r.show(s.task.branch, "src/sum.ts")).toContain("a + b");
    expect(getFinishedSpans().find((x) => x.name === "agent.claude_code")!.events.map((e) => e.name)).toContain("agent.idle");
  }, 60_000);

  test("idle is silence, not total time: an agent that keeps producing events runs past the idle window", async () => {
    const s = await setup("[slow] steady work", { CAPCOMD_AGENT_IDLE_MS: "1000" });
    const renewals: number[] = [];
    const extend = s.provider.extendTtl.bind(s.provider);
    s.provider.extendTtl = async (id, seconds) => { renewals.push(seconds); return extend(id, seconds); };
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    expect(res.limit).toBeUndefined();
    expect(res.stopReason).toBe("success");
    expect(renewals[0]).toBe(3600); // the VM's delete deadline is renewed while the agent runs
  }, 60_000);

  test("the run's idle machine lifetime (ADR-021 §2) is what each renewal sets, and the worker hears of each", async () => {
    const s = await setup("make the failing test pass");
    const renewals: number[] = [], heard: number[] = [];
    const extend = s.provider.extendTtl.bind(s.provider);
    s.provider.extendTtl = async (id, seconds) => { renewals.push(seconds); return extend(id, seconds); };
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, vmTtlSeconds: 14_400, onRenew: (secs) => heard.push(secs) });
    expect(res.stopReason).toBe("success");
    expect(renewals.length).toBeGreaterThan(0);
    expect(new Set(renewals)).toEqual(new Set([14_400]));
    expect(heard).toEqual(renewals);
  }, 60_000);

  test("spinning (ADR-019 §2): the same call again and again is a notice, the work is checkpointed, then a stop that keeps it", async () => {
    // The notice at 3 calls asks the supervisor for a checkpoint (taken at its next heartbeat) and the stop comes at 6:
    // the fake waits after its 3rd call until that checkpoint is made, so a slow machine can't see the stop's kill
    // first (the stop keeps the work anyway, but this test is about the notice's checkpoint).
    const s = await setup("[spin] [spin-checkpoint:3] go round", { CAPCOMD_AGENT_STUCK_REPEATS: "3" });
    const notices: Array<{ kind: string; detail: string } | null> = [];
    const reports: SupervisorReport[] = [];
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, heartbeatMs: 100, onNotice: (n) => notices.push(n), onReport: (x) => reports.push(x) });
    expect(res.limit).toBe("spinning");
    expect(notices).toEqual([{ kind: "spinning", detail: "the same Read call 3 times in a row" }]);
    const msg = (await new Git(s.r.bare).run(["log", "-1", "--format=%B", s.task.branch])).stdout;
    expect(msg).toContain("Capcomd-Stop: spinning");
    expect(await s.r.show(s.task.branch, "src/sum.ts")).toContain("a + b");
    expect(reports.filter((x) => x.type === "checkpoint").map((x) => (x as any).reason)).toContain("notice");
    const names = getFinishedSpans().find((x) => x.name === "agent.claude_code")!.events.map((e) => e.name);
    expect(names).toContain("agent.notice");
    expect(names).toContain("agent.spinning");
  }, 60_000);

  test("failing: the same error repeated is a notice; an agent that moves on before the second window finishes normally", async () => {
    const s = await setup("[failing:4] fix it", { CAPCOMD_AGENT_STUCK_REPEATS: "3" });
    const notices: Array<{ kind: string; detail: string } | null> = [];
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, onNotice: (n) => notices.push(n) });
    expect(res.limit).toBeUndefined();
    expect(res.stopReason).toBe("success");
    expect(notices[0]).toEqual({ kind: "failing", detail: "the same Bash error 3 times: sum.test.ts:# expected #, received # (#ms)" });
  }, 60_000);

  test("live spend: the runner reports it while the agent works, and stops it when the engine says a budget is over", async () => {
    const s = await setup("[spend] costly work");
    const reports: Array<{ usd: number; turns: number; wallSeconds: number }> = [];
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, {
      apiKey: KEY,
      onSpend: async (spent) => { reports.push(spent); return { stop: spent.usd > 1 ? "max_budget_usd" : null }; },
    });
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.at(-1)!.usd).toBeGreaterThan(1); // 100k output tokens per message at $20/Mtok: $2 each
    expect(reports.at(-1)!.turns).toBeGreaterThan(0); // one per message, before claude's own count at the end
    expect(res.limit).toBe("max_budget_usd");
    const msg = (await new Git(s.r.bare).run(["log", "-1", "--format=%B", s.task.branch])).stdout;
    expect(msg).toContain("Capcomd-Stop: max_budget_usd");
    expect(await s.r.show(s.task.branch, "src/sum.ts")).toContain("a + b");
    expect(getFinishedSpans().find((x) => x.name === "agent.claude_code")!.events.map((e) => e.name)).toContain("agent.budget");
  }, 60_000);

  test("a grant (ADR-019 §4) restarts the stuck window: the notice clears, and the stop comes a full window later", async () => {
    const s = await setup("[spin:40] go round", { CAPCOMD_AGENT_STUCK_REPEATS: "4" });
    const notices: Array<{ kind: string; detail: string } | null> = [];
    let grantedAt = 0;
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, {
      apiKey: KEY, spendEveryMs: 100,
      // The parent grants once, when it first hears the agent is spinning.
      onNotice: (n) => { notices.push(n); if (n && !grantedAt) grantedAt = Date.now(); },
      onSpend: async () => ({ stop: null, grantedAt }),
    });
    expect(res.limit).toBe("spinning");
    expect(notices.map((n) => n?.kind ?? null)).toEqual(["spinning", null, "spinning"]);
    expect(getFinishedSpans().find((x) => x.name === "agent.claude_code")!.events.map((e) => e.name)).toContain("agent.granted");
  }, 60_000);

  test("usage limit (quota): recognized from claude's events, the reset taken from rate_limit_info, the work kept", async () => {
    const s = await setup("[quota] big job");
    const t0 = Date.now();
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    expect(res.limit).toBe("quota");
    // the fake resets an hour out, in epoch seconds
    expect(res.resetAt).toBeGreaterThanOrEqual(Math.floor(t0 / 1000) * 1000 + 3600_000);
    expect(res.resetAt).toBeLessThanOrEqual(Date.now() + 3600_000);
    const msg = (await new Git(s.r.bare).run(["log", "-1", "--format=%B", s.task.branch])).stdout;
    expect(msg).toContain("Capcomd-Stop: quota");
    expect(await s.r.show(s.task.branch, "src/sum.ts")).toContain("a + b");
    expect(getFinishedSpans().find((x) => x.name === "agent.claude_code")!.events.map((e) => e.name)).toContain("agent.quota");
  }, 60_000);

  test("usage limit vs other 429s: only the plan's limit is quota; an API-key 429 that ran out of retries is an error", async () => {
    const { claudeAdapter } = await import("../../src/agents/adapters");
    const r = new Redactor([]);
    const st = () => ({ events: 0, turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, done: false }) as any;
    const a = st();
    claudeAdapter.parse('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1761159600,"utilization":0.9}}', r, a, {} as any);
    expect(a.quotaResetHint).toBeUndefined();
    claudeAdapter.parse('{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1761159600}}', r, a, {} as any);
    // the result alone (no api_error: it is internal) still counts, with the reset from the event
    claudeAdapter.parse(`{"type":"result","subtype":"success","is_error":true,"result":"You’ve hit your weekly limit · resets Oct 25, 3pm (UTC)"}`, r, a, {} as any);
    expect(a.quota).toEqual({ message: expect.stringContaining("weekly limit"), resetAt: 1761159600_000 });
    const b = st();
    claudeAdapter.parse('{"type":"system","subtype":"api_retry","error_status":429,"error":"rate_limit","retry_delay_ms":2000}', r, b, {} as any);
    claudeAdapter.parse('{"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"API Error: Request rejected (429) · rate limited"}]},"error":"rate_limit"}', r, b, {} as any);
    claudeAdapter.parse('{"type":"result","subtype":"success","is_error":true,"result":"API Error: Request rejected (429) · rate limited"}', r, b, {} as any);
    expect(b.quota).toBeUndefined();
  });

  test("supervisor (ADR-019): heartbeats from inside the VM, and a checkpoint of the work pushed while the agent runs", async () => {
    const s = await setup("[steady] steady work", { CAPCOMD_AGENT_CHECKPOINT_MS: "500" });
    const reports: any[] = [];
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, heartbeatMs: 200, onReport: (x) => reports.push(x) });
    expect(res.stopReason).toBe("success");
    expect(reports.filter((x) => x.type === "heartbeat" && x.source === "supervisor").length).toBeGreaterThanOrEqual(3);
    const cps = reports.filter((x) => x.type === "checkpoint");
    expect(cps.length).toBeGreaterThanOrEqual(1);
    expect(cps[0]).toMatchObject({ ref: "refs/capcomd/checkpoints/r1/task-1", reason: "interval", files: 1 });
    // pushed to the remote, holding the work before the final commit existed
    expect(await s.r.sha("refs/capcomd/checkpoints/r1/task-1")).toBe(cps.at(-1).sha);
    expect(await s.r.show(cps[0].sha, "src/sum.ts")).toContain("a + b");
    expect(readFileSync(join(s.W, "run.sh"), "utf8")).toContain("supervisor.mjs");
    const span = getFinishedSpans().find((x) => x.name === "agent.claude_code")!;
    expect(span.attributes["agent.supervised"]).toBe(true);
    expect(span.events.map((e) => e.name)).toContain("agent.checkpoint");
  }, 60_000);

  test("progress the watchdog reads (plugin API §16.4): its files changing between checkpoints, and a foreground command it waits on", async () => {
    // Files: changed every 0.25 s for 5 s, long before its first checkpoint (10 min): said again and again, at most once a
    // heartbeat (fewer when hashing the checkout is slow: a loaded machine).
    const e = await setup("[editing:5] keep editing");
    const reports: SupervisorReport[] = [];
    let at = 0;
    const gaps: number[] = [];
    const res = await runClaudeCode(e.provider, e.id, e.task, e.cfg, { apiKey: KEY, heartbeatMs: 200, onReport: (x) => { if (x.type === "worked") { if (at) gaps.push(Date.now() - at); at = Date.now(); } reports.push(x); } });
    expect(res.stopReason).toBe("success");
    expect(reports.filter((x) => x.type === "checkpoint")).toEqual([]);
    const files = reports.filter((x) => x.type === "worked" && x.files);
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(200);
    expect(JSON.parse(readFileSync(join(e.W, "supervisor.json"), "utf8")).reportTree).toBe("progress");
    // A command: one Bash call running 3 s, no events meanwhile: said with when it started, and not once it ended.
    const c = await setup("[command:3] run the tests");
    const creports: SupervisorReport[] = [];
    const t0 = Date.now();
    const cres = await runClaudeCode(c.provider, c.id, c.task, c.cfg, { apiKey: KEY, heartbeatMs: 200, onReport: (x) => creports.push(x) });
    expect(cres.stopReason).toBe("success");
    const cmds = creports.filter((x): x is Extract<SupervisorReport, { type: "worked" }> => x.type === "worked" && x.commandSince !== null);
    expect(cmds.length).toBeGreaterThanOrEqual(5);
    expect(new Set(cmds.map((x) => x.commandSince)).size).toBe(1);
    expect(cmds[0]!.commandSince!).toBeGreaterThanOrEqual(t0);
    const last = creports.lastIndexOf(cmds.at(-1)!);
    expect(creports.slice(last + 1).filter((x) => x.type === "worked" && x.commandSince !== null)).toEqual([]);
    // A Bash call whose result never came, then its turn ended and the CLI stays open (a next turn): it waits on nothing.
    const l = await setup("[command-lost] [linger] run the tests");
    let ended = false;
    const after: SupervisorReport[] = [];
    const lres = await runClaudeCode(l.provider, l.id, l.task, l.cfg, { apiKey: KEY, heartbeatMs: 200, onEvent: (ev) => { if (ev.type === "result") ended = true; }, onReport: (x) => { if (ended && x.type === "worked") after.push(x); } });
    expect(lres.stopReason).toBe("success");
    expect(ended).toBe(true);
    expect(after.filter((x) => x.type === "worked" && x.commandSince !== null)).toEqual([]);
    // A command whose result came while its turn goes on (more messages, no command): said while it ran, not after.
    const d = await setup("[command-ended] run the tests, then think");
    let done = false;
    const during: SupervisorReport[] = [], later: SupervisorReport[] = [];
    const dres = await runClaudeCode(d.provider, d.id, d.task, d.cfg, { apiKey: KEY, heartbeatMs: 200, onEvent: (ev) => { if (ev.commands?.ended?.includes("c3")) done = true; }, onReport: (x) => { if (x.type === "worked" && x.commandSince !== null) (done ? later : during).push(x); } });
    expect(dres.stopReason).toBe("success");
    expect(done).toBe(true);
    expect(during.length).toBeGreaterThanOrEqual(1);
    expect(later).toEqual([]);
  }, 90_000);

  test("timeout kills the agent process group", async () => {
    const s = await setup("[sleep] hang", { CAPCOMD_AGENT_TIMEOUT_MS: "1500" });
    const t0 = Date.now();
    const err = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY }).catch((e) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect(err.kind).toBe("limit"); // a limit with nothing changed: nothing to keep, not retried
    expect(err.message).toContain("timeout");
    expect(Date.now() - t0).toBeLessThan(40_000);
    const pid = Number(readFileSync(join(s.W, "agent.pid"), "utf8"));
    await Bun.sleep(1500);
    expect(existsSync(`/proc/${pid}`)).toBe(false);
    expect(await s.r.sha(`refs/heads/${s.task.branch}`)).toBeNull();
  }, 60_000);

  test("a limit keeps the work: what the agent changed is pushed with a Capcomd-Stop trailer, and a replay reports the stop", async () => {
    const s = await setup("[wip] long job", { CAPCOMD_AGENT_TIMEOUT_MS: "1500" });
    const res = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    expect(res.limit).toBe("timeout");
    expect(res.sha).toBeTruthy();
    expect(await s.r.sha(`refs/heads/${s.task.branch}`)).toBe(res.sha);
    const msg = (await new Git(s.r.bare).run(["log", "-1", "--format=%B", s.task.branch])).stdout;
    expect(msg).toStartWith("WIP (stopped: timeout) [wip] long job\n");
    expect(msg).toContain("Capcomd-Stop: timeout");
    expect(await s.r.show(s.task.branch, "src/sum.ts")).toContain("a + b");
    // A driver that crashed after this push runs the task again: it reuses the commit and still reports the stop.
    const again = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY });
    expect(again).toMatchObject({ already: true, sha: res.sha, limit: "timeout" });
  }, 60_000);

  test("cancel path: isCancelled stops the agent, nothing is pushed", async () => {
    const s = await setup("[sleep] hang");
    let polls = 0;
    const err = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, isCancelled: async () => ++polls >= 3 }).catch((e) => e);
    expect(err.kind).toBe("cancelled");
    const pid = Number(readFileSync(join(s.W, "agent.pid"), "utf8"));
    await Bun.sleep(1500);
    expect(existsSync(`/proc/${pid}`)).toBe(false);
    expect(await s.r.sha(`refs/heads/${s.task.branch}`)).toBeNull();
    expect(getFinishedSpans().find((x) => x.name === "agent.claude_code")!.events.map((e) => e.name)).toContain("agent.cancelled");
  }, 30_000);

  // The run's cancel destroys the machine: the runner's next command fails before it polls the cancel. Whichever step it
  // is in: its setup (the clone the host sends it, a `git` step) or its CLI's run. The machine goes at a point of the
  // agent's own progress, not after a wall-clock delay, so a slow machine still tests the step it names.
  for (const when of ["during its setup (the clone the host sends it)", "while its CLI runs"] as const) {
    test(`cancelled while its machine is destroyed under it, ${when}: a cancel in its trace, not an error`, async () => {
      const s = await setup("[sleep] hang");
      let gone = false, destroy = false;
      const exec = s.provider.exec.bind(s.provider);
      (s.provider as any).exec = async (...a: Parameters<typeof exec>) => {
        if (gone || destroy) { gone = true; throw new Error(`machine ${s.id} not found`); }
        const res = await exec(...a);
        if (when === "while its CLI runs" && a[1].join(" ").includes("setsid nohup")) destroy = true;
        return res;
      };
      const onSetup = (st: { phase: string }) => { if (when !== "while its CLI runs" && (st.phase === "fetch" || st.phase === "copy")) destroy = true; };
      const err = await runClaudeCode(s.provider, s.id, s.task, s.cfg, { apiKey: KEY, isCancelled: async () => gone, onSetup }).catch((e) => e);
      expect(gone).toBe(true);
      expect(err.kind).toBe("cancelled");
      const span = getFinishedSpans().find((x) => x.name === "agent.claude_code")!;
      expect(span.attributes["agent.error_kind"]).toBe("cancelled");
      expect(span.events.map((e) => e.name)).toContain("agent.cancelled");
      expect(span.status.code).toBe(1);
      await (exec as any)(s.id, ["sh", "-c", `kill $(cat ${s.W}/agent.pid 2>/dev/null) 2>/dev/null; true`], {}).catch(() => {});
    }, 30_000);
  }

  test("no changes and agent errors are typed failures", async () => {
    const n = await setup("[nochange] look around");
    const none = await runClaudeCode(n.provider, n.id, n.task, n.cfg, { apiKey: KEY }).catch((e) => e);
    expect(none.kind).toBe("no_changes");
    // Its final words go with the failure, so its parent reads what it found.
    expect(none.resultText).toBe("fixed sum");
    const f = await setup("[fail] boom");
    expect((await runClaudeCode(f.provider, f.id, f.task, f.cfg, { apiKey: KEY }).catch((e) => e)).kind).toBe("failed");
  });
});

describe("agent config, redaction, credentials, egress", () => {
  test("spend estimate: each message's usage counted once, priced by its model; the final total replaces it", async () => {
    const { claudeAdapter } = await import("../../src/agents/adapters");
    const { claudeCostUsd } = await import("../../src/agents/config");
    const r = new Redactor([]);
    const st: import("../../src/agents/types").AgentRunState = { events: 0, turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, done: false };
    const msg = (id: string, model: string, u: Record<string, number>) => JSON.stringify({ type: "assistant", message: { id, model, usage: u, content: [{ type: "text", text: "x" }] } });
    const u1 = { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: 10_000, output_tokens: 500 };
    claudeAdapter.parse(msg("m1", "claude-opus-5-5", u1), r, st, {} as any);
    claudeAdapter.parse(msg("m1", "claude-opus-5-5", u1), r, st, {} as any); // the same message's next content block
    // opus 5.5: 1000×$4 + 2000×$5 (write 1.25×) + 10000×$0.20 + 500×$20, per Mtok
    expect(st.costUsd).toBeCloseTo((4000 + 10_000 + 2000 + 10_000) / 1e6, 9);
    expect(st.inputTokens).toBe(13_000);
    // Cache reads apart, and the model the CLI reported (on the agent span: the context eval reads both).
    expect([st.cacheReadTokens, st.model]).toEqual([10_000, "claude-opus-5-5"]);
    // A subagent's message (an Explore on haiku) is the session's spend, not its model.
    claudeAdapter.parse(JSON.stringify({ type: "assistant", parent_tool_use_id: "toolu_1", message: { id: "sub1", model: "claude-haiku-5-5", usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: "text", text: "x" }] } }), r, st, {} as any);
    expect(st.model).toBe("claude-opus-5-5");
    claudeAdapter.parse(msg("m2", "claude-haiku-5-5", { input_tokens: 1_000_000, output_tokens: 0 }), r, st, {} as any);
    expect(st.costUsd).toBeCloseTo(0.026 + 0.1, 9);
    expect(claudeCostUsd({ model: "claude-something-new", input: 1e6, cacheWrite: 0, cacheRead: 0, output: 0 })).toBe(5); // unknown: priced high
    claudeAdapter.parse('{"type":"result","subtype":"success","total_cost_usd":0.2,"num_turns":2,"usage":{"input_tokens":5,"cache_read_input_tokens":40}}', r, st, {} as any);
    expect(st.costUsd).toBe(0.2);
    expect([st.inputTokens, st.cacheReadTokens, st.model]).toEqual([45, 40, "claude-haiku-5-5"]);
  });

  test("CAPCOMD_AGENT selects claude-code; default stays fake", () => {
    expect(agentFromEnv({})).toBe("fake");
    expect(agentFromEnv({ CAPCOMD_AGENT: "claude-code" })).toBe("claude-code");
    expect(() => agentFromEnv({ CAPCOMD_AGENT: "gpt" })).toThrow();
    const c = loadAgentConfig({});
    expect(c.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(c.maxTurns).toBeUndefined(); // limits are optional: none unless set
    expect(c.maxBudgetUsd).toBeUndefined();
    expect([c.allowedTools, c.disallowedTools, c.stopIdle, c.stopStuck]).toEqual([undefined, [], false, false]);
    expect(loadAgentConfig({ CAPCOMD_AGENT_MAX_TURNS: "12" }).maxTurns).toBe(12);
    expect(() => loadAgentConfig({ CAPCOMD_AGENT_MAX_BUDGET_USD: "-1" })).toThrow();
  });

  test("egress allowlist is exactly GitHub, Anthropic API and the bootstrap registries", () => {
    expect([...AGENT_EGRESS].sort()).toEqual(["api.anthropic.com", "github.com", "nodejs.org", "registry.npmjs.org"]);
    expect(installScript(loadAgentConfig({}), "/h")).toContain(`@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`);
    expect(installScript(loadAgentConfig({}), "/h")).not.toMatch(/https?:\/\/(?!nodejs\.org)/);
  });

  test("Redactor masks known values and token shapes, deep in objects", () => {
    const r = new Redactor(["supersecretvalue"]);
    expect(r.text("a supersecretvalue b")).toBe(`a ${REDACTED} b`);
    expect(r.text(`key ${KEY}`)).toBe(`key ${REDACTED}`);
    expect(r.text("ghp_abcdefghijklmnopqrstuvwxyz0123")).toBe(REDACTED);
    expect(r.text("https://x-access-token:abc123@github.com/o/r")).toBe(`https://x-access-token:${REDACTED}@github.com/o/r`);
    expect(r.value({ a: [{ b: "supersecretvalue" }], apiKey: "whatever" })).toEqual({ a: [{ b: REDACTED }], apiKey: REDACTED });
    expect(parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"x supersecretvalue"}]}}', r)!.text).toBe(`x ${REDACTED}`);
    expect(parseStreamLine('{"type":"assist', r)).toBeNull();
  });

  test("prompt carries the goal and rules, never secrets", () => {
    const p = buildPrompt({ runId: "r", taskId: "t", epoch: 1, branch: "b", target: "main", repoUrl: "u", goal: "make the failing test pass", conflictFiles: ["a.ts"] });
    expect(p).toContain("make the failing test pass");
    expect(p).toContain("a.ts");
    expect(p).toContain("Do not commit, push");
  });

  test("host git credentials: the GitHub token only for https://github.com, via an inline helper, never in the helper's text", async () => {
    const saved = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "ghs_shortlived0123456789abcdef";
    try {
      const env = await hostCredentialEnv("https://github.com/o/r.git", {});
      expect(env.CAPCOMD_GIT_TOKEN).toBe("ghs_shortlived0123456789abcdef");
      // The helper list for https://github.com is reset, then capcomd's helper (the user's helpers don't get it to store).
      expect(env.GIT_CONFIG_COUNT).toBe("2");
      expect([env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_VALUE_0]).toEqual(["credential.https://github.com.helper", ""]);
      expect(env.GIT_CONFIG_KEY_1).toBe("credential.https://github.com.helper");
      expect(env.GIT_CONFIG_VALUE_1).not.toContain("ghs_");
      expect(env.GIT_CONFIG_VALUE_1).toContain("$CAPCOMD_GIT_TOKEN");
      // No `ext::` (it runs a command), no prompts.
      expect(env.GIT_ALLOW_PROTOCOL).toBe("file:git:http:https:ssh");
      expect(env.GIT_TERMINAL_PROMPT).toBe("0");
      // Another host never gets the GitHub token.
      for (const u of ["https://gitlab.com/o/r.git", "https://github.com.evil.example/o/r", "/srv/git/r.git", "git@github.com:o/r.git"]) {
        const other = await hostCredentialEnv(u, {});
        expect(other.CAPCOMD_GIT_TOKEN).toBeUndefined();
        expect(JSON.stringify(other)).not.toContain("ghs_");
      }
    } finally { if (saved === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = saved; }
  });
});
