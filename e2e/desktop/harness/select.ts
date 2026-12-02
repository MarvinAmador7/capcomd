// Choosing what to run: the arguments of `run`, and which tests a set of changed files calls for. Pure, so it has self tests.
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

export interface RunArgs {
  /** Test files, relative to e2e/ (desktop/tests/composer.e2e.ts). */
  files: string[];
  /** Tags (`@composer` on the command line). Any of them selects a test. */
  tags: string[];
  /** A regex on the test title (e2e's --grep). */
  grep?: string;
  /** Pick the tags from `git diff`, through changed-map.json. */
  changed: boolean;
  /** Keep a screenshot of every test, not only of failures. */
  shots: boolean;
  /** Skip the cheap fixture reset before the run. */
  noReset: boolean;
  /** Also run the accent check. It needs the test copy to be the ACTIVE window (an inactive window paints grey), so it brings the app to the front: only when the Mac is yours. */
  accent: boolean;
}

export const TESTS_DIR = "desktop/tests";

/**
 * `run [file|@tag|--grep re|--changed|--shots|--no-reset|--accent]...`. A file is a path or a bare name (`composer`,
 * `composer.e2e.ts`) that exists under desktop/tests. E2E_FILTER is a --grep that is always applied.
 */
export function parseRunArgs(argv: string[], e2eDir: string, env: Record<string, string | undefined> = process.env): RunArgs {
  const a: RunArgs = { files: [], tags: [], changed: false, shots: false, noReset: false, accent: false };
  if (env.E2E_FILTER) a.grep = env.E2E_FILTER;
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (x === "--changed") a.changed = true;
    else if (x === "--shots") a.shots = true;
    else if (x === "--no-reset") a.noReset = true;
    else if (x === "--accent") a.accent = true;
    else if (x === "--grep") { const v = argv[++i]; if (!v) throw new Error("--grep needs a pattern"); a.grep = v; }
    else if (x.startsWith("--grep=")) a.grep = x.slice(7);
    else if (x === "--tag") { const v = argv[++i]; if (!v) throw new Error("--tag needs a name"); a.tags.push(...splitTags(v)); }
    else if (x.startsWith("@")) a.tags.push(...splitTags(x));
    else if (x.startsWith("-")) throw new Error(`unknown option ${x}`);
    else a.files.push(resolveTestFile(x, e2eDir));
  }
  return a;
}

const splitTags = (s: string) => s.split(",").map((t) => t.replace(/^@/, "").trim()).filter(Boolean);

/** `composer` / `composer.e2e.ts` / `desktop/tests/composer.e2e.ts` -> `desktop/tests/composer.e2e.ts` (must exist). */
export function resolveTestFile(name: string, e2eDir: string): string {
  const candidates = [name, join(TESTS_DIR, name), join(TESTS_DIR, `${name}.e2e.ts`), join(TESTS_DIR, `${basename(name)}.e2e.ts`)];
  for (const c of candidates) if (c.endsWith(".e2e.ts") && existsSync(join(e2eDir, c))) return c;
  throw new Error(`no test file "${name}" under ${TESTS_DIR} (tried ${candidates.filter((c) => c.endsWith(".e2e.ts")).join(", ")})`);
}

// ── changed files -> tags ───────────────────────────────────────────────────────────────────

/** changed-map.json: glob (repo-relative, Bun.Glob syntax) -> tags. `*` as a tag means every test. */
export type ChangedMap = Record<string, string[]>;

export interface Pick { tags: string[]; all: boolean; matched: string[]; unmapped: string[] }

/** Which tags do these changed files call for? Files nothing maps are listed as unmapped (only files that could affect the app count). */
export function tagsForChanged(files: string[], map: ChangedMap, matches: (glob: string, file: string) => boolean = globMatch): Pick {
  const tags = new Set<string>();
  const matched: string[] = [];
  const unmapped: string[] = [];
  let all = false;
  for (const f of files) {
    let hit = false;
    for (const [glob, t] of Object.entries(map)) {
      if (glob.startsWith("_") || !matches(glob, f)) continue;
      hit = true;
      for (const x of t) { if (x === "*") all = true; else tags.add(x); }
    }
    (hit ? matched : unmapped).push(f);
  }
  return { tags: [...tags].sort(), all, matched, unmapped };
}

export function globMatch(glob: string, file: string): boolean {
  return new Bun.Glob(glob).match(file);
}

/** The files that make a `--changed` run worth doing: anything under the app's sources or the e2e directory. */
export const relevantChange = (f: string): boolean => f.startsWith("apps/menubar/app/") || f.startsWith("apps/menubar/client/") || f.startsWith("e2e/");
