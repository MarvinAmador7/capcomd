// scripts/release-stage.ts: the stage rules (decide), and the facts it reads from a git repository (gather) with tags,
// change notes and a CHANGELOG.md, in a temporary repository per test.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { decide, gather, parseVersion, type Change, type Facts } from "../../scripts/release-stage";

const root = mkdtempSync(join(tmpdir(), "capcomd-release-stage-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const SCRIPT = join(import.meta.dir, "../../scripts/release-stage.ts");
// The fixture's own git identity and config: no global hooks, signing or templates of the machine running the tests.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com",
};

let n = 0;
/** A fresh repository with a released `v0.1.0-rc.1` (package.json, CHANGELOG.md, a spec with §18, src/). */
function repo() {
  const dir = join(root, `r${++n}`);
  mkdirSync(dir);
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(["git", ...args], { cwd: dir, env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
    return p.stdout.toString().trim();
  };
  const write = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  const commit = (files: Record<string, string>, message = "change") => {
    write(files);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const tag = (t: string) => git("tag", "-a", t, "-m", t);
  git("init", "-q", "-b", "main");
  commit({
    "package.json": pkg("0.1.0-rc.1"),
    "CHANGELOG.md": changelog("## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n"),
    "docs/spec/plugin-api.md": spec(["| 1.0 | 2026-11-01 | First. |"]),
    "src/a.ts": "export const a = 1;\n",
    "changes/README.md": "# Change notes\n",
  }, "first");
  tag("v0.1.0-rc.1");
  return { dir, git, write, commit, tag, rm: (path: string) => rmSync(join(dir, path)) };
}
const pkg = (version: string) => JSON.stringify({ name: "x", version, scripts: { test: "bun test" } }, null, 2) + "\n";
const changelog = (sections: string) => `# Changelog\n\n## Unreleased\n\n${sections}`;
const spec = (rows: string[], intro = "Intro.") => `# Spec\n\n${intro}\n\n## 18. Changes\n\n| Version | Date | Change |\n|---|---|---|\n${rows.join("\n")}\n`;
const note = (kind: string, bullet = "- Something.") => `Kind: ${kind}\n\n# CHANGELOG\n\n${bullet}\n`;

const v = (s: string) => parseVersion(s)!;
const ch = (...kinds: Change["kind"][]): Change[] => kinds.map((kind, i) => ({ kind, where: "changes", text: `n${i}.md` }));
const facts = (requested: string, last: string | null, changes: Change[] = [], extra: Partial<Facts> = {}): Facts =>
  ({ requested: v(requested), last: last ? v(last) : null, taggedAt: null, commits: 3, changes, code: ["src/a.ts"], ...extra });

describe("versions", () => {
  test("parse the stages this repo uses, and nothing else", () => {
    expect(v("v0.13.0-rc.4")).toEqual({ major: 0, minor: 13, patch: 0, stage: "rc", n: 4 });
    expect(v("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, stage: "stable", n: 0 });
    for (const bad of ["v1.2", "v1.2.3-rc", "v1.2.3-rc.0", "v1.2.3-pre.1", "v1.2.3+meta"]) expect(parseVersion(bad)).toBeNull();
  });
});

describe("the stage rules", () => {
  test("rc.N+1 after rc.N takes only fixes; a feature or breaking change needs the next minor", () => {
    expect(decide(facts("v0.13.0-rc.5", "v0.13.0-rc.4", ch("fix", "fix"))).verdict).toBe("PASS");
    for (const kind of ["feature", "breaking", "untyped"] as const) {
      const d = decide(facts("v0.13.0-rc.5", "v0.13.0-rc.4", ch("fix", kind)));
      expect(d.verdict).toBe("REFUSE");
      expect(d.instead).toEqual(["v0.14.0-alpha.1", "v0.14.0-beta.1", "v0.14.0-rc.1"]);
      expect(d.reasons.join()).toContain("an rc takes only fixes");
    }
  });

  test("stable is the last rc with no code change since", () => {
    expect(decide(facts("v0.13.0", "v0.13.0-rc.4", [], { code: [] })).verdict).toBe("PASS");
    // Copied rc bullets (no recorded kind) aren't changes; a change note since the rc is.
    expect(decide(facts("v0.13.0", "v0.13.0-rc.4", ch("untyped"), { code: [] })).verdict).toBe("PASS");
    expect(decide(facts("v0.13.0", "v0.13.0-rc.4", [{ kind: "fix", where: "changes", text: "a.md", recorded: true }], { code: [] })).reasons[0]).toContain("1 change note landed");
    const fixed = decide(facts("v0.13.0", "v0.13.0-rc.4", ch("fix"), { code: ["src/a.ts"] }));
    expect(fixed.verdict).toBe("REFUSE");
    expect(fixed.reasons[0]).toContain("no code change since");
    expect(fixed.instead).toEqual(["v0.13.0-rc.5"]);
    const featured = decide(facts("v0.13.0", "v0.13.0-rc.4", ch("feature"), { code: ["src/a.ts"] }));
    expect(featured.instead).toEqual(["v0.14.0-alpha.1", "v0.14.0-beta.1", "v0.14.0-rc.1"]);
    expect(decide(facts("v0.13.0", "v0.13.0-beta.2", [], { code: [] })).instead).toEqual(["v0.13.0-rc.1"]);
  });

  test("stages and counters never go backwards or skip", () => {
    expect(decide(facts("v0.13.0-alpha.3", "v0.13.0-beta.1", ch("fix"))).reasons[0]).toContain("never go backwards");
    expect(decide(facts("v0.13.0-rc.4", "v0.13.0-rc.4", ch("fix"))).verdict).toBe("REFUSE");
    expect(decide(facts("v0.12.9", "v0.13.0", ch("fix"))).verdict).toBe("REFUSE");
    expect(decide(facts("v0.13.0-rc.6", "v0.13.0-rc.4", ch("fix"))).instead).toEqual(["v0.13.0-rc.5"]);
    expect(decide(facts("v0.13.0-rc.2", "v0.13.0-beta.1", ch("fix"))).instead).toEqual(["v0.13.0-rc.1"]);
    expect(decide(facts("v0.13.0-rc.5", "v0.13.0-rc.4", ch("fix"), { taggedAt: "abcdef1234567890" })).reasons[0]).toContain("already tagged");
    expect(decide(facts("v0.13.0-rc.5", "v0.13.0-rc.4", [], { commits: 0, code: [] })).reasons[0]).toContain("nothing changed");
  });

  test("a patch is fixes only, after a stable release of that minor", () => {
    expect(decide(facts("v0.12.3", "v0.12.2", ch("fix"))).verdict).toBe("PASS");
    expect(decide(facts("v0.12.3-rc.1", "v0.12.2", ch("fix"))).verdict).toBe("PASS");
    const feature = decide(facts("v0.12.3", "v0.12.2", ch("fix", "feature")));
    expect(feature.verdict).toBe("REFUSE");
    expect(feature.instead).toEqual(["v0.13.0-alpha.1", "v0.13.0-beta.1", "v0.13.0-rc.1"]);
    expect(decide(facts("v0.12.4", "v0.12.2", ch("fix"))).instead).toEqual(["v0.12.3"]);
    expect(decide(facts("v0.13.1", "v0.13.0-rc.4", ch("fix"))).reasons[0]).toContain("hasn't shipped stable");
  });

  test("a minor while 0.x starts at alpha.1, beta.1 or rc.1, never straight at stable", () => {
    for (const s of ["v0.14.0-alpha.1", "v0.14.0-beta.1", "v0.14.0-rc.1"]) expect(decide(facts(s, "v0.13.0-rc.4", ch("feature", "breaking"))).verdict).toBe("PASS");
    expect(decide(facts("v0.14.0", "v0.13.0", ch("feature"))).reasons[0]).toContain("at least one rc before stable");
    expect(decide(facts("v0.14.0-rc.2", "v0.13.0", ch("feature"))).instead).toEqual(["v0.14.0-rc.1"]);
    expect(decide(facts("v0.15.0-rc.1", "v0.13.0", ch("feature"))).reasons[0]).toContain("the next minor is 0.14.0");
    expect(decide(facts("v0.14.0-rc.1", "v0.13.0", ch("fix"))).warnings.join()).toContain("a patch, v0.13.1, would do");
    expect(decide(facts("v1.0.0-rc.1", "v0.13.0", ch("feature"))).reasons[0]).toContain("maintainer's decision");
  });

  test("after a beta: an rc takes only fixes, breaking needs the next minor, features keep arriving is a warning", () => {
    expect(decide(facts("v0.14.0-rc.1", "v0.14.0-beta.2", ch("feature"))).verdict).toBe("REFUSE");
    expect(decide(facts("v0.14.0-beta.3", "v0.14.0-beta.2", ch("breaking"))).verdict).toBe("REFUSE");
    const more = decide(facts("v0.14.0-beta.3", "v0.14.0-beta.2", ch("feature")));
    expect(more.verdict).toBe("PASS");
    expect(more.warnings.join()).toContain("features keep arriving after a beta");
    expect(decide(facts("v0.14.0-rc.1", "v0.14.0-alpha.2", ch("feature"))).verdict).toBe("PASS");
  });
});

describe("the facts, from a repository", () => {
  test("pending notes count by their kind; an rc after an rc refuses a feature", () => {
    const r = repo();
    r.commit({ "src/a.ts": "export const a = 2;\n", "changes/bug.md": note("fix") });
    let f = gather(r.dir, v("v0.1.0-rc.2"));
    expect(f.last).toEqual(v("v0.1.0-rc.1"));
    expect(f.changes.map((c) => c.kind)).toEqual(["fix"]);
    expect(f.commits).toBe(1);
    expect(decide(f).verdict).toBe("PASS");
    r.commit({ "changes/new.md": note("feature") });
    f = gather(r.dir, v("v0.1.0-rc.2"));
    expect(f.changes.map((c) => `${c.text.split(" ")[0]}=${c.kind}`)).toEqual(["bug.md=fix", "new.md=feature"]);
    expect(decide(f).instead).toEqual(["v0.2.0-alpha.1", "v0.2.0-beta.1", "v0.2.0-rc.1"]);
  });

  test("a release commit's folded CHANGELOG.md section carries the kinds", () => {
    const r = repo();
    r.commit({
      "package.json": pkg("0.1.0-rc.2"),
      "CHANGELOG.md": changelog("## 0.1.0-rc.2 (2026-11-02)\n\n<!-- kinds: bug=fix -->\n\nRelease candidate: one fix.\n\n- Fixed.\n\n## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n"),
      "src/a.ts": "export const a = 2;\n",
    }, "release: v0.1.0-rc.2");
    const f = gather(r.dir, v("v0.1.0-rc.2"));
    expect(f.changes).toEqual([{ kind: "fix", where: "CHANGELOG.md 0.1.0-rc.2", text: "bug.md", recorded: true }]);
    expect(decide(f).verdict).toBe("PASS");
  });

  test("bullets with no recorded kind count as features, and **Breaking:** as breaking", () => {
    const r = repo();
    r.commit({ "CHANGELOG.md": changelog("## 0.1.0-rc.2 (2026-11-02)\n\n- A new thing.\n  - Its detail.\n- **Breaking:** x is gone; use y.\n\n## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n") });
    const f = gather(r.dir, v("v0.1.0-rc.2"));
    expect(f.changes.map((c) => c.kind)).toEqual(["untyped", "breaking"]);
    // With kinds recorded, a **Breaking:** bullet none of them accounts for is still breaking.
    r.commit({ "CHANGELOG.md": changelog("<!-- kinds: a=fix -->\n\n- **Breaking:** x is gone; use y.\n\n## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n") });
    expect(gather(r.dir, v("v0.1.0-rc.2")).changes.map((c) => c.kind)).toEqual(["fix", "breaking"]);
  });

  test("stable from the last rc: versions, CHANGELOG.md and spec §18 aren't code; anything else is", () => {
    const r = repo();
    r.commit({
      "package.json": pkg("0.1.0"),
      "CHANGELOG.md": changelog("## 0.1.0 (2026-11-03)\n\nStable release of 0.1.0-rc.1, no code changes since.\n\n## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n"),
      "docs/spec/plugin-api.md": spec(["| 1.0 | 2026-11-01 | First. |", "| 1.0.1 | 2026-11-03 | Second. |"]),
    }, "release: v0.1.0");
    let f = gather(r.dir, v("v0.1.0"));
    expect(f.code).toEqual([]);
    expect(decide(f).verdict).toBe("PASS");
    // A spec change outside §18, a package.json change beyond its version, and source are code changes.
    r.write({ "docs/spec/plugin-api.md": spec(["| 1.0 | 2026-11-01 | First. |"], "Changed intro."), "package.json": pkg("0.1.0").replace("bun test", "bun test --x"), "src/a.ts": "export const a = 3;\n" });
    f = gather(r.dir, v("v0.1.0"));
    expect(f.code.sort()).toEqual(["docs/spec/plugin-api.md", "package.json", "src/a.ts"]);
    expect(decide(f).instead).toEqual(["v0.1.0-rc.2"]);
  });

  test("a stable section that repeats its rc's notes and kinds has no new changes", () => {
    const r = repo();
    r.commit({ "CHANGELOG.md": changelog("## 0.1.0-rc.2 (2026-11-02)\n\n<!-- kinds: new=feature -->\n\n- New.\n\n## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n"), "src/a.ts": "export const a = 2;\n" }, "release: v0.1.0-rc.2");
    r.tag("v0.1.0-rc.2");
    r.commit({
      "package.json": pkg("0.1.0"),
      "CHANGELOG.md": changelog("## 0.1.0 (2026-11-03)\n\nStable release of 0.1.0-rc.2, no code changes since.\n\n<!-- kinds: new=feature -->\n\n- New.\n- **Breaking:** an rc's bullet, repeated.\n\n## 0.1.0-rc.2 (2026-11-02)\n\n<!-- kinds: new=feature -->\n\n- New.\n\n## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n"),
    }, "release: v0.1.0");
    const f = gather(r.dir, v("v0.1.0"));
    expect(f.changes.filter((c) => c.recorded)).toEqual([]);
    expect(decide(f).verdict).toBe("PASS");
  });

  test("--at checks a commit as of then: the requested tag itself isn't the last release", () => {
    const r = repo();
    r.commit({ "changes/new.md": note("feature") });
    r.commit({ "CHANGELOG.md": changelog("## 0.1.0-rc.2 (2026-11-02)\n\n<!-- kinds: new=feature -->\n\n- New.\n\n## 0.1.0-rc.1 (2026-11-01)\n\n- First.\n") }, "release");
    r.rm("changes/new.md");
    const released = r.commit({}, "release: v0.1.0-rc.2");
    r.tag("v0.1.0-rc.2");
    r.commit({ "changes/later.md": note("fix") }); // after the tag: not part of rc.2
    const f = gather(r.dir, v("v0.1.0-rc.2"), "v0.1.0-rc.2");
    expect(f.last).toEqual(v("v0.1.0-rc.1"));
    expect(f.taggedAt).toBeNull();
    expect(f.changes.map((c) => c.kind)).toEqual(["feature"]);
    expect(decide(f).verdict).toBe("REFUSE");
    // From a later commit, the same tag is somewhere else: already released.
    expect(gather(r.dir, v("v0.1.0-rc.2"), "HEAD").taggedAt).toBe(released);
  });

  test("the command exits 0 on PASS, 1 on REFUSE and 2 when it can't check", () => {
    const r = repo();
    r.commit({ "changes/bug.md": note("fix") });
    const run = (...args: string[]) => {
      const p = Bun.spawnSync(["bun", SCRIPT, ...args, "--repo", r.dir], { stdout: "pipe", stderr: "pipe" });
      return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
    };
    const pass = run("v0.1.0-rc.2");
    expect(pass.code).toBe(0);
    expect(pass.out).toContain("changes since v0.1.0-rc.1: 0 feature, 1 fix, 0 breaking");
    expect(pass.out).toContain("PASS: v0.1.0-rc.2 fits the changes");
    const refuse = run("v0.1.0");
    expect(refuse.code).toBe(1);
    expect(refuse.out).toContain("REFUSE: v0.1.0 doesn't fit");
    expect(refuse.out).toContain("Use instead: v0.1.0-rc.2");
    expect(run("v0.1").code).toBe(2);
    r.commit({ "changes/bad.md": "# CHANGELOG\n\n- No kind.\n" });
    const bad = run("v0.1.0-rc.2");
    expect(bad.code).toBe(2);
    expect(bad.out).toContain('bad.md: start it with "Kind: feature"');
  });
});
