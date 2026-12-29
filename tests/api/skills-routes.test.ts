// The skills routes (src/api/server.ts): the project's list, one skill to read whole, and turning one off there.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillsOf } from "../../packages/agent-thread/src/summary";
import { Skill, SkillText } from "../../src/api/contract";
import { readable, skillFor } from "../../src/api/skills";
import { listSkills } from "../../src/agents/skills";

const repo = mkdtempSync(join(tmpdir(), "capcomd-skill-routes-")), dir = join(repo, ".claude/skills/checkout");
beforeAll(() => {
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), "---\nname: checkout\ndescription: Verify it.\n---\n# Steps\n\nSee [cards](cards.md).\n\n```sh\n# not a heading\nrun\n```\n\n## Pay\n\nPay.\n");
	writeFileSync(join(dir, "cards.md"), "# Cards\n");
	writeFileSync(join(dir, "scripts/seed.ts"), "console.log(1)\n");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

test("the list and the reader's answers are what the contract says, plugins included", async () => {
	for (const s of await listSkills(repo)) expect(Skill.safeParse(s).success ? s.id : JSON.stringify(s)).toBe(s.id);
	expect(Skill.safeParse({ id: "vercel:deploy", name: "vercel:deploy", description: "", source: "plugin", plugin: "vercel" }).success).toBe(true);
	const main = SkillText.parse(await skillFor({ id: "checkout", repo }));
	expect(main.blocks!.map((b) => b.t)).toEqual(["heading", "paragraph", "code", "heading", "paragraph"]);
	expect(main.text).not.toContain("description:");
	expect(main.files.map((f) => f.path).sort()).toEqual(["cards.md", "scripts/seed.ts"]);
	expect((await skillFor({ id: "checkout", repo, file: "cards.md" }))!.blocks).toHaveLength(1);
	expect(await skillFor({ id: "checkout", repo, file: "scripts/seed.ts" })).toMatchObject({ blocks: null, text: "console.log(1)\n" });
	expect(await skillFor({ id: "checkout", repo, file: "../../../x" })).toBeNull();
	expect(await skillFor({ id: "nope", repo })).toBeNull();
});

test("a long skill is read to its end", () => {
	const long = Array.from({ length: 60 }, (_, i) => `## Part ${i}\n\n${"word ".repeat(600)}\n`).join("\n");
	expect(readable(long).filter((b) => b.t === "heading")).toHaveLength(60);
});

test("the skills a call opened, for each agent", () => {
	expect(skillsOf("Skill", "tool", '{"skill":"vercel:deploy","args":""}')).toEqual(["vercel:deploy"]);
	expect(skillsOf("Read", "read", '{"file_path":"/r/.agents/skills/payments/SKILL.md"}')).toEqual(["payments"]);
	expect(skillsOf("command_execution", "read", "cat .agents/skills/leaf/SKILL.md .claude/skills/bark/SKILL.md")).toEqual(["leaf", "bark"]);
	expect(skillsOf("read_file", "read", '{"path":"/r/.claude/skills/bark/SKILL.md"}')).toEqual(["bark"]);
	expect(skillsOf("Edit", "edit", '{"file_path":"/r/.claude/skills/bark/SKILL.md"}')).toEqual([]);
	expect(skillsOf("Bash", "search", 'find . -path "*/skills/*/SKILL.md"')).toEqual([]);
});
