// A run's trace, as `capcomd trace` shows it, against a real daemon: spans are named for what they wait on, and each is
// printed once.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, rmSync } from "fs";
import { capcomd } from "../helpers/engine";
import { rootSpanIdForRun, tracePath } from "../../src/utils/tracing-simple";
import { world, newRun, spawnRoot, waitAll, WORKER, type World } from "./harness";

// The agent's step takes at least this long before its push (the fake sandbox's knob).
const WORK_MS = 1500;
let w: World;
beforeAll(async () => { w = await world("trace-spans", { CAPCOMD_FAKE_PUSH_DELAY_MS: String(WORK_MS) }); }, 120_000);
afterAll(async () => {
  if (!w) return;
  await w.stop();
  for (const dir of [w.repo.root, w.dir]) rmSync(dir, { recursive: true, force: true });
}, 60_000);

type Row = { name: string; spanId: string; parentSpanId?: string; durationMs: number; startTime: number; endTime: number; depth: number; attributes: Record<string, unknown> };
const spansOf = async (run: string): Promise<Row[]> => (await w.cj(["trace", run])).j.trace.spans;

test("F5a: the span over an agent's run is actor.worker.runAgent; actor.worker.pushBranch covers the push alone", async () => {
  const run = await newRun(w);
  const root = await spawnRoot(w, run, "worker", w.script("leaf-a", WORKER));
  expect((await waitAll(w, run, [root])).agents[0].status).toBe("done");
  const spans = await spansOf(run);
  const whole = spans.filter((s) => s.name === "actor.worker.runAgent");
  const pushes = spans.filter((s) => s.name === "actor.worker.pushBranch");
  // The push is inside the run, starts after the agent's work and holds the git.push.
  expect(pushes).toHaveLength(1);
  expect(whole).toHaveLength(1);
  expect(whole[0]!.durationMs).toBeGreaterThanOrEqual(WORK_MS);
  // The fake work delay precedes the push. Git itself can take longer than the delay.
  // Check temporal containment as well as ancestry for each recorded step.
  function inside(child: Row, parent: Row) {
    expect(child.parentSpanId).toBe(parent.spanId);
    expect(child.startTime).toBeGreaterThanOrEqual(parent.startTime);
    expect(child.endTime).toBeGreaterThanOrEqual(child.startTime);
    expect(child.endTime).toBeLessThanOrEqual(parent.endTime);
  }
  inside(pushes[0]!, whole[0]!);
  expect(pushes[0]!.startTime - whole[0]!.startTime).toBeGreaterThanOrEqual(WORK_MS);
  const gitPush = spans.filter((s) => s.name === "git.push");
  expect(gitPush).toHaveLength(1);
  inside(gitPush[0]!, pushes[0]!);
  // F5b, on the daemon: the command of the sandbox step under it is on its span.
  const exec = spans.filter((s) => s.name === "sandbox.exec" && s.parentSpanId === gitPush[0]!.spanId);
  expect(exec).toHaveLength(1);
  inside(exec[0]!, gitPush[0]!);
  expect(exec.map((s) => s.attributes["sandbox.command"])).toEqual([expect.stringMatching(/^sh -c : push capcomd\/run-/)]);
}, 120_000);

test("F5c: an agent that a message continued has one agent.run row, and capcomd trace prints each span once", async () => {
  const run = await newRun(w);
  const root = await spawnRoot(w, run, "worker", w.script("leaf-c", WORKER));
  expect((await waitAll(w, run, [root])).agents[0].status).toBe("done");
  expect((await w.cj(["send", run, root, "one more thing"])).j).toMatchObject({ continued: true });
  expect((await waitAll(w, run, [root])).agents[0]).toMatchObject({ status: "done", epoch: 2 });
  // The second agent.run record is written as the agent ends.
  const records = () => readFileSync(tracePath(run, w.env.CAPCOMD_TRACE_DIR), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { spanId: string; name: string });
  for (let i = 0; i < 50 && records().filter((r) => r.name === "agent.run").length < 2; i++) await Bun.sleep(100);
  const raw = records();
  expect(raw.filter((r) => r.name === "agent.run")).toHaveLength(2); // one per turn, with the agent's one span id
  const ids = new Set(raw.map((r) => r.spanId));
  const expected = ids.size + (ids.has(rootSpanIdForRun(run)) ? 0 : 1); // and the root, when none was recorded
  const text = (await capcomd(["trace", run], { ...w.env, PWD: w.dir })).stdout.trimEnd().split("\n");
  const rows = text.slice(4);
  expect(rows.filter((l) => /^\s*agent\.run\s/.test(l))).toHaveLength(1);
  expect(rows).toHaveLength(expected);
  expect(text[2]).toContain(`Spans: ${ids.size} `);
}, 120_000);
