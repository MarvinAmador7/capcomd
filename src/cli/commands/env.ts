// capcomd env build|status|rm, secrets sync, doctor.
import { providerFromEnv } from "../../dependencies";
import { loadAgentConfig } from "../../agents/config";
import { loadMergeConfig } from "../../merge/config";
import { isSecretPlatform, isSnapshotPlatform } from "../../env/platform";
import { envBuild, envRm, envStatus } from "../../env/build";
import { secretsSync } from "../../env/secrets";
import { doctor, formatDoctor } from "../../env/doctor";
import { resolveEnvSnapshot } from "../../env/resolve";
import { RelayError, SCHEMA } from "../../core/errors";
import { activeAdapters } from "../../agents/adapters";
import { sandboxCaps, sandboxName } from "../../providers/registry";

/** env/auth/doctor work on the CLIs, not one agent's credentials: don't apply the strict auth check. */
const toolCfg = () => loadAgentConfig({ ...process.env, CAPCOMD_CREDENTIALS: "auto", CAPCOMD_AGENT: "fake" });

/** The provider, for commands that need snapshots (env, auth) or host-bound secrets (secrets): ADR-020. */
function platform(need: "snapshots" | "secrets" = "snapshots") {
  const p = providerFromEnv();
  if (need === "snapshots" ? !isSnapshotPlatform(p) : !isSecretPlatform(p))
    throw new RelayError("config", `the ${sandboxName()} sandbox has no ${need === "snapshots" ? "snapshots" : "host-bound secrets"}`, need === "secrets"
      ? "Host-bound secrets are a boxd feature (an agent sees only a placeholder). Elsewhere an API key reaches the agent in its environment: nothing to sync."
      : "Use a provider that has them: CAPCOMD_SANDBOX=docker or boxd (see `capcomd setup`).");
  return p as any;
}
const emit = (json: boolean, obj: Record<string, unknown>, text: string) => console.log(json ? JSON.stringify({ schema: SCHEMA, ok: obj.ok ?? true, ...obj }) : text);

export async function envCommand(command: string, pos: string[], values: Record<string, any>): Promise<number> {
  const json = !!values.json;
  // --sandbox NAME: the sandbox these commands work on (env snapshots and plan logins are per sandbox), instead of
  // CAPCOMD_SANDBOX; as `capcomd run --sandbox`.
  if (values.sandbox !== undefined) {
    const { isProviderName } = await import("../../providers/run-sandbox");
    const n = String(values.sandbox).toLowerCase();
    if (!isProviderName(n) || n.startsWith("fake")) throw new RelayError("usage", `--sandbox names the sandbox to work on: docker or boxd (got ${values.sandbox})`, "");
    process.env.CAPCOMD_SANDBOX = n;
    delete process.env.RELAY_SANDBOX;
  }
  const log = (l: string) => { if (!json) console.error(`[env] ${l}`); };
  if (command === "secrets") {
    if (pos[1] !== "sync") throw new RelayError("usage", "usage: capcomd secrets sync", "");
    const lines = await secretsSync(platform("secrets"));
    // Optional: never fatal (subscription logins need no API keys; org-scoped boxd keys can't use secrets).
    const ok = lines.every((l) => l.status !== "verify_failed");
    emit(json, { ok, secrets: lines }, lines.map((l) => `  ${l.status.padEnd(13)} ${l.name.padEnd(18)} → ${l.domains.join(",")}  ${l.detail}`).join("\n") || "  nothing to sync");
    return 0;
  }
  if (command === "auth") return authCommand(pos, values);
  if (command === "doctor") {
    const p = providerFromEnv();
    const snapshot = resolveEnvSnapshot();
    const { credentialModeFor } = await import("../../agents/config");
    const { profileFor } = await import("../../auth/profiles");
    const modes: Record<string, "subscription" | "api"> = {}, snapshots: Record<string, string> = {};
    for (const k of ["claude-code", "codex", "fx"] as const) {
      let m = "auto"; try { m = credentialModeFor(k); } catch {}
      if (m === "subscription") { modes[k] = "subscription"; const pr = profileFor(k); if (pr?.snapshot) snapshots[k] = pr.snapshot; }
    }
    // What the daemon is recovering from (after the machine slept), asked before and after: the check takes a while.
    const { daemonRecovery } = await import("../daemon");
    const before = await daemonRecovery();
    const rep = { ...(await doctor(p, { cfg: toolCfg(), snapshot, modes, snapshots })), recovery: (await daemonRecovery()) ?? before };
    // --strict (scripts): every checked agent must pass; default: at least one usable agent.
    const ok = values.strict ? rep.agents.length > 0 && rep.agents.every((a) => a.ok) : rep.agents.some((a) => a.ok);
    // Docker: how far the warm template is behind (informational: a stale one only means agents clone).
    const { readLedger } = await import("../../env/resolve");
    const { drift, notes } = await templateNotes(readLedger().current);
    // This Mac (ADR-028 §4): Codex's sandbox and the iOS Simulator, said once.
    if ((await import("../../providers/registry")).sandboxName() === "host") { const h = (await import("./setup")).hostSimulatorHint(); if (h) notes.push(h); }
    // The evidence store's storage report (evidence-store.md §3): one line; a store that cannot be read says nothing.
    try { const { openStore, formatUsage } = await import("../../verification/store"); notes.push(formatUsage(openStore((await import("../../utils/home")).stateDir()).usage())); } catch { /* not the doctor's to report */ }
    emit(json, { ok, ...rep, drift, notes }, [formatDoctor(rep), ...(drift ? [`  ${drift.message}`] : []), ...notes.map((n) => `  ${n}`)].join("\n"));
    return ok ? 0 : 1;
  }
  const sub = pos[1];
  if (sub === "build" && values.project) return templateBuild(values, log);
  if (sub === "templates") return templatesCommand(pos, values);
  if (sub === "build") {
    const repo = loadMergeConfig();
    // A sandbox per container (Docker) keeps a warm template agents use in place; a VM's snapshot stays shallow.
    const { sandboxCaps } = await import("../../providers/registry");
    const warm = sandboxCaps().isolation === "container";
    const place = platform();
    const bundles = await mappedBrains(toolCfg().workdir, log);
    const res = await envBuild(place, { repoUrl: repo?.remote, ...(repo ? { hostGit: { workdir: repo.workdir } } : {}), cfg: toolCfg(), force: !!values.force, log, forbidden: activeAdapters().map((a) => process.env[a.secretName]).filter(Boolean) as string[], ...(warm ? { warm, target: repo?.target } : {}), ...(bundles.length ? { bundles } : {}) });
    const v = Object.entries(res.record.versions).map(([k, x]) => `${k}=${x.version}(${x.source})`).join(" ");
    // Docker: plan logins saved on an older env image move onto this one (only their credential files; src/auth/carry.ts),
    // so their agents get its CLIs and warm template. One that can't be moved keeps working from its old image.
    const logins = warm ? await (await import("../../auth/carry")).carryLogins(place, { envSnapshot: res.name, cfg: toolCfg(), sandbox: sandboxName(), log }) : [];
    const moved = logins.map((l) => (l.status === "failed" ? `  ! ${l.message}` : `  ${l.message}`));
    emit(json, { name: res.name, cached: res.cached, record: res.record, logins }, [`${res.cached ? "up to date" : "built"}: ${res.name}  ${v}${res.record.buildMs ? `  ${res.record.buildMs}ms` : ""}`, ...moved].join("\n"));
    return 0;
  }
  if (sub === "status") {
    const st = await envStatus(platform());
    const text = st.snapshots.length ? st.snapshots.map((s) => `${s.current ? "*" : " "} ${s.name}  ${s.status}${s.record ? `  built ${s.record.builtAt}  ${Object.entries(s.record.versions).map(([k, x]) => `${k}=${x.version}`).join(" ")}` : ""}`).join("\n") : "no capcomd env snapshots (run `capcomd env build`)";
    const { drift, notes } = await templateNotes(st.current);
    emit(json, { ...st, drift, notes } as any, [text, `workers use: ${resolveEnvSnapshot() ?? "default image"}`, ...(drift ? [drift.message] : []), ...notes].join("\n"));
    return 0;
  }
  if (sub === "rm") {
    const removed = await envRm(platform(), pos[2]);
    emit(json, { removed }, `removed: ${removed.join(", ")}`);
    return 0;
  }
  throw new RelayError("usage", "usage: capcomd env build [--force] [--project [--repo URL]] | env status | env templates [rm --repo URL] | env rm [name|all]", "");
}

/** The brains this checkout's project maps (`capcomd context brain add`), checked at their pinned commits, as the
 *  bundles its env image carries (ADR-025 step 4); one left out is said, and its agents' runners place it at start. */
async function mappedBrains(workdir: string, log: (l: string) => void): Promise<import("../../agents/config").ContextBundleSpec[]> {
  const { projectContext } = await import("../../context/project");
  const settings = projectContext();
  if (!Object.keys(settings.brains ?? {}).length) return [];
  const { mappedBundles } = await import("../../context/groundray");
  const { bundles, skipped } = await mappedBundles(settings, workdir);
  for (const s of skipped) log(`context: brain ${s.name} isn't baked into the image: ${s.why}`);
  for (const b of bundles) log(`context: brain ${b.name} at ${b.commit.slice(0, 12)} goes into the image (${b.path}/)`);
  return bundles;
}

/** The project `--repo` names, else this checkout's (CAPCOMD_REPO), with its host repos and setup step. */
function projectOf(values: Record<string, any>) {
  const cfg = loadMergeConfig(values.repo ? { ...process.env, CAPCOMD_REPO: String(values.repo) } : process.env);
  if (!cfg) throw new RelayError("usage", "no project: run it in a project set up with `capcomd setup project`, or pass --repo URL", "");
  return cfg;
}

/** Project templates are a VM sandbox's (boxd's). Anywhere else there are none to build, list or remove: the fake
 *  sandbox shares boxd's ledger file, so `env templates rm` there would forget a boxd template without deleting its
 *  snapshot. */
function keepsTemplates(): void {
  if (sandboxCaps().isolation === "vm") return;
  throw new RelayError("usage", `the ${sandboxName()} sandbox keeps no project templates`, sandboxCaps().isolation === "container" ? "On Docker, `capcomd env build` keeps the project's warm checkout in the env image." : "Use the boxd sandbox (CAPCOMD_SANDBOX=boxd, or --sandbox boxd).");
}

/** `capcomd env build --project`: the project's template, built now (its progress as it goes), on a place that keeps
 *  them (src/env/templates.ts). */
async function templateBuild(values: Record<string, any>, log: (l: string) => void): Promise<number> {
  const json = !!values.json;
  const T = await import("../../env/templates");
  keepsTemplates();
  const cfg = projectOf(values);
  const setup = process.env.CAPCOMD_SETUP_COMMAND?.trim() || undefined;
  const egress = (process.env.CAPCOMD_SETUP_EGRESS ?? "").split(",").map((d) => d.trim()).filter(Boolean);
  // The checkout's own mapped brains, only for its own template (--repo names another project).
  const bundles = values.repo ? [] : await mappedBrains(toolCfg().workdir, log);
  const res = await T.buildProjectTemplate({ provider: platform(), repo: cfg.remote, cfg: toolCfg(), hostGit: { workdir: cfg.workdir }, ...(setup ? { setup } : {}), egress, force: !!values.force, log, ...(bundles.length ? { bundles } : {}) });
  const t = (await import("../../env/resolve")).readTemplates().templates[(await import("../../env/resolve")).projectKey(cfg.remote)];
  emit(json, { name: res.name, cached: res.cached, template: t ?? null }, `${res.cached ? "up to date" : "built"}: ${res.name}  ${cfg.remote}${t ? ` at ${t.commit.slice(0, 12)} (${t.target})${t.sizeBytes ? `, ${fmtBytes(t.sizeBytes)}` : ""}` : ""}${res.record.buildMs ? `  ${(res.record.buildMs / 1000).toFixed(0)}s` : ""}`);
  return 0;
}

const fmtBytes = (n: number) => n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
const fmtAge = (ms: number) => ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))}m` : ms < 86_400_000 ? `${Math.round(ms / 3600_000)}h` : `${Math.round(ms / 86_400_000)}d`;

/** `capcomd env templates`: every project template with its age, size, how far behind and the delta an agent gets now;
 *  `rm --repo URL` forgets one and deletes the snapshots capcomd made for it. */
async function templatesCommand(pos: string[], values: Record<string, any>): Promise<number> {
  const json = !!values.json;
  const T = await import("../../env/templates");
  keepsTemplates();
  if (pos[2] === "rm") {
    const removed = await T.removeProjectTemplate(platform(), projectOf(values).remote);
    emit(json, { removed }, removed.length ? `removed: ${removed.join(", ")}` : "no template for that project");
    return 0;
  }
  const workdir = loadMergeConfig()?.workdir;
  const views = await T.templateViews(platform(), { delta: !values.quick, ...(workdir ? { workdir: () => workdir } : {}) });
  const rebuild = T.rebuildBytes();
  const text = views.length ? views.map((v) => [
    `${v.repo}`,
    `  ${v.name}  ${v.status}${v.building ? " (rebuilding)" : ""}  ${v.target} at ${v.commit.slice(0, 12)}, built ${fmtAge(v.ageMs)} ago${v.sizeBytes ? `, ${fmtBytes(v.sizeBytes)}` : ""}`,
    `  ${v.behind === null ? "delta unknown" : `${v.behind} commit${v.behind === 1 ? "" : "s"} behind, an agent gets ${fmtBytes(v.deltaBytes ?? 0)}${(v.deltaBytes ?? 0) > rebuild ? ` (over ${fmtBytes(rebuild)}: the next agent rebuilds it)` : ""}`}${v.lastFailure ? `; last build failed ${v.lastFailure}` : ""}`,
  ].join("\n")).join("\n") : "no project templates (capcomd env build --project makes one)";
  emit(json, { templates: views, rebuildBytes: rebuild, mode: T.templateMode() }, text);
  return 0;
}

/** The warm template's drift (Docker env builds) and plan logins saved on an older image: lines for status/doctor. */
async function templateNotes(current: import("../../env/resolve").EnvRecord | undefined): Promise<{ drift: import("../../env/drift").Drift | null; notes: string[] }> {
  if (!current?.manifest.template) return { drift: null, notes: [] };
  const { templateDrift, loginsOnOlderEnv } = await import("../../env/drift");
  const { readAuthLedger } = await import("../../auth/profiles");
  const drift = await templateDrift(current, loadMergeConfig()).catch(() => null);
  return { drift, notes: loginsOnOlderEnv(current.name, Object.values(readAuthLedger())) };
}

async function authCommand(pos: string[], values: Record<string, any>): Promise<number> {
  const json = !!values.json;
  const { authLogin, authStatus, authLogout, parseAgentArg, parseLoginArg } = await import("../../auth/login");
  const sub = pos[1];
  const p = platform();
  const cfg = toolCfg();
  if (sub === "login") {
    const agent = parseAgentArg(pos[2]);
    // fx: which of its logins (vercel, the default, or grok); its ChatGPT one is refused here, before anything starts.
    const login = parseLoginArg(agent, pos[3]);
    let envSnapshot = resolveEnvSnapshot();
    if (!envSnapshot) {
      console.error("[auth] no env snapshot yet; building one first");
      envSnapshot = (await envBuild(p, { cfg, log: (l) => console.error(`[env] ${l}`) })).name;
    }
    const how = agent === "codex" ? "codex login --device-auth" : agent === "fx" ? `fx login ${login}` : "claude setup-token";
    const then = login === "grok" ? "Open the URL below in your browser, then paste the code xAI shows you here" : "Open the URL below in your browser";
    const asking = () => console.error(`[auth] ${how} in a VM from ${envSnapshot}. ${then}; tokens are never printed.`);
    const store = (process.env.CAPCOMD_AUTH_STORE ?? "auto") as "auto" | "secret" | "snapshot";
    // A login has no run: its failure's next step is the environment's, not `capcomd events <runId>`.
    const res = await authLogin(p, agent, { cfg, envSnapshot, store, login, force: !!values.force, asking, log: (l) => console.error(`[auth] ${l}`) }).catch((e) => {
      throw e instanceof RelayError ? e : new RelayError("run_failed", e instanceof Error ? e.message : String(e), "Run `capcomd doctor` to check the environment, then log in again.");
    });
    emit(json, { profile: res.profile, loginMs: res.loginMs, totalMs: res.totalMs }, `logged in: ${agent}${login ? ` (${login})` : ""} → ${res.profile.store === "secret" ? "boxd secret CLAUDE_CODE_OAUTH_TOKEN" : res.profile.snapshot}  (verified, ${(res.totalMs / 1000).toFixed(1)}s)`);
    return 0;
  }
  if (sub === "status") {
    const agents = pos[2] ? [parseAgentArg(pos[2])] : undefined;
    const lines = await authStatus(p, cfg, { verify: !values.quick, agents });
    emit(json, { ok: lines.every((l) => !l.present || l.valid !== false), profiles: lines }, lines.map((l) => `  ${!l.present ? "none " : l.valid === false ? "INVALID" : l.valid ? "valid" : "?    "} ${(l.login ? `${l.agent} (${l.login})` : l.agent).padEnd(12)} ${l.snapshot ?? (l.store === "secret" ? "boxd secret" : "")}  ${l.detail}`).join("\n"));
    return lines.some((l) => l.present && l.valid === false) ? 1 : 0;
  }
  if (sub === "logout") {
    const agent = parseAgentArg(pos[2]);
    const { readAuthLedger } = await import("../../auth/profiles");
    const had = !!readAuthLedger()[agent];
    const removed = await authLogout(p, agent, { force: !!values.force });
    emit(json, { removed }, removed.length ? `removed: ${removed.join(", ")}` : had ? "logged out here. The login was on the account before this capcomd used it, so it stays there (--force deletes it)" : "no profile");
    return 0;
  }
  throw new RelayError("usage", "usage: capcomd auth login|status|logout claude|codex|fx [vercel|grok] [--quick]", "");
}
