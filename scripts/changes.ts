#!/usr/bin/env bun
// Change notes: one file per change in changes/, folded into CHANGELOG.md and the plugin spec's §18 table at release.
// Parallel PRs used to edit the same CHANGELOG lines and number the same §18 row, so every merge made the others
// conflict; a file of its own per change never conflicts. Format (changes/README.md): a first line `Kind: feature`,
// `Kind: fix` or `Kind: breaking`, then a `# CHANGELOG` section of bullet lines and/or a `# Spec` section holding one
// §18 row's text. The kind is what scripts/release-stage.ts reads to say which release stage the changes fit; fold
// keeps it in CHANGELOG.md as one `<!-- kinds: <note>=<kind> … -->` line under `## Unreleased`.
//   bun scripts/changes.ts --check     every note parses (CI)
//   bun scripts/changes.ts             list the pending notes
//   bun scripts/changes.ts fold [--date YYYY-MM-DD]
//                                      append the notes' bullets under `## Unreleased`, the spec rows to §18 with the
//                                      next 1.0.x numbers and the date, record their kinds, and delete the notes (the
//                                      release's first step)
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const KINDS = ["feature", "fix", "breaking"] as const;
export type Kind = (typeof KINDS)[number];
export type ChangeNote = { file: string; kind: Kind; changelog: string[]; spec: string };

const NAME = /^[a-z0-9][a-z0-9.-]*\.md$/;
const BREAKING = /\*\*Breaking:\*\*/;
const KINDS_LINE = /^<!-- kinds: (.*?) -->\s*$/;

/** Parses one note. Throws with the reason when it isn't one. */
export function parseNote(file: string, text: string): ChangeNote {
  if (!NAME.test(file)) throw new Error(`${file}: name it <lowercase-slug>.md`);
  const sections = new Map<string, string[]>();
  let current: string[] | null = null;
  let kind: Kind | null = null;
  for (const line of text.split("\n")) {
    const k = current ? null : /^Kind:\s*(.*?)\s*$/i.exec(line);
    if (k) {
      if (kind) throw new Error(`${file}: "Kind:" appears twice`);
      if (!(KINDS as readonly string[]).includes(k[1]!)) throw new Error(`${file}: "Kind: ${k[1]}" isn't one of ${KINDS.join(", ")}`);
      kind = k[1] as Kind;
      continue;
    }
    const h = /^# (.+?)\s*$/.exec(line);
    if (h) {
      const key = h[1]!.toLowerCase();
      if (key !== "changelog" && key !== "spec") throw new Error(`${file}: unknown section "# ${h[1]}" (only "# CHANGELOG" and "# Spec")`);
      if (sections.has(key)) throw new Error(`${file}: "# ${h[1]}" appears twice`);
      sections.set(key, (current = []));
    } else if (current) current.push(line);
    else if (line.trim()) throw new Error(`${file}: text before the first section`);
  }
  const changelog = (sections.get("changelog") ?? []).join("\n").trim();
  const spec = (sections.get("spec") ?? []).join(" ").replace(/\s+/g, " ").trim();
  if (!changelog && !spec) throw new Error(`${file}: empty (give it a "# CHANGELOG" or a "# Spec" section)`);
  if (changelog && !/^- /.test(changelog)) throw new Error(`${file}: the CHANGELOG section is a list of "- " bullets`);
  if (spec.includes("|")) throw new Error(`${file}: the Spec section can't contain "|" (it becomes a table cell)`);
  if (!kind) throw new Error(`${file}: start it with "Kind: feature", "Kind: fix" or "Kind: breaking" (changes/README.md)`);
  if (kind !== "breaking" && BREAKING.test(changelog)) throw new Error(`${file}: it has a **Breaking:** bullet, so its kind is breaking`);
  if (kind === "breaking" && changelog && !BREAKING.test(changelog)) throw new Error(`${file}: a breaking change marks its bullet **Breaking:** and says what to do instead`);
  return { file, kind, changelog: changelog ? changelog.split("\n") : [], spec };
}

/** The line fold writes under `## Unreleased`: each note's kind, by the note's name. */
export function kindsLine(notes: ChangeNote[]): string {
  return `<!-- kinds: ${notes.map((n) => `${n.file.replace(/\.md$/, "")}=${n.kind}`).join(" ")} -->`;
}

/** The kinds recorded in a CHANGELOG.md section's `<!-- kinds: … -->` lines. */
export function parseKinds(text: string): { note: string; kind: Kind }[] {
  const out: { note: string; kind: Kind }[] = [];
  for (const line of text.split("\n")) {
    const m = KINDS_LINE.exec(line);
    if (!m) continue;
    for (const pair of m[1]!.split(/\s+/).filter(Boolean)) {
      const [note, kind] = pair.split("=");
      if (note && (KINDS as readonly string[]).includes(kind ?? "")) out.push({ note, kind: kind as Kind });
    }
  }
  return out;
}

export function readNotes(dir: string): ChangeNote[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort().map((f) => parseNote(f, readFileSync(join(dir, f), "utf8")));
}

/** CHANGELOG.md with the notes' kinds recorded under `## Unreleased` and their bullets appended at its end. */
export function foldChangelog(changelog: string, notes: ChangeNote[]): string {
  if (!notes.length) return changelog;
  const bullets = notes.flatMap((n) => n.changelog);
  const lines = changelog.split("\n");
  const start = lines.indexOf("## Unreleased");
  if (start < 0) throw new Error('CHANGELOG.md has no "## Unreleased" section');
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  let last = end;
  while (last > start + 1 && !lines[last - 1]!.trim()) last--;
  // The kinds line goes right under the heading, where regrouping the bullets into release notes leaves it alone.
  // An earlier fold's kinds lines stay together with this one's.
  let at = start + 1;
  const kinds: string[] = [];
  for (; at < last; at++) {
    if (KINDS_LINE.test(lines[at]!)) kinds.push(lines[at]!);
    else if (lines[at]!.trim()) break;
  }
  const content = [...lines.slice(at, last), ...bullets];
  const body = ["", ...kinds, kindsLine(notes), ...(content.length ? ["", ...content] : [])];
  return [...lines.slice(0, start + 1), ...body, "", ...lines.slice(end)].join("\n");
}

/** The spec with the notes' rows appended to the §18 table, numbered after its last 1.0.x row. */
export function foldSpec(spec: string, notes: ChangeNote[], date: string): string {
  const rows = notes.filter((n) => n.spec);
  if (!rows.length) return spec;
  const lines = spec.split("\n");
  const head = lines.indexOf("## 18. Changes");
  if (head < 0) throw new Error('the spec has no "## 18. Changes" section');
  let last = -1;
  for (let i = head + 1; i < lines.length && !/^## /.test(lines[i]!); i++) if (lines[i]!.startsWith("| ")) last = i;
  if (last < 0) throw new Error("§18 has no table");
  let n = Math.max(0, ...lines.slice(head, last + 1).map((l) => Number(/^\| 1\.0\.(\d+) \|/.exec(l)?.[1] ?? 0)));
  const added = rows.map((r) => `| 1.0.${++n} | ${date} | ${r.spec} |`);
  return [...lines.slice(0, last + 1), ...added, ...lines.slice(last + 1)].join("\n");
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const dir = join(root, "changes");
  const cmd = process.argv[2];
  let notes: ChangeNote[];
  try { notes = readNotes(dir); } catch (e) { console.error(`changes: ${(e as Error).message}`); process.exit(1); }
  if (cmd === "--check") {
    console.log(`changes: ${notes.length} pending note${notes.length === 1 ? "" : "s"} parse`);
  } else if (cmd === "fold") {
    const i = process.argv.indexOf("--date");
    const date = i > 0 ? process.argv[i + 1]! : new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error("changes: --date is YYYY-MM-DD"); process.exit(1); }
    const cl = join(root, "CHANGELOG.md"), sp = join(root, "docs/spec/plugin-api.md");
    writeFileSync(cl, foldChangelog(readFileSync(cl, "utf8"), notes));
    writeFileSync(sp, foldSpec(readFileSync(sp, "utf8"), notes, date));
    for (const n of notes) rmSync(join(dir, n.file));
    console.log(`changes: folded ${notes.length} note${notes.length === 1 ? "" : "s"}`);
  } else if (!cmd) {
    for (const n of notes) console.log(`${n.file}: ${n.kind}, ${n.changelog.length} changelog line${n.changelog.length === 1 ? "" : "s"}${n.spec ? ", a spec row" : ""}`);
    if (!notes.length) console.log("changes: none pending");
  } else { console.error("usage: bun scripts/changes.ts [--check | fold [--date YYYY-MM-DD]]"); process.exit(1); }
}
