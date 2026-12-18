import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../utils/home";
import { lockKey, withTargetLock } from "../merge/lock";

const root = () => join(stateDir(), "active-ops");
type Ticket = { runId: string; opId: string; owner: number };
function write(file: string, entry: Ticket) {
  const tmp = file + ".tmp";
  writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
  renameSync(tmp, file);
}

/** Publish intent before accepting the operation. Each caller retires only its own ticket.
 * The scope record remains authoritative. An interrupted caller cannot erase a successor. */
export function activate(runId: string, opId: string) {
  mkdirSync(root(), { recursive: true, mode: 0o700 });
  const file = join(root(), randomUUID() + ".json");
  write(file, { runId, opId, owner: process.pid });
  return {
    settled() { rmSync(file, { force: true }); },
    detached() {
      // Coalesce repeated transient failures instead of multiplying retry requests.
      write(file, { runId, opId, owner: 0 });
      renameSync(file, join(root(), lockKey(runId, opId) + ".json"));
    },
  };
}

/** All processes sharing this state directory serialize dispatch, then reread the scope
 * inside the lock. An approved merge keeps its independent target lease. */
export async function dispatchOp<T>(runId: string, opId: string, work: () => Promise<T>) {
  const ticket = activate(runId, opId);
  try {
    const result = await withTargetLock(join(root(), "locks"), runId, opId, work);
    ticket.settled();
    return result;
  } catch (e) {
    ticket.detached();
    throw e;
  }
}

const recovering = new Set<string>();
export async function resumeDetachedOps() {
  const { existingActor } = await import("../core/relay");
  const { resumeOp } = await import("./ops");
  let resumed = 0;
  mkdirSync(root(), { recursive: true, mode: 0o700 });
  for (const name of readdirSync(root()).filter(n => n.endsWith(".json"))) {
    const file = join(root(), name);
    if (recovering.has(file)) continue;
    recovering.add(file);
    let dispatched = false;
    try {
      const { runId, opId, owner } = JSON.parse(readFileSync(file, "utf8")) as Ticket;
      if (owner > 0) {
        try { process.kill(owner, 0); continue; }
        catch (e: any) { if (e.code !== "ESRCH") continue; }
      }
      const scope = await existingActor("scope", [runId]);
      if (!scope) continue;
      const op = await scope.getOp({ opId });
      if (op?.state === "running") {
        // The new dispatch publishes a ticket of its own before running.
        resumed++;
        dispatched = true;
        void resumeOp(runId, op).then(() => rmSync(file, { force: true }), () => {}).finally(() => recovering.delete(file));
        continue;
      }
      rmSync(file, { force: true });
    } catch (e: any) {
      if (e.code !== "ENOENT") console.warn("Operation recovery will retry", name, e.message);
    } finally {
      if (!dispatched) recovering.delete(file);
    }
  }
  return resumed;
}
