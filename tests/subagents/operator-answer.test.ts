// Capability agents.ask, from the operator's side: a run's open questions show in `capcomd status` (text and --json)
// and in the overview of runs (capcomd_runs), and `capcomd answer <runId> <qst-…> <text>` (or --recommended) answers one
// by id: the asker continues with the answer as its next turn, in the same conversation, and status stops listing it.
//
// Through a real agent CLI (fake claude in a host-exec FakeProvider, the in-VM capcomd and the supervisor feeding its
// stdin), on a private engine with its own CAPCOMD_HOME and port block.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

let engine: Engine;
let env: Record<string, string>;
let dir = "";
const runs: string[] = [];
const saved = { ...process.env };

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-opanswer-"));
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: { worker: { provider: "claude", auth: "apikey", maxTurns: 20 } } }));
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
    CAPCOMD_RPC_KEY: `opanswer-${Math.random()}`,
    ANTHROPIC_API_KEY: "sk-ant-fake-" + "operator-answer-" + "x".repeat(32),
    CAPCOMD_ENV: "image",
    CAPCOMD_MESSAGE_FALLBACK_MS: "600000",
  };
  Object.assign(process.env, env); // the engine (actors) inherits process.env
  const port = await testPort();
  engine = new Engine("opanswer", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.CAPCOMD_ENDPOINT = env.CAPCOMD_ENDPOINT;
}, 120_000);

afterAll(async () => {
  const mine = Bun.spawnSync(["ps", "-A", "-o", "pid=,command="]).stdout.toString().split("\n").filter((l) => (dir && l.includes(dir)) || runs.some((r) => l.includes(`/${r}/`))).map((l) => Number(l.trim().split(/\s+/)[0]));
  for (const pid of mine) if (pid > 1 && pid !== process.pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  await engine?.stop();
  for (const k of Object.keys(env ?? {})) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const cli = (args: string[]) => capcomd(args, env);
const cj = async (args: string[]) => {
  const x = await cli([...args, "--json"]);
  let j: any = null;
  try { j = JSON.parse(x.stdout.trim().split("\n").pop()!); } catch {}
  return { ...x, j };
};
const scope = async (run: string) => (await import("../../src/core/relay")).client().scope.getOrCreate([run]);
const newRun = async () => { const run = (await cj(["run", "new"])).j?.runId as string; runs.push(run); return run; };
const seen = (id: string, f: string) => { const p = join(dir, "vm", id, f); return existsSync(p) ? readFileSync(p, "utf8") : ""; };
async function until(run: string, id: string, pred: (a: any) => boolean, ms = 90_000) {
  const t = Date.now();
  for (;;) {
    const a = await (await scope(run)).getAgent({ agentId: id });
    if (a && pred(a)) return a;
    if (Date.now() - t > ms) throw new Error(`${id} never got there: ${JSON.stringify({ status: a?.status, epoch: a?.epoch, asked: a?.asked })}`);
    await Bun.sleep(150);
  }
}
/** A root worker that asks the user and stops: its id and its question's. */
async function asked(run: string, key: string) {
  const id = (await cj(["spawn", run, "--profile", "worker", "--task", "[ask] ship the request limiter", "--key", key])).j?.agentId as string;
  const first = (await cj(["await", run, id, "--timeout-ms", "90000"])).j?.agents?.[0];
  const qid = String(first?.result?.asked ?? "");
  expect(first?.status).toBe("done");
  expect(qid).toMatch(/^qst-/);
  return { id, qid };
}

test("status lists the run's open question; `capcomd answer <runId> <qst>` answers it, the asker continues with it, and status stops listing it", async () => {
  const run = await newRun();
  const { id, qid } = await asked(run, "root");
  await cj(["title", run, id, "request limiter"]);

  // The run's status lists it: who asked, since when, the question, its recommendation and options, how to answer.
  const st = await cj(["status", run]);
  expect(st.code).toBe(0);
  expect(st.j.run.scope.state).toBe("running");
  const inbox = await cj(["run", "inbox"]);
  expect(inbox.j.inbox.find((x: any) => x.runId === run).questions[0].questionId).toBe(qid);
  expect(st.j.run.openQuestions).toEqual([expect.objectContaining({ questionId: qid, agentId: id, title: "request limiter", to: null, kind: "question",
    question: "Ship the limiter at 100 or 500 req/min?", recommend: "100 req/min", options: ["100 req/min", "500 req/min"],
    why: "The docs set the free tier at 100.", holds: "write tests", since: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), sinceMs: expect.any(Number) })]);
  const text = (await cli(["status", run])).stdout;
  expect(text).toContain("Open questions (1)");
  expect(text).toContain(`${qid} from ${id} (request limiter), asked of you`);
  expect(text).toContain("Ship the limiter at 100 or 500 req/min?");
  expect(text).toContain("Recommended: 100 req/min; other options: 500 req/min");
  expect(text).toContain(`capcomd answer ${run} ${qid} "<your answer>"`);
  // The overview of runs (capcomd_runs) lists it under its run too.
  const D = await import("../../src/mcp/driver");
  const row = (await D.runs({ limit: 50 })).runs.find((r: any) => r.runId === run) as any;
  expect(row?.openQuestions).toEqual([expect.objectContaining({ questionId: qid, agentId: id, question: "Ship the limiter at 100 or 500 req/min?", recommend: "100 req/min" })]);

  // The operator answers by id: the asker continues with it as its next turn, in the same conversation.
  const ans = await cj(["answer", run, qid, "500", "req/min", "--note", "our biggest client does 300"]);
  expect(ans.code).toBe(0);
  expect(ans.j).toMatchObject({ runId: run, questionId: qid, agentId: id, answer: "500 req/min", recommended: false, continued: true });
  const second = await until(run, id, (x) => x.epoch === 2 && x.status === "done");
  expect(second.asked).toBeNull();
  const prompt = seen(id, "prompt-seen.txt");
  expect(prompt).toContain(`Answer to your question ${qid} from the user: 500 req/min`);
  expect(prompt).toContain("Their note: our biggest client does 300");
  expect(await (await scope(run)).getQuestion({ questionId: qid })).toMatchObject({ state: "answered", answer: "500 req/min", answeredBy: "operator" });

  // Answered: status no longer lists it, and answering it again says who did.
  expect((await cj(["status", run])).j.run.openQuestions).toEqual([]);
  expect((await cli(["status", run])).stdout).not.toContain("Open questions");
  const again = await cj(["answer", run, qid, "100 req/min"]);
  expect(again.code).not.toBe(0);
  expect(again.j.error.message).toContain("already answered by the user");
}, 180_000);

test("`capcomd answer <runId> <agt> --recommended` takes the recommendation of the agent's open question", async () => {
  const run = await newRun();
  const { id, qid } = await asked(run, "rec");
  const ans = await cj(["answer", run, id, "--recommended"]);
  expect(ans.code).toBe(0);
  expect(ans.j).toMatchObject({ questionId: qid, agentId: id, answer: "100 req/min", recommended: true });
  await until(run, id, (x) => x.epoch === 2 && x.status === "done");
  expect(seen(id, "prompt-seen.txt")).toContain(`Answer to your question ${qid} from the user: 100 req/min`);
  expect((await cj(["status", run])).j.run.openQuestions).toEqual([]);
  // Neither an answer nor --recommended: a usage error, nothing sent.
  expect((await cj(["answer", run, qid])).code).not.toBe(0);
}, 180_000);
