import { createServer } from "net";
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync } from "fs";
import { join } from "path";
import { spawnSync } from "child_process";
import { createRequire } from "module";
import { sleepLedger } from "../../utils/clock";
import { DAEMON_RESUMED, DAEMON_SLEPT, ENGINE_READY, ENGINE_RESTARTED, formatSlept, noteEngineReady, noteEngineRestarting, noteResumed } from "../../utils/recovery";
import { endSpan, startSpan } from "../../utils/tracing-simple";
import { awakeWithin, engineWatch, restartBudget, RESTART_WAIT_MS, serveTag } from "../../engine/supervise";

/** True when 127.0.0.1:port can be bound right now (nobody else listens). */
function portFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const srv = createServer().once("error", () => res(false)).once("listening", () => srv.close(() => res(true)));
    srv.listen(port, "127.0.0.1");
  });
}

/** "pid N (command)" of whoever listens on 127.0.0.1:port, when lsof can tell; else null. */
function portOwner(port: number): string | null {
  try {
    const out = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], { encoding: "utf8", timeout: 2000 }).stdout ?? "";
    const pid = /^p(\d+)/m.exec(out)?.[1], cmd = /^c(.+)/m.exec(out)?.[1];
    return pid ? `pid ${pid}${cmd ? ` (${cmd})` : ""}` : null;
  } catch { return null; }
}

/** pid's descendants, all levels, read before any is signalled (a dead parent's children are reparented out of reach). */
function descendants(pid: number): number[] {
  const kids = (spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8", timeout: 2000 }).stdout ?? "").split(/\s+/).filter(Boolean).map(Number);
  return kids.flatMap((k) => [k, ...descendants(k)]);
}

/** True while pid is a live rivet-services (not a zombie, not a pid recycled to another program). */
function isServices(pid: number): boolean {
  const ps = (spawnSync("ps", ["-o", "stat=,command=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 }).stdout ?? "").trim();
  return /rivet-services/.test(ps) && !ps.startsWith("Z");
}

/** The rivet-services processes among pid's descendants. */
const servicesUnder = (pid: number) => descendants(pid).filter(isServices);

/** The harness socket path: --harness-socket > CAPCOMD_HARNESS_SOCKET > config harness.socket (unless CAPCOMD_NO_CONFIG) > ~/.capcomd/harness.sock. */
export async function harnessSocket(flag?: string): Promise<string> {
  const { harnessSocketPath } = await import("../../api/socket");
  const { readConfig, userConfigPath, projectConfigPath } = await import("../../config/store");
  const config = process.env.CAPCOMD_NO_CONFIG ? {} : { ...readConfig(userConfigPath()), ...readConfig(projectConfigPath()) };
  return harnessSocketPath({ ...(flag ? { flag } : {}), config });
}

/**
 * Run the engine on --port. RivetKit reads the engine port from RIVET_RUN_ENGINE_PORT when the
 * registry config is parsed (at start), not from any argument: before this, `serve --port N`
 * logged N but bound the default :6420 (live Mac, 2026-10-20: "Address already in use" against an
 * old engine, and the serve process stayed up). Now:
 *  - the port goes to every listener RivetKit derives from it (engine guard, api-peer port+1,
 *    metrics port+10, the native endpoint/manager URL);
 *  - those ports are checked free before starting; a busy one exits 1 with the reason;
 *  - a watchdog exits 1 if the engine never answers on our port, or stops answering.
 */
export async function serve(opts: { port: number; harnessSocket?: string }) {
  const port = opts.port;
  // From the first instruction: the ledger knows nothing of a sleep that ended before it started.
  const ledger = sleepLedger();
  if (!Number.isInteger(port) || port < 1 || port > 65535 - 10) {
    console.error(`${serveTag()} invalid --port ${port}`);
    process.exit(2);
  }
  // One harness.v1 socket per daemon: never take over one that another daemon is serving (it would lose its clients).
  // Checked before the engine starts (a clear error, nothing touched); serveHarnessSocket checks again when it binds.
  const { probeHarnessSocket, serveHarnessSocket, HarnessSocketInUseError } = await import("../../api/socket");
  const sock = await harnessSocket(opts.harnessSocket);
  const held = await probeHarnessSocket(sock);
  if (held.state === "live") {
    console.error(`${serveTag()} ${new HarnessSocketInUseError(sock, held.version, held.detail).message}`);
    process.exit(1);
  }
  // rivet-services, when it runs (RivetKit's default: on the default port only; RIVET_RUN_SERVICES=0/1 overrides, and
  // off the default port serve turns it off below), binds RIVET_PORT, 8642 by default, whatever --port is.
  const services = process.env.RIVET_RUN_SERVICES === undefined ? port === 6420 : process.env.RIVET_RUN_SERVICES === "1";
  const needed = [port, port + 1, port + 10, ...(services ? [Number(process.env.RIVET_PORT) || 8642] : [])];
  const data = await import("../../engine/data");
  const dataDir = data.engineDataDir(port);
  const pidFile = process.env.CAPCOMD_ENGINE_PIDFILE ?? data.pidFileOf(dataDir);
  const readPid = (f: string) => { try { const n = Number(readFileSync(f, "utf8").trim()); return n > 1 ? n : null; } catch { return null; } };
  const enginePid = () => readPid(pidFile);
  // Alive AND still a rivet-engine (guards against a recycled pid; `ps` works on Linux and macOS). A zombie (exited,
  // not yet reaped) counts as gone.
  const isAlive = (pid: number) => {
    try { process.kill(pid, 0); } catch { return false; }
    const ps = (spawnSync("ps", ["-o", "stat=,command=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "").trim();
    return /rivet-engine/.test(ps) && !ps.startsWith("Z");
  };
  const gone = (pid: number) => { try { process.kill(pid, 0); } catch { return true; } return /^Z/.test((spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "").trim()); };
  // The engine leads its own process group: signal its descendants, that group and the engine itself, so nothing it
  // started outlives it. Only an engine this serve can vouch for: one that is alive and still a rivet-engine, or one
  // that is gone (a group under its pid can then only be the one it led, since a pid isn't reused while its group
  // lives). A pid recycled to another program is left alone.
  const killTree = (pid: number, sig: NodeJS.Signals) => {
    if (!isAlive(pid) && !gone(pid)) return;
    const tree = descendants(pid);
    try { process.kill(-pid, sig); } catch {}
    try { process.kill(pid, sig); } catch {}
    for (const k of tree) { try { process.kill(-k, sig); } catch {} try { process.kill(k, sig); } catch {} }
  };
  // The engine of an earlier serve on this data dir that outlived it (a serve that was killed, or that exited while
  // its engine was still shutting down) still holds the ports: stop it BEFORE the port check. Otherwise the serve
  // launchd starts next exits 1 on "already in use", and again, for as long as that engine lives (the owner's log,
  // 2026-12-08: five such exits in a row). Only an engine that is surely this data dir's and surely orphaned: the pid
  // file names it, it is a live rivet-engine whose command line names this data dir (its `--config
  // <data>/.rivetkit/…`), and its parent is gone (ppid 1). The engine of a serve that is still running has that serve
  // as its parent and is left alone: the port check below then refuses, as before.
  {
    const stale = readPid(pidFile);
    const dirs = [dataDir, (() => { try { return realpathSync(dataDir); } catch { return dataDir; } })()];
    const ps = stale ? (spawnSync("ps", ["-o", "ppid=,command=", "-p", String(stale)], { encoding: "utf8", timeout: 2000 }).stdout ?? "").trim() : "";
    const m = /^(\d+)\s+(.*)$/s.exec(ps);
    if (stale && m && Number(m[1]) === 1 && isAlive(stale) && dirs.some((d) => m[2]!.includes(`${d}/`))) {
      console.log(`${serveTag()} stopping the engine an earlier serve left on :${port} (pid ${stale})`);
      killTree(stale, "SIGKILL");
      for (let i = 0; i < 50 && !gone(stale); i++) await new Promise((r) => setTimeout(r, 100));
    }
  }
  const busy: number[] = [];
  for (const p of needed) if (!(await portFree(p))) busy.push(p);
  if (busy.length) {
    for (const p of busy) { const who = portOwner(p); if (who) console.error(`${serveTag()} :${p} is held by ${who}`); }
    console.error(`${serveTag()} port${busy.length > 1 ? "s" : ""} ${busy.join(", ")} already in use (the engine needs ${needed.slice(0, -1).join(", ")} and ${needed.at(-1)}); stop the other engine or pick another --port`);
    process.exit(1);
  }
  process.env.RIVET_RUN_ENGINE_PORT = String(port);
  // This is the daemon: its verifies are judged by its own plugins, loaded below (src/plugins/hooks.ts gates).
  (await import("../../plugins/hooks")).daemonHooks();
  // What the engine host starts itself (a paused agent's driver, at its reset) talks to this engine.
  process.env.CAPCOMD_ENDPOINT = `http://127.0.0.1:${port}`;
  // Every engine keeps its data under capcomd's home, one dir per port (src/engine/data.ts): never rivetkit's shared
  // ~/.rivetkit, which other rivetkit projects also use (a newer one stamps the db and ours then refuses to open it).
  mkdirSync(dataDir, { recursive: true });
  process.env.CAPCOMD_ENGINE_PIDFILE = pidFile;
  process.env.CAPCOMD_ENGINE_DATA = dataDir;
  // rivetkit's own files (engine logs, runtime stamp) go under the data dir too: <data>/.rivetkit/.
  process.env.RIVETKIT_STORAGE_PATH = dataDir;
  if (!process.env.RIVET_ENGINE_BINARY) {
    // Launch through the wrapper (data dir + pid file); it execs the real platform binary.
    // The single executable carries the engine and extracts it once per version; from source it's the npm package's.
    const { embedded, engineWrapperPath, onDisk } = await import("../../utils/assets");
    const real = embedded.engine ? onDisk("rivet-engine", embedded.engine) : (createRequire(import.meta.url)("@rivetkit/engine-cli").getEnginePath() as string);
    process.env.CAPCOMD_REAL_ENGINE = real;
    process.env.RIVET_ENGINE_BINARY = engineWrapperPath();
  }
  // A previous serve on this port that died without reaping its engine: that engine is not
  // listening (ports were free above) but may still hold the data dir. It is ours; stop it.
  // (Before the per-port layout, its pid file was <home>/engine/<port>.pid.)
  for (const f of [pidFile, data.legacyPidFile(port)]) {
    const stale = readPid(f);
    if (stale && isAlive(stale)) {
      console.log(`  stopping a stale engine (pid ${stale}) left by an earlier serve on :${port}`);
      killTree(stale, "SIGKILL");
      for (let i = 0; i < 50 && isAlive(stale); i++) await new Promise((r) => setTimeout(r, 100));
    }
    if (f !== pidFile) rmSync(f, { force: true });
  }
  // Once per start (not again in the engine host below): the version guard. The engine's version is recorded only once
  // it answers (below), so the record never names an engine that didn't open it.
  if (process.env.CAPCOMD_SERVE_EXEC !== "1") {
    const real = process.env.CAPCOMD_REAL_ENGINE ?? process.env.CAPCOMD_TEST_REAL_ENGINE ?? process.env.RIVET_ENGINE_BINARY!;
    const engineVersion = data.engineVersionOf(real);
    if (engineVersion) process.env.CAPCOMD_ENGINE_VERSION = engineVersion;
    const held = data.holdersOf(data.dbDir(dataDir));
    if (held === null || held.length) { console.error(`${serveTag()} ${data.dbDir(dataDir)} is in use by ${data.describeHolders(held)} (another engine on this data dir?); stop it and retry.`); process.exit(1); }
    if (engineVersion === null) console.log(`  couldn't read the engine's version (${real} --version); starting without the version check or backup`);
    const p = data.prepareEngineData({ dataDir, engineVersion });
    if (p.action === "refused") { console.error(`${serveTag()} ${p.message}`); process.exit(1); }
    if (p.action === "backed-up") console.log(`  ${p.message}`);
    if (p.action === "set-aside") {
      // Its runs are gone with it: they leave the run list (rows from before that engine's last write; a run another
      // engine holds is newer), kept beside it in runs-rivet-v2.jsonl.
      let left = "";
      try {
        const r = (await import("../../primitives/ops")).setAsideRuns(data.newestWrite(data.dbDir(p.to)));
        if (r.moved) left = ` ${r.moved} run${r.moved === 1 ? "" : "s"} from before it left the run list (kept in ${r.to}).`;
      } catch (e) { left = ` The run list still names its runs (${(e as Error).message}).`; }
      console.log(`  ${p.message}${left}`);
    }
  }
  rmSync(pidFile, { force: true });
  // rivet-services (RivetKit starts it on the default port) is a child of this process that only RivetKit's own shutdown
  // stops: after the watchdog's exit or a signal it was left running, kept :8642, and reconnected its envoy to the next
  // engine on this port, another daemon's (live Mac, 2026-10-27); that daemon's own services then failed to bind.
  const servicesPids = () => (spawnSync("ps", ["-ax", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).stdout ?? "").split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m && Number(m[2]) === process.pid && /rivet-services/.test(m[3]!) ? [Number(m[1])] : [];
  });
  // rivet-engine runs in its own process group: kill it and its tree whenever serve exits. On a signal, wait for it to go
  // (its graceful shutdown can take seconds on a slow host), then SIGKILL; `exit` can only ask, as a last resort.
  const reap = () => {
    for (const pid of servicesPids()) try { process.kill(pid, "SIGTERM"); } catch {}
    // An engine that already died may have left its group behind: SIGKILL what's left of it.
    const pid = enginePid(); if (pid) killTree(pid, isAlive(pid) ? "SIGTERM" : "SIGKILL");
    // An engine that is still shutting down keeps its pid file: the next serve on this data dir finds it there and
    // stops it before it checks the ports (above).
    if (!pid || !isAlive(pid)) rmSync(pidFile, { force: true });
  };
  const stopEngine = async () => {
    const services = servicesPids();
    for (const pid of services) try { process.kill(pid, "SIGTERM"); } catch {}
    const pid = enginePid();
    if (pid) {
      killTree(pid, "SIGTERM");
      for (let i = 0; i < 50 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
      killTree(pid, "SIGKILL"); // the engine, if it's still up, and anything it left behind in its group
    }
    for (let i = 0; i < 30 && services.some((p) => !gone(p)); i++) await new Promise((r) => setTimeout(r, 100));
    for (const p of services) if (!gone(p)) try { process.kill(p, "SIGKILL"); } catch {}
    rmSync(pidFile, { force: true });
  };
  process.on("exit", reap);
  // The plugin host, once it has started (below): plugins dispose in reverse load order before the engine stops (§5.5).
  let plugins: { stop(): Promise<void> } | null = null;
  // The actors' drain, once the registry has started (below).
  let drain: (() => Promise<unknown>) | null = null;
  // The engine host's stop (the outer serve below waits for it). rivetkit's own SIGINT/SIGTERM handlers are off
  // (src/registry.ts `shutdown.disableSignalHandlers`): they re-raised the signal once rivetkit had drained, which killed
  // this process before it had stopped the rivet-services it started (rivetkit 3.x, services 0.2.5: still up 5 s later).
  if (process.env.CAPCOMD_SERVE_EXEC === "1") for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, async () => {
    if (plugins) {
      // §5.5 stop step 1: daemon.stopping, with 5 s for its listeners to finish, then the plugins dispose.
      const { hooks } = await import("../../plugins/hooks");
      if (hooks.listening("daemon.stopping")) {
        hooks.fire("daemon.stopping", "observe", { reason: "signal", deadline: new Date(Date.now() + 5000).toISOString() }, { principal: { kind: "operator", clientId: null }, entity: "daemon" });
        await Promise.race([hooks.idle(), new Promise((r) => setTimeout(r, 5000))]);
      }
      await plugins.stop().catch((e: Error) => console.error(`${serveTag()} stopping plugins: ${e.message}`));
    }
    console.log("\nStopping engine...");
    if (drain) await Promise.race([drain().catch(() => {}), new Promise((r) => setTimeout(r, 6000))]);
    await stopEngine();
    process.exit(0);
  });
  // rivet-services (unused by capcomd) binds a fixed :8642; never let it collide off the default port.
  if (port !== 6420 && process.env.RIVET_RUN_SERVICES === undefined) process.env.RIVET_RUN_SERVICES = "0";

  // RivetKit's native layer reads RIVET_* / engine-binary env when it loads, which in this CLI is
  // before serve runs; so start the engine in a child that has the env from the first instruction.
  if (process.env.CAPCOMD_SERVE_EXEC !== "1") {
    const { spawn } = await import("child_process");
    const [cmd, ...args] = (await import("../../utils/self")).selfArgv(...process.argv.slice(2));
    const child = spawn(cmd!, args, { stdio: "inherit", env: { ...process.env, CAPCOMD_SERVE_EXEC: "1" } });
    // On a signal the engine host stops its plugins, its engine and the rivet-services it started, then exits: wait for
    // it (20 s at most, then SIGKILL), so whoever signalled serve sees it exit only once they're gone. The services under
    // it are read first: once the host has exited they're reparented out of reach, and any it left are stopped here.
    let stopping = false, orphans: number[] = [];
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => {
      if (!stopping) {
        stopping = true;
        orphans = servicesUnder(child.pid!);
        setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 20_000).unref();
      }
      child.kill(sig);
    });
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((r) => child.on("exit", (c, sg) => r([c, sg])));
    if (stopping) {
      for (let i = 0; i < 10 && orphans.some((p) => isServices(p)); i++) await new Promise((r) => setTimeout(r, 100));
      for (const p of orphans) if (isServices(p)) try { process.kill(p, "SIGKILL"); } catch {}
      await stopEngine(); // the engine, if the host didn't get to it
      process.exit(0);
    }
    if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); } // same death (137 for a SIGKILL killpoint)
    process.exit(code ?? 1);
  }

  console.log(`Starting Rivet engine on port ${port}...`);
  const { registry } = await import("../../registry");
  try {
    await registry.start();
    drain = () => registry.shutdown();
  } catch (e) {
    console.error(`${serveTag()} engine failed to start: ${(e as Error).message}`);
    const tail = data.engineLogTail(dataDir);
    if (tail) console.error(`  the engine's last words (${dataDir}/.rivetkit/var/logs/rivet-engine/):\n${tail.replace(/^/gm, "    ")}`);
    process.exit(1);
  }
  let endpoint: string | undefined;
  try { endpoint = registry.parseConfig().endpoint; } catch {}
  if (endpoint && !endpoint.includes(`:${port}`)) {
    console.error(`${serveTag()} RivetKit endpoint ${endpoint} does not use --port ${port}; refusing to run on the wrong port`);
    process.exit(1);
  }

  // The daemon's durable state (idempotency keys, its own audit events): the harness API and the engine share it, so
  // machines the engine deletes (a worker's drain, the idle sweep) are audited with the API's (ADR-021 §5).
  const { harnessState } = await import("../../api/state");
  const harnessStore = harnessState();
  const audit = await import("../../providers/machine-audit");
  audit.setMachineAuditSink((e) => { harnessStore.recordDaemonEvent(e); });
  const daemonEvent = (type: string, text: string, data: Record<string, unknown>) => {
    try { harnessStore.recordDaemonEvent({ type, entity: "daemon", text, data }); } catch (e) { console.error(`${serveTag()} couldn't record ${type}: ${(e as Error).message}`); }
  };
  // The machine slept (or this process was stopped): said in the log, on the daemon's event stream, to `status` and
  // `doctor` (src/utils/recovery.ts) and as a span, each time the ledger sees this process run again.
  ledger.onResume((s) => {
    const text = `resumed after sleep (slept ${formatSlept(s.sleptMs)})`;
    console.log(`${serveTag()} ${text}`);
    noteResumed({ sleptMs: s.sleptMs, at: s.to });
    daemonEvent(DAEMON_SLEPT, `slept ${formatSlept(s.sleptMs)}`, { from: s.from, to: s.to, sleptMs: s.sleptMs });
    daemonEvent(DAEMON_RESUMED, text, { at: s.to, sleptMs: s.sleptMs });
    const span = startSpan("resumed after sleep", { "daemon.slept_ms": s.sleptMs, "daemon.slept_from": new Date(s.from).toISOString(), "daemon.resumed_at": new Date(s.to).toISOString() }, { parent: null });
    span.startTime = s.from; // the span covers the sleep
    endSpan(span);
  });

  // harness.v1 requests not yet answered ("METHOD /path#n"), named when the watchdog gives up.
  const inflight = new Set<string>();
  // Watchdog: up within 90s, then exit after ~20s of no answer (engine child died, port lost). It stops the engine and
  // what it started before exiting (the exit handler can only ask them to go).
  let dying = false;
  const die = async (msg: string, tail?: string | null) => {
    if (dying) return;
    dying = true;
    console.error(msg);
    if (tail) console.error(tail);
    if (inflight.size) console.error(`  ${inflight.size} harness request(s) in flight: ${[...inflight].slice(0, 20).join(", ")}${inflight.size > 20 ? ", …" : ""}`);
    await stopEngine();
    process.exit(1);
  };
  const url = `http://127.0.0.1:${port}/`;
  const alive = () => fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
  // An engine that exited under us starts again in place, on the same data, with the argv and RIVET__* settings
  // rivetkit first gave it (src/engine/engine-wrapper.sh records them). rivet-engine 3.x renews a 30 s topology lease;
  // after the machine slept longer than that it fences itself on wake and exits ("topology fenced this worker: lease
  // expired …", rivet engine/packages/topology/src/config.rs `LeaseTiming`, not configurable), and rivetkit only logs
  // the crash. Its actors' state is in the engine's storage; rivetkit's envoy reconnects to the new engine by itself,
  // and the harness API stays open meanwhile. Before, serve exited ("stopped answering") and launchd restarted it: on
  // a Mac that sleeps, every wake. An exit that follows a resume is the sleep's and is never counted; of the others,
  // at most 5 in 10 minutes of awake time (src/engine/supervise.ts). Past that, or when the new engine never answers,
  // serve exits as before.
  const launch = (): { argv: string[]; env: Record<string, string> } | null => {
    try {
      const argv = readFileSync(join(dataDir, "engine-launch.argv"), "utf8").split("\0").slice(0, -1);
      const env = Object.fromEntries(readFileSync(join(dataDir, "engine-launch.env"), "utf8").split("\0").slice(0, -1)
        .flatMap((kv) => { const i = kv.indexOf("="); return i > 0 && kv.startsWith("RIVET__") ? [[kv.slice(0, i), kv.slice(i + 1)]] : []; }));
      return argv.length ? { argv, env } : null;
    } catch { return null; }
  };
  const budget = restartBudget({ ledger }), watch = engineWatch({ ledger });
  let restarting = false;
  const restartEngine = async (old: number) => {
    // One restart at a time: a watchdog tick that was waiting on its answer check while another tick began this
    // restart would otherwise start a second one for the same exit, count it as an engine crash and kill the new engine.
    if (restarting) return;
    const how = launch();
    if (!how) return die(`${serveTag()} the engine on :${port} exited (pid ${old}) and can't be started again in place (no launch record); exiting`);
    restarting = true;
    const { spawn } = await import("child_process");
    const downSince = Date.now();
    for (let pid = old; ;) {
      const d = budget.engineExited();
      if (!d.restart) return die(`${serveTag()} the engine on :${port} exited ${d.exits} times in 10 minutes; exiting`, data.engineLogTail(dataDir));
      const why = d.reason === "sleep" ? `after the machine slept${d.sleptMs === null ? "" : ` ${formatSlept(d.sleptMs)}`}` : `by itself, restart ${budget.counted()} of 5 in 10 minutes`;
      console.error(`${serveTag()} the engine on :${port} exited (pid ${pid}, ${why}); starting it again on the same data`);
      noteEngineRestarting({ reason: d.reason });
      daemonEvent(ENGINE_RESTARTED, d.reason === "sleep" ? "engine restarted after sleep" : "engine restarted after it exited", { reason: d.reason, exitCode: null, signal: null, sleptMs: d.sleptMs });
      killTree(pid, "SIGKILL"); // anything left in its process group
      const logs = join(dataDir, ".rivetkit", "var", "logs", "rivet-engine");
      mkdirSync(logs, { recursive: true });
      const stamp = Math.floor(Date.now() / 1000);
      // Its own process group, as rivetkit starts it: a signal to serve's group never reaches it twice; stopEngine and
      // the exit handler stop it by the pid the wrapper records.
      const out = openSync(join(logs, `engine-${stamp}-stdout.log`), "a"), err = openSync(join(logs, `engine-${stamp}-stderr.log`), "a");
      const child = spawn(how.argv[0]!, how.argv.slice(1), { env: { ...process.env, ...how.env }, detached: true, stdio: ["ignore", out, err] });
      child.on("error", () => {});
      closeSync(out); closeSync(err);
      // It has RESTART_WAIT_MS of awake time to answer: the time the machine sleeps meanwhile isn't its fault.
      const at = Date.now();
      let exited = false;
      while (!dying && !exited && awakeWithin(ledger, at, RESTART_WAIT_MS)) {
        await new Promise((r) => setTimeout(r, 2000));
        if (await alive()) {
          const downMs = Date.now() - downSince;
          watch.clear(); restarting = false;
          noteEngineReady();
          daemonEvent(ENGINE_READY, `engine answers again (${formatSlept(downMs)} after it exited)`, { reason: d.reason, downMs });
          console.error(`${serveTag()} the engine on :${port} answers again (pid ${enginePid() ?? child.pid})`);
          return;
        }
        exited = child.exitCode !== null || child.signalCode !== null;
      }
      // The new engine exited before it answered, and the machine slept since it started (a dark wake is shorter than
      // an engine's start): the sleep ended this one too. Around again; the budget decides whether it is counted.
      if (!dying && exited && ledger.sleptMsBetween(at) > 0) { pid = child.pid ?? pid; continue; }
      restarting = false;
      const tail = data.engineLogTail(dataDir);
      return die(`${serveTag()} the engine on :${port} didn't come back after a restart; exiting`, tail && `  the engine's last words:\n${tail.replace(/^/gm, "    ")}`);
    }
  };
  // Every 2 s; a test knob shortens it (10 misses in a row exit serve, so a hung engine is noticed in ~20 s).
  const watchdogMs = Number(process.env.CAPCOMD_TEST_WATCHDOG_MS) || 2000;
  setInterval(async () => {
    if (dying || restarting) return;
    // serve itself was suspended (the machine slept): the misses before it say nothing about the engine now. This tick
    // may be the first thing to run after the sleep, so the ledger looks now (a resume clears the watch's misses).
    ledger.poke();
    if (await alive()) {
      if (watch.answered()) {
        console.log(`✓ Rivet engine running at http://localhost:${port}`);
        // It opened the data: record which engine did (its /health says; else the binary's --version).
        const health: any = await fetch(`${url}health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json(), () => null);
        const version = typeof health?.version === "string" ? health.version : process.env.CAPCOMD_ENGINE_VERSION;
        if (version) try { data.recordEngineVersion(dataDir, version, (await import("../../utils/self")).VERSION); } catch {}
      }
      return;
    }
    if (!watch.up()) {
      if (watch.missed() !== "never-answered") return;
      const tail = data.engineLogTail(dataDir);
      return die(`${serveTag()} engine never answered on :${port} within 90s; exiting`, tail && `  the engine's last words:\n${tail.replace(/^/gm, "    ")}`);
    }
    // Not answering because it exited (its pid file names a process that is gone): start it again in place.
    if (dying || restarting) return;
    const pid = enginePid();
    if (pid && gone(pid)) return restartEngine(pid);
    if (watch.missed() === "stopped-answering") return die(`${serveTag()} engine on :${port} stopped answering; exiting`);
  }, watchdogMs);

  // Open the API once capcomd's actors can answer (rivetkit's envoy has registered with the engine; registry.start()
  // doesn't wait for it): a client that connects right after a restart, like the menu bar, would otherwise exhaust the
  // engine's wake retries on every run it reads. Bounded by rivetkit (30 s); the API opens either way.
  await registry.startAndWait().catch((e: Error) => console.error(`${serveTag()} actors not ready yet (${e.message}); opening the harness API anyway`));

  // Plugins (docs/spec/plugin-api.md §5.5): discovered, validated and resolved, then loaded one at a time, after the
  // actors answer and before the API opens, so a client never sees a half-loaded daemon. A plugin that fails is listed
  // with its cause and the daemon goes on.
  const P = await import("../../plugins/host");
  // Background jobs and timers (§16.2): a plugin's timer is on the daemon's stream; plugins start theirs as they load.
  const J = await import("../../jobs/service");
  J.useDaemonEvents((e) => harnessStore.recordDaemonEvent(e));
  // Triggers (§16.3): the intake's events are on the daemon's stream too, and its sweep ends subscriptions.
  (await import("../../triggers/intake")).startTriggers((e) => harnessStore.recordDaemonEvent(e));
  // Out-of-process plugins (§9) connect to a socket of their own, bound now: they open their sessions while they load
  // (§5.5 step 4), before the harness socket opens to clients. It serves the same API, to their tokens only.
  const { pluginSocketPath } = await import("../../api/socket");
  const pluginSock = pluginSocketPath(sock);
  const host = P.kernelHost({ record: (e) => harnessStore.recordDaemonEvent(e), events: { daemon: (after) => harnessStore.daemonEvents(after) }, snapshot: P.pluginsSnapshotPath(), socket: sock, endpoint: process.env.CAPCOMD_ENDPOINT, jobs: true, triggers: true, process: { socket: pluginSock } });
  process.on("exit", () => P.releaseSnapshot());
  const { harnessApp, pluginsOnly } = await import("../../api/server");
  const { rivetSource } = await import("../../api/rivet-source");
  const { pluginStore } = await import("../../plugins/storage");
  const { kernelFrontDoor } = await import("../../api/front-door");
  // Connect boxd (the app's button): its sign-in and installer are children of this daemon, killed when it stops.
  const { daemonBoxdConnect } = await import("../../api/boxd-connect");
  const boxdConnect = await daemonBoxdConnect();
  process.on("exit", () => boxdConnect.dispose());
  const app = harnessApp({ source: rivetSource(), state: harnessStore, plugins: () => host.list(), pluginHost: host, pluginStorage: (name) => pluginStore(name, P.pluginDataDir(name)), frontDoor: kernelFrontDoor(), boxdConnect });
  try {
    const plugSocket = await serveHarnessSocket(pluginSock, pluginsOnly((req) => app.fetch(req)));
    process.on("exit", () => plugSocket.release());
  } catch (e) {
    // Without it the out-of-process plugins can't connect: they fail their handshake; the daemon goes on.
    console.error(`${serveTag()} the plugin socket ${pluginSock} didn't open: ${(e as Error).message}`);
  }
  let started = false;
  try { await host.start(P.builtinCandidates()); started = true; } catch (e) { console.error(`${serveTag()} plugins failed to start: ${(e as Error).message}`); }
  plugins = host;
  // The kernel's hook sites fire through this host's registry from now on (§17.2 step 2), and its sandbox seams are
  // the places runs use (§17.2 step 3). A host that didn't start may hold only some of them: the daemon then keeps the
  // built-in sandboxes it activated itself, rather than fail every run on a place it lost.
  const H = await import("../../plugins/hooks");
  H.useHooks(host.hooks);
  const SB = await import("../../plugins/sandboxes");
  if (started) SB.useSandboxHost(host);
  // The timers of the daemon and its runs, from their records (§16.2 rule 6), now that their listeners are loaded. (A
  // place that doesn't delete idle machines by itself, Docker, sweeps on its plugin's own timer.)
  await J.resumeTimers().catch((e) => console.error(`${serveTag()} re-arming timers: ${(e as Error).message}`));
  // And the agent providers are the ones its plugins registered (§7.3, §17.2 step 4); a host that didn't start leaves
  // the built-ins.
  if (started) (await import("../../plugins/agents")).useAgentSeams(host.contributions);
  // Merges land and pull requests open through this host's forges (§7.4, step 6); a host that didn't start leaves the
  // daemon on a host of the forge plugins alone, as the CLI uses.
  if (started) (await import("../../plugins/forges")).useForges(host);
  // And the context providers a profile names are its plugins' (ADR-025 §3.1).
  if (started) (await import("../../context/providers")).useContextHost(host);
  // A wake is only a notification. All new operations carry independent activation tickets.
  // Also pick up armed wakes written by older daemons.
  const recovery = await import("../../primitives/activation");
  const legacy = await import("../../primitives/wake-sweep");
  let sweeping = false;
  const recover = async () => {
    if (sweeping) return;
    sweeping = true;
    try { await recovery.resumeDetachedOps(); await legacy.resumeWaitedOps(); }
    catch (e) { console.error(`${serveTag()} restarting operations: ${(e as Error).message}`); }
    finally { sweeping = false; }
  };
  void recover();
  setInterval(recover, 15_000).unref();
  // Finished work goes into the folders capcomd made (src/folders), whether or not an app is open.
  let delivering = false;
  setInterval(async () => {
    if (delivering) return;
    delivering = true;
    try { await (await import("../../primitives/goal")).settleFolders(); } catch (e) { console.error(`${serveTag()} folders: ${(e as Error).message}`); } finally { delivering = false; }
  }, 5_000).unref();



  // harness.v1 API on the 0600 Unix socket (flag > CAPCOMD_HARNESS_SOCKET > config harness.socket > ~/.capcomd/harness.sock).
  try {
    let seq = 0;
    const harness = await serveHarnessSocket(sock, async (req: Request) => {
      const key = `${req.method} ${new URL(req.url).pathname}#${++seq}`;
      inflight.add(key);
      try { return await app.fetch(req); } finally { inflight.delete(key); }
    });
    // Removed on the way out only while it is still ours: never another daemon's socket.
    process.on("exit", () => harness.release());
    console.log(`✓ harness.v1 API on ${sock}`);
  } catch (e) {
    if (e instanceof HarnessSocketInUseError) { console.error(`${serveTag()} ${e.message}`); process.exit(1); }
    console.error(`${serveTag()} harness API failed to start: ${(e as Error).message}`);
  }
  // Pages shared before stay as they are here (src/share).
  try { (await import("../../share/service")).begin(); } catch (e) { console.error(`${serveTag()} shared pages: ${(e as Error).message}`); }
  // §5.5 start step 5: the daemon is up, with its final plugin list.
  if (H.hooks.listening("daemon.started")) {
    const { CAPABILITY_NAMES } = await import("../../api/contract");
    const { LISTED_PROVIDERS } = await import("../../providers/registry");
    const listed = (s: string) => (s === "active" || s === "failed" || s === "disposed" ? s : "validated");
    H.hooks.fire("daemon.started", "observe", { version: (await import("../../utils/self")).VERSION, api: { socket: sock, capabilities: [...CAPABILITY_NAMES] }, plugins: host.list().map((p) => ({ name: p.name, version: p.version, runtime: p.runtime, state: listed(p.state) })), sandboxes: [...LISTED_PROVIDERS] },
      { principal: { kind: "operator", clientId: null }, entity: "daemon" });
  }
  console.log("  Press Ctrl+C to stop");
  await new Promise(() => {});
}
