// Small process helpers shared by the harness. Every call names its own command: nothing here matches processes by
// pattern, and nothing kills a pid the harness did not start.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";

/** The real home directory (the app runs with it; the daemon gets a throwaway one). */
export const realHome = (): string => homedir();

export interface Out { code: number; out: string; err: string }

export function sh(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string>; input?: string; timeoutMs?: number } = {}): Out {
  const r = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env, input: opts.input, encoding: "utf8", timeout: opts.timeoutMs ?? 60_000 });
  return { code: r.status ?? 1, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Wait until `pid` exits, up to `ms`. */
export async function waitExit(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!alive(pid)) return true; await sleep(200); }
  return !alive(pid);
}

/** pids LISTENING on a TCP port (lsof), so a leftover engine of OUR port block can be found and nothing else. */
export function listeners(port: number): number[] {
  const r = sh("lsof", ["-nP", "-ti", `tcp:${port}`, "-sTCP:LISTEN"]);
  return r.out.split("\n").map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0);
}
