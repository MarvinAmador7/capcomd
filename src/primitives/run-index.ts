import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { RunRow } from "./ops";

/** Scan the append-only index backwards. Stop once the page and one lookahead row are found.
 * Keep partial lines as bytes across chunk boundaries so UTF-8 labels survive the split. */
function* newestLines(fd: number) {
  let end = fstatSync(fd).size;
  let partial: Buffer = Buffer.alloc(0);
  while (end > 0) {
    const size = Math.min(end, 64 * 1024);
    end -= size;
    const chunk = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const n = readSync(fd, chunk, offset, size - offset, end + offset);
      if (!n) throw new Error("Run index truncated during read. Retry the listing.");
      offset += n;
    }
    const bytes = Buffer.concat([chunk, partial]);
    let right = bytes.length;
    for (let i = size - 1; i >= 0; i--) {
      if (bytes[i] !== 10) continue;
      if (i + 1 < right) yield bytes.toString("utf8", i + 1, right);
      right = i;
    }
    partial = bytes.subarray(0, right);
  }
  if (partial.length) yield partial.toString("utf8");
}

export function runPage(path: string, limit: number, cursor?: string) {
  const rows: RunRow[] = [];
  let found = cursor === undefined;
  let fd: number;
  try { fd = openSync(path, "r"); }
  catch (e: any) {
    if (e.code === "ENOENT") return { rows, found, nextCursor: null };
    throw e;
  }
  const seen = new Set<string>();
  try {
    for (const line of newestLines(fd)) {
      let r: RunRow;
      try { r = JSON.parse(line); } catch { continue; }
      if (!r || typeof r.runId !== "string" || seen.has(r.runId)) continue;
      seen.add(r.runId);
      if (!found) { found = r.runId === cursor; continue; }
      if (rows.length >= limit) return { rows, found, nextCursor: rows.at(-1)?.runId ?? null };
      rows.push(r);
    }
    return { rows, found, nextCursor: null };
  } finally { closeSync(fd); }
}
