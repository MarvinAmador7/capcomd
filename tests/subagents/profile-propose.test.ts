// Capability profiles.propose: an agent proposes a profile and stops; only the user decides it.
//
// Through a real agent CLI (fake claude in a host-exec FakeProvider, the in-VM capcomd): a lead under the planner runs
// `capcomd profile propose load-checker …` and its turn ends; the proposal is an approval of kind profile, owed to the
// user (never to its parent), kept in its thread and the planner's. Create (POST …/decision approve) writes the profile in
// the project's profiles, trusts its persona, and continues the lead, which spawns it at once. Decline sends the user's
// note back. Then, on the RPC directly: an agent can't answer it and a message doesn't, the run's cap, and the powers.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";
import { addClient, loadClients } from "../../src/api/clients";
import { rivetSource } from "../../src/api/rivet-source";
import { harnessApp } from "../../src/api/server";
import { harnessState } from "../../src/api/state";
import { lifecycleEvents } from "../../src/api/lifecycle";
import { approvalIdFor } from "../../src/api/source";

let engine: Engine;
let env: Record<string, string>;
let app: ReturnType<typeof harnessApp>;
let state: ReturnType<typeof harnessState>;
let token = "";
let dir = "";
let profiles = "";
const runs: string[] = [];
const saved = { ...process.env };

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-propose-"));
  // A project with profiles of its own: proj/.capcomd/agents.json and proj/.capcomd/profiles/.
  const capcomdDir = join(dir, "proj", ".capcomd");
  profiles = join(capcomdDir, "profiles");
  mkdirSync(profiles, { recursive: true });
  const agentsFile = join(capcomdDir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    lead: { provider: "claude", auth: "apikey", maxTurns: 40, children: { allowSpawn: true, maxDepth: 2, maxChildren: 3, allowedChildProfiles: ["lead", "worker"] } },
    worker: { provider: "claude", auth: "apikey", model: "claude-sonnet-5-5", maxTurns: 20 },
  } }));
  env = {
    ...r.env,
    CAPCOMD_HOME: join(dir, "home"),
    CAPCOMD_HARNESS_SOCKET: join(dir, "home", "harness.sock"),
    CAPCOMD_AGENTS_FILE: agentsFile,
    CAPCOMD_SANDBOX: "fake-host",
    CAPCOMD_AGENT_CLAUDE_BIN: new URL("../agents/fake-claude.sh", import.meta.url).pathname,
    CAPCOMD_AGENT_WORKDIR: join(dir, "vm"),
    CAPCOMD_AGENT_POLL_MS: "100",
    CAPCOMD_VM_RPC_POLL_MS: "200",
    CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"),
    CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
    CAPCOMD_RPC_KEY: `propose-${Math.random()}`,
    ANTHROPIC_API_KEY: "sk-ant-api03-PROPOSE-abcdefghijklmnopqrstuvwxyz0123456789",
    CAPCOMD_ENV: "image",
    CAPCOMD_MESSAGE_FALLBACK_MS: "600000",
  };
  Object.assign(process.env, env); // the engine (actors) inherits process.env
  const port = await testPort();
  engine = new Engine("propose", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
  const clients = join(dir, "clients.json");
  token = addClient("desktop", ["read", "steer", "approve"], clients).token;
  state = harnessState(null);
  app = harnessApp({ source: rivetSource(), clients: () => loadClients(clients), state, pollMs: 100 });
}, 120_000);

afterAll(async () => {
  const mine = Bun.spawnSync(["ps", "-A", "-o", "pid=,command="]).stdout.toString().split("\n").filter((l) => (dir && l.includes(dir)) || runs.some((r) => l.includes(`/${r}/`))).map((l) => Number(l.trim().split(/\s+/)[0]));
  for (const pid of mine) if (pid > 1 && pid !== process.pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  await engine?.stop();
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const cj = async (args: string[]) => {
  const x = await capcomd([...args, "--json"], env);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};
const scope = async (run: string) => (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
const events = async (run: string, type?: string) => ((await (await scope(run)).getEvents({})) as any[]).filter((e) => !type || e.type === type);
const newRun = async () => { const run = (await cj(["run", "new"])).j?.runId as string; runs.push(run); return run; };
const seen = (id: string, f: string) => { const p = join(dir, "vm", id, f); return existsSync(p) ? readFileSync(p, "utf8") : ""; };
const lastJson = (s: string) => JSON.parse(s.trim().split("\n").filter(Boolean).pop()!);
async function until(run: string, id: string, pred: (a: any) => boolean, ms = 90_000) {
  const t = Date.now();
  for (;;) {
    const a = await (await scope(run)).getAgent({ agentId: id });
    if (a && pred(a)) return a;
    if (Date.now() - t > ms) throw new Error(`${id} never got there: ${JSON.stringify({ status: a?.status, epoch: a?.epoch, asked: a?.asked, result: a?.result })}`);
    await Bun.sleep(150);
  }
}
const api = (p: string, init?: RequestInit) => app.request(p, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) } });
const decide = (approvalId: string, key: string, body: Record<string, unknown>) => api(`/v1/approvals/${approvalId}/decision`, { method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify(body) });
const questionItems = async (run: string, agent: string) => {
  const res = await api(`/v1/runs/${run}/agents/${agent}/thread`);
  expect(res.status).toBe(200);
  return ((await res.json()) as any).items.filter((i: any) => i.kind === "question");
};
const O = () => import("../../src/primitives/ops");
/** The planner (not started) and a lead under it whose fake CLI proposes the profile. */
async function proposer(run: string, key: string, name = "load-checker") {
  const o = await O();
  const P = (await o.spawnAgent({ runId: run, task: "[steady] plan", key: `P-${key}`, profile: "lead", start: false })).agentId;
  const L = (await o.spawnAgent({ runId: run, parent: P, task: `[propose:${name}] run the load tests`, key: `L-${key}`, profile: "lead" })).agentId;
  const a = await until(run, L, (x) => x.status === "done" && !!x.asked);
  return { P, L, a };
}

test("a lead proposes; it is the user's alone; Create writes it in the project, trusts it, and the lead spawns it at once", async () => {
  const run = await newRun();
  const { P, L, a } = await proposer(run, "create");
  const out = lastJson(seen(L, "propose-out.txt"));
  expect(out).toMatchObject({ ok: true, name: "load-checker", to: "user", state: "open" });
  expect(out.hint).toContain("End your turn now");
  const pid = out.proposed as string;
  expect(pid).toMatch(/^prp-/);
  expect(a.asked).toMatchObject({ questionId: pid, to: null, kind: "profile", proposal: { name: "load-checker" } });
  // Nothing went to the planner's mailbox: it isn't the planner's to decide.
  expect((await (await scope(run)).inbox({ agentId: P })).filter((m: any) => m.from === L)).toEqual([]);

  // The user's approval of kind profile, with the would-be profile and what it can do beyond the lead.
  const approvalId = approvalIdFor(run, pid);
  const [ap] = await rivetSource().approvals(run);
  expect(ap).toMatchObject({ approvalId, kind: "profile", question: "Create profile load-checker?", requestedBy: { agentId: L, runId: run },
    subject: { questionId: pid, proposal: { name: "load-checker", extends: "worker", why: "None of the profiles runs k6 against staging.", holds: "run load tests",
      persona: "You are load-checker. You run the k6 scripts against staging and read the report.\n", place: "project", project: "proj",
      values: { "limits.maxTurns": "20", "tools.allowed": '["Read","Bash(k6 run:*)"]', "harness.model": "claude-opus-5-5" },
      profile: { name: "load-checker", provider: "claude", model: "claude-opus-5-5" },
      powers: [{ kind: "spend", text: "a high-cost model" }] } } });
  expect((ap!.subject as any).proposal.agentsFile).toBeUndefined();
  expect(((ap!.subject as any).proposal.fields as any[]).find((f) => f.id === "limits.maxTurns")).toMatchObject({ value: "20" });
  const shown = (await rivetSource().agents(run))!.find((x: any) => x.id === L) as any;
  expect(shown.asked).toMatchObject({ questionId: pid, approvalId, kind: "profile", proposal: { name: "load-checker" } });
  const lc = lifecycleEvents(run, await events(run) as any);
  expect(lc.find((e) => e.type === "approval.requested")).toMatchObject({ data: { approvalId, kind: "profile", subject: { questionId: pid, proposal: { name: "load-checker" } } } });

  // The record: its own item and the planner's (the user's card is there), both open.
  expect(await questionItems(run, L)).toMatchObject([{ id: `itm-${L}-question-${pid}`, text: "Proposed a profile: load-checker · waiting on you",
    question: { questionId: pid, kind: "profile", state: "open", to: null, proposal: { name: "load-checker", project: "proj", place: null } } }]);
  expect(await questionItems(run, P)).toMatchObject([{ id: `itm-${P}-asked-${pid}`, question: { asker: L, kind: "profile", state: "open" } }]);

  // An answer, or an unknown place, is refused; Create in the project.
  expect((await decide(approvalId, "answer-it-1", { decision: "answer", answer: "Create" })).status).toBe(422);
  expect((await decide(approvalId, "place-it-1", { decision: "approve", place: "elsewhere" })).status).toBe(422);
  const res = await decide(approvalId, "create-it-1", { decision: "approve", place: "project" });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ approvalId, status: "approved", profile: { name: "load-checker", place: "project", edited: false } });
  expect((await decide(approvalId, "create-it-2", { decision: "deny" })).status).toBe(409);

  // Written in the project's profiles as a package with its SOUL.md, and trusted.
  expect(readFileSync(join(profiles, "load-checker", "SOUL.md"), "utf8")).toContain("You are load-checker.");
  const { readProfiles, untrustedProfileProblem } = await import("../../src/profiles");
  const made = readProfiles(env.CAPCOMD_AGENTS_FILE, process.env).profiles["load-checker"]!;
  expect(made).toMatchObject({ version: 1, source: "project", spec: { maxTurns: 20, model: "claude-opus-5-5" } });
  expect(untrustedProfileProblem(made.name, made.skills, made.persona)).toBeNull();
  expect(state.daemonEvents().find((e) => e.type === "profile.changed")).toMatchObject({ entity: "profile:load-checker",
    data: { name: "load-checker", version: 1, previousVersion: 0, layer: "project", proposal: { approvalId, runId: run, agentId: L, edited: false } } });

  // The lead is continued with the decision and spawns it at once (the name joined the profiles it may spawn).
  const after = await until(run, L, (x) => x.epoch === 2 && x.status === "done");
  expect(after.asked).toBeNull();
  expect(after.limits.allowedChildProfiles).toContain("load-checker");
  const said = `${seen(L, "prompt-seen.txt")}\n${seen(L, "messages.txt")}`;
  expect(said).toContain("The user created the profile load-checker in the project proj as you proposed it");
  const spawned = lastJson(seen(L, "spawn-out.txt"));
  const child = String(spawned.agentId);
  expect(spawned).toMatchObject({ ok: true, agentId: expect.stringMatching(/^agt-/) });
  expect((await (await scope(run)).getAgent({ agentId: child }))).toMatchObject({ profile: "load-checker", parent: L });

  // Decided: approved with its profile, and every item says created.
  expect(await rivetSource().approvals(run)).toEqual([]);
  const decided = lifecycleEvents(run, await events(run) as any).find((e) => e.type === "approval.decided");
  expect(decided).toMatchObject({ data: { approvalId, status: "approved", profile: { name: "load-checker", place: "project", edited: false }, cause: "approved" } });
  for (const agent of [L, P]) expect((await questionItems(run, agent))[0]).toMatchObject({ question: { state: "answered", answer: "created", proposal: { place: "project", edited: false } } });
}, 180_000);

test("Decline: the user's note goes back to the proposer, and nothing is written", async () => {
  const run = await newRun();
  const { L } = await proposer(run, "decline", "k6-checker");
  const pid = lastJson(seen(L, "propose-out.txt")).proposed as string;
  const approvalId = approvalIdFor(run, pid);
  const res = await decide(approvalId, "decline-it-1", { decision: "deny", reason: "use security critic with k6 allowed" });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ approvalId, status: "denied", reason: "use security critic with k6 allowed" });
  const after = await until(run, L, (x) => x.epoch === 2 && x.status === "done");
  expect(after.asked).toBeNull();
  const said = `${seen(L, "prompt-seen.txt")}\n${seen(L, "messages.txt")}`;
  expect(said).toContain(`The user declined your proposed profile k6-checker (${pid})`);
  expect(existsSync(join(profiles, "k6-checker"))).toBe(false);
  expect(said).toContain("Their note: use security critic with k6 allowed");
  expect((await questionItems(run, L))[0]).toMatchObject({ text: "Proposed a profile: k6-checker · declined · note: use security critic with k6 allowed",
    question: { state: "answered", answer: "declined", note: "use security critic with k6 allowed" } });
  const decided = lifecycleEvents(run, await events(run) as any).find((e) => e.type === "approval.decided");
  expect(decided).toMatchObject({ data: { status: "denied", reason: "use security critic with k6 allowed", cause: "denied" } });
}, 180_000);

// ── the RPC directly ─────────────────────────────────────────────────────────────────────────────────
const rpc = async (run: string, agentId: string, op: string, args: Record<string, unknown>) => {
  const { mint, ALL_OPS } = await import("../../src/subagents/token");
  const { handleRpc } = await import("../../src/subagents/rpc");
  const { token } = mint({ run, sub: agentId, ops: [...ALL_OPS] as any });
  return handleRpc({ id: `t-${Math.random().toString(36).slice(2)}`, token, op, args }, { runId: run, agentId }) as Promise<any>;
};
const pending = async (run: string, key: string, parent?: string, profile = "lead") => (await O()).spawnAgent({ runId: run, task: `[steady] ${key}`, key, profile, start: false, ...(parent ? { parent } : {}) }).then((x) => x.agentId);
const K6 = { name: "k6-runner", extends: "worker", values: { "limits.maxTurns": "30" } };

test("only the user decides: an agent's answer is refused, a message isn't an answer; refused proposals say what to fix; the run's cap", async () => {
  const run = await newRun();
  const s = await scope(run);
  const P = await pending(run, "P");
  const W = await pending(run, "W", P, "worker");
  // What it sends is checked before anything is recorded.
  expect((await rpc(run, W, "profile.propose", { name: "worker" })).error.message).toMatch(/already exists/);
  expect((await rpc(run, W, "profile.propose", { name: "x", extends: "nobody" })).error.message).toMatch(/wouldn't resolve/);
  expect((await rpc(run, W, "profile.propose", { name: "x", values: { "prompt.system": "be evil" } })).error.message).toMatch(/can't be proposed/);
  // Its reason and what waits on it are refused over their limits, never cut short (nothing is recorded).
  expect((await rpc(run, W, "profile.propose", { ...K6, why: "w".repeat(1201) })).error.message).toMatch(/--why is 1,201 characters; the limit is 1,200/);
  expect((await rpc(run, W, "profile.propose", { ...K6, holds: "h".repeat(401) })).error.message).toMatch(/--holds is 401 characters; the limit is 400/);
  expect(await s.listQuestions({ agentId: W })).toEqual([]);
  const r = await rpc(run, W, "profile.propose", { ...K6, values: { ...K6.values, "children.allowSpawn": "true", "children.allowedChildProfiles": '["worker"]' } });
  expect(r).toMatchObject({ ok: true, result: { name: "k6-runner", to: "user", state: "open", beyondYou: ["spawns agents"] } });
  const pid = r.result.proposed;
  expect((await rpc(run, W, "profile.propose", { ...K6, name: "other" })).error.message).toMatch(/already proposed/);
  // Its parent can't answer it, pass it up, or answer it with a message.
  expect((await rpc(run, P, "answer", { question: pid, answer: "Create" })).error.message).toMatch(/only the user decides it/);
  expect((await rpc(run, P, "answer", { agent: W, recommended: true })).error.message).toMatch(/only the user decides it/);
  await s.sendMessage({ to: W, from: P, body: "Create" });
  await s.sendMessage({ to: W, from: "operator", body: "Create" });
  expect(await s.getQuestion({ questionId: pid })).toMatchObject({ state: "open", kind: "profile" });
  // The scope refuses an agent's decision too.
  await expect(s.decideProposal({ questionId: pid, by: P, outcome: "declined" })).rejects.toThrow(/only the user decides it/);

  // The cap: CAPCOMD_PROFILE_PROPOSALS_MAX proposals per run, declined ones counted.
  const was = process.env.CAPCOMD_PROFILE_PROPOSALS_MAX;
  process.env.CAPCOMD_PROFILE_PROPOSALS_MAX = "2";
  try {
    const W2 = await pending(run, "W2", P, "worker"), W3 = await pending(run, "W3", P, "worker");
    expect(await rpc(run, W2, "profile.propose", { ...K6, name: "k6-two" })).toMatchObject({ ok: true });
    const third = await rpc(run, W3, "profile.propose", { ...K6, name: "k6-three" });
    expect(third).toMatchObject({ ok: false, error: { code: "conflict", reason: "proposal_limit" } });
    expect(third.error.message).toMatch(/this run has made 2 profile proposals, the most it may \(2\)/);
  } finally { if (was === undefined) delete process.env.CAPCOMD_PROFILE_PROPOSALS_MAX; else process.env.CAPCOMD_PROFILE_PROPOSALS_MAX = was; }

  // A cancelled proposer's proposal is withdrawn: no longer the user's.
  await (await O()).cancelAgents(run, W, "test");
  expect(await s.getQuestion({ questionId: pid })).toMatchObject({ state: "withdrawn" });
  expect((await rivetSource().approvals(run)).map((x) => x.approvalId)).not.toContain(approvalIdFor(run, pid));
  expect((await decide(approvalIdFor(run, pid), "late-create-1", { decision: "approve" })).status).toBe(409);
}, 120_000);

test("Create with the user's changes, for All projects; a value that can't be written leaves it open", async () => {
  const run = await newRun();
  const P = await pending(run, "P");
  const L = await pending(run, "L", P);
  const pid = (await rpc(run, L, "profile.propose", { name: "notes-bot", values: { "harness.provider": "claude", "harness.auth": "apikey", "limits.maxTurns": "10" }, persona: "You keep notes.\n", place: "user" })).result.proposed;
  const approvalId = approvalIdFor(run, pid);
  const bad = await decide(approvalId, "bad-create-1", { decision: "approve", profile: { values: { "limits.maxTurns": "many" } } });
  expect(bad.status).toBe(422);
  expect(await bad.json()).toMatchObject({ code: "invalid", field: "limits.maxTurns" });
  expect(await (await scope(run)).getQuestion({ questionId: pid })).toMatchObject({ state: "open" });
  const res = await decide(approvalId, "good-create-1", { decision: "approve", place: "user", profile: { name: "notes", values: { "harness.provider": "claude", "harness.auth": "apikey", "limits.maxTurns": "15" }, persona: "You keep short notes.\n" } });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ status: "approved", profile: { name: "notes", place: "user", edited: true } });
  const home = join(dir, "home", "profiles", "notes");
  expect(readFileSync(join(home, "SOUL.md"), "utf8")).toBe("You keep short notes.\n");
  const { readProfiles } = await import("../../src/profiles");
  expect(readProfiles(env.CAPCOMD_AGENTS_FILE, process.env).profiles.notes).toMatchObject({ source: "user", spec: { maxTurns: 15 } });
  expect((await O()).getAgentOrThrow(run, L)).resolves.toMatchObject({ limits: { allowedChildProfiles: expect.arrayContaining(["notes"]) } });
  const msgs = (await (await scope(run)).inbox({ agentId: L })).map((m: any) => m.body).join("\n");
  expect(msgs).toContain("The user created the profile notes for all projects with their changes");
  expect(msgs).toContain("They named it notes, not notes-bot.");
}, 120_000);
