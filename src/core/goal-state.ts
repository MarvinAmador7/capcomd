/** Reduce current agent states, so a superseded failure or a failed helper cannot
 * override the outcome of a root. Pending decisions and retained wakes stay live. */
export function goalState(agents: readonly { status: string; parent?: string | null; held?: boolean; asked?: unknown }[],
  opts: { cancelled?: boolean; waiting?: boolean; reaped?: boolean } = {}) {
  if (opts.cancelled) return "cancelled";
  if (opts.waiting || agents.some(a => a.held || a.asked || !["done", "failed", "cancelled"].includes(a.status))) return "running";
  const roots = agents.filter(a => !a.parent);
  if (!roots.length) return "new";
  if (roots.some(a => a.status === "failed")) return "failed";
  if (opts.reaped || roots.some(a => a.status === "cancelled")) return "cancelled";
  return "done";
}
