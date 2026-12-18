import { randomUUID } from "crypto";
import { withTargetLock } from "../../merge/lock";
// `capcomd service install|uninstall|status [--port N] [--dry-run] [--no-login]`: the engine as a background service, so
// nobody keeps a terminal open. macOS: a launchd agent (~/Library/LaunchAgents); Linux: a systemd user unit.
// `install --no-login` starts it now without starting it at the next login (the app's "Start capcomd when I log in", off).
// It starts in the home directory, so only the user config applies (sandbox, the keychain's boxd key);
// repository settings come from each run (recorded at `run new`).
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { capcomdHome } from "../../utils/home";
import { selfArgv } from "../../utils/self";
import { RelayError } from "../../core/errors";

export const LABEL = "dev.capcomd.engine";
export const UNIT = "capcomd-engine.service";
/** launchd: seconds between two starts of the service, at least (its default is 10). */
export const THROTTLE_SECONDS = 30;

/** `argv`: the command that runs the engine (the single executable, or bun with the CLI's entry). `atLogin` false: the
 *  service runs when it's started (now), not at login; unset means at login. */
export interface ServiceSpec { platform: NodeJS.Platform; argv: string[]; port: number; home: string; logFile: string; path: string; atLogin?: boolean }

export function serviceSpec(o: { port?: number; platform?: NodeJS.Platform; atLogin?: boolean } = {}): ServiceSpec {
  const home = homedir();
  const bunDir = dirname(process.execPath);
  // launchd/systemd start with a bare PATH: keep the dirs where capcomd (or bun), git, gh and node live.
  const path = [...new Set([bunDir, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":");
  const port = o.port ?? 6420;
  const [exe, ...args] = selfArgv("serve", "--port", String(port));
  return { platform: o.platform ?? process.platform, argv: [stableExecutable(exe!), ...args], port, home, logFile: join(capcomdHome(), "engine.log"), path, atLogin: o.atLogin ?? true };
}

/** A Homebrew install runs from a versioned keg (…/Cellar/capcomd/0.9.0/bin/capcomd) that `brew upgrade` removes: the
 *  service runs the keg's `opt` link instead (…/opt/capcomd/bin/capcomd), which follows upgrades. Anything else as is. */
export function stableExecutable(exe: string, exists: (p: string) => boolean = existsSync, real: (p: string) => string = realpathSync): string {
  let r = exe;
  try { r = real(exe); } catch {}
  const m = /^(.*)\/Cellar\/capcomd\/[^/]+\/bin\/capcomd$/.exec(r);
  const opt = m ? `${m[1]}/opt/capcomd/bin/capcomd` : null;
  return opt && exists(opt) ? opt : exe;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Where the service definition goes for `home` on `platform` (null: no service support there). */
export function servicePath(platform: NodeJS.Platform, home: string): string | null {
  if (platform === "darwin") return join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
  if (platform === "linux") return join(home, ".config", "systemd", "user", UNIT);
  return null;
}

/** The service definition and where it goes. */
export function serviceFile(s: ServiceSpec): { path: string; body: string } {
  const atLogin = s.atLogin !== false;
  if (s.platform === "darwin") {
    // Not at login: RunAtLoad off and no KeepAlive (SuccessfulExit implies RunAtLoad), so launchd loads it at the next
    // login without starting it; `install` starts it now with kickstart.
    // ThrottleInterval: the least time between two starts. launchd restarts a serve that exited non-zero; one that
    // exits at once (its previous engine still holds the ports) came back every 10 s (launchd's default), each start
    // loading the machine again while the old engine was still letting go. 30 s leaves that engine time to stop.
    // A serve that ran longer than that before it crashed is still restarted immediately.
    const start = atLogin ? `<key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>${THROTTLE_SECONDS}</integer>` : `<key>RunAtLoad</key><false/>`;
    return {
      path: servicePath("darwin", s.home)!,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${s.argv.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>WorkingDirectory</key><string>${xml(s.home)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(s.path)}</string><key>HOME</key><string>${xml(s.home)}</string></dict>
  ${start}
  <key>StandardOutPath</key><string>${xml(s.logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(s.logFile)}</string>
</dict>
</plist>
`,
    };
  }
  if (s.platform === "linux") {
    return {
      path: servicePath("linux", s.home)!,
      body: `[Unit]
Description=capcomd engine (agent orchestration)
After=network-online.target

[Service]
ExecStart=${s.argv.join(" ")}
WorkingDirectory=${s.home}
Environment=PATH=${s.path}
Restart=on-failure
RestartSec=3
StandardOutput=append:${s.logFile}
StandardError=append:${s.logFile}

[Install]
WantedBy=default.target
`,
    };
  }
  throw new RelayError("config", `no background service support on ${s.platform}`, "Run `capcomd serve` in a terminal instead.");
}

const sh = (cmd: string, args: string[]) => { const r = spawnSync(cmd, args, { encoding: "utf8" }); return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() }; };
const uid = () => String(process.getuid?.() ?? "");

export async function engineUp(port: number): Promise<boolean> {
  try { const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }); return r.status > 0; } catch { return false; }
}

/** The installed service's definition (its path, and the port its `serve --port N` names), or null when none is. */
export function installedService(platform: NodeJS.Platform = process.platform, home = homedir()): { path: string; port: number } | null {
  const path = servicePath(platform, home);
  if (!path || !existsSync(path)) return null;
  let body = "";
  try { body = readFileSync(path, "utf8"); } catch {}
  const m = /--port(?:<\/string>\s*<string>|\s+)(\d+)/.exec(body);
  return { path, port: m ? parseInt(m[1]!, 10) : 6420 };
}

/** Whether the service manager has the service loaded (launchd) or active (systemd). */
export function serviceLoaded(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" ? sh("launchctl", ["print", `gui/${uid()}/${LABEL}`]).code === 0 : sh("systemctl", ["--user", "is-active", "--quiet", UNIT]).code === 0;
}

/** The command that restarts the service's engine (what `restartService` runs). */
export function restartArgv(platform: NodeJS.Platform = process.platform): string[] {
  return platform === "darwin" ? ["launchctl", "kickstart", "-k", `gui/${uid()}/${LABEL}`] : ["systemctl", "--user", "restart", UNIT];
}

/** Restart the service's engine now: launchd kills and starts it again (`kickstart -k`), systemd restarts the unit. */
export function restartService(platform: NodeJS.Platform = process.platform): { code: number; out: string } {
  const [cmd, ...args] = restartArgv(platform);
  return sh(cmd!, args);
}

/** Wait up to `tries` × 500 ms for the engine on `port` to answer. */
export async function waitForEngine(port: number, tries = 40): Promise<boolean> {
  let up = false;
  for (let i = 0; i < tries && !(up = await engineUp(port)); i++) await new Promise((r) => setTimeout(r, 500));
  return up;
}

/** Serialise replacements. Keep a recoverable definition until launchd has
 * acknowledged the replacement. The test seam never needs a real launchd job. */
export async function replaceLaunchAgent(spec: ServiceSpec, exec = sh) {
  const f = serviceFile(spec);
  const domain = `gui/${uid()}`, job = `${domain}/${LABEL}`;
  const call = (...args: string[]) => exec("launchctl", args);
  const write = (body: string) => {
    const tmp = f.path + "." + randomUUID();
    try {
      writeFileSync(tmp, body, { flag: "wx", mode: 0o600 });
      renameSync(tmp, f.path);
    } finally { rmSync(tmp, { force: true }); }
  };
  await withTargetLock(join(dirname(spec.logFile), "service-locks"), f.path, LABEL, async () => {
    const prior = existsSync(f.path) ? readFileSync(f.path, "utf8") : null;
    const loaded = call("print", job).code === 0;
    if (loaded && !prior) throw new RelayError("config", "Loaded service has no recoverable definition", "Inspect the loaded launch agent before replacing it.");
    write(f.body);
    let removed = false, added = false;
    try {
      const requireOk = (...args: string[]) => {
        const r = call(...args);
        if (r.code) throw new Error(`launchctl ${args[0]} failed: ${r.out.slice(-300)}`);
      };
      if (loaded) { requireOk("bootout", job); removed = true; }
      requireOk("bootstrap", domain, f.path);
      added = true;
      if (spec.atLogin === false) requireOk("kickstart", job);
    } catch (e) {
      const issues: string[] = [];
      if (added && call("bootout", job).code) issues.push("replacement still loaded");
      if (prior === null) rmSync(f.path, { force: true });
      else write(prior);
      if (removed && !issues.length) {
        const old = call("bootstrap", domain, f.path);
        if (old.code) issues.push("old service failed to load: " + old.out.slice(-250));
        else if (call("kickstart", job).code) issues.push("old service failed to start");
      }
      throw new RelayError("config", `${(e as Error).message}. ${issues.length ? issues.join(", ") : "Previous definition restored."}`, `Check ${f.path} and ${spec.logFile}.`);
    }
  });
}

export async function serviceInstall(o: { port?: number; dryRun?: boolean; atLogin?: boolean } = {}) {
  const spec = serviceSpec(o);
  const atLogin = spec.atLogin !== false;
  const f = serviceFile(spec);
  if (o.dryRun) return { installed: false, dryRun: true, path: f.path, body: f.body };
  mkdirSync(dirname(f.path), { recursive: true });
  mkdirSync(dirname(spec.logFile), { recursive: true });
  if (spec.platform === "darwin") {
    await replaceLaunchAgent(spec);
  } else {
    writeFileSync(f.path, f.body);
    const steps = atLogin ? [["--user", "daemon-reload"], ["--user", "enable", "--now", UNIT]]
      : [["--user", "daemon-reload"], ["--user", "disable", UNIT], ["--user", "start", UNIT]];
    for (const args of steps) {
      const r = sh("systemctl", args);
      if (r.code !== 0) throw new RelayError("config", `systemctl ${args.join(" ")} failed: ${r.out.slice(-300)}`, "A systemd user session is needed (on a server: `loginctl enable-linger $USER`).");
    }
  }
  const up = await waitForEngine(spec.port);
  return { installed: true, atLogin, path: f.path, port: spec.port, running: up, log: spec.logFile };
}

export function serviceUninstall() {
  const spec = serviceSpec();
  const f = serviceFile(spec);
  if (spec.platform === "darwin") sh("launchctl", ["bootout", `gui/${uid()}/${LABEL}`]);
  else { sh("systemctl", ["--user", "disable", "--now", UNIT]); sh("systemctl", ["--user", "daemon-reload"]); }
  const had = existsSync(f.path);
  rmSync(f.path, { force: true });
  return { uninstalled: had, path: f.path };
}

export async function serviceStatus(o: { port?: number } = {}) {
  const spec = serviceSpec(o);
  const f = serviceFile(spec);
  const installed = existsSync(f.path);
  const loaded = installed && serviceLoaded(spec.platform);
  return { installed, loaded, running: await engineUp(spec.port), port: spec.port, path: f.path, log: spec.logFile };
}
