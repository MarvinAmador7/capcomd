// A run that starts from another one's conversation (`capcomd run --fork`, POST /v1/runs `fork`, capability runs.fork):
// its planner is given what was said there, as history, before its own first message. The run it came from isn't changed.
import { existingActor } from "../core/relay";
import { RelayError } from "../core/errors";
import { FORK_MARK, conversation, type Continuation } from "../agents/continue";
import { GOAL_KV, PLANNER_KV, recentRuns } from "./ops";
import { landedOnGoal } from "./goal";

export interface ForkFrom { runId: string; agentId?: string }
export interface Forked {
  /** What the new planner reads: the conversation, newest kept when it is long. */
  text: string;
  repo: string | null;
  /** Where the new run's work starts: that run's branch first when work landed on it, then the base it was cut from. */
  bases: string[];
}

/** `--fork <run>` or `--fork <run>/<agent>`. */
export function parseFork(s: string): ForkFrom {
  const [runId, agentId, ...more] = s.split("/");
  if (!runId || more.length || agentId === "") throw new RelayError("usage", `--fork takes a run, or a run and one of its agents: <runId>[/<agentId>] (got ${s})`, "Pick a run from `capcomd ls`.");
  return { runId, ...(agentId ? { agentId } : {}) };
}

export async function readFork(from: ForkFrom): Promise<Forked> {
  const none = (what: string) => new RelayError("not_found", `can't fork ${what}: there is no such conversation`, "Pick a run from `capcomd ls`.", { code: "fork" });
  const s = await existingActor("scope", [from.runId]);
  if (!s) throw none(from.runId);
  const [meta, planner, goal, agents, ops] = await Promise.all([
    s.getScope({}) as Promise<any>, s.kvGet({ k: PLANNER_KV }) as Promise<any>, s.kvGet({ k: GOAL_KV }) as Promise<any>, s.listAgents({}) as Promise<any[]>, s.listOps({}) as Promise<any[]>,
  ]);
  const lead = planner?.value?.agentId ?? agents.find((a) => !a.parent)?.agentId;
  const agentId = from.agentId ?? lead;
  const c = (agentId ? await s.continuation({ agentId, items: 500 }) : null) as Continuation | null;
  if (!c) throw none(from.agentId ?? from.runId);
  // A planner's task is its whole brief: what the user wrote is the run's goal. A fork of a fork keeps what that one had.
  const first = agentId === lead && typeof meta?.goal === "string" ? meta.goal : c.task.split(FORK_MARK)[0]!;
  const g = goal?.value as { branch?: string; base?: string } | undefined;
  return {
    text: conversation(agentId!, { ...c, task: first }, c.task.split(FORK_MARK)[1]),
    repo: recentRuns(500).find((r) => r.runId === from.runId)?.repo ?? null,
    bases: [...(g?.branch && landedOnGoal(g.branch, ops) ? [g.branch] : []), ...(g?.base ? [g.base] : [])],
  };
}
