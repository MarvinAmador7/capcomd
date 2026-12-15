// Lock files (a pid in a file, created exclusively). A lock whose pid is gone is stale and is taken over.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { alive, sleep } from "./sh.ts";

export interface Holder { pid: number; label: string; since: string }

const readHolder = (path: string): Holder | null => {
  try { return JSON.parse(readFileSync(path, "utf8")) as Holder; } catch { return null; }
};

/** The live holder of the lock, or null (no lock, or a stale one). */
export function holder(path: string): Holder | null {
  if (!existsSync(path)) return null;
  const h = readHolder(path);
  return h && h.pid && alive(h.pid) ? h : null;
}

/** Take the lock now; the holder when somebody else has it. */
export function tryLock(path: string, label: string): Holder | null {
  const live = holder(path);
  if (live && live.pid !== process.pid) return live;
  rmSync(path, { force: true }); // stale (or ours)
  try { writeFileSync(path, JSON.stringify({ pid: process.pid, label, since: new Date().toISOString() } satisfies Holder), { flag: "wx", mode: 0o600 }); }
  catch { return readHolder(path) ?? { pid: 0, label: "another run", since: "" }; }
  return null;
}

export function unlock(path: string): void {
  const h = readHolder(path);
  if (h?.pid === process.pid) rmSync(path, { force: true });
}

/**
 * Run `f` holding the lock. Waits up to `waitMs` for another holder (calling `onWait` once with who it waits for),
 * then throws naming them. waitMs 0 refuses at once.
 */
export async function withLock<T>(path: string, label: string, f: () => Promise<T>, o: { waitMs?: number; onWait?: (h: Holder) => void } = {}): Promise<T> {
  const end = Date.now() + (o.waitMs ?? 0);
  let told = false;
  for (;;) {
    const other = tryLock(path, label);
    if (!other) break;
    if (Date.now() >= end) throw new Error(`busy: ${other.label} holds ${path} (pid ${other.pid}, since ${other.since})`);
    if (!told) { o.onWait?.(other); told = true; }
    await sleep(500);
  }
  try { return await f(); } finally { unlock(path); }
}
