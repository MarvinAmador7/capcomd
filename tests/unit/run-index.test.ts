import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPage } from "../../src/primitives/run-index";

test("run cursors survive multi-chunk UTF-8, duplicates and torn index writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "capcomd-index-"));
  try {
    const file = join(dir, "runs");
    const label = "🧪".repeat(36000);
    const rows = [{ runId: "a" }, { runId: "c" }, { runId: "b", label }, { runId: "c", label: "latest" }];
    writeFileSync(file, rows.map(r => JSON.stringify(r)).join("\n") + "\n{torn");
    expect(runPage(file, 1)).toMatchObject({ found: true, nextCursor: "c", rows: [rows[3]!] });
    expect(runPage(file, 1, "c")).toMatchObject({ found: true, nextCursor: "b", rows: [rows[2]!] });
    expect(runPage(file, 1, "b")).toMatchObject({ found: true, nextCursor: null, rows: [rows[0]!] });
    expect(runPage(file, 2, "gone").found).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
