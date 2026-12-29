// Skills an operator can attach to a message (harness.v1 GET /v1/skills, POST …/messages `skills`, `capcomd send
// --skill`): the project's, the user's, their plugins' and capcomd's own (./skill-catalog.ts). An attached skill's SKILL.md
// goes to the agent with the message, the way a profile's skills and a spawner's orchestration skill go with its
// prompt (agent.preparing, src/primitives/ops.ts `agentPreparing`): each in a `<skill name="…">` block (skillBlock).
import { catalog, filesOf, findSkill, info, type SkillInfo } from "./skill-catalog";
import { fileMark } from "../files/store";
export { frontmatter } from "./skill-catalog";

export type { SkillInfo } from "./skill-catalog";
/** A skill as it is sent with a message: its name, its SKILL.md and, when it comes with other files, its folder's id
 *  (src/files/store.ts). */
export type AttachedSkill = { name: string; content: string; folder?: string };

/** At most this many skills on one message. */
export const SKILLS_PER_MESSAGE_MAX = 8;
/** The SKILL.md files attached to one message are at most this many bytes together. */
export const SKILL_MAX_BYTES = 256 * 1024;

/** GET /v1/skills: with a project's folder, everything an agent there can use; without, capcomd's and the user's own. */
export async function listSkills(project?: string | null): Promise<SkillInfo[]> {
  return catalog(project ?? null).map(info);
}

/** One skill's SKILL.md by its name or id, with the folder it comes with; null when there is no such skill. */
export async function readSkill(name: string, project?: string | null): Promise<AttachedSkill | null> {
  const s = readSkillSync(name, project);
  if (!s) return null;
  // Its scripts and guides go along as a folder does (src/files/place.ts): read in place on This Mac, copied elsewhere.
  if (!s.dir || !filesOf(s.dir).length) return { name: s.name, content: s.content };
  const { putPath, resolveFiles } = await import("../files/store");
  const { id } = await putPath(s.dir);
  resolveFiles([id]); // kept from here on
  return { name: s.name, content: s.content, folder: id };
}
/** readSkill for a caller that can't wait (a profile's skill, src/profiles/skills.ts), with where the skill was found. */
export function readSkillSync(name: string, project?: string | null): { name: string; content: string; source: SkillInfo["source"]; dir: string | null } | null {
  const s = findSkill(catalog(project ?? null), name);
  if (!s) return null;
  try { return { name: s.name, content: s.read(), source: s.source, dir: s.dir }; } catch { return null; }
}

/**
 * Check skill names a caller wants attached and read them: a plain sentence for the caller when one is unknown, too
 * big or there are too many. Duplicates are dropped (first one wins).
 */
export async function resolveSkills(names: string[], o: { read?: (name: string) => Promise<AttachedSkill | null>; listedBy?: string } = {}): Promise<{ skills: AttachedSkill[] } | { error: string }> {
  const read = o.read ?? readSkill;
  if (names.length > SKILLS_PER_MESSAGE_MAX) return { error: `At most ${SKILLS_PER_MESSAGE_MAX} skills can go with one message (got ${names.length}).` };
  const want = [...new Set(names)];
  const skills: AttachedSkill[] = [];
  let bytes = 0;
  for (const n of want) {
    const s = await read(n);
    if (!s) return { error: `There is no skill named "${n}": ${o.listedBy ?? "GET /v1/skills"} lists the skills you can attach.` };
    const b = Buffer.byteLength(s.content);
    if (b > SKILL_MAX_BYTES) return { error: `The skill "${n}" is over ${SKILL_MAX_BYTES} bytes, too big to send with a message.` };
    if ((bytes += b) > SKILL_MAX_BYTES) return { error: `These skills add up to over ${SKILL_MAX_BYTES} bytes, too much to send with one message: attach fewer.` };
    skills.push(s);
  }
  return { skills };
}

/** One skill as the agent reads it, with a message or in its prompt: its SKILL.md in a block named for it. */
export const skillBlock = (name: string, content: string, folder?: string): string =>
  `<skill name="${name}"${folder ? ` folder="${fileMark(folder)}"` : ""}>\n${content.trim()}\n</skill>`;

/** A message as the agent reads it: the text, then each attached skill's SKILL.md. */
export function withSkills(text: string, skills: AttachedSkill[] | null | undefined): string {
  // One without its text was sent to somebody else: this agent only sees that it was.
  skills = (skills ?? []).filter((s) => s.content);
  if (!skills.length) return text;
  const parts = skills.map((s) => skillBlock(s.name, s.content, s.folder));
  return `${text}\n\nThe sender attached ${skills.length === 1 ? "this skill" : "these skills"} to the message: read ${skills.length === 1 ? "it" : "them"} and use ${skills.length === 1 ? "it" : "them"} for this request.${skills.some((s) => s.folder) ? " Files a skill mentions are in its folder." : ""}\n\n${parts.join("\n\n")}`;
}
