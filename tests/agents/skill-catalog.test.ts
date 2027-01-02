// One list of skills for every agent (src/agents/skill-catalog.ts): the project's, the user's and their plugins',
// whichever agent's folder they are in, and what each agent is told of those its own CLI doesn't show it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "capcomd-skills-")), home = join(root, "home"), repo = join(root, "repo");
const CATALOG = new URL("../../src/agents/skill-catalog.ts", import.meta.url).pathname, SKILLS = new URL("../../src/agents/skills.ts", import.meta.url).pathname;
const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const md = (name: string, description: string, more = "") => `---\nname: ${name}\ndescription: ${description}\n${more}---\n# ${name}\nDo it.\n`;
/** In a process of its own: a home is read when it starts. */
function run<T>(code: string): T {
  const p = Bun.spawnSync(["bun", "-e", `const C = await import(${JSON.stringify(CATALOG)}), S = await import(${JSON.stringify(SKILLS)}); const repo = ${JSON.stringify(repo)}; console.log(JSON.stringify(await (async () => { ${code} })() ?? null))`],
    { env: { ...process.env, HOME: home, CAPCOMD_HOME: join(root, "state") } });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return JSON.parse(p.stdout.toString().trim().split("\n").pop()!) as T;
}

beforeAll(() => {
  put("repo/.claude/skills/checkout/SKILL.md", md("checkout", "Verify the checkout. Then more."));
  put("repo/.claude/skills/checkout/scripts/run.sh", "echo ok\n");
  put("repo/.claude/skills/checkout/guide.md", "# Guide\n");
  put("repo/.agents/skills/checkout/SKILL.md", md("checkout", "Verify the checkout. Then more."));
  put("repo/.agents/skills/payments/SKILL.md", `---\nname: payments\ndescription: >-\n  Money rules:\n  never round.\n---\n# Payments\n`);
  put("repo/.claude/skills/solo/SKILL.md", md("solo", "Only in Claude Code's folder."));
  put("repo/.fx/skills/only-fx/SKILL.md", md("only-fx", "In fx's folder."));
  put("home/.agents/skills/tdd/SKILL.md", md("tdd", "Test first."));
  mkdirSync(join(home, ".claude/skills"), { recursive: true });
  symlinkSync(join(home, ".agents/skills/tdd"), join(home, ".claude/skills/tdd"));
  put("home/.claude/skills/checkout/SKILL.md", md("checkout", "My own checkout."));
  put("home/.claude/skills/quiet/SKILL.md", md("quiet", "Only when picked.", "disable-model-invocation: true\n"));
  put("secret/SKILL.md", md("leak", "Outside."));
  symlinkSync(join(root, "secret"), join(repo, ".claude/skills/leak"));
  put("home/plug/skills/deploy/SKILL.md", md("deploy", "Ship it."));
  put("home/off/skills/nope/SKILL.md", md("nope", "Its plugin is off."));
  put("home/.claude/settings.json", JSON.stringify({ enabledPlugins: { "vercel@m": true, "gone@m": false } }));
  put("home/.claude/plugins/installed_plugins.json", JSON.stringify({ version: 2, plugins: { "vercel@m": [{ scope: "user", installPath: join(home, "plug") }], "gone@m": [{ scope: "user", installPath: join(home, "off") }] } }));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("skill catalog", () => {
  test("one list: each skill once, the project's before the user's, then plugins'", () => {
    const l = run<any[]>("return S.listSkills(repo)");
    expect(l.map((s) => s.id)).toEqual(["capcomd-orchestration", "checkout", "solo", "payments", "only-fx", "user/checkout", "quiet", "tdd", "vercel:deploy"]);
    expect(l[1]).toMatchObject({ source: "project", scripts: 1, guides: 1 });
    expect(l[3].description).toBe("Money rules: never round.");
    expect(l.at(-1)).toMatchObject({ source: "plugin", plugin: "vercel" });
    // Outside a project: capcomd's and the user's, as before.
    expect(run<any[]>("return S.listSkills()").map((s) => s.id)).toEqual(["capcomd-orchestration", "checkout", "quiet", "tdd"]);
  });

  test("the same name: the project's wins, the user's goes by user/<name>", () => {
    const r = run<any[]>("return [await S.readSkill('checkout', repo), await S.readSkill('user/checkout', repo), await S.readSkill('leak', repo)]");
    expect(r[0].content).toContain("Verify the checkout.");
    expect(r[1].content).toContain("My own checkout.");
    expect(r[2]).toBeNull();
  });

  test("a picked skill goes whole: its folder is named where the agent will find it", () => {
    const [text, path] = run<string[]>(`const s = await S.readSkill("checkout", repo); const { filePlacer } = await import(${JSON.stringify(new URL("../../src/files/place.ts", import.meta.url).pathname)});
      return [S.withSkills("Check it", [s]), await filePlacer(null, "/w")(S.withSkills("Check it", [s]))]`);
    expect(text).toMatch(/<skill name="checkout" folder="capcomd-file:fil-[0-9a-f]{32}">/);
    expect(path).toMatch(/folder="[^"]*\/repo\/\.claude\/skills\/checkout"/);
    // One with nothing beside it is its text alone.
    expect(run<any>("return S.readSkill('payments', repo)")).toEqual({ name: "payments", content: expect.any(String) });
  });

  test("every agent is told only of the skills its own CLI doesn't show it", () => {
    const [claude, codex, fx, cloud] = run<string[]>(`return [C.skillIndex(repo, "claude", true), C.skillIndex(repo, "codex", true), C.skillIndex(repo, "fx", true), C.skillIndex(repo, "codex", false)]`);
    const names = (t: string) => [...t.matchAll(/^- ([\w-]+):/gm)].map((m) => m[1]!);
    expect(names(claude!)).toEqual(["payments", "only-fx"]);
    expect(claude).toContain("(.agents/skills/payments/SKILL.md)");
    expect(names(codex!)).toEqual(["solo", "only-fx"]);
    expect(codex).toContain("From the vercel plugin");
    expect(codex).toContain("plug/skills/<name>/SKILL.md: deploy");
    // Measured with the real CLI: fx reads .agents and .fx, never .claude.
    expect(names(fx!)).toEqual(["solo"]);
    expect(fx).toContain("From the vercel plugin");
    // Another machine: nothing of the user's is named, and one only they may pick never is.
    expect(names(cloud!)).toEqual(["solo", "only-fx"]);
    expect(cloud).not.toContain("vercel");
    expect(`${claude}${codex}${fx}`).not.toContain("quiet");
  });

  test("turned off in a project: still listed there, no agent uses it, and nothing in the project changes", () => {
    const r = run<any>(`const done = C.setSkillOff(repo, "tdd", true); const l = await S.listSkills(repo); const idx = C.skillIndex(repo, "claude", true); C.setSkillOff(repo, "tdd", false);
      return { done, off: l.filter((s) => s.off).map((s) => s.id), idx, after: (await S.listSkills(repo)).some((s) => s.off), unknown: C.setSkillOff(repo, "no-such", true) }`);
    expect(r).toMatchObject({ done: true, off: ["tdd"], after: false, unknown: false });
    expect(r.idx).toContain("don't use tdd.");
  });
});
