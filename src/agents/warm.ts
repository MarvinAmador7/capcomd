// ADR-026 §5 path 1 between attempts, on This Mac: the planner's CLI stays running when its turn ends, so the next
// message is its next turn at once instead of a new process that loads its session again. The attempt itself ends as any
// other (its status, its goal and its hand-back are right); what stays is the process, in the agent's parked machine,
// and what this daemon needs to go on reading it. A daemon that restarts forgets it: the CLI ends by itself (its
// supervisor watches the daemon's pid) and the next message resumes its saved session, as before.
import { existsSync, readFileSync } from "fs";
import type { AgentConfig } from "./config";

export interface WarmCli {
  /** What it was started with (warmKey): one started differently isn't used. */
  key: string;
  /** Its process group's leader (run.sh). */
  pid: number;
  exitFile: string;
  repo: string;
  bin: string;
  version: string;
  sessionId: string;
  /** How far its files were read (bytes). */
  read: { out: number; outbox: number; err: number };
  /** The last message it took. */
  seq: number;
  costUsd: number;
}

const clis = new Map<string, WarmCli>();

/** The part of its configuration a running CLI can't change: another model, effort, tools or permissions need a new one.
 *  (Its instructions are its session's, frozen at its first turn, for a resumed session too.) */
export function warmKey(kind: string, cfg: AgentConfig, rpcDir: string | undefined): string {
  return JSON.stringify([kind, cfg.model, cfg.effort, cfg.toolMode, cfg.allowedTools, cfg.disallowedTools, cfg.host, cfg.mcp, cfg.credentialMode, cfg.agentBin, cfg.claudeBin, rpcDir]);
}
export const keepWarm = (agentId: string, w: WarmCli): void => { clis.set(agentId, w); };
/** The agent's running CLI, which is then the caller's (another attempt doesn't find it); null when it has none that can
 *  take this attempt. */
export function takeWarm(agentId: string, key: string): WarmCli | null {
  const w = clis.get(agentId);
  clis.delete(agentId);
  if (!w || w.key !== key || existsSync(w.exitFile)) return null;
  try { process.kill(w.pid, 0); return w; } catch { return null; }
}
export const pidIn = (file: string): number => { try { return Number(readFileSync(file, "utf8").trim()) || 0; } catch { return 0; } };
