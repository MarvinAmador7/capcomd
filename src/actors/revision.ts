// When a run's record last changed, known without asking its actor: scopes run in the daemon's own process, which also
// answers the thread list. A list asked for every couple of seconds then reads only the runs that changed.

const revisions = new Map<string, number>();
let last = 0;

/** Actions that only read. Any other one counts as a change, so an action added later is never missed. */
const READS = new Set([
  "getScope", "getOrigin", "listAgents", "getAgent", "feedRows", "getEvents", "getItems", "getItemsBefore", "itemsHead", "getLogs",
  "listQuestions", "getQuestion", "getAttachment", "listOps", "getOp", "wakeList", "wakeOps", "listAwaits", "kvGet", "kvList", "taskGet", "taskList",
]);

/** Something of this run was written. */
export function runChanged(runId: string | null): void {
  if (runId) revisions.set(runId, ++last);
}

/** The run's revision, or null when its scope hasn't run in this process (another one may be changing it). */
export const runRevision = (runId: string): number | null => revisions.get(runId) ?? null;

/** A scope actor's actions (keyed by its run), each of which says when it may have changed that run. */
export function notingChanges<A extends Record<string, (c: any, ...args: any[]) => any>>(actions: A): A {
  const out: Record<string, any> = {};
  for (const [name, action] of Object.entries(actions)) {
    out[name] = async function (this: unknown, c: any, ...args: any[]) {
      const runId = typeof c?.key?.[0] === "string" ? (c.key[0] as string) : null;
      if (READS.has(name)) {
        if (runId && !revisions.has(runId)) runChanged(runId);
        return action.call(this, c, ...args);
      }
      // Also when it fails: part of it may have been written.
      try { return await action.call(this, c, ...args); } finally { runChanged(runId); }
    };
  }
  return out as A;
}

/** One value per run, made again only after the run changed. `make` answers null for a value not worth keeping. */
export function perRevision<V>(max = 1000) {
  const kept = new Map<string, { revision: number; key: string; value: V }>();
  return async (runId: string, key: string, make: () => Promise<{ value: V; keep: boolean }>): Promise<V> => {
    const before = runRevision(runId), have = kept.get(runId);
    if (have && have.revision === before && have.key === key) return have.value;
    const { value, keep } = await make();
    // The revision from before the read: a change during it makes the next call read again.
    if (keep && before !== null) {
      kept.delete(runId);
      kept.set(runId, { revision: before, key, value });
      if (kept.size > max) kept.delete(kept.keys().next().value!);
    } else kept.delete(runId);
    return value;
  };
}
