// This Mac: `capcomd run` starts its planner from the project's checkout while the goal branch is still being pushed
// (src/primitives/run-setup.ts). What needs the branch (a helper) waits for it; a push that is refused ends the run
// failed with the reason.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { world, WORKER, type World } from "./harness";

let w: World;
const root = mkdtempSync(join(tmpdir(), "capcomd-scn-runsetup-"));
beforeAll(async () => { w = await world("runsetup", { CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_ANY_OS: "1" }); }, 120_000);
afterAll(async () => { await w?.stop(); rmSync(root, { recursive: true, force: true }); });

/** A project whose remote runs `hook` on each push, with a checkout of it. */
function project(name: string, hook: string) {
  const bare = join(root, `${name}.git`), checkout = join(root, name);
  expect(Bun.spawnSync(["git", "clone", "-q", "--bare", w.repo.bare, bare]).exitCode).toBe(0);
  expect(Bun.spawnSync(["git", "clone", "-q", bare, checkout]).exitCode).toBe(0);
  writeFileSync(join(bare, "hooks", "pre-receive"), `#!/bin/sh\n${hook}\n`, { mode: 0o755 });
  mkdirSync(join(checkout, ".capcomd"), { recursive: true });
  const env = { ...w.repo.env, CAPCOMD_REPO: bare, CAPCOMD_MERGE_TARGET: "trunk" };
  writeFileSync(join(checkout, ".capcomd", "config.json"), JSON.stringify({ env }));
  return { bare, checkout, env: { ...w.env, ...env, PWD: checkout } };
}
/** `capcomd` run in the project's checkout, as a user runs it (the engine helper's runs in this repository). */
async function runIn(cwd: string, args: string[], env: Record<string, string>) {
  const proc = Bun.spawn(["bun", join(import.meta.dir, "../../src/cli/index.ts"), ...args], { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}
const linesOf = (out: string) => out.trim().split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

test("the planner starts before the goal branch is pushed, and a helper waits for it", async () => {
  const p = project("slow", "sleep 4");
  const worker = w.script("setup-worker", WORKER);
  const planner = w.script("setup-planner", `
W=${JSON.stringify(worker)}
before=$(capcomd kv get _setup | $S/jget value.state)
id=$(capcomd spawn --profile worker --task "write a" --key a --contract "$($S/json script="FILE=src/a.txt CONTENT=a $W")" | $S/jget agentId)
after=$(capcomd kv get _setup | $S/jget value.state)
capcomd await $id > /dev/null
capcomd result --summary "$before then $after"`);
  const r = await runIn(p.checkout, ["run", "write a", "--planner", "planner", "--json"], { ...p.env, CAPCOMD_SCRIPT_PLANNER: planner });
  const lines = linesOf(r.stdout);
  if (r.code !== 0) console.log(r.stdout.slice(-3000), r.stderr.slice(-2000));
  expect(r.code).toBe(0);
  expect(lines.find((l) => l.type === "run.completed")?.summary).toBe("pending then ready");
}, 120_000);

test("a refused push ends the run failed with the reason, although its planner had started", async () => {
  const p = project("refused", "sleep 2; echo 'pushes are refused here' >&2; exit 1");
  const planner = w.script("setup-talker", `capcomd result --summary "hello"`);
  const r = await runIn(p.checkout, ["run", "say hello", "--planner", "planner", "--json"], { ...p.env, CAPCOMD_SCRIPT_PLANNER: planner });
  const lines = linesOf(r.stdout);
  expect(r.code).not.toBe(0);
  expect(lines.some((l) => l.type === "planner.spawned")).toBe(true);
  const failed = lines.find((l) => l.type === "run.failed");
  expect(failed?.reason).toContain("could not create");
  expect(failed?.reason).toContain("Check push access to the repository.");
}, 120_000);

test("a forked run's planner starts with the other conversation, and that run is left as it was", async () => {
  const p = project("fork", "exit 0");
  const first = w.script("fork-first", `capcomd result --summary "The colour is teal"`);
  const a = await runIn(p.checkout, ["run", "pick a colour", "--planner", "planner", "--json"], { ...p.env, CAPCOMD_SCRIPT_PLANNER: first });
  const from = linesOf(a.stdout).find((l) => l.type === "run.started")?.runId as string;
  expect(a.code).toBe(0);
  const again = w.script("fork-again", `capcomd result --summary "done"`);
  const b = await runIn(p.checkout, ["run", "now a shape", "--planner", "planner", "--fork", from, "--json"], { ...p.env, CAPCOMD_SCRIPT_PLANNER: again });
  if (b.code !== 0) console.log(b.stdout.slice(-3000), b.stderr.slice(-2000));
  expect(b.code).toBe(0);
  const id = linesOf(b.stdout).find((l) => l.type === "run.started")?.runId as string;
  const { client } = await import("../../src/core/relay");
  const read = async (run: string) => { const s = client().scope.getOrCreate([run]) as any; return { meta: await s.getScope({}), agents: await s.listAgents({}) }; };
  const forked = await read(id), source = await read(from);
  // The user's own message is all the thread shows; the planner's brief has the rest, in order.
  expect(forked.meta.goal).toBe("now a shape");
  const task = forked.agents[0].task as string;
  expect(task.startsWith("Goal: now a shape")).toBe(true);
  expect(task.indexOf("the operator wrote: pick a colour")).toBeGreaterThan(0);
  expect(task.indexOf("The colour is teal")).toBeGreaterThan(task.indexOf("the operator wrote: pick a colour"));
  expect(source.agents).toHaveLength(1);

  const none = await runIn(p.checkout, ["run", "x", "--planner", "planner", "--fork", "run-nope", "--json"], p.env);
  expect(none.code).not.toBe(0);
  expect(none.stdout + none.stderr).toContain("no such conversation");
}, 120_000);
