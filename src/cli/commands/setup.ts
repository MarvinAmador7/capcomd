// `capcomd setup`: from install to a working setup in one guided pass, and `capcomd setup --check` to verify it.
//   0. demo      try it locally with fake agents (no accounts), optional
//   1. accounts  boxd key (made with the logged-in boxd CLI, or given; validated; kept in the OS keychain),
//                env snapshot, Claude/Codex logins, doctor
//   2. project   repository, target branch, PR or direct merges, a default check, worker/reviewer/planner profiles
//   3. agent     the capcomd plugin (MCP tools and skills) for Claude Code and Codex, capcomd in Hermes (MCP server
//                and skills in its config), and a prompt to try
//   4. service   the engine as a background service, and its watchdog (plugin API §16.4) turned on
// Each step also runs alone (`capcomd setup project`). Without a terminal, or with --yes, prompts take their
// defaults and flags, so agents and scripts can run setup too. Settings land in ~/.capcomd/config.json (user)
// and <project>/.capcomd/config.json; the boxd key never sits in a file unless there is no keychain and you agree.
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { homedir, hostname, tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { capcomdHome } from "../../utils/home";
import { selfArgv } from "../../utils/self";
import { ORCHESTRATION_SKILL } from "../../utils/assets";
import { projectConfigPath, readConfig, userConfigPath, writeConfig } from "../../config/store";
import { keychainGet, keychainKind, keychainSet } from "../../config/keychain";
import { githubRepoOf, gitRoot, httpsRemote, isUserConfigDir, originHead, originUrl, parseBudget, planProject, projectValues, suggestCheck, writeProject } from "../../config/project-setup";
import { prompter, type Prompter } from "../prompt";

export interface Step {
  step: string; ok: boolean; detail: string; hint?: string;
  /** Works, but a command would make it better (e.g. a warm checkout in the env image): shown with its hint. */
  advice?: boolean;
  /** The command that fixes it or makes it better, as a person or an agent would run it. */
  command?: string;
  /** The "sandbox" step: the sandbox this project's runs use, and where that comes from. */
  sandbox?: { name: string | null; source: string; path: string | null };
}
type Values = Record<string, unknown>;

/** Run this CLI as a subprocess (inheriting the terminal for interactive steps like a login). */
/** process.env with `extra` on top; an `undefined` value removes the variable. */
function envWith(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const e: Record<string, string | undefined> = { ...process.env, ...extra };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return e as Record<string, string>;
}
function self(args: string[], o: { env?: Record<string, string | undefined>; inherit?: boolean; cwd?: string } = {}) {
  const [cmd, ...argv] = selfArgv(...args);
  const r = spawnSync(cmd!, argv, { env: envWith(o.env), cwd: o.cwd, stdio: o.inherit ? "inherit" : "pipe", encoding: "utf8" });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const json = (s: string): any => { try { return JSON.parse(s.trim().split("\n").pop() ?? ""); } catch { return null; } };
const sh = (cmd: string, args: string[], cwd?: string) => { const r = spawnSync(cmd, args, { cwd, encoding: "utf8" }); return { code: r.status ?? 1, out: (r.stdout ?? "").trim() }; };

// ── pure helpers (tested; src/config/project-setup.ts has them, re-exported here) ─────────────
export { githubRepoOf, httpsRemote, suggestCheck };

// ── steps ─────────────────────────────────────────────────────────────────────────────────────
/** 0. A real run on a private engine with fake agents: no accounts, about a minute. */
export async function demoStep(log: (s: string) => void): Promise<Step> {
  const home = mkdtempSync(join(tmpdir(), "capcomd-demo-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { CAPCOMD_HOME: home, CAPCOMD_NO_CONFIG: "1", CAPCOMD_SANDBOX: "fake", CAPCOMD_SPAWN_EXEC: "fake", CAPCOMD_SKIP_PREFLIGHT: "1",
    CAPCOMD_ENDPOINT: `http://127.0.0.1:${port}`, CAPCOMD_ENGINE_DATA: join(home, "engine"), CAPCOMD_HARNESS_SOCKET: join(home, "harness.sock"), CAPCOMD_REPO: undefined, CAPCOMD_AGENTS_FILE: join(home, "agents.json") };
  const engine = Bun.spawn(selfArgv("serve", "--port", String(port)), { env: envWith(env), stdout: "ignore", stderr: "ignore" });
  try {
    log("  starting a private engine with fake agents…");
    let run = "";
    for (let i = 0; i < 60 && !run; i++) { run = json(self(["run", "new", "--budget", "usd=1,turns=50", "--label", "demo", "--json"], { env }).stdout)?.runId ?? ""; if (!run) await Bun.sleep(1000); }
    if (!run) return { step: "demo", ok: false, detail: "the local engine didn't start", hint: "Run `capcomd serve` yourself and look at its output." };
    const ids: string[] = [];
    for (const t of ["write the parser", "write the tests", "write the docs"]) ids.push(json(self(["spawn", run, "--task", t, "--key", t.split(" ")[2]!, "--budget", "usd=0.2,turns=10", "--json"], { env }).stdout)?.agentId);
    log(`  run ${run}: 3 agents in parallel…`);
    const aw = json(self(["await", run, ...ids, "--timeout-ms", "60000", "--json"], { env }).stdout);
    const done = (aw?.agents ?? []).filter((a: any) => a.status === "done").length;
    log(self(["tree", run], { env }).stdout.split("\n").map((l) => `    ${l}`).join("\n"));
    return { step: "demo", ok: done === 3, detail: `${done}/3 fake agents finished in a real (local) run` };
  } finally {
    engine.kill();
    await engine.exited.catch(() => {});
    rmSync(home, { recursive: true, force: true });
  }
}

async function validBoxdKey(key: string): Promise<boolean> {
  try {
    const { BoxdProvider } = await import("../../providers/boxd");
    const p = new BoxdProvider({ apiKey: key, keepaliveMs: 0, dbPath: ":memory:" } as any);
    try { await p.list("relay-"); return true; } finally { await (p as any).close?.(); }
  } catch { return false; }
}

export interface BoxdOrg { id: string; name: string; active: boolean }
export interface BoxdCli { installed: boolean; loggedIn: boolean; user?: string; orgs: BoxdOrg[] }
/** The boxd CLI binary (CAPCOMD_BOXD_CLI overrides it, for tests). */
const boxdBin = () => process.env.CAPCOMD_BOXD_CLI ?? "boxd";
/** The JSON object in a boxd CLI's output (it may print an update notice first). */
function boxdJson(out: string): any {
  const i = out.indexOf("{");
  try { return i >= 0 ? JSON.parse(out.slice(i)) : null; } catch { return null; }
}

/** Is the boxd CLI installed, and is someone logged in (`boxd auth --json`)? */
export function boxdCli(): BoxdCli {
  const r = spawnSync(boxdBin(), ["auth", "--json"], { encoding: "utf8", timeout: 20_000 });
  if (r.error) return { installed: false, loggedIn: false, orgs: [] };
  const j = r.status === 0 ? boxdJson(r.stdout ?? "") : null;
  if (!j?.user_id) return { installed: true, loggedIn: false, orgs: [] };
  return { installed: true, loggedIn: true, user: j.display_name ?? j.user_id, orgs: (j.orgs ?? []).map((o: any) => ({ id: String(o.id), name: String(o.name ?? o.id), active: !!o.active })) };
}

/** A key just for capcomd, made with the logged-in boxd CLI: named, fenced to one org, revocable on its own. */
export function boxdKeyName(): string {
  return `capcomd-${hostname().split(".")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40) || "host"}`;
}
/** A key in the active org is made without `--org`: the boxd CLI rejects `keys create --org` for it ("org not found"
 *  with the id, a membership error with the name; checked 2026-10-24), and a key is fenced to the active org anyway. */
function mintBoxdKey(name: string, org: BoxdOrg): { key: string } | { error: string } {
  const r = spawnSync(boxdBin(), ["auth", "keys", "create", name, ...(org.active ? [] : ["--org", org.id]), "--json"], { encoding: "utf8", timeout: 30_000 });
  const j = r.status === 0 ? boxdJson(r.stdout ?? "") : null;
  if (typeof j?.api_key === "string" && j.api_key) return { key: j.api_key };
  return { error: (r.stderr || r.stdout || "no output").trim().split("\n").pop()!.slice(0, 200) };
}

/** Make a key with the boxd CLI when it's logged in; otherwise say exactly what the person has to do. */
async function keyFromBoxdCli(p: Prompter, v: Values): Promise<{ key: string; from: string } | Step> {
  const cli = boxdCli();
  const paste = "or paste an existing key when setup asks (interactive)";
  if (!cli.installed) return { step: "boxd key", ok: false, detail: "no boxd key, and the boxd CLI isn't installed", hint: `Install it (\`curl -fsSL https://boxd.sh/downloads/install.sh | sh\`), run \`boxd auth login\`, then run setup again; ${paste}, or export BOXD_API_KEY.` };
  if (!cli.loggedIn) return { step: "boxd key", ok: false, detail: "no boxd key, and the boxd CLI isn't logged in", hint: `Run \`boxd auth login\` (opens a browser), then run setup again; ${paste}, or export BOXD_API_KEY.` };
  const wanted = typeof v.org === "string" ? v.org : undefined;
  let org = wanted ? cli.orgs.find((o) => o.id === wanted || o.name === wanted) : cli.orgs.find((o) => o.active) ?? (cli.orgs.length === 1 ? cli.orgs[0] : undefined);
  if (wanted && !org) return { step: "boxd key", ok: false, detail: `you're not in a boxd org named ${wanted}`, hint: `Your orgs: ${cli.orgs.map((o) => o.name).join(", ")}. Pass one with --org.` };
  if (!org && p.interactive && cli.orgs.length) {
    const id = await p.choose("Which boxd org should capcomd's VMs run in?", cli.orgs.map((o) => ({ value: o.id, label: o.name })), cli.orgs[0]!.id);
    org = cli.orgs.find((o) => o.id === id);
  }
  if (!org) return { step: "boxd key", ok: false, detail: "you're in several boxd orgs and none is active", hint: `Pick one with --org (${cli.orgs.map((o) => o.name).join(", ")}), or \`boxd auth switch\`.` };
  const name = boxdKeyName();
  if (!(await p.confirm(`Create a boxd API key "${name}" for capcomd in org "${org.name}" (as ${cli.user})?`, true))) return { step: "boxd key", ok: false, detail: "no key created", hint: "Export BOXD_API_KEY, or run setup again and let it create one." };
  const m = mintBoxdKey(name, org);
  if ("error" in m) return { step: "boxd key", ok: false, detail: `boxd couldn't create a key: ${m.error}`, hint: org.active
    ? `Make one yourself (\`boxd auth keys create ${name}\`) and paste it, or export BOXD_API_KEY.`
    : `Switch to that org first (\`boxd auth switch\`, then run setup again), or make a key there yourself and export BOXD_API_KEY.` };
  return { key: m.key, from: `created "${name}" in ${org.name}; revoke with \`boxd auth keys rm ${name}\`` };
}

/**
 * 1a. The boxd key: from the environment or the keychain; else made with the logged-in boxd CLI (a key just for
 * capcomd, never shown); else pasted. Validated, then kept in the OS keychain.
 */
export interface KeyDeps {
  validate: (key: string) => Promise<boolean>; kcGet: () => string | null; kcSet: (key: string) => void; kcKind: () => string | null;
  /** Inside a boxd machine with credentials of its own (an agent like Hermes on boxd): no key needed. */
  machine?: () => Promise<{ inside: boolean; credentials: boolean; detail: string; name?: string }>;
}
const realKeyDeps: KeyDeps = { validate: validBoxdKey, kcGet: () => keychainGet(), kcSet: (k) => keychainSet(k), kcKind: () => keychainKind(), machine: async () => (await import("../../providers/boxd-machine")).boxdMachine() };

export async function boxdKeyStep(p: Prompter, v: Values, deps: KeyDeps = realKeyDeps): Promise<Step> {
  const validBoxdKey = deps.validate;
  let key = process.env.BOXD_API_KEY ?? "";
  let from = key ? "environment" : "";
  if (!key) { const k = deps.kcGet(); if (k) { key = k; from = "keychain"; } }
  // No key, inside a boxd machine that has credentials of its own: use them (said, and asked when someone is there).
  if (!key && deps.machine) {
    const m = await deps.machine();
    if (m.credentials && (!p.interactive || await p.confirm(`${m.detail.replace(": using its credentials", "")}. Use its credentials instead of a boxd API key?`, true))) {
      // Recorded, so capcomd processes started without the login shell's BOXD_VM_* (an MCP server Hermes starts, the
      // engine as a service) still know to use the machine's credentials.
      writeConfig(userConfigPath(), { env: { CAPCOMD_SANDBOX: "boxd", CAPCOMD_BOXD_MACHINE: m.name ?? "1" } });
      return { step: "boxd key", ok: true, detail: `none needed: ${m.detail}` };
    }
  }
  if (key && !(await validBoxdKey(key))) {
    if (from === "environment") return { step: "boxd key", ok: false, detail: "BOXD_API_KEY was rejected by boxd", hint: "Check it with `boxd auth keys list`, or unset it and run setup again to create one." };
    key = ""; from = ""; // a stale keychain key: replace it
  }
  if (!key) {
    const made = await keyFromBoxdCli(p, v);
    if ("key" in made) { key = made.key; from = made.from; }
    else {
      if (!p.interactive) return made;
      key = await p.secret(`boxd API key (bxd_…). ${made.detail}; ${made.hint}`);
      from = "entered";
    }
    if (!(await validBoxdKey(key))) return { step: "boxd key", ok: false, detail: `the key (${from}) was rejected by boxd`, hint: "Check it with `boxd auth keys list`, or create a new one." };
  }
  process.env.BOXD_API_KEY = key;
  let stored = from === "keychain" ? "keychain" : "";
  if (!stored && v["no-store"] !== true) {
    const kc = deps.kcKind();
    if (kc && await p.confirm(`Keep the key in the ${kc === "macos" ? "macOS Keychain" : "Secret Service"}?`, true)) { deps.kcSet(key); stored = "keychain"; }
    // A key setup just created exists nowhere else: without a keychain it goes to the 0600 file rather than be lost.
    else if (!kc && (from.startsWith("created") || (p.interactive && await p.confirm(`No OS keychain found. Store the key in ${join(capcomdHome(), "credentials")} (readable only by you)?`, false)))) {
      mkdirSync(capcomdHome(), { recursive: true });
      writeFileSync(join(capcomdHome(), "credentials"), JSON.stringify({ BOXD_API_KEY: key }) + "\n", { mode: 0o600 });
      stored = "file";
    }
  }
  writeConfig(userConfigPath(), { env: { CAPCOMD_SANDBOX: "boxd" }, ...(stored ? { boxdKey: stored as "keychain" | "file" } : {}) });
  return { step: "boxd key", ok: true, detail: `valid (${from})${stored ? `, kept in the ${stored}` : ", not stored: export BOXD_API_KEY in each shell"}` };
}

/** 1b-d. The env snapshot, agent logins (plan or API key) and doctor. */
export async function agentAccountsStep(p: Prompter, v: Values, log: (s: string) => void): Promise<Step[]> {
  const steps: Step[] = [];
  const env = { CAPCOMD_SANDBOX: "boxd" };
  log("  building the agent environment snapshot (once; skipped when current)…");
  const b = self(["env", "build"], { env, inherit: p.interactive });
  steps.push({ step: "env snapshot", ok: b.code === 0, detail: b.code === 0 ? "ready" : "env build failed", ...(b.code ? { hint: "Run `capcomd env build` to see why." } : {}) });
  if (b.code) return steps;
  const which = String(v.agents ?? await p.choose("Which coding agents?", [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }, { value: "claude,codex", label: "Both" }], "claude"));
  const agents = which.split(",").map((s) => s.trim()).filter((a) => a === "claude" || a === "codex");
  const status = json(self(["auth", "status", "--json"], { env }).stdout)?.profiles ?? [];
  for (const a of agents) {
    const id = a === "claude" ? "claude-code" : "codex";
    const keyVar = a === "claude" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
    const auth = String(v.auth ?? await p.choose(`${a === "claude" ? "Claude Code" : "Codex"}: log in with`, [{ value: "subscription", label: a === "claude" ? "my Claude plan" : "my ChatGPT plan" }, { value: "apikey", label: `an API key (${keyVar})` }], "subscription"));
    ((v as any)._auths ??= {})[a] = auth; // the profiles (project step) use the login chosen here
    if (auth === "apikey") {
      if (!process.env[keyVar]) { steps.push({ step: `${a} login`, ok: false, detail: `${keyVar} is not set`, hint: `Export ${keyVar}, then \`capcomd secrets sync\`.` }); continue; }
      const s = self(["secrets", "sync"], { env });
      steps.push({ step: `${a} login`, ok: s.code === 0, detail: s.code === 0 ? `API key stored as a boxd host-bound secret` : "secrets sync failed" });
      continue;
    }
    const have = status.find((x: any) => x.agent === id);
    if (have?.present && have.valid !== false && v["relogin"] !== true) { steps.push({ step: `${a} login`, ok: true, detail: `already logged in (${have.store})` }); continue; }
    if (!p.interactive) { steps.push({ step: `${a} login`, ok: false, detail: "not logged in", hint: `Run \`capcomd auth login ${a}\` in a terminal (it opens a browser login).` }); continue; }
    log(`  logging in ${a} with your plan (a browser window or a code to enter)…`);
    const l = self(["auth", "login", a], { env, inherit: true });
    steps.push({ step: `${a} login`, ok: l.code === 0, detail: l.code === 0 ? "logged in" : "login didn't finish", ...(l.code ? { hint: `Retry with \`capcomd auth login ${a}\`.` } : {}) });
  }
  log("  checking each agent inside a VM (doctor)…");
  const d = self(["doctor", "--strict"], { env, inherit: p.interactive });
  steps.push({ step: "doctor", ok: d.code === 0, detail: d.code === 0 ? "every agent answered from a VM" : "an agent didn't work", ...(d.code ? { hint: "Run `capcomd doctor` for details." } : {}) });
  writeConfig(userConfigPath(), { env: { CAPCOMD_SANDBOX: "boxd" } });
  (v as any)._agents = agents;
  return steps;
}

/**
 * 2. The project: repository, target, merge mode, a default check and reviewer, and the agent profiles. The questions
 * are asked here; the decisions and the writing are src/config/project-setup.ts's (POST /v1/projects calls it too).
 */
export async function projectStep(p: Prompter, v: Values, cwd = process.cwd(), log: (s: string) => void = () => {}): Promise<Step[]> {
  // The project's settings live in its checkout (.capcomd/): the one setup runs in, else the one the person names.
  // Never the home directory: its .capcomd/config.json is capcomd's user config, so the project would apply everywhere.
  const here = tildePath(cwd);
  let dir = gitRoot(cwd);
  if (!dir && p.interactive) {
    const guess = recentCheckout();
    const given = (await p.ask(`${here} isn't a git checkout. Path to your project's checkout (its settings go in its .capcomd/)`, guess ? tildePath(guess) : "")).trim();
    dir = given ? gitRoot(resolve(given.replace(/^~(?=$|\/)/, homedir()))) : null;
    if (!dir) return [{ step: "project", ok: false, detail: given ? `${given} isn't a git checkout` : "no project checkout", hint: "Clone your repository, then run `capcomd setup project` inside it." }];
  }
  if (!dir) {
    if (v.repo === undefined) return [{ step: "project", ok: false, detail: `${here} isn't a git checkout`, hint: "Run `capcomd setup project` inside your repository (its settings go in its .capcomd/), or pass --repo <url>." }];
    dir = cwd;
  }
  // The project's config file must not be capcomd's own (setup run in the home directory, or CAPCOMD_HOME's parent).
  if (isUserConfigDir(dir)) return [{ step: "project", ok: false, detail: "won't keep project settings in your home directory (that's where capcomd's own settings are)", hint: "Run `capcomd setup project` inside your repository, or pass --repo <url> in a directory for that project." }];
  const origin = originUrl(dir);
  const repo = httpsRemote(String(v.repo ?? await p.ask("Repository the agents work on", origin)));
  if (!repo) return [{ step: "project", ok: false, detail: "no repository", hint: "Run setup inside a git checkout, or pass --repo <url>." }];
  const head = originHead(dir);
  // Asked only when the person chooses: pull requests are suggested when the repository's forge has them and the
  // user's own login at it is on this machine (plugin API §7.4 `login`), named after it ("(GitHub)").
  const mode = String(v.mode ?? await (async () => {
    const F = await import("../../plugins/forges");
    const forge = await F.forgeFor({ remote: repo }).catch(() => null);
    const prs = forge?.describe().pullRequests ? forge : null;
    const ok = !!prs && (await F.forgeLogin(prs, { use: "pullRequests" })).ok;
    const label = prs?.describe().label ?? F.orList(await F.pullRequestLabels());
    return p.choose("How should verified work land?", [{ value: "pr", label: `as a pull request merged by capcomd${label ? ` (${label})` : ""}` }, { value: "direct", label: "pushed directly to the target branch" }], ok ? "pr" : "direct");
  })());
  // The suggestion is origin's default branch as git knows it (origin/HEAD, else what the remote reports): never a
  // guessed "main". Without one, the person names it (with --yes: --target).
  // Re-running setup keeps the project's target. Unknown: none is written, and each run asks for its base.
  const had = projectValues(dir)?.target ?? "";
  // Asked by origin's URL, outside any repository (src/merge/host-git.ts), so the checkout's git settings play no part.
  const originAt = /^[a-z+]+:\/\/|^[^/]+@[^:/]+:/i.test(origin) || origin.startsWith("/") ? origin : resolve(dir, origin);
  const remoteHead = had || head || (origin ? (await (await import("../../merge/host-git")).remoteDefaultBranch(originAt, {
    timeoutMs: 15_000, env: { GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes -o ConnectTimeout=5" },
  }).catch(() => null)) ?? "" : "");
  const target = String(v.target ?? await p.ask("Target branch: where runs start from and where their pull requests go (e.g. main, dev or develop; empty: each run asks)", remoteHead)).trim() || null;
  const check = String(v.check ?? await p.ask("The check every change must pass (a command; empty for none)", suggestCheck(dir) ?? ""));
  const agents: string[] = (v as any)._agents ?? String(v.agents ?? "claude").split(",");
  const authOf = (a: string) => String((v as any)._auths?.[a] ?? v.auth ?? "subscription");
  // No turn, time or money limits on the profiles (ADR-019): agents work as long as they make progress. A plan
  // login is already paid for; with an API key, a cap per run is asked once (empty: no limit).
  let cap: string | null = null;
  if (agents.some((a) => authOf(a) === "apikey")) {
    const b = parseBudget(String(v.budget ?? await p.ask("Your agents bill an API key. Cap the spend per run, in USD (empty for no limit)", "")));
    if ("error" in b) return [{ step: "project", ok: false, detail: b.error, hint: "Pass --budget 20 (USD per run), or leave it empty for no limit." }];
    cap = b.cap;
  }
  // The project's sandbox (`--sandbox docker|boxd`): where its runs' agents and checks run, over your user config's.
  let sandbox: string | null = null;
  if (v.sandbox !== undefined) {
    const R = await import("../../providers/registry");
    const n = String(v.sandbox).trim().toLowerCase();
    if (!R.isListedProvider(n)) return [{ step: "project", ok: false, detail: `--sandbox ${String(v.sandbox)}?`, hint: `Name where this project's agents run: ${R.LISTED_PROVIDERS.join(" or ")}.` }];
    sandbox = n;
  }
  const plan = planProject({ dir, repo, mode, target, check, agents, authOf, cap });
  if (sandbox) plan.patch.env = { ...plan.patch.env, CAPCOMD_SANDBOX: sandbox };
  const { made, kept, consolidator } = writeProject(plan);
  // On the projects list the MCP server reads, so an agent's capcomd_projects (and capcomd_setup {project}) sees it now.
  const P = await import("../../config/projects");
  const listed = P.registerProject(dir, { makeDefault: v["default-project"] === true });
  const env = await envImageStep(p, v, dir, log);
  return [
    { step: "project", ok: true, detail: `${repo} → ${target ?? "no target branch (each run asks for its base; --target B sets one)"} (${mode})${check ? `, check unit='${check}'` : ""}, reviewer on${cap ? `, spend capped at ${cap} per run` : ""}; saved to ${plan.configPath}` },
    { step: "profiles", ok: true, detail: `${made.length ? `added ${made.join(", ")}` : "none added"}${kept.length ? `; kept existing ${kept.join(", ")}` : ""} (${plan.profilesDir})` },
    // Every project gets the consolidator (ADR-025 D17); a planner the project kept that can't spawn it is advice.
    ...(consolidator?.missing === "planner" ? [{ step: "consolidator", ok: true, advice: true, detail: consolidator.detail, command: consolidator.command, hint: `Run \`${consolidator.command}\` in ${tildePath(dir)} so the planner can spawn it.` }] : []),
    { step: "project list", ok: true, detail: P.registeredLine(listed, userConfigPath()) },
    ...env,
  ];
}

/**
 * Docker only: the env image agents of the project at `dir` boot from, and whether it holds a warm checkout of this
 * repository (src/env/warm.ts). A step with the command when `capcomd env build --sandbox docker` would help; agents
 * work without it (they clone and install), so a missing one is advice, not a failure.
 */
export async function envImageCheck(dir: string, o: { status?: typeof import("../../env/warm").warmTemplateStatus } = {}): Promise<Step[]> {
  let env: Record<string, string | undefined>;
  try { env = (await import("../../api/create-run")).launchContext(dir).env; } catch { return []; }
  const w = await (o.status ?? (await import("../../env/warm")).warmTemplateStatus)(env);
  if (w.state === "no-repo") return [];
  return [{ step: "env image", ok: true, detail: w.detail, ...(w.ok ? {} : { advice: true }), ...(w.command ? { command: w.command, hint: `Run \`${w.command}\` in ${tildePath(dir)} (a few minutes): agents then start from a warm checkout with its dependencies installed instead of cloning.` } : {}) }];
}

/**
 * After `setup project` on Docker: the env image check, and an offer to run the build when it would help (asked in a
 * terminal; `--env-build` runs it without asking; `--yes` alone never starts it).
 */
async function envImageStep(p: Prompter, v: Values, dir: string, log: (s: string) => void): Promise<Step[]> {
  const { configuredSandbox } = await import("../../config/sandbox");
  if (configuredSandbox(dir).name !== "docker") return [];
  const steps = await envImageCheck(dir);
  const s = steps[0];
  if (!s?.command || v["no-env-build"] === true) return steps;
  const go = v["env-build"] === true || (p.interactive && await p.confirm(`${s.detail}. Build the Docker env image with a warm checkout now (\`${s.command}\`, a few minutes)?`, true));
  if (!go) return steps;
  log(`  ${s.command} (a few minutes)…`);
  const b = self(["env", "build", "--sandbox", "docker"], { cwd: dir, inherit: p.interactive });
  return [b.code === 0 ? { step: "env image", ok: true, detail: "built: agents start from a warm checkout of this repository" } : { step: "env image", ok: false, detail: "env build failed", command: s.command, hint: `Run \`${s.command}\` in ${tildePath(dir)} to see why.` }];
}

/** `setup agent` in a project's checkout: it goes on the projects list the MCP tools read (`--default-project`: the default). */
function listProjectHere(v: Values, cwd: string): Step | null {
  const P = require("../../config/projects") as typeof import("../../config/projects");
  const dir = P.projectDirOf(cwd);
  if (!dir || isUserConfigDir(dir)) return v["default-project"] === true ? { step: "project list", ok: false, detail: "--default-project needs a project here", hint: "Run it in your repository's checkout, after `capcomd setup project`." } : null;
  return { step: "project list", ok: true, detail: P.registeredLine(P.registerProject(dir, { makeDefault: v["default-project"] === true }), userConfigPath()) };
}

/** `~/x` for a path under the home directory. */
const tildePath = (d: string) => { const h = resolve(homedir()); const r = resolve(d); return r === h ? "~" : r.startsWith(`${h}/`) ? `~${r.slice(h.length)}` : r; };
/** The checkout of the most recent run started from one (the runs index records where), as a default to offer. */
function recentCheckout(): string | null {
  try {
    const { recentRuns } = require("../../primitives/ops") as typeof import("../../primitives/ops");
    for (const r of recentRuns(20)) {
      const t = sh("git", ["rev-parse", "--show-toplevel"], r.cwd);
      if (t.code === 0 && t.out) return t.out;
    }
  } catch {}
  return null;
}

/** Where the capcomd plugin comes from: this repository's marketplace (CAPCOMD_PLUGIN_MARKETPLACE: a path, for tests). */
export const pluginMarketplace = () => process.env.CAPCOMD_PLUGIN_MARKETPLACE ?? "MarvinAmador7/capcomd";
const claudeBin = () => process.env.CAPCOMD_CLAUDE_CLI ?? "claude";
const codexBin = () => process.env.CAPCOMD_CODEX_CLI ?? "codex";
const runs = (cmd: string) => { const r = spawnSync(cmd, ["--version"], { encoding: "utf8", timeout: 15_000 }); return !r.error && r.status === 0; };
const legacySkill = () => join(homedir(), ".claude", "skills", "capcomd-orchestration");

/** Is the capcomd plugin installed and enabled in Claude Code? */
export function claudePluginInstalled(): boolean {
  const r = spawnSync(claudeBin(), ["plugin", "list", "--json"], { encoding: "utf8", timeout: 30_000 });
  if (r.error || r.status !== 0) return false;
  try { return (JSON.parse(r.stdout) as any[]).some((x) => String(x.id).startsWith("capcomd@") && x.enabled !== false); } catch { return false; }
}

/**
 * 3. capcomd in your agents: the plugin (the MCP tools and the orchestration and setup skills) for Claude Code and
 * Codex. Without either CLI, the orchestration skill for Claude Code and the line that registers the MCP server.
 */
export async function agentIntegrationStep(p: Prompter, v: Values, cwd = process.cwd()): Promise<Step[]> {
  const steps: Step[] = [];
  const hermes = v["no-hermes"] === true ? null : await hermesStep(p, v, cwd);
  // In a project's checkout: it goes on the projects list the MCP tools read (with or without Hermes).
  const listed = listProjectHere(v, cwd);
  if (listed) steps.push(listed);
  if (v["no-skill"] === true || v["no-plugin"] === true) return [...steps, { step: "agent plugin", ok: true, detail: "skipped" }, ...(hermes ? [hermes] : [])];
  const source = pluginMarketplace();
  const hasClaude = runs(claudeBin()), hasCodex = runs(codexBin());
  const tryIt = `Then ask your agent: "Use capcomd to fix the failing tests: one worker per file, each verified and reviewed, then merged."`;
  if (hermes) steps.push(hermes);
  if (hasClaude && await p.confirm("Install the capcomd plugin in Claude Code (MCP tools and skills)?", true)) {
    const r = spawnSync(claudeBin(), ["plugin", "install", "capcomd", "--marketplace", source, "--json"], { encoding: "utf8", timeout: 300_000 });
    const out: any = json(r.stdout ?? "");
    const ok = r.status === 0 && (out?.outcome === "ok" || claudePluginInstalled());
    // The plugin carries the skill now; an older copy setup made would load twice.
    if (ok && existsSync(join(legacySkill(), "SKILL.md"))) rmSync(legacySkill(), { recursive: true, force: true });
    steps.push(ok
      ? { step: "claude plugin", ok, detail: `installed capcomd@capcomd (from ${source}). Restart Claude Code, or run /reload-plugins. ${tryIt}` }
      : { step: "claude plugin", ok, detail: `install failed: ${(out?.message ?? r.stderr ?? r.stdout ?? "").toString().trim().slice(0, 200)}`, hint: `In Claude Code: \`/plugin install capcomd --marketplace ${source}\`.` });
  }
  if (hasCodex && await p.confirm("Add the capcomd plugin marketplace to Codex?", true)) {
    const r = spawnSync(codexBin(), ["plugin", "marketplace", "add", source], { encoding: "utf8", timeout: 300_000 });
    const ok = r.status === 0 || /already/i.test(`${r.stdout}${r.stderr}`);
    steps.push(ok
      ? { step: "codex plugin", ok, detail: `marketplace added (${source}): install capcomd from /plugins in Codex. ${tryIt}` }
      : { step: "codex plugin", ok, detail: `marketplace add failed: ${(r.stderr || r.stdout || "").trim().slice(0, 200)}`, hint: `Run \`codex plugin marketplace add ${source}\`, then install capcomd from /plugins.` });
  }
  if (steps.some((x) => x !== listed)) return [...steps.filter((x) => x !== hermes), ...(hermes ? [hermes] : [])];
  const pre = steps.filter((x) => x !== hermes);
  // No plugin host: the skill alone (agents with a shell use the CLI), and how to register the MCP server.
  if (!(await p.confirm("No Claude Code or Codex CLI found. Install the capcomd skill for Claude Code anyway?", true))) return [...pre, { step: "agent skill", ok: true, detail: "skipped" }];
  mkdirSync(legacySkill(), { recursive: true });
  writeFileSync(join(legacySkill(), "SKILL.md"), ORCHESTRATION_SKILL);
  return [...pre, { step: "agent skill", ok: true, detail: `skill installed in ${legacySkill()}; for the MCP tools: \`claude mcp add capcomd -- capcomd mcp\`. ${tryIt}` }];
}

/**
 * 3b. capcomd in Hermes, when Hermes is installed: `capcomd mcp` in its config.yaml (one mcp_servers.capcomd entry for
 * all projects, `trust: untrusted` so Hermes asks before merge/cancel/approve), this checkout added to capcomd's
 * project list, the capcomd skills in its skills directory, and who approves merges into protected branches (asked:
 * capcomd asks you itself in Hermes (elicit, recommended), or you in a terminal). Null when there's no Hermes.
 */
export async function hermesStep(p: Prompter, v: Values, cwd = process.cwd(), machine: KeyDeps["machine"] = realKeyDeps.machine): Promise<Step | null> {
  const H = await import("../../plugins/front/hermes-config");
  const P = await import("../../config/projects");
  const h = H.detectHermes();
  if (!h.found) return null;
  if (v.approvals !== undefined && !["human", "elicit", "client-confirmed"].includes(String(v.approvals))) return { step: "hermes", ok: false, detail: `--approvals ${String(v.approvals)}?`, hint: "--approvals elicit (capcomd asks you itself in Hermes; recommended) or human (you run `capcomd approve`). client-confirmed still works but isn't recommended." };
  const where = `${H.tilde(h.home)}${h.profile ? ` (profile ${h.profile})` : ""}`;
  if (!h.homeExists) return { step: "hermes", ok: false, detail: `Hermes is installed (${h.bin}) but not set up yet (no ${H.tilde(h.home)})`, hint: "Run `hermes setup` once, then `capcomd setup agent`." };
  if (!(await p.confirm(`Add capcomd to Hermes in ${where} (its MCP tools and skills)?`, true))) return { step: "hermes", ok: true, detail: "skipped" };
  const cfg = H.readHermesConfig(h.config);
  if (!cfg.ok) return { step: "hermes", ok: false, detail: `can't read ${H.tilde(h.config)}: ${cfg.error}; left it as it is`, hint: "Fix the file (Hermes can't read it either), then run `capcomd setup agent` again." };
  // The project this checkout is: its .capcomd/config.json (not capcomd's own config).
  const projPath = projectConfigPath(cwd);
  const project = projPath ? dirname(dirname(projPath)) : null;
  const perProject = v["hermes-entry-per-project"] === true;
  if (perProject && !project) return { step: "hermes", ok: false, detail: "--hermes-entry-per-project needs a project here", hint: "Run it in your repository's checkout (after `capcomd setup project`)." };
  const notes: string[] = [];
  // One entry for every project: an entry an older setup pinned to a folder (`cwd`) is unpinned, and that folder joins
  // the project list.
  const old = cfg.js?.mcp_servers?.[H.HERMES_SERVER]?.cwd;
  if (!perProject && typeof old === "string" && old && existsSync(old)) {
    const m = P.addProject(old);
    if (m.added) notes.push(`moved ${tildePath(old)} from Hermes's capcomd entry to capcomd's projects (as ${m.project.name})`);
  }
  let me: { name: string; path: string } | null = null;
  if (project) {
    const a = P.addProject(project);
    me = a.project;
    if (v["default-project"] === true && P.readProjects().default !== me.name) {
      const cur = P.readProjects();
      writeConfig(userConfigPath(), { projects: { list: cur.list, default: me.name } });
      notes.push(`${me.name} is the default project`);
    } else if (a.added) notes.push(`added ${me.name} (${tildePath(project)}) to capcomd's projects${a.madeDefault ? ", the default" : ""}`);
  }
  const server = perProject && me ? H.hermesProjectServer(me.name) : H.HERMES_SERVER;
  const entry = { ...H.capcomdMcpCommand(), ...(perProject && project ? { cwd: project } : {}), ...(process.env.CAPCOMD_HOME ? { env: { CAPCOMD_HOME: resolve(process.env.CAPCOMD_HOME) } } : {}), trust: "untrusted" as const, timeout: H.HERMES_TOOL_TIMEOUT };
  const edit = H.editHermesConfig(cfg.src, entry, { server });
  if (!edit.ok) {
    const snippet = `mcp_servers:\n  ${server}:\n    command: ${JSON.stringify(entry.command)}\n    args: ${JSON.stringify(entry.args)}${perProject && project ? `\n    cwd: ${JSON.stringify(project)}` : ""}\n    trust: untrusted\n    timeout: ${H.HERMES_TOOL_TIMEOUT}`;
    return { step: "hermes", ok: false, detail: `didn't change ${H.tilde(h.config)}: ${edit.error}`, hint: `Add this to it by hand:\n${snippet}` };
  }
  if (edit.changes.length) H.writeHermesConfig(h.config, edit.text);
  const sk = H.installHermesSkills(h.home);
  notes.unshift(edit.changes.length ? `${H.tilde(h.config)}: ${edit.changes.join("; ")}` : `${H.tilde(h.config)} already had capcomd`);
  const skillsSaid = [sk.added.length ? `added ${sk.added.join(", ")}` : "", sk.updated.length ? `updated ${sk.updated.join(", ")}` : "", sk.current.length ? `${sk.current.join(", ")} current` : "",
    sk.kept.length ? `kept your edited ${sk.kept.join(", ")} (delete it and re-run to get capcomd's)` : ""].filter(Boolean).join(", ");
  notes.push(`skills in ${H.tilde(sk.dir)}: ${skillsSaid}`);
  const all = P.readProjects();
  notes.push(perProject ? `mcp_servers.${server} serves only ${me!.name}` : all.list.length ? `one capcomd for ${all.list.length} project${all.list.length === 1 ? "" : "s"} (${all.list.map((x) => x.name + (x.name === all.default ? " (default)" : "")).join(", ")}): ask Hermes about any of them by name` : "no project yet: run `capcomd setup agent` in your repository so Hermes's capcomd can work on it");
  // Who approves merges into protected branches: capcomd asking you itself in Hermes (elicit, recommended), or you in a
  // terminal. Asked in a terminal; --approvals sets it; --yes alone changes nothing.
  if (project && projPath) {
    const drv = readConfig(projPath).driver ?? {};
    const cur = drv.approvals ?? "human";
    const off = cfg.js?.approvals?.mode === false || cfg.js?.approvals?.mode === "off";
    let want = typeof v.approvals === "string" ? v.approvals : null;
    if (!want && p.interactive) want = await p.choose("Merges into protected branches (like main) wait for an approval. Who approves them?", [
      { value: "elicit", label: "you, in Hermes: capcomd itself asks you (a prompt, or buttons in Telegram/Slack), recommended" },
      { value: "human", label: "you, in a terminal: `capcomd approve`" },
    ], cur === "human" && drv.approvals === "human" ? "human" : "elicit");
    const hermesElicitOff = cfg.js?.mcp_servers?.[server]?.elicitation?.enabled === false;
    if (want === "client-confirmed" && off) notes.push("approvals left to you: Hermes's approvals.mode is off, so it wouldn't ask you first (`--approvals elicit` works with any mode)");
    else if (want === "elicit") {
      const clients = [...new Set([...(drv.elicitClients ?? []), HERMES_CLIENT])];
      if (cur !== "elicit" || JSON.stringify(drv.elicitClients ?? null) !== JSON.stringify(clients)) writeConfig(projPath, { driver: { ...drv, approvals: "elicit", elicitClients: clients } });
      notes.push(`capcomd asks you itself in Hermes before a merge into a protected branch; only your accept approves (driver.approvals: elicit, for ${clients.join(", ")})`);
      if (hermesElicitOff) notes.push(`Hermes has elicitation turned off for capcomd (mcp_servers.${server}.elicitation.enabled: false): turn it on, or approve with \`capcomd approve\``);
    } else if (want && want !== cur) {
      writeConfig(projPath, { driver: { ...drv, approvals: want as "human" | "client-confirmed" } });
      notes.push(want === "client-confirmed" ? "Hermes may approve merges after asking you (driver.approvals: client-confirmed; `--approvals elicit` is safer: /yolo, approvals off or an \"Always\" answer skip Hermes's card)" : "merges into protected branches wait for you (`capcomd approve`)");
    } else notes.push(cur === "elicit" ? "capcomd asks you itself in Hermes before a merge into a protected branch (driver.approvals: elicit)"
      : cur === "client-confirmed" ? (off ? "driver.approvals is client-confirmed, but Hermes's approvals.mode is off: it won't ask you first; use `--approvals elicit`" : "Hermes approves merges after asking you (client-confirmed; `--approvals elicit` is safer)")
      : "merges into protected branches wait for you (`capcomd approve`; `--approvals elicit` lets capcomd ask you in Hermes)");
  }
  if (!project && typeof v.approvals === "string") notes.push("--approvals not applied: it's a project setting, and there's no project here");
  // Inside a boxd machine without a key, the MCP server Hermes starts doesn't see BOXD_VM_*: record the machine.
  if (!process.env.BOXD_API_KEY && !readConfig(userConfigPath()).env?.CAPCOMD_BOXD_MACHINE && machine) {
    const m = await machine();
    if (m.credentials) { writeConfig(userConfigPath(), { env: { CAPCOMD_BOXD_MACHINE: m.name ?? "1" } }); notes.push(`boxd: using machine ${m.name ?? "(this one)"}'s credentials`); }
  }
  const tryIt = `In Hermes, /reload-mcp (a running gateway picks it up within a minute), then ask it: "Use capcomd${me ? ` on ${me.name}` : ""} to fix the failing tests: one worker per file, each verified and reviewed, then merged."`;
  return { step: "hermes", ok: true, detail: `${notes.join("; ")}. ${tryIt}` };
}

/** Hermes's MCP client name (initialize clientInfo.name; NousResearch/hermes-agent tools/mcp_tool_transport.py). */
export const HERMES_CLIENT = "hermes-agent";

/**
 * 4. The watchdog (plugin API §16.4): a built-in that's off until setup turns it on, with its defaults, in the user's
 * config (`plugins.watchdog.enabled`). One you turned off stays off; `--no-watchdog` leaves it as it is. Before the
 * service step, so an engine that service starts has it.
 */
export function watchdogStep(v: Values, env: Record<string, string | undefined> = process.env): Step {
  const path = userConfigPath(env);
  const set = readConfig(path).plugins?.watchdog ?? {};
  const W = require("../../plugins/watchdog") as typeof import("../../plugins/watchdog");
  const props = (W.manifest.config as { properties: Record<string, { default: number }> }).properties;
  const num = (k: string) => (typeof set[k] === "number" ? (set[k] as number) : props[k]!.default);
  const what = `an agent whose work hasn't changed for ${W.spoken(num("stalledAfterMs"))} gets a stalled notice${num("stopAfterMs") > 0 ? `, and is stopped after ${W.spoken(num("stopAfterMs"))}` : ""}`;
  const where = `plugins.watchdog in ${path}`;
  // A stall limit shorter than progress takes to show flags agents that are working: said, not refused.
  const warning = W.configWarning({ stalledAfterMs: num("stalledAfterMs") });
  const warn = warning ? { advice: true, hint: `${warning}. Set stalledAfterMs to ${W.PROGRESS_SIGNAL_MS} or more in ${where}.` } : {};
  if (set.enabled === false) return { step: "watchdog", ok: true, detail: `off: turned off in ${where}` };
  if (set.enabled === true) return { step: "watchdog", ok: true, detail: `on: ${what}`, ...warn };
  if (v["no-watchdog"] === true) return { step: "watchdog", ok: true, detail: `off (--no-watchdog): turn it on with "enabled": true in ${where}` };
  writeConfig(path, { plugins: { watchdog: { enabled: true } } });
  return { step: "watchdog", ok: true, detail: `on: ${what} (${where}; a running engine picks it up when it restarts)`, ...warn };
}

/** 4. The engine as a background service. */
export async function serviceStep(p: Prompter, v: Values): Promise<Step> {
  if (v["no-service"] === true || !(v.service === true || await p.confirm("Run the capcomd engine in the background (starts at login)?", true))) return { step: "engine", ok: true, detail: "not installed as a service: run `capcomd serve` when you need it" };
  const S = await import("./service");
  const r: any = await S.serviceInstall({});
  return { step: "engine", ok: !!r.running, detail: r.running ? `background service on :${r.port} (${r.path})` : `service installed but not answering yet; see ${r.log}`, ...(r.running ? {} : { hint: "Check `capcomd service status`." }) };
}

/**
 * ADR-028 §4: on This Mac, Codex's own sandbox (workspace-write) can't reach the iOS Simulator. When the project looks
 * like an Apple app (src/config/apple-project.ts) and a Codex profile would run in that
 * sandbox there, say once how to switch, in both places it can be set. A hint only: nothing is changed.
 */
export function hostSimulatorHint(cwd = process.cwd(), env: Record<string, string | undefined> = process.env): string | null {
  const { projectDirOf } = require("../../config/projects") as typeof import("../../config/projects");
  const { isAppleProject } = require("../../config/apple-project") as typeof import("../../config/apple-project");
  if (!isAppleProject(projectDirOf(cwd, env) ?? cwd)) return null;
  const P = require("../../profiles") as typeof import("../../profiles");
  const { env: envVar } = require("../../utils/env") as typeof import("../../utils/env");
  const { defaultAgentsFile } = require("../../utils/home") as typeof import("../../utils/home");
  const { loadAgentConfig } = require("../../agents/config") as typeof import("../../agents/config");
  let agents: Record<string, { provider?: string }>;
  try { agents = P.readProfiles(envVar("AGENTS_FILE", env) ?? defaultAgentsFile(env, cwd), env).agents as any; } catch { return null; }
  const sandboxed = Object.entries(agents ?? {}).filter(([name, s]) => {
    if (s?.provider !== "codex") return false;
    try { return loadAgentConfig({ ...env, CAPCOMD_SANDBOX: "host" }, name).codexSandbox !== "danger-full-access"; } catch { return false; }
  }).map(([n]) => n);
  if (!sandboxed.length) return null;
  return `Codex ${sandboxed.length === 1 ? "profile" : "profiles"} ${sandboxed.join(", ")} ${sandboxed.length === 1 ? "runs" : "run"} in Codex's own sandbox on This Mac, which can't use the iOS Simulator: simulator tests will fail there. To let a Codex agent run them, set its profile's "On This Mac" to Full access (Team › the profile, or \`hostSandbox: full\` in its file), or make Full access the default in Settings › This Mac › Agent permissions (\`sandboxes.host.agentPermissions: "full"\`). Full access runs the agent as you, with no sandbox.`;
}

/**
 * The plan logins the agent profiles a project's runs use need: one per provider with a subscription profile
 * ("claude-code" for claude). Null when there are no profiles to tell (none yet, or the file doesn't read): then every
 * login counts.
 */
export function loginsNeeded(cwd = process.cwd(), env: Record<string, string | undefined> = process.env): Set<string> | null {
  const P = require("../../profiles") as typeof import("../../profiles");
  const { env: envVar } = require("../../utils/env") as typeof import("../../utils/env");
  const { defaultAgentsFile } = require("../../utils/home") as typeof import("../../utils/home");
  let agents: Record<string, { provider?: string; auth?: string }>;
  try { agents = P.readProfiles(envVar("AGENTS_FILE", env) ?? defaultAgentsFile(env, cwd), env).agents as any; } catch { return null; }
  const specs = Object.values(agents ?? {});
  if (!specs.length) return null;
  return new Set(specs.filter((s) => s.auth === "subscription").map((s) => (!s.provider || s.provider === "claude" ? "claude-code" : s.provider)));
}

/** The plan logins' steps: only the ones `needed` names (null: all) gate setup; a Claude-only project needs no Codex login. */
export function loginSteps(auth: Array<{ agent: string; present?: boolean; valid?: boolean; detail?: string; store?: string }>, needed: Set<string> | null, sandbox: string | null): Step[] {
  return auth.map((a) => {
    const ok = !!a.present && a.valid !== false;
    const name = a.agent === "claude-code" ? "claude" : a.agent;
    if (needed && !needed.has(a.agent) && !ok) return { step: `${a.agent} login`, ok: true, detail: `not needed: no profile here uses ${name} with a plan login (${a.present ? a.detail ?? "not valid" : "not logged in"})` };
    return { step: `${a.agent} login`, ok, detail: `${a.detail ?? (a.present ? a.store : "not logged in")}${sandbox ? ` (${sandbox})` : ""}`, ...(a.present ? {} : { hint: `Run \`capcomd auth login ${name} --sandbox ${sandbox}\` in a terminal.` }) };
  });
}

/** `capcomd setup --check`: what's configured and working, without changing anything. `mcpClient`: asked by an agent
 *  through capcomd's MCP server (capcomd_setup), which has capcomd's tools already, plugin or not. */
export async function checkSetup(cwd = process.cwd(), o: { mcpClient?: boolean } = {}): Promise<Step[]> {
  const out: Step[] = [];
  const user = readConfig(userConfigPath());
  const projPath = projectConfigPath(cwd);
  const proj = readConfig(projPath);
  // The sandbox this project's runs use (what `run new` records with a run that doesn't name one), and where that
  // comes from: src/config/sandbox.ts. Then that sandbox's own readiness: Docker answering, or a boxd key.
  const { configuredSandbox, defaultPlace, describeSandbox } = await import("../../config/sandbox");
  // Nothing names one: Local (ADR-028, amended 2026-12-01), as `run new` resolves it.
  const configured = configuredSandbox(cwd);
  const local = !configured.name && !configured.invalid ? await defaultPlace({ cwd }) : null;
  const sb = local ? { name: local.name, source: "default" as const, path: null } : configured;
  const sandbox = sb.name;
  out.push({ step: "sandbox", ok: !!sandbox, detail: describeSandbox(sb), sandbox: { name: sandbox, source: sb.source, path: sb.path },
    ...(sandbox ? {} : { hint: sb.invalid ? `Set CAPCOMD_SANDBOX to docker, boxd or host in ${sb.path ?? "the environment"}.` : "Pick where this project's agents run: `capcomd setup project --sandbox docker` (or boxd, or host for This Mac) in its checkout." }) });
  if (sandbox === "docker") {
    const d = await (await import("../../api/run-options")).dockerReachable();
    out.push({ step: "docker", ok: d.ok, detail: d.ok ? "Docker answers" : d.reason ?? "Docker isn't running", ...(d.ok ? {} : { hint: "Start Docker (Docker Desktop, OrbStack or Colima)." }) });
  }
  if (sandbox === "boxd") {
    const keyFrom = process.env.BOXD_API_KEY ? (user.boxdKey === "keychain" && keychainGet() === process.env.BOXD_API_KEY ? "keychain" : "environment") : null;
    const machine = keyFrom ? null : await (await import("../../providers/boxd-machine")).boxdMachine();
    if (machine?.credentials) out.push({ step: "boxd key", ok: true, detail: `none needed: ${machine.detail}` });
    else out.push({ step: "boxd key", ok: !!keyFrom && (await validBoxdKey(process.env.BOXD_API_KEY!)), detail: keyFrom ? `from the ${keyFrom}` : machine?.inside ? `none (${machine.detail})` : "none", ...(keyFrom ? {} : { hint: "Run `capcomd setup accounts`." }) });
  }
  // This Mac (ADR-028): macOS, and the agent CLIs installed for the user (their own logins; capcomd keeps none for it).
  if (sandbox === "host") {
    const { HOST_CAVEAT, hostUnavailable } = await import("../../plugins/builtin/sandbox-host");
    const no = hostUnavailable();
    out.push({ step: "this mac", ok: !no, detail: no ? no.reason : HOST_CAVEAT, ...(no?.fix ? { hint: no.fix } : {}) });
    const { userPath } = await import("../../providers/host");
    for (const a of loginsNeeded(cwd) ?? ["claude-code"]) {
      const bin = a === "claude-code" ? "claude" : a;
      const at = Bun.which(bin, { PATH: userPath() });
      out.push({ step: `${bin} on this Mac`, ok: !!at, detail: at ? `${at} (your own login and settings)` : `\`${bin}\` isn't on your PATH`, ...(at ? {} : { hint: `Install ${bin} and log in to it as you normally do.` }) });
    }
  }
  if (sandbox === "host") {
    const hint = hostSimulatorHint(cwd);
    if (hint) out.push({ step: "codex and the simulator", ok: true, advice: true, detail: "Codex's sandbox on This Mac can't use the iOS Simulator", hint });
  }
  // Logins are per sandbox: the ones agents of this project's runs will use (none on This Mac: the user's own).
  const auth = sandbox && !sandbox.startsWith("fake") && sandbox !== "host" ? json(self(["auth", "status", "--json"], { cwd, env: { CAPCOMD_SANDBOX: sandbox, RELAY_SANDBOX: undefined } }).stdout)?.profiles ?? [] : [];
  const needed = auth.length ? loginsNeeded(cwd) : null;
  // `auth status` lists fx only once it has a login: a profile here that needs one it hasn't is a missing login too.
  for (const a of needed ?? []) if (a === "fx" && !auth.some((x: { agent: string }) => x.agent === a)) auth.push({ agent: a, present: false });
  out.push(...loginSteps(auth, needed, sandbox));
  const repo = process.env.CAPCOMD_REPO ?? proj.env?.CAPCOMD_REPO;
  const target = proj.run?.target ?? process.env.CAPCOMD_MERGE_TARGET ?? proj.env?.CAPCOMD_MERGE_TARGET ?? null;
  out.push({ step: "project", ok: !!repo, detail: repo ? `${repo} → ${target ?? "no target branch set (each run asks for its base)"}${projPath ? ` (${projPath})` : " (environment)"}` : "no .capcomd/config.json here or above", ...(repo ? {} : { hint: "Run `capcomd setup project` in your repository." }) });
  // Docker: the env image agents boot from, and whether it has this project's warm checkout (`capcomd env build`).
  if (sandbox === "docker" && projPath) out.push(...(await envImageCheck(dirname(dirname(projPath)))));
  const plugin = runs(claudeBin()) && claudePluginInstalled();
  const skill = existsSync(join(legacySkill(), "SKILL.md"));
  const hermes = (await import("../../plugins/front/hermes-config")).hermesStatus();
  // Any agent that has capcomd counts: the plugin in Claude Code, the skill, or capcomd in Hermes.
  const any = plugin || skill || (hermes.found && hermes.ok);
  const pluginHint = `Run \`capcomd setup agent\`, or in Claude Code: \`/plugin install capcomd --marketplace ${pluginMarketplace()}\`.`;
  // An agent asking through capcomd's MCP server has its tools already (a plugin loaded with --plugin-dir, an MCP config):
  // the installed plugin is then advice (its skills, other sessions), never what makes capcomd not ready.
  if (!any && o.mcpClient) out.push({ step: "agent plugin", ok: true, advice: true, detail: "not installed in Claude Code, but this session reaches capcomd's tools already", hint: pluginHint });
  else out.push({ step: "agent plugin", ok: any, detail: plugin ? "capcomd plugin in Claude Code (MCP tools and skills)" : skill ? "Claude Code skill only (no MCP tools)" : any ? "not in Claude Code (Hermes has capcomd)" : "not installed", ...(plugin ? {} : { hint: pluginHint }) });
  out.push({ step: "hermes", ok: hermes.ok, detail: hermes.detail, ...(hermes.hint ? { hint: hermes.hint } : {}) });
  const S = await import("./service");
  // The engine this CLI talks to (CAPCOMD_ENDPOINT), not only the service's default port.
  const { localPort } = await import("../../core/engine-start");
  const st: any = await S.serviceStatus({ port: localPort() ?? undefined });
  out.push({ step: "engine", ok: st.running, detail: st.running ? `running on :${st.port}${st.installed ? " (service)" : ""}` : `not running${st.installed ? " (service installed)" : ""}`, ...(st.running ? {} : { hint: "`capcomd service install`, or `capcomd serve`." }) });
  out.push(await watchdogCheck(cwd));
  return out;
}

/** The watchdog (plugin API §16.4) as the engine loads it: the user's, the project's and the environment's settings. */
export async function watchdogCheck(cwd = process.cwd(), env: Record<string, string | undefined> = process.env): Promise<Step> {
  const W = await import("../../plugins/watchdog");
  const wd = (await import("../../plugins/config")).pluginSettings(W.manifest, { cwd, env });
  // What the schema accepts but activation refuses (a stop before the notice), over the schema's defaults.
  const defaults = Object.fromEntries(Object.entries((W.manifest.config as { properties: Record<string, { default: number }> }).properties).map(([k, p]) => [k, p.default]));
  const settings = { ...defaults, ...wd.config } as unknown as import("../../plugins/watchdog").WatchdogConfig;
  const problem = wd.enabled && !wd.errors.length ? W.configProblem(settings) : null;
  const warning = wd.enabled && !wd.errors.length ? W.configWarning(settings) : null;
  if (wd.enabled && wd.errors.length) return { step: "watchdog", ok: false, detail: `its settings are refused, so it won't load: ${wd.errors.map((e) => `${e.layer}: plugins.watchdog.${e.path} ${e.message}`).join("; ")}`, hint: "Fix plugins.watchdog in your config, then restart the engine." };
  if (problem) return { step: "watchdog", ok: false, detail: `it won't load: ${problem}`, hint: "Fix plugins.watchdog in your config, then restart the engine." };
  if (warning) return { step: "watchdog", ok: true, advice: true, detail: `on, but ${warning}`, hint: `Set plugins.watchdog.stalledAfterMs to ${W.PROGRESS_SIGNAL_MS} or more in your config, then restart the engine.` };
  return { step: "watchdog", ok: true, detail: wd.enabled ? "on" : "off (`capcomd setup service` turns it on)" };
}

export function formatSteps(steps: Step[]): string {
  return steps.map((s) => `  ${!s.ok ? "✗" : s.advice ? "!" : "✓"} ${s.step.padEnd(16)} ${s.detail}${s.hint && (!s.ok || s.advice) ? `\n      → ${s.hint}` : ""}`).join("\n");
}

/** The whole wizard (or one part: demo | accounts | project | agent | service). */
export async function setup(part: string | undefined, v: Values, log: (s: string) => void = (s) => console.log(s)): Promise<Step[]> {
  const p = prompter({ yes: v.yes === true });
  const all = !part || part === "all";
  const steps: Step[] = [];
  const section = (t: string) => log(`\n── ${t}`);
  if (part === "demo" || (all && v["skip-demo"] !== true && (v.demo === true || await p.confirm("Try capcomd locally first (fake agents, no accounts, about a minute)?", p.interactive)))) {
    section("Try it locally");
    steps.push(await demoStep(log));
    if (part === "demo") return steps;
    if (p.interactive && !(await p.confirm("Continue with the real setup (boxd, Claude/Codex logins, your repository)?", true))) return steps;
  }
  if (all || part === "accounts") {
    section("Accounts");
    const k = await boxdKeyStep(p, v);
    steps.push(k);
    if (k.ok) steps.push(...(await agentAccountsStep(p, v, log)));
    if (!k.ok && all) return steps;
  }
  if (all || part === "project") { section("Project"); steps.push(...(await projectStep(p, v, process.cwd(), log))); }
  if (all || part === "agent") { section("Agent integration"); steps.push(...(await agentIntegrationStep(p, v))); }
  if (all || part === "service") { section("Engine"); steps.push(watchdogStep(v)); steps.push(await serviceStep(p, v)); }
  return steps;
}
