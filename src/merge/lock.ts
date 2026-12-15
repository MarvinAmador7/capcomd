import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { createHash, randomUUID } from "crypto";
import { join } from "path";

/**
 * Merges are serialized per (remote, target branch). Two layers:
 *  - in-process: a promise chain per key;
 *  - cross-process on this host: an O_EXCL lock file holding {pid, starttime}. A lock whose
 *    owner is dead (SIGKILLed mid-merge) is stolen; starttime guards against PID reuse.
 *    A short SQLite writer lock serializes file transitions. Without it a second stale-owner
 *    observer could unlink the successor's newly acquired lease or read a partial PID.
 * Across hosts, correctness comes from --force-with-lease / GitHub, not from this lock.
 */
const chains = new Map<string, Promise<unknown>>();

function procStart(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch {
    return null;
  }
}

function alive(owner: { pid: number; start: string | null }): boolean {
  try {
    process.kill(owner.pid, 0);
  } catch (e: any) {
    if (e?.code === "ESRCH") return false;
  }
  const now = procStart(owner.pid);
  // No /proc (macOS): trust kill(0). With /proc: same pid must have the same start time.
  return now === null || owner.start === null || now === owner.start;
}

export function lockKey(remote: string, target: string): string {
  return createHash("sha1").update(`${remote}\0${target}`).digest("hex").slice(0, 16);
}

export async function withTargetLock<T>(lockDir: string, remote: string, target: string, fn: () => Promise<T>, timeoutMs = 15 * 60_000): Promise<T> {
  const path = join(lockDir, `${lockKey(remote, target)}.lock`);
  const prev = chains.get(path) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const chain = prev.then(() => mine);
  chains.set(path, chain);
  await prev;
  try {
    mkdirSync(lockDir, { recursive: true });
    const me = JSON.stringify({ pid: process.pid, start: procStart(process.pid), target, token: randomUUID() });
    const deadline = Date.now() + timeoutMs;
    const db = new Database(join(lockDir, ".transitions.sqlite"), { create: true });
    try {
      // No SQLite transaction spans an await, a Git command or a user operation. Unrelated keys run concurrently.
      db.exec("PRAGMA busy_timeout = 5000");
      const acquire = db.transaction(() => {
        let raw: string | undefined;
        try { raw = readFileSync(path, "utf8"); } catch (e: any) { if (e.code !== "ENOENT") throw e; }
        if (raw !== undefined) {
          let owner;
          try { owner = JSON.parse(raw); } catch { /* interrupted writer */ }
          if (Number.isSafeInteger(owner?.pid) && owner.pid > 0 && alive(owner)) return owner.pid as number;
          unlinkSync(path);
        }
        writeFileSync(path, me, { flag: "wx", mode: 0o600 });
        return null;
      });
      for (;;) {
        const owner = acquire.immediate();
        if (owner === null) break;
        if (Date.now() > deadline) throw new Error(`timed out waiting for merge lock on ${target} (held by pid ${owner})`);
        await Bun.sleep(50);
      }
      try { return await fn(); }
      finally {
        db.transaction(() => {
          if (readFileSync(path, "utf8") === me) unlinkSync(path);
        }).immediate();
      }
    } finally { db.close(); }
  } finally {
    release();
    if (chains.get(path) === chain) chains.delete(path);
  }
}
