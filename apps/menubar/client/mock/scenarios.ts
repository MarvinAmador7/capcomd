// UI-state mock for design fidelity work: serves a fixed scene (runs, agents, approvals, steps) so the menu bar app can
// be put next to the mockups in apps/menubar/design. Unlike server.ts (the scripted contract fixture the store tests
// use), nothing here drops, resets or replays: every stream sends one snapshot and then heartbeats.
//
//   SCENARIO=panel TOKEN=… bun scenarios.ts /tmp/capcomd-ui.sock
//   swift run CapcomdApp -capcomd.socketPath /tmp/capcomd-ui.sock     (argument domain: nothing is persisted)
//   SETTINGS=mixed …                                                       Settings window routes (settings.ts)
//   SETTINGS=mixed SANDBOXES=machines|stale|empty|unsafe|nores|off …     place details and machines (settings.ts)
//   SETTINGS=mixed SANDBOXES=readonly|envlocked|noconfigure|conflict|owners …   changing settings, capcomd's own machines
//   SETTINGS=mixed SANDBOXES=changed|unavailable|noactions …          deleting machines (409, 503, a phase 2 daemon)
//   PROJECTS=ready|configured|notgit|noorigin|nogh-publish|secrets|taken|notgithub|nogh|apikey|refuse|old …   setting a folder up as a project, starting its repository and publishing it (projects.ts)
//   SCENARIO=goal [GOAL_READY_AFTER=ms GOAL_BASE=dev|none GOAL_SOURCE=github|git GOAL_GITHUB=yes|no|nologin]   goal branches (goal.ts):
//     run-gb01 working → ready with landed and not-landed work, run-gl01 stopped (its planner failed); the setup's branches
//     route, POST /v1/runs base/goalBranch refusals, Open PR and Keep branch. Start the app with -capcomd.startRepo /src/app
//     for the composer's goal branch row.
//   LIVE_STARTS=1 …   a run started with POST /v1/runs comes alive (the desktop's new project column): run.created, its
//     planner spawned and started with the goal as its first message, a reply on its thread, then a lead and two workers
//     a few seconds apart (LIVE_SPAWN_MS, default 2500).
//   SCENARIO=proposal   profile proposals (proposals.ts): the planner proposed load-checker, its worker deployer (more than
//     it has, in amber); Create answers with where it went, Decline with the note; a name "taken" is refused.
//   TITLES=1 …   agent titles (capability agents.title): every agent has one (the scenes' own, else derived from its task or
//     its key, as the daemon does), agent.spawned carries it, PUT/DELETE …/agents/{agentId}/title rename it (agent.titled on
//     the run streams a moment later; the person's sticks), and the planner of the first run renames a worker every
//     TITLE_EVERY_MS (default 20000) while it runs, under the person's title once they set one.
//
// Scenes: card-running | card-ask | card-stopped | card-finished | card-long | cards (the Active card, design/active-card),
// panel (tree-card-v3.png), finished (no active work: done/failed/stopped rows), run (view-activity/view-trace/drill-a2-*:
// trace spans, transcript, files and pause/resume/cancel for run-mk32). The daemon snapshot carries agents and their agent.spawned envelopes too, so the
// store's rebuild picks up repo/key (scope chips, suffixes) without a run stream; lifecycle feeds re-send the same
// state per run. Folders ride in `Agent.workspace` / `agent.spawned.data.workspace` (harness #46).
// The lead (agt-ld01) has a structured thread (threads.ts; THREAD=golden swaps in the daemon's golden session), and a
// steer to it gets a live reply on connections that asked for ?thread=1.
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { ThreadStore, goldenThread, leadThread, withDiff } from "./threads";
import { settingsCaps, settingsRoute, settingsRunOptions, settingsScene } from "./settings";
import { projectsCaps, projectsRoute, projectsRunOptionsRefusal, projectsScene } from "./projects";
import { runTitle } from "../../../../src/api/run-title";
import { applyTitle, derivedTitle, normalizeTitle, shownTitle, type TitleState } from "../../../../src/primitives/agent-title";
import { proposalCaps, proposalDecision, proposalItem, proposalSubject } from "./proposals";
import { clampGoal, goalCaps, goalCreateRefusal, goalRoute, goalSummary, ledgerGoal, type GoalSpec } from "./goal";

const sock = process.argv[2] ?? process.env.SOCK ?? "/tmp/capcomd-ui.sock";
const TOKEN = process.env.TOKEN ?? "test-token";
const SCENARIO = process.env.SCENARIO ?? "panel";
// SETTINGS=mixed|fresh|building|failed|ready|old (settings.ts): the Settings window's routes and the run-options that
// agree with them, with their capabilities added to CAPS.
const SETTINGS = process.env.SETTINGS ? settingsScene(process.env.SETTINGS) : null;
// PROJECTS=<scene> (projects.ts): project setup from the app, with its capability.
const PROJECTS = process.env.PROJECTS ? projectsScene(process.env.PROJECTS) : null;
const NOW = Date.now(), min = 60_000, iso = (ms: number) => new Date(ms).toISOString();

type AgentSpec = { id: string; parent?: string; profile: string; provider?: "claude" | "codex"; status: string; repo?: string; key?: string; activity?: string; kind?: string; task?: string; ago: number;
  /** Agent.result (cost, a usage limit, an error, verification, merge): what the Active card reads (design/active-card). */
  result?: Record<string, unknown> };
type ApprovalSpec = { id: string; agentId: string; question: string; ref: string; target: string;
  /** A proposed profile (kind profile): its subject.proposal, with or without powers beyond its proposer. */
  proposal?: { questionId: string; powers: boolean };
  /** subject.files / filesTotal / added / removed (a parked merge's diff), and how long ago it was asked. */
  files?: Array<{ path: string; status: string; added: number | null; removed: number | null }>; askedAgo?: number };
type SpanSpec = { id: string; parent?: string; name: string; from: number; took: number; error?: boolean; attrs?: Record<string, unknown> };   // from/took: seconds after the run started
type FileSpec = { path: string; status: string; added: number | null; removed: number | null; agentId: string };
type RunSpec = { id: string; projectId: string; goal: string; state: string; startedAgo: number; lastAgo: number; agents: AgentSpec[]; approvals?: ApprovalSpec[];
  spans?: SpanSpec[]; transcript?: Record<string, string[]>; files?: FileSpec[];
  /** Run.goalBranch and GET …/goal (goal.ts). */
  goalSpec?: GoalSpec };

const scenes: Record<string, RunSpec[]> = {
  // ProfilePropose.dc.html: the planner proposed load-checker (its card in its own thread), its worker deployer.
  proposal: [
    { id: "run-pp01", projectId: "prj-capcomd", goal: "Rate limit the public API per key", state: "running", startedAgo: 12 * min, lastAgo: 0.5 * min,
      agents: [
        { id: "agt-pp-pl", profile: "planner", status: "done", repo: "capcomd", task: "Rate limit the public API per key", ago: 12 * min },
        { id: "agt-pp-w1", parent: "agt-pp-pl", profile: "worker", status: "done", repo: "capcomd", key: "task-deploy", task: "Ship the limiter to staging", ago: 8 * min },
      ],
      approvals: [
        { id: "apr-pp1", agentId: "agt-pp-pl", question: "Create profile load-checker?", ref: "", target: "", proposal: { questionId: "prp-1", powers: false }, askedAgo: 3 * min },
        { id: "apr-pp2", agentId: "agt-pp-w1", question: "Create profile deployer?", ref: "", target: "", proposal: { questionId: "prp-2", powers: true }, askedAgo: 2 * min },
      ] },
  ],
  // tree-card-v3.png: approval-tinted card with a nested tree, a quiet running card, one finished project.
  panel: [
    { id: "run-mk32", projectId: "prj-matchkey", goal: "Migrate matchkey to v3.2", state: "running", startedAgo: 6.25 * min, lastAgo: 0.1 * min,
      agents: [
        { id: "agt-pl01", profile: "planner", status: "running", ago: 6.2 * min },
        { id: "agt-wk01", parent: "agt-pl01", profile: "worker", status: "done", repo: "matchkey", key: "task-7a10", ago: 6 * min },
        { id: "agt-ld01", parent: "agt-pl01", profile: "lead", status: "running", repo: "ids/v1", key: "task-1b2c", activity: "Reading 4 files", ago: 5.5 * min },
        { id: "agt-wk02", parent: "agt-ld01", profile: "worker", status: "running", repo: "ids/v1", key: "task-d3ce", activity: "Writing parquet shards to R2", ago: 5 * min },
        { id: "agt-wk04", parent: "agt-wk02", profile: "worker", status: "done", repo: "ids/v1", key: "task-90ab", ago: 4 * min },
        { id: "agt-wk03", parent: "agt-ld01", profile: "worker", status: "running", repo: "ids/v1", key: "task-4423", ago: 4.5 * min },
        { id: "agt-cr01", parent: "agt-pl01", profile: "critic", status: "pending", repo: "addriva", key: "task-c0de", ago: 4.4 * min },
      ],
      approvals: [{ id: "apr-mk1", agentId: "agt-wk03", question: "Merge backfill into main?", ref: "fix/backfill", target: "main" }] },
    { id: "run-pr01", projectId: "prj-billing", goal: "Fix proration rounding in billing", state: "running", startedAgo: 2 * min, lastAgo: 0.5 * min,
      agents: [{ id: "agt-pl02", profile: "planner", status: "running", repo: "relay", activity: "Reading the proration module", ago: 2 * min }] },
    { id: "run-av01", projectId: "prj-addriva", goal: "Launch Addriva Verify docs", state: "completed", startedAgo: 30 * min, lastAgo: 26 * min,
      agents: [
        { id: "agt-pl03", profile: "planner", status: "done", repo: "addriva", ago: 30 * min },
        { id: "agt-wk05", parent: "agt-pl03", profile: "worker", status: "done", repo: "relay", key: "task-5e11", ago: 29 * min },
        { id: "agt-wk06", parent: "agt-pl03", profile: "worker", status: "done", repo: "docs", key: "task-6f22", ago: 29 * min },
      ] },
    // An earlier run of the matchkey project that finished: it must not appear in the card (finished runs leave it).
    { id: "run-mk31", projectId: "prj-matchkey", goal: "Migrate matchkey to v3.2", state: "completed", startedAgo: 120 * min, lastAgo: 100 * min,
      agents: [{ id: "agt-pl00", profile: "planner", status: "done", repo: "matchkey", ago: 120 * min }] },
  ],
  // view-activity / view-trace / drill-a2-*: one run seen from its drill-down.
  run: [
    { id: "run-mk32", projectId: "prj-matchkey", goal: "Migrate matchkey to v3.2", state: "running", startedAgo: 6.25 * min, lastAgo: 0.05 * min,
      agents: [
        { id: "agt-pl01", profile: "planner", status: "done", repo: "matchkey", activity: "Planned the work", kind: "plan", ago: 6 * min },
        { id: "agt-wk01", parent: "agt-pl01", profile: "worker", status: "done", repo: "ids/v1", key: "task-7a10", activity: "Read 4 files", kind: "read", ago: 5.8 * min },
        { id: "agt-ld01", parent: "agt-pl01", profile: "lead", status: "done", repo: "ids/v1", key: "task-1b2c", activity: "Started 2 sub-agents", kind: "spawn", ago: 5 * min },
        { id: "agt-wk02", parent: "agt-ld01", profile: "worker", status: "failed", repo: "ids/v1", key: "task-d3ce", activity: "Ran the tests", kind: "test", ago: 3 * min },
        { id: "agt-wk03", parent: "agt-ld01", profile: "worker", status: "running", repo: "ids/v1", key: "task-4423", activity: "Editing 3 files", kind: "edit", ago: 2 * min },
        { id: "agt-cr01", parent: "agt-pl01", profile: "critic", status: "pending", repo: "addriva", key: "task-c0de", task: "Validate row counts", ago: 1.5 * min },
        { id: "agt-cr02", parent: "agt-pl01", profile: "critic", status: "pending", repo: "matchkey", key: "task-c0df", task: "Commit to matchkey", ago: 1.4 * min },
      ],
      spans: [
        { id: "s1", name: "sandbox.ensure", from: 2, took: 6, attrs: { "sandbox.provider": "boxd" } },
        { id: "s1a", parent: "s1", name: "sandbox.waitReady", from: 3, took: 4 },
        { id: "s1b", parent: "s1", name: "actor.scope.kvGet", from: 4, took: 1 },
        { id: "s2", name: "agent.claude_code", from: 9, took: 33, attrs: { "agent.kind": "claude" } },
        { id: "s3", name: "transition.task", from: 40, took: 1 },
        { id: "s4", name: "agent.claude_code", from: 60, took: 62 },
        { id: "s5", name: "agent.claude_code", from: 130, took: 9, error: true, attrs: { "agent.error_kind": "timeout" } },
        { id: "s6", name: "agent.claude_code", from: 140, took: 12 },
        { id: "s7", name: "git.push", from: 160, took: 4, attrs: { "git.operation": "push", "git.ref": "fix/backfill" } },
        { id: "s8", name: "agent.claude_code", from: 180, took: 108 },
      ],
      transcript: { "agt-wk03": [
        "reading ids/v1/schema.json", "shard 116/256 ok  412k rows", "shard 117/256 ok  409k rows", "shard 118/256 ok  415k rows",
        "writing shard 119 \u2192 r2://matchkey/v3.2/part-0119.parquet" ] },
      files: [
        { path: "matchkey/v3.2/schema.json", status: "modified", added: 42, removed: 0, agentId: "agt-wk03" },
        { path: "ids/v1/join_addriva_id.sql", status: "modified", added: 18, removed: 3, agentId: "agt-wk03" },
        { path: "addriva/src/matchkey.ts", status: "modified", added: 7, removed: 7, agentId: "agt-wk02" },
      ] },
  ],
  // Nothing active: finished, failed and stopped projects as one-line rows (newest first, at most three).
  finished: [
    { id: "run-f1", projectId: "prj-f1", goal: "Launch Addriva Verify docs", state: "completed", startedAgo: 30 * min, lastAgo: 26 * min,
      agents: [{ id: "agt-f1", profile: "planner", status: "done", repo: "addriva", ago: 30 * min },
               { id: "agt-f2", parent: "agt-f1", profile: "worker", status: "done", repo: "docs", key: "task-a1b2", ago: 29 * min }] },
    { id: "run-f2", projectId: "prj-f2", goal: "Fix proration rounding in billing", state: "failed", startedAgo: 15 * min, lastAgo: 3 * min,
      agents: [{ id: "agt-f3", profile: "planner", status: "failed", repo: "relay", ago: 15 * min }] },
    { id: "run-f3", projectId: "prj-f3", goal: "Bump the docker base image", state: "cancelled", startedAgo: 9 * min, lastAgo: 8.5 * min,
      agents: [{ id: "agt-f4", profile: "planner", status: "cancelled", ago: 9 * min }] },
    { id: "run-f4", projectId: "prj-f4", goal: "An older project past the three-row cap", state: "completed", startedAgo: 300 * min, lastAgo: 290 * min,
      agents: [{ id: "agt-f5", profile: "planner", status: "done", ago: 300 * min }] },
  ],
};
// Active card, direction B (design/active-card): one scene per board state, and `cards` with all of them for the store's
// live-mock test. CARD scenes: card-running (three runs folded), card-ask (the screenshot case: worker asks to merge
// with its files), card-stopped (a usage-limit pause and a failed worker), card-finished (a merged run's outcome with
// files, checks and cost), card-long (ten agents).
const GOAL1 = "Add a clamp(x, lo, hi) function to src/math.ts with a bun test for it in src/math.test.ts";
const clampFiles = [{ path: "src/math.test.ts", status: "added", added: 13, removed: 0 }, { path: "src/math.ts", status: "modified", added: 11, removed: 0 }];
const clamp = (state: "running" | "ask" | "paused" | "done"): RunSpec => ({
  id: "run-cl01", projectId: "prj-e2e", goal: GOAL1, state: state === "done" ? "completed" : "running", startedAgo: state === "paused" ? 9.8 * min : state === "done" ? 7 * min : 4.2 * min, lastAgo: state === "done" ? 0.8 * min : 0.05 * min,
  agents: [
    { id: "agt-cl-pl", profile: "planner", provider: "claude", status: state === "paused" ? "paused" : state === "done" ? "done" : "running", repo: "capcomd-e2e-20261027", activity: state === "done" ? "Merged 1 branch" : "Waiting on 2 agents", kind: "spawn", ago: 4 * min,
      result: state === "paused" ? { limit: "quota", resetAt: NOW + 38 * min, costUsd: 0 } : state === "done" ? { summary: "clamp added with tests", costUsd: 0.12 } : undefined },
    { id: "agt-cl-wk", parent: "agt-cl-pl", profile: "worker", provider: "claude", status: state === "running" ? "running" : "done", repo: "capcomd-e2e-20261027", key: "task-clamp",
      activity: state === "running" ? "Editing 2 files" : "Edited 2 files", kind: "edit", ago: 0.1 * min,
      result: state === "running" ? undefined : { summary: "added clamp and its test", costUsd: 0.21, verification: { id: "vfy-1", pass: true, checks: { passed: true, status: "verified" } },
        ...(state === "done" ? { merge: { id: "mrg-1", target: "main", state: "merged", sha: "9f2c1e0" } } : {}) } },
    { id: "agt-cl-rv", parent: "agt-cl-pl", profile: "critic", provider: "claude", status: state === "paused" ? "paused" : state === "done" ? "done" : "pending", ago: 3.9 * min,
      result: state === "paused" ? { limit: "quota", resetAt: NOW + 38 * min } : state === "done" ? { summary: "looks right", costUsd: 0.08 } : undefined },
  ],
  approvals: state === "ask" ? [{ id: "apr-cl1", agentId: "agt-cl-wk", question: "Merge this agent's work into main?", ref: "capcomd/run-cl01/agt-cl-wk", target: "main", files: clampFiles, askedAgo: 0.3 * min }] : [],
  files: state === "done" ? clampFiles.map((f) => ({ ...f, agentId: "agt-cl-wk" })) : undefined,
});
const proration = (state: "running" | "failed"): RunSpec => ({
  id: "run-pr02", projectId: "prj-billing2", goal: "Fix proration rounding in billing", state: "running", startedAgo: state === "failed" ? 7.3 * min : 2.1 * min, lastAgo: 0.2 * min,
  agents: [
    { id: "agt-pr-pl", profile: "planner", provider: "claude", status: "running", repo: "relay", activity: "Splitting the work across relay and addriva", kind: "plan", ago: 2 * min },
    { id: "agt-pr-w1", parent: "agt-pr-pl", profile: "worker", provider: "codex", status: state === "failed" ? "failed" : "running", repo: "relay", key: "task-prorate", activity: state === "failed" ? "Ran the tests" : "Reading the proration module", kind: "test", ago: 1.5 * min,
      result: state === "failed" ? { error: "bun test exited 1", costUsd: 0.09, verification: { id: "vfy-2", pass: false, checks: { passed: false, status: "failed", reason: "tests failed (exit 1)", excerpt: "(fail) rounds half up\nExpected: 10.33\nReceived: 10.34" } } } : undefined },
    { id: "agt-pr-w2", parent: "agt-pr-pl", profile: "worker", provider: "codex", status: state === "failed" ? "done" : "pending", repo: "addriva", key: "task-ledger", ago: 1.4 * min },
  ],
});
const matchkey = (): RunSpec => ({
  id: "run-mk40", projectId: "prj-matchkey2", goal: "Migrate matchkey to v3.2", state: "running", startedAgo: 18.7 * min, lastAgo: 0.05 * min,
  agents: [
    { id: "agt-m-pl", profile: "planner", status: "running", activity: "Waiting on 3 agents", kind: "spawn", ago: 18 * min },
    { id: "agt-m-w1", parent: "agt-m-pl", profile: "worker", status: "done", repo: "matchkey", key: "task-7a10", ago: 17 * min },
    { id: "agt-m-l1", parent: "agt-m-pl", profile: "lead", status: "running", repo: "ids/v1", key: "task-1b2c", activity: "Reviewing 3 workers", kind: "spawn", ago: 16 * min },
    { id: "agt-m-w2", parent: "agt-m-l1", profile: "worker", status: "running", repo: "ids/v1", key: "task-d3ce", activity: "Editing keys.ts", kind: "edit", ago: 0.02 * min },
    { id: "agt-m-w3", parent: "agt-m-l1", profile: "worker", status: "done", repo: "ids/v1", key: "task-4423", ago: 12 * min },
    { id: "agt-m-w4", parent: "agt-m-l1", profile: "worker", status: "pending", repo: "ids/v1", key: "task-9b1f", ago: 11 * min },
    { id: "agt-m-l2", parent: "agt-m-pl", profile: "lead", status: "running", repo: "addriva", key: "task-2c3d", activity: "Waiting on 2 agents", kind: "spawn", ago: 15 * min },
    { id: "agt-m-w5", parent: "agt-m-l2", profile: "worker", provider: "codex", status: "running", repo: "addriva", key: "task-61ac", activity: "Reading api/schema.ts", kind: "read", ago: 0.5 * min },
    { id: "agt-m-w6", parent: "agt-m-l2", profile: "worker", status: "pending", repo: "addriva", key: "task-0e7d", ago: 10 * min },
    { id: "agt-m-cr", parent: "agt-m-pl", profile: "critic", provider: "codex", status: "pending", repo: "addriva", key: "task-c0de", ago: 9 * min },
  ],
});
const older = (): RunSpec => ({ id: "run-av02", projectId: "prj-addriva2", goal: "Launch Addriva Verify docs", state: "completed", startedAgo: 40 * min, lastAgo: 36 * min,
  agents: [{ id: "agt-av-pl", profile: "planner", status: "done", repo: "addriva", ago: 40 * min }] });
scenes["card-running"] = [clamp("running"), proration("running"), matchkey(), older()];
scenes["card-ask"] = [clamp("ask"), proration("running")];
scenes["card-stopped"] = [clamp("paused"), proration("failed")];
scenes["card-finished"] = [proration("running"), clamp("done"), older()];
scenes["card-long"] = [matchkey()];
scenes["cards"] = [{ ...clamp("ask") }, proration("failed"), { ...matchkey() }, { ...clamp("paused"), id: "run-cl02", projectId: "prj-e2e2",
  agents: clamp("paused").agents.map((a) => ({ ...a, id: a.id.replace("cl-", "cl2-"), parent: a.parent?.replace("cl-", "cl2-") })) },
  { ...clamp("done"), id: "run-cl03", projectId: "prj-e2e3", goal: "Ship the clamp helper",
    agents: clamp("done").agents.map((a) => ({ ...a, id: a.id.replace("cl-", "cl3-"), parent: a.parent?.replace("cl-", "cl3-") })),
    files: clampFiles.map((f) => ({ ...f, agentId: "agt-cl3-wk" })) }];
// Goal branches (goal.ts): one run working toward its ready card, one whose planner failed after landing some work.
scenes["goal"] = (() => {
  const g = clampGoal(), working = g.state === "working";
  return [
    { id: "run-gb01", projectId: "prj-clamp", goal: "Add a clamp helper and its tests", state: working ? "running" : "completed", startedAgo: 6 * min, lastAgo: working ? 0.05 * min : 0.2 * min,
      agents: [
        { id: "agt-gb-pl", profile: "planner", provider: "claude", status: working ? "running" : "done", repo: "app", activity: working ? "Reviewing 3 workers" : "Wrote the summary", kind: "spawn", ago: 6 * min,
          result: working ? undefined : { summary: g.summary } },
        { id: "agt-gb-w1", parent: "agt-gb-pl", profile: "worker", provider: "claude", status: "done", repo: "app", key: "task-clamp", activity: "Edited src/math.ts", kind: "edit", ago: 4 * min },
        { id: "agt-gb-w2", parent: "agt-gb-pl", profile: "worker", provider: "codex", status: "done", repo: "app", key: "task-tests", activity: "Ran bun test", kind: "test", ago: 3.5 * min },
        { id: "agt-gb-w3", parent: "agt-gb-pl", profile: "worker", provider: "codex", status: "done", repo: "app", key: "task-docs", activity: "Ran markdownlint", kind: "test", ago: 3 * min },
      ], goalSpec: g },
    { id: "run-gl01", projectId: "prj-ledger", goal: "Migrate the ledger to v2", state: "failed", startedAgo: 40 * min, lastAgo: 12 * min,
      agents: [
        { id: "agt-gl-pl", profile: "planner", provider: "claude", status: "failed", repo: "ledger", ago: 40 * min, result: { error: "usage limit reached" } },
        { id: "agt-gl-w1", parent: "agt-gl-pl", profile: "worker", provider: "codex", status: "done", repo: "ledger", key: "task-schema", ago: 38 * min },
        { id: "agt-gl-w2", parent: "agt-gl-pl", profile: "worker", provider: "claude", status: "failed", repo: "ledger", key: "task-backfill", ago: 30 * min, result: { error: "usage limit reached (resets 18:40)" } },
        { id: "agt-gl-w3", parent: "agt-gl-pl", profile: "worker", provider: "codex", status: "cancelled", repo: "ledger", key: "task-readers", ago: 20 * min },
      ], goalSpec: ledgerGoal() },
  ] as RunSpec[];
})();
const runs = scenes[SCENARIO];
if (!runs) { console.error(`unknown SCENARIO ${SCENARIO}; one of ${Object.keys(scenes).join(", ")}`); process.exit(2); }

// TITLES=1: what each agent would have named its tab (agents.title). The scenes' agents by id; any other is derived from
// its task, else its key ("task-clamp" → "clamp").
const TITLES = process.env.TITLES === "1";
const SCENE_TITLES: Record<string, [string, "self" | "parent" | "derived"]> = {
  "agt-pl01": ["plan matchkey v3.2", "self"], "agt-wk01": ["matchkey keys", "self"], "agt-ld01": ["ids backfill", "self"],
  "agt-wk02": ["parquet shards to r2", "self"], "agt-wk04": ["shard retries", "parent"], "agt-wk03": ["ids v1 readers", "self"],
  "agt-cr01": ["row count checks", "parent"], "agt-cr02": ["matchkey commit", "parent"],
  "agt-m-pl": ["plan matchkey v3.2", "self"], "agt-m-w1": ["matchkey keys", "self"], "agt-m-l1": ["ids backfill", "self"],
  "agt-m-w2": ["keys refactor", "self"], "agt-m-w3": ["key normalizer", "self"], "agt-m-w4": ["shard retries", "parent"],
  "agt-m-l2": ["addriva api", "self"], "agt-m-w5": ["schema readers", "self"], "agt-m-w6": ["api docs", "parent"], "agt-m-cr": ["row count checks", "parent"],
  "agt-gb-pl": ["plan clamp helper", "self"], "agt-gb-w1": ["clamp helper", "self"], "agt-gb-w2": ["clamp tests", "self"], "agt-gb-w3": ["clamp docs", "parent"],
  "agt-pl02": ["proration rounding", "self"], "agt-pr-pl": ["proration plan", "self"], "agt-pr-w1": ["proration rounding", "self"], "agt-pr-w2": ["ledger totals", "parent"],
};
/** Each agent's title state, as the daemon keeps it (TITLES=1). */
const titleStates = new Map<string, TitleState>();
/** What its title is derived from: its task, else its key. */
const taskText = (a: AgentSpec) => a.task ?? a.key?.replace(/^task-/, "").replace(/-/g, " ") ?? null;
const titleOf = (a: AgentSpec): { title: string | null; titleSource: string | null } =>
  TITLES ? shownTitle(titleStates.get(a.id), taskText(a)) : { title: null, titleSource: null };
for (const r of runs) for (const a of r.agents) {
  const s = SCENE_TITLES[a.id];
  if (TITLES && s && s[1] !== "derived") titleStates.set(a.id, { agent: { title: s[0], by: s[1], setBy: s[1] === "self" ? a.id : a.parent ?? "driver", at: NOW - a.ago } });
}

// Envelopes in seq order across all runs (run.created, agent.spawned, approval.requested).
/** Which AI an agent runs on (Agent.provider / agent.spawned agent.provider): workers on Codex, the rest on Claude, a mixed team. */
const providerOf = (a: { profile: string; provider?: string }) => a.provider ?? (a.profile === "worker" ? "codex" : "claude");
const specOf = (a: { profile: string; provider?: string }) => {
  const provider = providerOf(a);
  return { provider, kind: provider === "claude" ? "claude-code" : "codex", model: provider === "claude" ? "claude-opus-5-5" : "gpt-5-codex" };
};
let seq = 0;
const envelopes: any[] = [];
const env = (r: RunSpec, type: string, entity: string, agentId: string | null, ms: number, data: any) =>
  envelopes.push({ v: 1, id: `evt_${++seq}`, scope: r.id, seq, entity, entitySeq: 1, type, typeVersion: 1, durability: "durable",
    ts: iso(ms), epochMs: ms, projectId: r.projectId, runId: r.id, agentId, data });
for (const r of runs) {
  env(r, "run.created", r.id, null, NOW - r.startedAgo, { runId: r.id, budget: {}, label: null, goal: r.goal });
  for (const a of r.agents) env(r, "agent.spawned", a.id, a.id, NOW - a.ago, { parent: a.parent ?? null, depth: depthOf(r, a), profile: a.profile,
    budget: {}, limits: {}, agent: specOf(a), task: a.task ?? null, key: a.key ?? null, operator: false, workspace: workspaceOf(a),
    ...(TITLES && titleOf(a).title ? titleOf(a) : {}) });
  for (const p of r.approvals ?? []) env(r, "approval.requested", p.id, p.agentId, NOW - (p.askedAgo ?? r.lastAgo), { approvalId: p.id, kind: p.proposal ? "profile" : "merge", question: p.question,
    requestedBy: { agentId: p.agentId, runId: r.id }, subject: subjectOf(p), expiresAt: null });
  env(r, "run.started", r.id, null, NOW - r.lastAgo, { cause: "started" });   // bumps lastEventMs to the run's recency
  const end = { completed: "run.completed", failed: "run.failed", cancelled: "run.cancelled" }[r.state];
  if (end) env(r, end, r.id, null, NOW - r.lastAgo, { cause: r.state });
}
/** harness #46 Agent.workspace: a folder like "ids/v1" is a sub-path of its repo; "matchkey" is a repo of its own. */
function workspaceOf(a: AgentSpec) {
  if (!a.repo) return null;
  const [repo, ...rest] = a.repo.split("/");
  return { repo: `/src/${repo}`, path: rest.length ? a.repo : null, label: a.repo };
}
/** A merge approval's subject: target and ref, plus the parked merge's diff when the scene has one. */
function subjectOf(p: ApprovalSpec): Record<string, unknown> {
  if (p.proposal) return { questionId: p.proposal.questionId, proposal: proposalSubject(p.proposal.powers) };
  if (!p.files) return { ref: p.ref, target: p.target };
  return { ref: p.ref, target: p.target, files: p.files, filesTotal: p.files.length,
    added: p.files.reduce((n, f) => n + (f.added ?? 0), 0), removed: p.files.reduce((n, f) => n + (f.removed ?? 0), 0) };
}
function depthOf(r: RunSpec, a: AgentSpec): number { let d = 0, p = a.parent; while (p) { d++; p = r.agents.find(x => x.id === p)?.parent; } return d; }
const HEAD = seq;

const runBody = (r: RunSpec) => ({ id: r.id, projectId: r.projectId, label: null, state: r.state, goal: r.goal, ...runTitle({ label: null, goal: r.goal }), repo: null, createdAt: iso(NOW - r.startedAgo),
  ...(r.goalSpec ? { goalBranch: goalSummary(r.goalSpec) } : {}) });
const agentBody = (r: RunSpec, a: AgentSpec) => ({ id: a.id, runId: r.id, parent: a.parent ?? null, depth: depthOf(r, a), profile: a.profile, status: a.status,
  text: `Agent ${a.id} is now ${a.status}.`, activity: a.activity ? { text: a.activity, kind: a.kind ?? "read", at: iso(NOW - a.ago) } : null,
  task: a.task ?? null, taskAttachment: null, result: a.result ?? null, workspace: workspaceOf(a), updatedAt: iso(NOW - a.ago),
  provider: providerOf(a), model: specOf(a).model, ...(TITLES ? titleOf(a) : {}) });
const approvalBody = (r: RunSpec, p: ApprovalSpec) => ({ approvalId: p.id, kind: p.proposal ? "profile" : "merge", status: decided.has(p.id) ? decided.get(p.id).status : "pending",
  question: p.question, requestedBy: { agentId: p.agentId, runId: r.id }, subject: subjectOf(p), expiresAt: null, requestedAt: iso(NOW - (p.askedAgo ?? r.lastAgo)) });
const decided = new Map<string, any>();

// Agent threads: the lead's, plus the steer that opens it (snapshot.threads).
const threads = new ThreadStore(), leadRun = runs.find(r => r.agents.some(a => a.id === "agt-ld01")), T0 = NOW - 5 * min;
// Proposals: the item of kind profile in the asker's thread and (a worker's) in the root's.
for (const r of runs) for (const p of r.approvals ?? []) {
  if (!p.proposal) continue;
  const asker = r.agents.find(a => a.id === p.agentId)!, root = r.agents.find(a => !a.parent)!, name = proposalSubject(p.proposal.powers).name, at = NOW - (p.askedAgo ?? r.lastAgo);
  threads.write(asker.id, proposalItem(asker.id, asker.id, p.proposal.questionId, name, at) as any);
  if (root.id !== asker.id) threads.write(root.id, proposalItem(root.id, asker.id, p.proposal.questionId, name, at) as any);
}
if (leadRun) for (const d of process.env.THREAD === "golden" ? goldenThread() : withDiff(leadThread(T0))) threads.write("agt-ld01", d);
const steers: Array<{ seq: number; from: string; to: string; at: string; text: string; attachment: null }> = leadRun ? [{ seq: 1, from: "operator", to: "agt-ld01", at: iso(T0), text: "Skip shards above 200 and keep it on the staging bucket.", attachment: null }] : [];
// A 1×1 png for attachment media.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

const sse = (id: number | null, event: string, data: unknown) => (id !== null ? `id: ${id}\n` : "") + `event: ${event}\n` + `data: ${JSON.stringify(data)}\n\n`;
/** A full snapshot of `rs`, ending at HEAD. */
const snapshot = (rs: RunSpec[]) =>
  sse(null, "stream.reset", { snapshotSeq: HEAD, reason: "compacted" })
  + rs.map(r => sse(null, "snapshot.run", { run: runBody(r) })).join("")
  + sse(null, "snapshot.agents", { agents: rs.flatMap(r => r.agents.map(a => agentBody(r, a))) })
  + sse(null, "snapshot.approvals", { approvals: rs.flatMap(r => (r.approvals ?? []).map(p => approvalBody(r, p))) })
  + sse(null, "snapshot.steps", { steps: envelopes.filter(e => rs.some(r => r.id === e.runId)) })
  + sse(null, "snapshot.threads", { messages: steers.filter(m => rs.some(r => r.agents.some(a => a.id === m.to))) })
  + sse(HEAD, "snapshot.end", { snapshotSeq: HEAD });

const err = (status: number, code: string, message: string) => Response.json({ code, message }, { status });
// Open run streams, so a POST can confirm itself with a live event.
const live = new Map<string, Set<ReadableStreamDefaultController>>();
let msgSeq = steers.length;   // message seqs continue after the snapshot's
const broadcast = (scope: string, e: any) => {
  for (const c of live.get(scope) ?? []) { try { c.enqueue(new TextEncoder().encode(sse(e.seq, e.type, e))); } catch { /* closed */ } }
};
// Connections that asked for ?thread=1, per scope: agent.thread_item_changed frames (ephemeral: no SSE id).
const liveThread = new Map<string, Set<ReadableStreamDefaultController>>();
const threadWrite = (run: RunSpec, agentId: string, d: any) => {
  const item = threads.write(agentId, d), ms = Date.now();
  const e = { v: 1, id: `evt_thr_${item.seq}`, scope: run.id, seq: HEAD, entity: agentId, entitySeq: 0, type: "agent.thread_item_changed", typeVersion: 1,
    durability: "ephemeral", ts: iso(ms), epochMs: ms, projectId: run.projectId, runId: run.id, agentId, data: { agentId, item } };
  for (const c of liveThread.get(run.id) ?? []) { try { c.enqueue(new TextEncoder().encode(sse(null, e.type, e))); } catch { /* closed */ } }
};
// Goal branches: the runs that have one, and their events on the daemon and run streams (seqs past everything else).
const goals = new Map(runs.filter((r) => r.goalSpec).map((r) => [r.id, { goal: r.goal, spec: r.goalSpec! }]));
let goalSeq = HEAD + 30_000;
const emitGoal = (runId: string, type: string, data: Record<string, unknown>, agentId: string | null = null) => {
  const r = runs.find((x) => x.id === runId)!, ms = Date.now();
  const e = { v: 1, id: `evt_goal_${++goalSeq}`, scope: runId, seq: goalSeq, entity: agentId ?? runId, entitySeq: 1, type, typeVersion: 1, durability: "durable", ts: iso(ms), epochMs: ms,
    projectId: r.projectId, runId, agentId, data };
  broadcast("daemon", e); broadcast(runId, e);
};
for (const r of runs) {
  const g = r.goalSpec;
  if (!g || g.readyAfter === null) continue;
  setTimeout(() => {   // the planner finishes: the run is ready, and completes
    const planner = r.agents.find((a) => a.id === g.plannerId)!;
    planner.status = "done"; planner.activity = "Wrote the summary"; planner.result = { summary: g.summary };
    g.state = "ready"; g.readyAt = Date.now(); r.state = "completed";
    emitGoal(r.id, "agent.done", { result: { summary: g.summary } }, planner.id);
    emitGoal(r.id, "run.goal_completed", { branch: g.branch, base: g.base, plannerId: planner.id }, planner.id);
    emitGoal(r.id, "run.completed", { cause: "completed" });
    console.log(`goal: ${r.id} is ready on ${g.branch}`);
  }, g.readyAfter);
}
// TITLES=1: the first run's planner renames its first running worker now and then (agent.titled by parent), under the
// person's title once they gave it one (shown: false), so a rename in the app can be seen to stick.
if (TITLES) {
  const r = runs[0], names = ["redirect loop", "login redirect"];
  let turn = 0;
  setInterval(() => {
    const a = r.agents.find((x) => x.parent && x.status === "running");
    if (!a) return;
    const title = names[turn++ % names.length]!, ms = Date.now();
    const ch = applyTitle(titleStates.get(a.id), taskText(a), { title, by: "parent", setBy: a.parent!, now: ms });
    titleStates.set(a.id, ch.next);
    broadcast(r.id, { v: 1, id: `evt_title_${ms}`, scope: r.id, seq: HEAD + 500 + (++msgSeq), entity: a.id, entitySeq: 1, type: "agent.titled", typeVersion: 1,
      durability: "durable", ts: iso(ms), epochMs: ms, projectId: r.projectId, runId: r.id, agentId: a.id,
      data: { agentId: a.id, title, by: "parent", setBy: a.parent, shown: ch.shown, titleSource: ch.titleSource } });
  }, Number(process.env.TITLE_EVERY_MS ?? 20_000));
}

// LIVE_STARTS=1: a run started from the app comes alive, on the daemon and run streams (seqs past everything else).
let liveSeq = HEAD + 20_000;
function liveStart(rid: string, goal: string, sandbox: string) {
  const pid = `prj-${rid}`, r: RunSpec = { id: rid, projectId: pid, goal, state: "running", startedAgo: 0, lastAgo: 0, agents: [] };
  const ev = (type: string, entity: string, agentId: string | null, data: any) => {
    const ms = Date.now();
    const e = { v: 1, id: `evt_live_${++liveSeq}`, scope: rid, seq: liveSeq, entity, entitySeq: 1, type, typeVersion: 1, durability: "durable", ts: iso(ms), epochMs: ms,
      projectId: pid, runId: rid, agentId, data };
    broadcast("daemon", e); broadcast(rid, e);
  };
  const spawn = (id: string, parent: string | null, profile: string, task: string) => {
    const a: AgentSpec = { id, parent: parent ?? undefined, profile, status: "running", ago: 0, task, repo: "matchkey" };
    r.agents.push(a);
    ev("agent.spawned", id, id, { parent, depth: parent ? 1 : 0, profile, budget: {}, limits: {}, agent: specOf(a), task, key: null, operator: false,
      workspace: workspaceOf(a), ...(TITLES ? titleOf(a) : {}) });
    ev("agent.started", id, id, {});
  };
  const spawnMs = Number(process.env.LIVE_SPAWN_MS ?? 2500);
  setTimeout(() => {
    runs.push(r);
    ev("run.created", rid, null, { runId: rid, budget: {}, label: null, goal, sandbox });
    ev("run.started", rid, null, { cause: "started" });
  }, 300);
  const planner = `agt-${rid}-pl`;
  setTimeout(() => {
    spawn(planner, null, "planner", goal);
    // The goal is the planner's first message, then it answers on its thread.
    const mseq = ++msgSeq, ms = Date.now();
    steers.push({ seq: mseq, from: "operator", to: planner, at: iso(ms), text: goal, attachment: null });
    broadcast(rid, { v: 1, id: `evt_msg_${mseq}`, scope: rid, seq: HEAD + mseq, entity: `msg-${mseq}`, entitySeq: 1, type: "message.sent", typeVersion: 1,
      durability: "durable", ts: iso(ms), epochMs: ms, projectId: pid, runId: rid, agentId: "operator", data: { from: "operator", to: planner, seq: mseq, text: goal, bytes: goal.length } });
  }, 900);
  setTimeout(() => threadWrite(r, planner, { id: `itm-${rid}-1`, rev: 1, kind: "say", status: "done", at: iso(Date.now()), durationMs: null, format: "blocks/1", redacted: false,
    tool: null, error: null, truncated: null, child: null, text: "Reading the repository to plan the work.",
    blocks: [{ t: "paragraph", children: [{ t: "text", text: "Reading the repository to plan the work." }] }] }), 1800);
  [["lead", "Split the backfill by shard"], ["worker", "Backfill shards 1–128"], ["worker", "Backfill shards 129–256"]].forEach(([profile, task], i) =>
    setTimeout(() => spawn(`agt-${rid}-${i + 1}`, i === 0 ? planner : `agt-${rid}-1`, profile!, task!), 900 + spawnMs * (i + 1)));
}

if (existsSync(sock)) unlinkSync(sock);
Bun.serve({
  unix: sock,
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url), p = url.pathname;
    // CAPS=steer.skills,agent.pause advertises features the thread input checks for.
    const caps = [...new Set([...(process.env.CAPS?.split(",") ?? []), ...(SETTINGS ? settingsCaps(SETTINGS) : []), ...(PROJECTS ? projectsCaps(PROJECTS) : []),
      ...(goals.size ? goalCaps : []), ...(TITLES ? ["agents.title"] : []), ...(SCENARIO === "proposal" ? proposalCaps : [])])];
    if (p === "/v1/health") return Response.json({ ok: true, api: "harness.v1", version: SETTINGS ? "0.6.0" : `mock-ui-${SCENARIO}`,
      ...(caps.length ? { capabilities: caps } : {}) });
    if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return err(401, "unauthorized", "missing or invalid bearer token");
    if (PROJECTS) {
      const r = projectsRoute(url, PROJECTS, req) ?? projectsRunOptionsRefusal(url, PROJECTS);
      if (r) return r;
    }
    if (goals.size) {
      const r = await goalRoute(url, req, goals, (runId, type, data) => emitGoal(runId, type, data));
      if (r) return r;
    }
    if (p === "/v1/skills") return Response.json([
      { name: "capcomd-orchestration", description: "Compose capcomd primitives into a plan: spawn, await, verify, merge.", source: "bundled" },
      { name: "migrate-matchkey", description: "Steps and checks for matchkey schema migrations.", source: "user" },
      { name: "validate-shards", description: "Null and row-count checks for parquet shards.", source: "user" },
    ]);
    // runs.options: who can drive a new run (its planner) and where its agents run. NO_CODEX=1 / NO_DOCKER=1 report
    // those unavailable, as a daemon would when codex isn't logged in or Docker isn't running.
    if (SETTINGS) {
      const r = settingsRoute(p, SETTINGS, req);
      if (r) return r;
      if (p === "/v1/run-options") return Response.json(settingsRunOptions(SETTINGS));
    }
    if (p === "/v1/run-options") return Response.json({
      drivers: [
        { provider: "claude", label: "Claude Code", model: "claude-opus-5-5", available: true, reason: null, default: true, efforts: ["low", "medium", "high", "xhigh", "max"], effort: null,
          models: [{ id: "claude-opus-5-5", name: "Opus 5.5", note: "Most capable" }, { id: "claude-sonnet-5-5", name: "Sonnet 5.5", note: "Balanced" }, { id: "claude-haiku-5-5", name: "Haiku 5.5", note: "Fastest" }] },
        { provider: "codex", label: "Codex", model: "gpt-5-codex", available: !process.env.NO_CODEX, reason: process.env.NO_CODEX ? "codex isn't logged in" : null, default: false,
          efforts: ["minimal", "low", "medium", "high"], effort: "medium" },
        // FX=1: fx's seven levels (and Auto), the longest list a driver offers.
        ...(process.env.FX ? [{ provider: "fx", label: "fx", model: null, available: true, reason: null, default: false,
          efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"], effort: null }] : []),
      ],
      sandboxes: [
        { name: "docker", label: "Local", available: !process.env.NO_DOCKER, reason: process.env.NO_DOCKER ? "Docker isn't running" : null, default: false },
        { name: "boxd", label: "Cloud", available: true, reason: null, default: true },
      ],
    });
    const msg = p.match(/^\/v1\/runs\/([^/]+)\/agents\/([^/]+)\/messages$/);
    if (msg && req.method === "POST") {   // agents.send (harness #50): answers at once, confirms on the run stream a moment later
      if (!req.headers.get("idempotency-key")) return err(422, "invalid", "Idempotency-Key header (8-200 chars) is required");
      const body: any = await req.json().catch(() => null);
      if (typeof body?.body !== "string" || !body.body) return err(422, "invalid", "body must be {body: non-empty string}");
      const run = runs.find(r => r.id === msg[1]), agent = run?.agents.find(a => a.id === msg[2]);
      if (!run) return err(404, "not_found", `run ${msg[1]} not found`);
      if (!agent) return err(404, "not_found", `agent ${msg[2]} not found`);
      // Capability runs.archive: an archived run refuses (Restore). Capability agents.idle: an idle agent continues.
      if ((run as any).archived) return err(409, "archived", `run ${run.id} is archived · restore to continue`);
      const idle = ["done", "failed", "cancelled"].includes(agent.status);
      const mseq = ++msgSeq, ms = Date.now();
      if (idle) {
        const from = agent.status; agent.status = "running";
        setTimeout(() => broadcast(run.id, { v: 1, id: `evt_cont_${mseq}`, scope: run.id, seq: HEAD + mseq, entity: agent.id, entitySeq: 1, type: "agent.continued",
          typeVersion: 1, durability: "durable", ts: iso(ms), epochMs: ms, projectId: run.projectId, runId: run.id, agentId: agent.id,
          data: { epoch: 2, from, by: "operator", messageSeq: mseq } }), 200);
      }
      setTimeout(() => broadcast(run.id, { v: 1, id: `evt_msg_${mseq}`, scope: run.id, seq: HEAD + mseq, entity: `msg-${mseq}`, entitySeq: 1, type: "message.sent",
        typeVersion: 1, durability: "durable", ts: iso(ms), epochMs: ms, projectId: run.projectId, runId: run.id, agentId: "operator",   // the sender, as scope.ts records it
        data: { from: "operator", to: agent.id, seq: mseq, text: body.body, bytes: body.body.length, ...(body.skills ? { skills: body.skills } : {}) } }), 1200);
      // The agent answers on its thread: a reply, then a tool call seen open and then done.
      const at = (dt: number) => new Date(Date.now() + dt).toISOString(), base = { rev: 1, durationMs: null, format: "blocks/1", redacted: false, tool: null, error: null, truncated: null, child: null };
      const say = { ...base, id: `itm-live-${mseq}-say`, kind: "say", status: "done", at: at(2500), text: "On it.", blocks: [{ t: "paragraph", children: [{ t: "text", text: "On it." }] }] };
      const call = { ...base, id: `itm-live-${mseq}-tool`, kind: "tool", status: "open", at: at(3500), text: "Run bun test", blocks: [],
        tool: { callId: `call-live-${mseq}`, name: "Bash", kind: "test", summary: "Run bun test", isError: false, args: "{\"command\": \"bun test\"}", output: null, files: [] } };
      setTimeout(() => threadWrite(run, agent.id, say), 2500);
      setTimeout(() => threadWrite(run, agent.id, call), 3500);
      setTimeout(() => threadWrite(run, agent.id, { ...call, rev: 2, status: "done", durationMs: 2300, tool: { ...call.tool, output: "42 pass\n0 fail" } }), 5800);
      return Response.json({ runId: run.id, to: agent.id, from: "operator", seq: mseq, note: idle ? `${agent.id} was idle: this message is its next turn (it continues the same thread, on its parked machine if it has one, else a fresh one)` : null, ...(idle ? { continued: true } : {}) });
    }
    if (p === "/v1/runs" && req.method === "POST") {   // runs.create (harness #49): accepted, starts nothing here
      if (!req.headers.get("idempotency-key")) return err(422, "invalid", "Idempotency-Key header (8-200 chars) is required");
      const body: any = await req.json().catch(() => null);
      if (!body?.goal?.trim()) return err(422, "invalid", "goal is empty");
      // A start that is slow (START_DELAY_MS: the answer comes after that long) or that capcomd fails (START_ERROR: a 500 with this message).
      if (process.env.START_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.START_DELAY_MS)));
      if (process.env.START_ERROR) return err(500, "internal", process.env.START_ERROR);
      if (body.driver !== undefined && !["claude", "codex"].includes(body.driver)) return err(422, "invalid", `unknown driver ${JSON.stringify(body.driver)}`);
      if (body.driver === "codex" && process.env.NO_CODEX) return err(422, "invalid", "codex can't drive this run: codex isn't logged in");
      if (body.sandbox !== undefined && !["docker", "boxd"].includes(body.sandbox)) return err(422, "invalid", `unknown sandbox ${JSON.stringify(body.sandbox)}`);
      if (body.sandbox === "docker" && process.env.NO_DOCKER) return err(422, "invalid", "can't run locally: Docker isn't running");
      const levels: Record<string, string[]> = { claude: ["low", "medium", "high", "xhigh", "max"], codex: ["minimal", "low", "medium", "high"] };
      if (body.effort !== undefined && !levels[body.driver ?? "claude"].includes(body.effort)) return err(422, "invalid", `effort must be one of ${levels[body.driver ?? "claude"].join(", ")}`);
      console.log(`runs.create goal=${JSON.stringify(body.goal)} driver=${body.driver ?? "(default)"} sandbox=${body.sandbox ?? "(default)"} effort=${body.effort ?? "(default)"}`);
      if (process.env.NO_REPO && !body.repo) return err(422, "invalid", "repo is required: this daemon has no default repository (CAPCOMD_REPO).");
      if (goals.size) {
        console.log(`  base=${body.base ?? "(default)"} goalBranch=${JSON.stringify(body.goalBranch ?? "(suggested)")}`);
        const no = goalCreateRefusal(body);
        if (no) return no;
      }
      const newId = `run-new${Date.now() % 100000}`;
      if (process.env.LIVE_STARTS) liveStart(newId, body.goal, body.sandbox ?? "boxd");
      return Response.json({ id: newId, projectId: process.env.LIVE_STARTS ? `prj-${newId}` : "prj-new", label: body.goal, state: "starting", goal: body.goal, ...runTitle({ label: body.goal, goal: body.goal }), repo: body.repo ?? "/src/matchkey", createdAt: iso(Date.now()) }, { status: 201 });
    }
    if (p === "/v1/runs") return Response.json(runs.map(runBody));
    const r1 = p.match(/^\/v1\/runs\/([^/]+)\/(trace|files)$/), run1 = r1 && runs.find(r => r.id === r1[1]);
    if (r1 && !run1) return err(404, "not_found", `run ${r1[1]} not found`);
    if (r1 && r1[2] === "trace") { const t0 = NOW - run1!.startedAgo; return Response.json((run1!.spans ?? []).map(sp => ({ traceId: "t-" + run1!.id, spanId: sp.id,
      parentSpanId: sp.parent ?? null, name: sp.name, start: iso(t0 + sp.from * 1000), end: iso(t0 + (sp.from + sp.took) * 1000), status: sp.error ? 2 : 1, attributes: sp.attrs ?? {} }))); }
    if (r1 && r1[2] === "files") { const f = run1!.files ?? []; return Response.json({ runId: run1!.id, asOf: HEAD, computedAt: iso(Date.now()), target: "main",
      files: f.map(x => ({ ...x, oldPath: null })), total: f.length, truncated: false, sources: [] }); }
    const tr = p.match(/^\/v1\/runs\/([^/]+)\/agents\/([^/]+)\/transcript$/);
    if (tr) { const lines = runs.find(r => r.id === tr[1])?.transcript?.[tr[2]] ?? []; const after = Number(url.searchParams.get("after") ?? 0);
      return Response.json({ items: lines.map((text, i) => ({ seq: i + 1, at: iso(Date.now() - (lines.length - i) * 2500), stream: "stdout", text })).filter(x => x.seq > after), next: null }); }
    const th = p.match(/^\/v1\/runs\/([^/]+)\/agents\/([^/]+)\/thread$/);
    if (th) return Response.json(threads.page(th[2], Number(url.searchParams.get("after") ?? 0), Math.min(500, Number(url.searchParams.get("limit") ?? 100))));
    if (/^\/v1\/runs\/[^/]+\/attachments\/[^/]+\/content$/.test(p)) return new Response(PNG, { headers: { "content-type": "image/png", "x-content-type-options": "nosniff" } });
    if (/^\/v1\/runs\/[^/]+\/agents\/[^/]+\/workspace$/.test(p)) return err(404, "not_found", "not in the agent's latest work");
    const ttl = TITLES ? p.match(/^\/v1\/runs\/([^/]+)\/agents\/([^/]+)\/title$/) : null;
    if (ttl && (req.method === "PUT" || req.method === "DELETE")) {   // agents.title: the person's name; agent.titled confirms it a moment later
      if (!req.headers.get("idempotency-key")) return err(422, "invalid", "Idempotency-Key header (8-200 chars) is required");
      const run = runs.find(r => r.id === ttl[1]), agent = run?.agents.find(a => a.id === ttl[2]);
      if (!run) return err(404, "not_found", `run ${ttl[1]} not found`);
      if (!agent) return err(404, "not_found", `agent ${ttl[2]} not found`);
      let title: string | null = null;
      if (req.method === "PUT") {
        const n = normalizeTitle(((await req.json().catch(() => null)) as any)?.title);
        if (!n.ok) return Response.json({ code: "invalid", message: n.error, field: "title" }, { status: 422 });
        title = n.title;
      }
      const ch = applyTitle(titleStates.get(agent.id), taskText(agent), { title, by: "user", setBy: "user", now: Date.now() });
      if (ch.changed) {
        titleStates.set(agent.id, ch.next);
        const shown = titleOf(agent), ms = Date.now() + 300;
        setTimeout(() => broadcast(run.id, { v: 1, id: `evt_title_${ms}`, scope: run.id, seq: HEAD + 500 + (++msgSeq), entity: agent.id, entitySeq: 1, type: "agent.titled", typeVersion: 1,
          durability: "durable", ts: iso(ms), epochMs: ms, projectId: run.projectId, runId: run.id, agentId: agent.id,
          data: { agentId: agent.id, title: title ?? shown.title, by: title === null ? "cleared" : "user", setBy: "user", shown: true, titleSource: shown.titleSource } }), 300);
      }
      const shown = titleOf(agent);
      return Response.json({ runId: run.id, agentId: agent.id, ...shown, changed: ch.changed });
    }
    const actl = p.match(/^\/v1\/runs\/([^/]+)\/agents\/([^/]+)\/(pause|resume)$/);
    if (actl && req.method === "POST") {   // harness #68: one agent and its subtree; the lifecycle confirms it a moment later
      if (!req.headers.get("idempotency-key")) return err(422, "invalid", "Idempotency-Key header (8-200 chars) is required");
      const run = runs.find(r => r.id === actl[1]), agent = run?.agents.find(a => a.id === actl[2]);
      if (!run) return err(404, "not_found", `run ${actl[1]} not found`);
      if (!agent) return err(404, "not_found", `agent ${actl[2]} not found`);
      const want = actl[3] === "pause" ? "running" : "paused";
      if (agent.status !== want) return err(409, "conflict", actl[3] === "pause" ? `nothing in ${agent.id}'s subtree is running to pause` : `nothing in ${agent.id}'s subtree is paused`);
      const type = actl[3] === "pause" ? "agent.paused" : "agent.resumed", ms = Date.now() + 1500;
      setTimeout(() => {
        agent.status = actl[3] === "pause" ? "paused" : "running";
        broadcast(run.id, { v: 1, id: `evt_${type}_${ms}`, scope: run.id, seq: HEAD + 500 + (++msgSeq), entity: agent.id, entitySeq: 1, type, typeVersion: 1,
          durability: "durable", ts: iso(ms), epochMs: ms, projectId: run.projectId, runId: run.id, agentId: agent.id, data: { agentId: agent.id, by: "client:menubar" } });
      }, 1500);
      return Response.json({ runId: run.id, agentId: agent.id, action: actl[3], changed: [], pending: [agent.id] });
    }
    const ctl = p.match(/^\/v1\/runs\/([^/]+)\/(pause|resume|cancel)$/);
    if (ctl && req.method === "POST") {
      if (!req.headers.get("idempotency-key")) return err(422, "invalid", "Idempotency-Key header (8-200 chars) is required");
      const r = runs.find(x => x.id === ctl[1]); if (!r) return err(404, "not_found", `run ${ctl[1]} not found`);
      return Response.json({ runId: r.id, action: ctl[2], changed: [], pending: r.agents.filter(a => a.status === "running").map(a => a.id) });
    }
    const m = p.match(/^\/v1\/approvals\/([A-Za-z0-9_-]+)\/decision$/);
    if (m && req.method === "POST") {
      const body: any = await req.json();
      if (decided.has(m[1])) return Response.json({ code: "already_decided", message: "approval already decided", decision: decided.get(m[1]) }, { status: 409 });
      const prop = runs.flatMap(r => r.approvals ?? []).find(a => a.id === m[1] && a.proposal);
      if (prop) {
        const out = proposalDecision(m[1], body, proposalSubject(prop.proposal!.powers));
        if (out.status === 200) decided.set(m[1], out.body);
        return Response.json(out.body, { status: out.status });
      }
      const res = { approvalId: m[1], status: body?.decision === "deny" ? "denied" : "approved", decidedBy: { clientId: "menubar", principal: "you" },
        decidedAt: iso(Date.now()), reason: null };
      decided.set(m[1], res);
      return Response.json(res);
    }
    const s = p.match(/^\/v1\/streams\/([^/]+)\/events$/);
    if (!s) return err(404, "not_found", "no such route");
    const scope = s[1], picked = scope === "daemon" ? runs : runs.filter(r => r.id === scope);
    let hb: ReturnType<typeof setInterval> | undefined, stream: ReadableStreamDefaultController | undefined;
    return new Response(new ReadableStream({
      start(c) {
        if (!live.has(scope)) live.set(scope, new Set()); live.get(scope)!.add(c);
        if (url.searchParams.get("thread") === "1") { if (!liveThread.has(scope)) liveThread.set(scope, new Set()); liveThread.get(scope)!.add(c); }
        stream = c;
        c.enqueue(new TextEncoder().encode(snapshot(picked)));
        hb = setInterval(() => { try { c.enqueue(new TextEncoder().encode(": heartbeat\n\n")); } catch { clearInterval(hb); } }, 15_000);
      },
      cancel() { clearInterval(hb); if (stream) { live.get(scope)?.delete(stream); liveThread.get(scope)?.delete(stream); } },
    }), { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  },
});
chmodSync(sock, 0o600);
console.log(`scenario ${SCENARIO}: ${runs.length} runs, ${HEAD} events on unix:${sock}`);

// MOMENTS=1: a scripted live run for the identity moments. 4 s after start (then every 30 s, with a fresh id), a run is
// created and its planner spawns a lead, two workers and a critic about 300 ms apart ("meet your team"); 9 s later it
// completes (the cheer).
if (process.env.MOMENTS) {
  let n = 0, s = HEAD + 10_000;
  const cycle = () => {
    const rid = `run-mom${++n}`, pid = `prj-mom${n}`;
    const ev = (type: string, entity: string, agentId: string | null, data: any) => {
      const ms = Date.now();
      const e = { v: 1, id: `evt_m_${++s}`, scope: rid, seq: s, entity, entitySeq: 1, type, typeVersion: 1, durability: "durable", ts: iso(ms), epochMs: ms,
        projectId: pid, runId: rid, agentId, data };
      broadcast("daemon", e); broadcast(rid, e);
    };
    const team = [["agt-m0", null, "planner"], ["agt-m1", "agt-m0", "lead"], ["agt-m2", "agt-m0", "worker"], ["agt-m3", "agt-m0", "worker"], ["agt-m4", "agt-m0", "critic"]]
      .map(([id, parent, profile]) => ({ id: `${id}-${n}`, parent: parent ? `${parent}-${n}` : null, profile }));
    ev("run.created", rid, null, { runId: rid, budget: {}, label: null, goal: "Ship the matchkey dashboard" });
    ev("run.started", rid, null, { cause: "started" });
    team.forEach((a, i) => setTimeout(() => {
      ev("agent.spawned", a.id, a.id, { parent: a.parent, depth: a.parent ? 1 : 0, profile: a.profile, budget: {}, limits: {}, agent: specOf(a as { profile: string }), task: null, key: null, operator: false,
        workspace: { repo: "/src/matchkey", path: null, label: "matchkey" } });
      ev("agent.started", a.id, a.id, {});
    }, 200 + i * 300));
    setTimeout(() => {
      for (const a of team) ev("agent.done", a.id, a.id, { result: { summary: "done" } });
      ev("run.completed", rid, null, { cause: "completed" });
    }, 9_000);
  };
  setTimeout(cycle, 4_000); setInterval(cycle, 30_000);
}
