#!/usr/bin/env bun
// The release stage check: does the version asked for fit the changes since the last release tag?
//   bun scripts/release-stage.ts vX.Y.Z[-alpha.N|-beta.N|-rc.N] [--at <ref>] [--repo <dir>]
// It finds the last release tag reachable from the commit (`--at`, default the checkout as it is), reads what changed
// since (the change notes in changes/ and the CHANGELOG.md sections newer than that tag, with the kinds fold records
// there; scripts/changes.ts) and the files that changed, and applies the stage rules in the commits-and-releases skill
// ("Release channels"). It prints the changes by kind and PASS or REFUSE with the version to use instead.
// Exit 0: PASS (with any warnings). 1: REFUSE. 2: it couldn't check (bad arguments, a note that doesn't parse).
// CI runs it on a release PR (.github/workflows/release-stage.yml) and the release workflow on the tag, before
// anything publishes; scripts/release-stage-gate.sh is where a maintainer's override on the release PR is honoured.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseKinds, parseNote, type Kind } from "./changes";

export type Stage = "alpha" | "beta" | "rc" | "stable";
export type Version = { major: number; minor: number; patch: number; stage: Stage; n: number };
/** A change since the last tag: a change note, pending or folded (`recorded`), or a CHANGELOG.md bullet with no
 * recorded kind (`untyped`, from before kinds; a **Breaking:** one is `breaking`). */
export type Change = { kind: Kind | "untyped"; where: string; text: string; recorded?: boolean };
export type Facts = {
  requested: Version;
  last: Version | null;
  /** The requested tag already exists on another commit. */
  taggedAt: string | null;
  commits: number;
  changes: Change[];
  /** Files changed since the last tag beyond a release's own edits (versions, CHANGELOG.md, spec §18, change notes). */
  code: string[];
};
export type Decision = { verdict: "PASS" | "REFUSE"; reasons: string[]; warnings: string[]; instead: string[] };

const ORDER: Record<Stage, number> = { alpha: 0, beta: 1, rc: 2, stable: 3 };

export function parseVersion(s: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.([1-9]\d*))?$/.exec(s.trim());
  if (!m) return null;
  return { major: +m[1]!, minor: +m[2]!, patch: +m[3]!, stage: (m[4] as Stage) ?? "stable", n: m[5] ? +m[5] : 0 };
}

export const show = (v: Version) => `v${core(v)}${v.stage === "stable" ? "" : `-${v.stage}.${v.n}`}`;
const core = (v: Version) => `${v.major}.${v.minor}.${v.patch}`;

/** Semver order for the versions this repo uses: alpha < beta < rc < stable within one X.Y.Z. */
export function compare(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch || ORDER[a.stage] - ORDER[b.stage] || a.n - b.n;
}

export function countKinds(changes: Change[]): Record<Change["kind"], number> {
  const c = { feature: 0, fix: 0, breaking: 0, untyped: 0 };
  for (const x of changes) c[x.kind]++;
  return c;
}

/** The stage rules (the commits-and-releases skill → Release channels), on the facts gathered from git. */
export function decide(f: Facts): Decision {
  const { requested: r, last: l } = f;
  const reasons: string[] = [], warnings: string[] = [], instead: string[] = [];
  const k = countKinds(f.changes);
  const notFix = k.feature + k.breaking + k.untyped;
  const what = () => {
    const parts = [k.feature && `${k.feature} feature`, k.breaking && `${k.breaking} breaking`, k.untyped && `${k.untyped} untyped`].filter(Boolean);
    return `${parts.join(", ")} change${notFix === 1 ? "" : "s"}${k.untyped ? " (untyped: released before kinds, counted as features)" : ""}`;
  };
  // Where features and breaking changes go once l's X.Y.Z is in rc or beta: the next minor (the next major after 1.0
  // for a breaking change), at any of its first prereleases.
  const nextLine = (from: Version) => {
    const base = from.major >= 1 && k.breaking ? `${from.major + 1}.0.0` : `${from.major}.${from.minor + 1}.0`;
    return [`v${base}-alpha.1`, `v${base}-beta.1`, `v${base}-rc.1`];
  };
  const next = l && l.major >= 1 && k.breaking ? "major" : "minor";
  const done = (): Decision => ({ verdict: reasons.length ? "REFUSE" : "PASS", reasons, warnings, instead: reasons.length ? instead : [] });
  const refuse = (why: string, use: string[] = []) => { reasons.push(why); for (const u of use) if (!instead.includes(u)) instead.push(u); };

  if (f.taggedAt) refuse(`${show(r)} is already tagged (${f.taggedAt.slice(0, 12)}): a published tag never moves; release the next version instead`);
  if (!l) {
    warnings.push("no earlier release tag: nothing to compare against");
    return done();
  }
  if (compare(r, l) <= 0) {
    refuse(`stages never go backwards: ${show(r)} isn't after the last release, ${show(l)}`, l.stage === "stable" ? [`v${l.major}.${l.minor}.${l.patch + 1}`, ...nextLine(l)] : [show({ ...l, n: l.n + 1 })]);
    return done();
  }
  if (!f.commits && !f.code.length && r.stage !== "stable") refuse(`nothing changed since ${show(l)}`);

  if (core(r) === core(l)) {
    // l is a prerelease of the same X.Y.Z (a stable l would make r not newer).
    if (r.stage === "stable") {
      // Change notes since the rc (pending or folded) mean changes since it; unrecorded bullets can be the rc's copied.
      const notes = f.changes.filter((c) => c.recorded).length;
      if (l.stage !== "rc") refuse(`stable follows an rc of the same version, and ${show(l)} is a ${l.stage}`, [`v${core(r)}-rc.1`]);
      else if (f.code.length || notes) {
        const list = f.code.slice(0, 8).join(", ") + (f.code.length > 8 ? ` and ${f.code.length - 8} more` : "");
        refuse(f.code.length
          ? `stable is the last rc with no code change since, and ${f.code.length} file${f.code.length === 1 ? "" : "s"} changed since ${show(l)}: ${list}`
          : `stable is the last rc with no change since, and ${notes} change note${notes === 1 ? "" : "s"} landed since ${show(l)}`,
          notFix ? nextLine(l) : [show({ ...l, n: l.n + 1 })]);
        if (notFix) reasons.push(`${what()} since ${show(l)}: those can't ship in ${core(r)} at all, they go in the next ${next}`);
      }
      return done();
    }
    if (r.stage === l.stage && r.n !== l.n + 1) refuse(`the ${r.stage} after ${show(l)} is ${r.stage}.${l.n + 1}`, [show({ ...l, n: l.n + 1 })]);
    if (r.stage !== l.stage && r.n !== 1) refuse(`a new stage starts at .1`, [`v${core(r)}-${r.stage}.1`]);
    if (l.stage === "rc" && notFix) {
      refuse(`an rc takes only fixes, and ${what()} landed since ${show(l)}: an rc is what ships as stable, so these go in the next ${next}`, nextLine(l));
    } else if (l.stage === "beta" && k.breaking) {
      refuse(`a beta froze ${core(r)}, and ${k.breaking} breaking change${k.breaking === 1 ? "" : "s"} landed since ${show(l)}: this needs the next ${l.major >= 1 ? "major" : "minor"}`, nextLine(l));
    } else if (l.stage === "beta" && r.stage === "rc" && notFix) {
      refuse(`an rc has only fixes since the beta, and ${what()} landed since ${show(l)}: these go in the next ${next}`, nextLine(l));
    } else if (l.stage === "beta" && notFix) {
      warnings.push(`features keep arriving after a beta (${what()} since ${show(l)}): a beta's features are all in. If more are coming, move them to ${nextLine(l)[0]} and keep ${core(r)} to fixes`);
    }
    return done();
  }

  if (r.major > l.major) {
    if (l.major === 0) refuse("1.0.0 is the maintainer's decision, never an agent's");
    else if (r.major !== l.major + 1 || r.minor || r.patch) refuse(`the next major is ${l.major + 1}.0.0`, [`v${l.major + 1}.0.0-rc.1`]);
    else if (r.stage === "stable") refuse("a major needs at least one rc before stable", [`v${core(r)}-alpha.1`, `v${core(r)}-beta.1`, `v${core(r)}-rc.1`]);
    else if (r.n !== 1) refuse("a new version's first prerelease is .1", [`v${core(r)}-${r.stage}.1`]);
    return done();
  }
  if (r.minor > l.minor) {
    const base = `${l.major}.${l.minor + 1}.0`;
    if (r.minor !== l.minor + 1 || r.patch) refuse(`the next minor is ${base}`, [`v${base}-alpha.1`, `v${base}-beta.1`, `v${base}-rc.1`]);
    else if (r.stage === "stable") refuse("a minor needs at least one rc before stable", [`v${base}-alpha.1`, `v${base}-beta.1`, `v${base}-rc.1`]);
    else if (r.n !== 1) refuse("a new version's first prerelease is .1", [`v${base}-${r.stage}.1`]);
    else if (l.major >= 1 && k.breaking) refuse(`${k.breaking} breaking change${k.breaking === 1 ? "" : "s"} since ${show(l)}: after 1.0 that's a major`, nextLine(l));
    else if (!notFix) warnings.push(`only fixes since ${show(l)}: ${l.stage === "stable" ? `a patch, v${l.major}.${l.minor}.${l.patch + 1}, would do` : `the next ${l.stage}, ${show({ ...l, n: l.n + 1 })}, would do`}`);
    if (l.stage !== "stable" && !reasons.length) warnings.push(`${core(l)} never shipped stable: its changes ship in ${base}`);
    return done();
  }
  // A later patch of the same X.Y.
  if (l.stage !== "stable") refuse(`${core(l)} hasn't shipped stable (last: ${show(l)}): finish it before a patch`, notFix ? nextLine(l) : [show({ ...l, n: l.n + 1 })]);
  else if (r.patch !== l.patch + 1) refuse(`the next patch is ${l.major}.${l.minor}.${l.patch + 1}`, [`v${l.major}.${l.minor}.${l.patch + 1}`]);
  else if (notFix) refuse(`a patch takes only fixes, and ${what()} landed since ${show(l)}`, nextLine(l));
  else if (r.stage !== "stable" && r.n !== 1) refuse("a new version's first prerelease is .1", [`v${core(r)}-${r.stage}.1`]);
  return done();
}

export function report(f: Facts, d: Decision): string {
  const out: string[] = [];
  const k = countKinds(f.changes);
  out.push(`release-stage: ${show(f.requested)} (${f.requested.stage}) after ${f.last ? show(f.last) : "no release"}, ${f.commits} commit${f.commits === 1 ? "" : "s"} since`);
  out.push(`changes since ${f.last ? show(f.last) : "the start"}: ${k.feature} feature, ${k.fix} fix, ${k.breaking} breaking${k.untyped ? `, ${k.untyped} untyped (counted as features)` : ""}`);
  const width = Math.max(0, ...f.changes.map((c) => c.kind.length));
  for (const c of f.changes) out.push(`  ${c.kind.padEnd(width)}  ${c.where}: ${c.text}`);
  if (f.requested.stage === "stable" && f.last) out.push(f.code.length ? `code changed since ${show(f.last)}: ${f.code.length} file${f.code.length === 1 ? "" : "s"}` : `no code change since ${show(f.last)}`);
  for (const w of d.warnings) out.push(`warning: ${w}`);
  if (d.verdict === "PASS") out.push(`PASS: ${show(f.requested)} fits the changes`);
  else {
    out.push(`REFUSE: ${show(f.requested)} doesn't fit`);
    for (const r of d.reasons) out.push(`  - ${r}`);
    if (d.instead.length) out.push(`  Use instead: ${d.instead.join(", ")}`);
    out.push("  Tell the maintainer and propose the version above; only their override on the release PR ships it as asked.");
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Gathering the facts from git.

/** Runs git in `repo`; null when it fails. */
function git(repo: string, args: string[]): string | null {
  const p = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  return p.exitCode === 0 ? p.stdout.toString() : null;
}

/** Reads files at `at` (a commit), or from the checkout as it is when `at` is null. */
function reader(repo: string, at: string | null) {
  return {
    read(path: string): string | null {
      if (at) return git(repo, ["show", `${at}:${path}`]);
      try { return readFileSync(join(repo, path), "utf8"); } catch { return null; }
    },
    list(dir: string): string[] {
      if (at) return (git(repo, ["ls-tree", "--name-only", at, `${dir}/`]) ?? "").split("\n").filter(Boolean).map((p) => p.slice(dir.length + 1));
      try { return readdirSync(join(repo, dir)); } catch { return []; }
    },
  };
}

const VERSION_FILES = ["package.json", "plugins/capcomd/.claude-plugin/plugin.json", "plugins/capcomd/.codex-plugin/plugin.json", "packages/plugin/package.json"];
const SPEC = "docs/spec/plugin-api.md";

/** The spec without its §18 table, the one part a release edits. */
export function withoutChanges(spec: string): string {
  const lines = spec.split("\n");
  const head = lines.indexOf("## 18. Changes");
  if (head < 0) return spec;
  let end = lines.findIndex((l, i) => i > head && /^## /.test(l));
  if (end < 0) end = lines.length;
  return [...lines.slice(0, head), ...lines.slice(end)].join("\n");
}

const withoutVersion = (json: string | null) => {
  if (json == null) return null;
  try { return JSON.stringify({ ...JSON.parse(json), version: null }); } catch { return json; }
};

/** The changes since `last` that CHANGELOG.md (its sections newer than `last`) and changes/ hold. */
export function readChanges(files: ReturnType<typeof reader>, last: Version | null): Change[] {
  const out: Change[] = [];
  const lines = (files.read("CHANGELOG.md") ?? "").split("\n");
  const heads = lines.flatMap((l, i) => (/^## /.test(l) ? [i] : []));
  // Notes already released (recorded in the sections of `last` and before) aren't new, even when a newer section
  // repeats them, as a stable release that keeps its rc's notes does.
  const released = new Set<string>();
  for (let h = 0; h < heads.length; h++) {
    const v = parseVersion(lines[heads[h]!]!.slice(3).trim().split(" ")[0]!);
    if (last && v && compare(v, last) <= 0) for (const x of parseKinds(lines.slice(heads[h]! + 1, heads[h + 1] ?? lines.length).join("\n"))) released.add(x.note);
  }
  for (let h = 0; h < heads.length; h++) {
    const title = lines[heads[h]!]!.slice(3).trim();
    const v = parseVersion(title.split(" ")[0]!);
    if (last && v && compare(v, last) <= 0) break;
    if (title !== "Unreleased" && !v) continue;
    const name = v ? show(v).slice(1) : "Unreleased";
    const body = lines.slice(heads[h]! + 1, heads[h + 1] ?? lines.length);
    const kinds = parseKinds(body.join("\n"));
    const bullets = body.filter((l) => l.startsWith("- "));
    const breaking = bullets.filter((b) => b.includes("**Breaking:**"));
    for (const x of kinds) if (!released.has(x.note)) out.push({ kind: x.kind, where: `CHANGELOG.md ${name}`, text: `${x.note}.md`, recorded: true });
    if (kinds.length) {
      // Kinds recorded: a **Breaking:** bullet with no breaking kind next to it is still breaking.
      if (breaking.length && !kinds.some((x) => x.kind === "breaking")) for (const b of breaking) out.push({ kind: "breaking", where: `CHANGELOG.md ${name}`, text: short(b) });
    } else {
      for (const b of bullets) out.push({ kind: b.includes("**Breaking:**") ? "breaking" : "untyped", where: `CHANGELOG.md ${name}`, text: short(b) });
    }
  }
  for (const file of files.list("changes").filter((f) => f.endsWith(".md") && f !== "README.md").sort()) {
    const n = parseNote(file, files.read(`changes/${file}`) ?? "");
    out.push({ kind: n.kind, where: "changes", text: `${file}${n.changelog[0] ? ` (${short(n.changelog[0])})` : ""}`, recorded: true });
  }
  return out;
}

const short = (s: string) => {
  const t = s.replace(/^- /, "").replace(/\s+/g, " ").trim();
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
};

/** Gathers the facts for `requested` at `at` (a ref; null: the checkout as it is) in the repository `repo`. */
export function gather(repo: string, requested: Version, at: string | null = null): Facts {
  const ref = at ?? "HEAD";
  const head = git(repo, ["rev-parse", `${ref}^{commit}`])?.trim();
  if (!head) throw new Error(`${ref} isn't a commit here`);
  const tags = (git(repo, ["tag", "--merged", head, "--list", "v*"]) ?? "").split("\n").filter(Boolean);
  const versions = tags.map((t) => ({ t, v: parseVersion(t) })).filter((x): x is { t: string; v: Version } => !!x.v && show(x.v) === x.t);
  const mine = show(requested);
  const earlier = versions.filter((x) => x.t !== mine).sort((a, b) => compare(b.v, a.v));
  const last = earlier[0] ?? null;
  const existing = git(repo, ["rev-parse", "-q", "--verify", `refs/tags/${mine}^{commit}`])?.trim() || null;
  const files = reader(repo, at);
  const changes = readChanges(files, last?.v ?? null);
  let commits = 0;
  const code: string[] = [];
  if (last) {
    commits = Number(git(repo, ["rev-list", "--count", `${last.t}..${head}`])?.trim() ?? 0);
    const diff = git(repo, at ? ["diff", "--name-only", last.t, head] : ["diff", "--name-only", last.t]) ?? "";
    const before = reader(repo, last.t);
    for (const path of diff.split("\n").filter(Boolean)) {
      if (path === "CHANGELOG.md" || path.startsWith("changes/")) continue;
      if (VERSION_FILES.includes(path) && withoutVersion(before.read(path)) === withoutVersion(files.read(path))) continue;
      if (path === SPEC) {
        const a = before.read(path), b = files.read(path);
        if (a != null && b != null && withoutChanges(a) === withoutChanges(b)) continue;
      }
      code.push(path);
    }
  }
  return { requested, last: last?.v ?? null, taggedAt: existing && existing !== head ? existing : null, commits, changes, code };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    const v = args[i + 1];
    if (!v) { console.error(`release-stage: ${name} needs a value`); process.exit(2); }
    args.splice(i, 2);
    return v;
  };
  const at = opt("--at");
  const repo = opt("--repo") ?? join(import.meta.dir, "..");
  const requested = args.length === 1 ? parseVersion(args[0]!) : null;
  if (!requested) {
    console.error("usage: bun scripts/release-stage.ts vX.Y.Z[-alpha.N|-beta.N|-rc.N] [--at <ref>] [--repo <dir>]");
    process.exit(2);
  }
  let facts: Facts;
  try { facts = gather(repo, requested, at); } catch (e) { console.error(`release-stage: ${(e as Error).message}`); process.exit(2); }
  const d = decide(facts);
  console.log(report(facts, d));
  process.exit(d.verdict === "PASS" ? 0 : 1);
}
