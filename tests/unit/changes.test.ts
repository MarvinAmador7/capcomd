import { describe, expect, test } from "bun:test";
import { foldChangelog, foldSpec, parseKinds, parseNote } from "../../scripts/changes";

const CHANGELOG = "# Changelog\n\nIntro.\n\n## Unreleased\n\n- Existing entry.\n\n## 0.6.0 (2026-10-25)\n\n- Old.\n";
const SPEC = "# Spec\n\n## 18. Changes\n\n| Version | Date | Change |\n|---|---|---|\n| 1.0 | 2026-11-04 | First. |\n| 1.0.9 | 2026-11-05 | Ninth. |\n\nDecisions paragraph.\n";

describe("change notes", () => {
  test("a note with both sections parses", () => {
    const n = parseNote("routes.md", "Kind: feature\n\n# CHANGELOG\n\n- One.\n- Two.\n\n# Spec\n\nWith routes:\nthe gateway.\n");
    expect(n.changelog).toEqual(["- One.", "- Two."]);
    expect(n.spec).toBe("With routes: the gateway.");
    expect(n.kind).toBe("feature");
  });

  test("bad notes are refused with the reason", () => {
    expect(() => parseNote("Routes.md", "Kind: fix\n# CHANGELOG\n- x")).toThrow("lowercase");
    expect(() => parseNote("a.md", "Kind: fix\n")).toThrow("empty");
    expect(() => parseNote("a.md", "Kind: fix\n# Notes\n- x")).toThrow("unknown section");
    expect(() => parseNote("a.md", "Kind: fix\n# CHANGELOG\nplain text")).toThrow("bullets");
    expect(() => parseNote("a.md", "Kind: fix\n# Spec\na | b")).toThrow('"|"');
    expect(() => parseNote("a.md", "Kind: fix\nintro\n# CHANGELOG\n- x")).toThrow("before the first section");
    expect(() => parseNote("a.md", "Kind: fix\n# Spec\nx\n# Spec\ny")).toThrow("twice");
  });

  test("a note says its kind first, and a breaking one marks its bullet", () => {
    expect(() => parseNote("a.md", "# CHANGELOG\n- x")).toThrow('start it with "Kind: feature"');
    expect(() => parseNote("a.md", "Kind: chore\n# CHANGELOG\n- x")).toThrow("isn't one of feature, fix, breaking");
    expect(() => parseNote("a.md", "Kind: fix\nKind: fix\n# CHANGELOG\n- x")).toThrow('"Kind:" appears twice');
    expect(() => parseNote("a.md", "Kind: fix\n# CHANGELOG\n- **Breaking:** x; use y")).toThrow("its kind is breaking");
    expect(() => parseNote("a.md", "Kind: breaking\n# CHANGELOG\n- x")).toThrow("**Breaking:**");
    expect(parseNote("a.md", "Kind: breaking\n# CHANGELOG\n- **Breaking:** x; use y").kind).toBe("breaking");
    // "Kind:" inside a section is text, not the kind.
    expect(() => parseNote("a.md", "# CHANGELOG\nKind: fix")).toThrow();
  });

  test("fold appends bullets at the end of Unreleased, in note order", () => {
    const out = foldChangelog(CHANGELOG, [parseNote("a.md", "Kind: fix\n# CHANGELOG\n- A."), parseNote("b.md", "Kind: feature\n# CHANGELOG\n- B.")]);
    expect(out).toBe("# Changelog\n\nIntro.\n\n## Unreleased\n\n<!-- kinds: a=fix b=feature -->\n\n- Existing entry.\n- A.\n- B.\n\n## 0.6.0 (2026-10-25)\n\n- Old.\n");
    expect(parseKinds(out)).toEqual([{ note: "a", kind: "fix" }, { note: "b", kind: "feature" }]);
  });

  test("fold into an empty Unreleased", () => {
    const out = foldChangelog("## Unreleased\n\n## 0.6.0 (2026-10-25)\n", [parseNote("a.md", "Kind: fix\n# CHANGELOG\n- A.")]);
    expect(out).toBe("## Unreleased\n\n<!-- kinds: a=fix -->\n\n- A.\n\n## 0.6.0 (2026-10-25)\n");
  });

  test("a second fold keeps the kinds lines together, and a spec-only note still records its kind", () => {
    const once = foldChangelog("## Unreleased\n\n## 0.6.0 (2026-10-25)\n", [parseNote("a.md", "Kind: fix\n# CHANGELOG\n- A.")]);
    const twice = foldChangelog(once, [parseNote("s.md", "Kind: breaking\n# Spec\nRow.")]);
    expect(twice).toBe("## Unreleased\n\n<!-- kinds: a=fix -->\n<!-- kinds: s=breaking -->\n\n- A.\n\n## 0.6.0 (2026-10-25)\n");
    expect(parseKinds(twice).map((k) => k.kind)).toEqual(["fix", "breaking"]);
  });

  test("fold numbers spec rows after the last 1.0.x and keeps what follows the table", () => {
    const out = foldSpec(SPEC, [parseNote("a.md", "Kind: fix\n# Spec\nAlpha."), parseNote("b.md", "Kind: fix\n# CHANGELOG\n- only"), parseNote("c.md", "Kind: fix\n# Spec\nGamma.")], "2026-11-09");
    expect(out).toContain("| 1.0.9 | 2026-11-05 | Ninth. |\n| 1.0.10 | 2026-11-09 | Alpha. |\n| 1.0.11 | 2026-11-09 | Gamma. |\n\nDecisions paragraph.");
  });

  test("nothing to fold leaves the files as they are", () => {
    expect(foldChangelog(CHANGELOG, [])).toBe(CHANGELOG);
    expect(foldSpec(SPEC, [parseNote("a.md", "Kind: fix\n# CHANGELOG\n- x")], "2026-11-09")).toBe(SPEC);
  });
});
