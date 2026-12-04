// `bun run typecheck` starts here: a dependency set that isn't installed fails in one line, not in a wall of tsc errors.
// Usage: bun scripts/check-deps.ts [repo root]
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export const DEP_SETS = ["apps/tui", "apps/canvas"];

/** The first dependency set under `root` without react in its node_modules, or null. */
export function missingDepSet(root: string): string | null {
  for (const set of DEP_SETS) if (!existsSync(join(root, set, "node_modules", "react", "package.json"))) return set;
  return null;
}

if (import.meta.main) {
  const missing = missingDepSet(resolve(process.argv[2] ?? join(import.meta.dir, "..")));
  if (missing) {
    console.error(`a dependency set is not installed (${missing}): run "bun run setup"`);
    process.exit(1);
  }
}
