// scripts/check-deps.ts: the typecheck's fail-fast on a dependency set that isn't installed.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingDepSet } from "../../scripts/check-deps";

const script = join(import.meta.dir, "../../scripts/check-deps.ts");
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "check-deps-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const install = (set: string) => {
  mkdirSync(join(root, set, "node_modules", "react"), { recursive: true });
  writeFileSync(join(root, set, "node_modules", "react", "package.json"), "{}");
};
const run = (dir: string) => Bun.spawnSync(["bun", script, dir], { stdout: "pipe", stderr: "pipe" });

test("names the first set that is not installed", () => {
  expect(missingDepSet(root)).toBe("apps/tui");
  install("apps/tui");
  expect(missingDepSet(root)).toBe("apps/canvas");
  install("apps/canvas");
  expect(missingDepSet(root)).toBeNull();
});

test("prints exactly one line and exits 1, or stays silent and exits 0", () => {
  install("apps/canvas");
  const bad = run(root);
  expect(bad.exitCode).toBe(1);
  expect(bad.stderr.toString()).toBe('a dependency set is not installed (apps/tui): run "bun run setup"\n');
  expect(bad.stdout.toString()).toBe("");
  install("apps/tui");
  const ok = run(root);
  expect(ok.exitCode).toBe(0);
  expect(ok.stdout.toString() + ok.stderr.toString()).toBe("");
});
