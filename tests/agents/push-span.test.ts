// The agent runner's push has its own span (actor.worker.pushBranch): the agent's run is not filed under it.
import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { bareRepo } from "../merge/gitfixture";
import { FakeProvider } from "../../src/providers/fake";
import { runAgent } from "../../src/agents/runner";
import { codexAdapter } from "../../src/agents/adapters";
import { loadAgentConfig, agentEgress } from "../../src/agents/config";
import { getFinishedSpans, resetSpans, type SimpleSpan } from "../../src/utils/tracing-simple";
import { taskBranch } from "../../src/merge/config";

const FAKE = new URL("./fake-codex.sh", import.meta.url).pathname;
beforeEach(() => resetSpans());

test("F5a: actor.worker.pushBranch covers the push alone, inside the agent's span", async () => {
  const r = await bareRepo();
  const workdir = mkdtempSync(join(tmpdir(), "capcomd-push-span-"));
  const provider = new FakeProvider({ hostExec: true });
  const { id } = await provider.ensure({ idemKey: `p-${Math.random()}`, isolated: true, ttlSeconds: 60, egressAllow: agentEgress("codex"), labels: {} });
  await provider.waitReady(id, 1000);
  const cfg = loadAgentConfig({ CAPCOMD_AGENT: "codex", CAPCOMD_AGENT_WORKDIR: workdir, CAPCOMD_AGENT_BIN: FAKE, CAPCOMD_AGENT_POLL_MS: "50", CAPCOMD_CREDENTIALS: "env" });
  const task = { runId: "r-push-span", taskId: "task-1", epoch: 1, branch: taskBranch("r-push-span", "task-1"), target: "main", repoUrl: r.bare, goal: "make the failing test pass" };
  const res = await runAgent(codexAdapter, provider, id, task, cfg, { apiKey: "sk-proj-TESTKEY-0123456789abcdefghijklmnopqrstuvwxyz" });
  expect(res.sha).toMatch(/^[0-9a-f]{40}$/);

  const spans = getFinishedSpans();
  const byId = new Map(spans.map((s) => [s.spanId, s]));
  const under = (s: SimpleSpan, ancestor: SimpleSpan) => { for (let p = s.parentSpanId; p; p = byId.get(p)?.parentSpanId) if (p === ancestor.spanId) return true; return false; };
  const agent = spans.find((s) => s.name === "agent.codex")!;
  const pushes = spans.filter((s) => s.name === "actor.worker.pushBranch");
  expect(pushes).toHaveLength(1);
  const push = pushes[0]!;
  expect(push.parentSpanId).toBe(agent.spanId);
  expect(under(agent, push)).toBe(false);
  // Everything under it is the push: the host's git.push and the sandbox commands that bundle the commit.
  const inside = spans.filter((s) => under(s, push));
  expect(inside.filter((s) => s.name === "git.push")).toHaveLength(1);
  expect(inside.every((s) => s.name === "git.push" || under(s, inside.find((x) => x.name === "git.push")!))).toBe(true);
  // The clone, the install and the agent CLI's commands are outside it.
  expect(spans.some((s) => s.name === "git.clone" && !under(s, push))).toBe(true);
  expect(push.startTime).toBeGreaterThan(agent.startTime);
  expect(push.endTime! - push.startTime).toBeLessThan(agent.endTime! - agent.startTime);
}, 30_000);
