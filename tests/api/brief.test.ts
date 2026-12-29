import { expect, test } from "bun:test";
import { briefOf } from "../../src/api/brief";
import { Agent } from "../../src/api/contract";
import { BRIEF_RULES } from "../../src/subagents/skill";

test("a brief is sent as the blocks a thread draws, and its tags stay text", () => {
	const { brief } = briefOf("Add a `<p>` after <p>Onion soup</p>.\n\n**Files**\n- `index.html`\n");
	expect(brief!.map((b) => b.t)).toEqual(["paragraph", "paragraph", "list"]);
	expect(JSON.stringify(brief![0])).toContain("after <p>Onion soup</p>.");
	expect(() => Agent.shape.brief.parse(brief)).not.toThrow();
	expect(briefOf(" ")).toEqual({});
	expect(briefOf("a".repeat(17 * 1024))).toEqual({});
});
test("whoever briefs another agent is told how to lay it out", () => {
	for (const part of ["one sentence", "**Files**", "**Out of scope**", "**Done when**", "**Prove it**", "Never one long paragraph"]) expect(BRIEF_RULES).toContain(part);
});
