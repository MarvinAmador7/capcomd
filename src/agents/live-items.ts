// Replies as they are written (Claude Code's partial messages), from the runner to the run streams of the same daemon
// (src/api/server.ts, `?thread=1`), without a database write per piece: the scope stores an item when it opens and when
// it is finished; what comes in between is only shown. A stream that isn't listening misses nothing it needs: the
// finished item is a later rev of the same id.
import type { ItemDraft } from "../../packages/agent-thread/src/index";
import { redactShapes } from "./redact";

type Listener = (change: { agentId: string; item: ItemDraft } | null) => void;
const listeners = new Map<string, Set<Listener>>();
const tell = (runId: string, change: Parameters<Listener>[0]) => {
  for (const f of listeners.get(runId) ?? []) { try { f(change); } catch { /* its own problem */ } }
};

/** An open item as it is now. */
export function showLive(runId: string, agentId: string, item: ItemDraft): void {
  if (listeners.has(runId)) tell(runId, { agentId, item: redactShapes(item) });
}
/** The scope just stored items of this run: streams look now instead of at their next tick. */
export const itemsStored = (runId: string): void => tell(runId, null);

/** Called with each change of the run's open items, and null when items were stored. Returns how to stop. */
export function onLiveItems(runId: string, f: Listener): () => void {
  const all = listeners.get(runId) ?? new Set<Listener>();
  listeners.set(runId, all.add(f));
  return () => { all.delete(f); if (!all.size && listeners.get(runId) === all) listeners.delete(runId); };
}
