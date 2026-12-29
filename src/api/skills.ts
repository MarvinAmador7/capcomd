// GET /v1/skills/text: a skill as the app's reader shows it.
import { readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { toBlocks, type BlockNode } from "../../packages/agent-thread/src/index";
import { catalog, filesOf, findSkill, info } from "../agents/skill-catalog";

const TEXT_MAX = 1024 * 1024;

/** Markdown as a thread draws it. In parts, at its headings: one message holds less than a long skill does. */
export function readable(markdown: string): BlockNode[] {
	const parts: string[] = [""];
	let fence = "";
	for (const line of markdown.split("\n")) {
		const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (f && !fence) fence = f; else if (f && f[0] === fence[0] && f.length >= fence.length && !line.trim().slice(f.length).trim()) fence = "";
		if (!fence && !f && /^#{1,6}\s/.test(line)) parts.push("");
		parts[parts.length - 1] += `${line}\n`;
	}
	// A reference link's address may be in another part.
	const defs = (markdown.match(/^ {0,3}\[[^\]\n]+\]:\s+\S+.*$/gm) ?? []).join("\n");
	return parts.filter((p) => p.trim()).flatMap((p) => toBlocks(defs ? `${p}\n\n${defs}` : p).blocks);
}

export async function skillFor(q: { id: string; repo?: string; file?: string }) {
	const s = findSkill(catalog(q.repo ?? null), q.id);
	if (!s) return null;
	const files = s.dir ? filesOf(s.dir) : [], base = { skill: info(s), files };
	try {
		if (!q.file) {
			const text = s.read().replace(/^---\r?\n[\s\S]*?\r?\n---[^\S\n]*\r?\n?/, "");
			return { ...base, path: s.dir && join(s.dir, "SKILL.md"), file: null, text, blocks: readable(text) };
		}
		if (!s.dir || !files.some((f) => f.path === q.file)) return null;
		const path = realpathSync(join(s.dir, q.file));
		if (!path.startsWith(s.dir + sep)) return null;
		const bytes = readFileSync(path);
		const text = bytes.length > TEXT_MAX || bytes.includes(0) ? null : bytes.toString("utf8");
		return { ...base, path, file: q.file, text, blocks: text !== null && /\.(md|markdown|mdx)$/i.test(path) ? readable(text) : null };
	} catch { return null; }
}
