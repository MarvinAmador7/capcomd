// Capability agents.messages.provider, on This Mac: a message hands the thread to another agent. The new one gets the
// conversation so far; going back starts a new session too (the old one missed what the others said); and nothing in the
// user's own ~/.codex, ~/.fx or shell profiles changes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Engine } from "../helpers/test-engine";
import { capcomd, testPort } from "../helpers/engine";
import { bareRepo } from "../merge/gitfixture";

let engine: Engine;
let env: Record<string, string>;
let dir = "", home = "";
const saved = { ...process.env };
const node = (body: string) => `#!${Bun.which("node")}\nconst fs = require("fs");\nconst log = (o) => fs.appendFileSync("@LOG@", JSON.stringify(o) + "\\n"), say = (o) => fs.writeSync(1, JSON.stringify(o) + "\\n"), args = process.argv.slice(2);\n${body}`;

const CLAUDE = node(`
if (args.includes("--version")) { console.log("2.1.0"); process.exit(0); }
const at = (f) => { const i = args.indexOf(f); return i < 0 ? null : args[i + 1]; };
say({ type: "system", subtype: "init", session_id: at("--session-id") || at("--resume") });
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  log({ cli: "claude", resume: at("--resume"), model: at("--model"), text: String(JSON.parse(line).message.content), pid: process.pid });
  say({ type: "assistant", message: { id: "m" + Date.now(), content: [{ type: "text", text: "Claude says blue" }] } });
  say({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.1, result: "Claude says blue" });
}).on("close", () => process.exit(0));`);
const CODEX = node(`
if (args.includes("--version")) { console.log("codex-cli 0.180.0"); process.exit(0); }
const h = process.env.CODEX_HOME;
log({ cli: "codex", model: args.includes("-m") ? args[args.indexOf("-m") + 1] : null, resume: args.includes("resume"), text: args.at(-1), rules: fs.readdirSync(h + "/rules").sort(), auth: fs.readFileSync(h + "/auth.json", "utf8") });
say({ type: "thread.started", thread_id: "th-1" }); say({ type: "turn.started" });
say({ type: "item.completed", item: { id: "i1", type: "agent_message", text: "Codex says green" } });
say({ type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } });`);
const FX = node(`
if (args[0] === "--version") { console.log("0.0.21"); process.exit(0); }
if (args[0] === "status") { console.log(JSON.stringify({ kind: "status", auth: "fx login" })); process.exit(0); }
const rpc = (o) => say({ jsonrpc: "2.0", ...o });
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") rpc({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (m.method === "session/new") rpc({ id: m.id, result: { sessionId: "s1" } });
  else if (m.method === "session/prompt") {
    log({ cli: "fx", pid: process.pid, home: process.env.FX_HOME, args, text: m.params.prompt[0].text, mode: process.env.FX_PERMISSION_MODE });
    rpc({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", messageId: "a" + Date.now(), content: { type: "text", text: "fx says red" } } } });
    rpc({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } } });
  }
}).on("close", () => process.exit(0));`);
const seen = (): any[] => (existsSync(join(dir, "cli.log")) ? readFileSync(join(dir, "cli.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

beforeAll(async () => {
  const r = await bareRepo({ mode: "direct" });
  dir = mkdtempSync(join(tmpdir(), "capcomd-switch-"));
  home = join(dir, "user");
  for (const d of ["home", "bin", "user/.codex/rules", "user/.fx"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(home, ".codex/auth.json"), "the user's login");
  writeFileSync(join(home, ".codex/rules/default.rules"), "mine");
  writeFileSync(join(home, ".fx/settings.json"), JSON.stringify({ provider: "gateway", models: { gateway: "zai/glm-5.3" }, permission_mode: "yolo" }));
  for (const [name, src] of [["claude", CLAUDE], ["codex", CODEX], ["fx", FX]] as const) {
    writeFileSync(join(dir, "bin", name), src.replace("@LOG@", join(dir, "cli.log")));
    chmodSync(join(dir, "bin", name), 0o755);
  }
  const agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({ schema: "capcomd.agents/v1", agents: {
    lead: { provider: "claude", auth: "subscription", model: "claude-haiku-5-5", toolMode: "orchestrate", children: { allowSpawn: true, maxDepth: 1, maxChildren: 1, allowedChildProfiles: ["lead"] } },
  } }));
  env = {
    ...r.env, HOME: home, CODEX_HOME: "", FX_HOME: "",
    CAPCOMD_HOME: join(dir, "home"), CAPCOMD_AGENTS_FILE: agentsFile, CAPCOMD_SANDBOX: "host", CAPCOMD_HOST_ANY_OS: "1",
    CAPCOMD_HOST_PATH: `${join(dir, "bin")}:${process.env.PATH}`, CAPCOMD_SKIP_PREFLIGHT: "1", CAPCOMD_TRACE_DIR: join(dir, "traces"),
    CAPCOMD_AUTH_LEDGER: join(dir, "auths.json"), CAPCOMD_ENV_LEDGER: join(dir, "envs.json"),
  };
  Object.assign(process.env, env);
  const port = await testPort();
  engine = new Engine("switch-agent", { port, dataDir: join(dir, "engine") });
  await engine.start(null);
  env.CAPCOMD_ENDPOINT = process.env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
}, 120_000);

afterAll(async () => {
  for (const s of seen()) if (s.pid) try { process.kill(s.pid, "SIGKILL"); } catch { /* gone */ }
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

test("a thread goes from Claude to Codex to fx and back, and each one knows what was said", async () => {
  const run = (await cj(["run", "new"])).j?.runId as string;
  const id = (await cj(["spawn", run, "--profile", "lead", "--task", "pick a colour", "--key", "planner"])).j?.agentId as string;
  const ended = async (epoch: number) => { const a = (await cj(["await", run, id, "--timeout-ms", "60000"])).j?.agents?.[0]; expect(a).toMatchObject({ status: "done", ...(epoch > 1 ? { epoch } : {}) }); return a; };
  const send = async (text: string, ...more: string[]) => { const r = await cj(["send", run, id, text, "--key", text.replace(/\W/g, "-"), ...more]); expect({ code: r.code, err: r.stderr }).toMatchObject({ code: 0 }); };
  await ended(1);

  await send("and yours, codex?", "--provider", "codex");
  expect((await ended(2)).result.summary).toBe("Codex says green");
  const codex = seen().at(-1);
  // Its own model (Claude's means nothing to it), the conversation, and the message; the user's login by a link, and
  // the planner's rules beside theirs.
  expect(codex).toMatchObject({ cli: "codex", model: null, resume: false, auth: "the user's login", rules: ["capcomd-orchestrate.rules", "default.rules"] });
  for (const has of ["switched this conversation from Claude Code to you", "pick a colour", "Claude says blue", "and yours, codex?"]) expect(codex.text).toContain(has);

  await send("and yours, fx?", "--provider", "fx");
  expect((await ended(3)).result.summary).toBe("fx says red");
  const fx = seen().at(-1);
  expect(fx).toMatchObject({ cli: "fx", mode: "ask" });
  // The user's own model, so none of capcomd's; a folder of its own.
  expect(fx.args).not.toContain("--model");
  expect(fx.home).not.toBe(join(home, ".fx"));
  for (const has of ["from Codex to you", "Claude says blue", "Codex says green"]) expect(fx.text).toContain(has);
  // The next message without a provider stays with it: the same process, its next turn.
  await send("sure?");
  await ended(4);
  expect(seen().at(-1)).toMatchObject({ cli: "fx", pid: fx.pid });
  expect(seen().at(-1).text).not.toContain("switched this conversation");

  await send("back to you", "--provider", "claude", "--model", "claude-sonnet-5-5");
  await ended(5);
  expect(seen().at(-1)).toMatchObject({ cli: "claude", resume: null, model: "claude-sonnet-5-5" });
  for (const has of ["from fx to you", "fx says red", "back to you"]) expect(seen().at(-1).text).toContain(has);

  const s = (await import("../../src/core/relay")).client().scope.getOrCreate([run]) as any;
  const notes = ((await s.getItems({ agentId: id, after: 0, limit: 100 })) as any[]).filter((i) => i.kind === "note").map((i) => i.text);
  expect(notes).toEqual(["Now on Codex", "Now on fx", "Now on Claude Code Sonnet 5.5"]);

  expect((await cj(["send", run, id, "x", "--provider", "gemini"])).code).not.toBe(0);
  // The user's own folders are as they were.
  expect(readdirSync(join(home, ".codex/rules"))).toEqual(["default.rules"]);
  expect(JSON.parse(readFileSync(join(home, ".fx/settings.json"), "utf8")).permission_mode).toBe("yolo");
  expect(readdirSync(home).filter((f) => /profile|zsh/.test(f))).toEqual([]);
  await cj(["run", "archive", run]);
}, 240_000);

test("limits an agent can't keep to are not handed to it", async () => {
  const { agentSwap } = await import("../../src/primitives/ops");
  const to = (spec: Record<string, unknown>, provider: string) => agentSwap("run-x", { agentId: "agt-x", spec: spec as never }, provider);
  for (const limits of [{ allowedTools: ["Read", "Grep"] }, { disallowedTools: ["Edit", "Write"] }])
    expect(await to({ provider: "claude", auth: "subscription", ...limits }, "codex")).toEqual({ problem: expect.stringContaining("Codex can't keep to those limits") });
  expect(await to({ provider: "codex", auth: "subscription", sandbox: "read-only" }, "claude")).toEqual({ problem: expect.stringContaining("stay on Codex") });
});
