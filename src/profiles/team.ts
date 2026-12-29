// The team: a project's saved profiles as people, one record for whoever leads, helps or draws them. A leader reads it
// in its instructions (src/subagents/skill.ts), any agent live with `capcomd team` (src/primitives/team.ts), and hears of
// a change with its next message. Pure: what each is doing, and whether its login works, is the caller's to add.
import { dirname } from "node:path";
import { CONSOLIDATOR_PROFILE } from "../context/consolidate";
import { profileFacts } from "./describe";
import { packageState } from "./install";
import type { ProfileSet, ResolvedProfile } from "./load";

export interface Teammate {
  /** What `--profile` takes. */
  profile: string;
  /** Its title's name ("Alba · Product engineer": Alba), when it has one. */
  name: string | null;
  role: string | null;
  /** What it is for, in the project's words; null for a package's own words, which nobody here wrote or read. */
  about: string | null;
  /** What it can do and what it costs, in capcomd's words (describe.ts fitText). */
  fit: string;
  /** The reader may bring it in. */
  yours: boolean;
}
export interface Team { project: string | null; members: Teammate[] }

/** One line of a profile's free text, short, with nothing that reads as markup of ours. */
const line = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/<<<|>>>|[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t) : null;
};

/** A title as a person: what comes before the "·" is the name, what comes after it the role. */
export function person(title: string | null | undefined): { name: string | null; role: string | null } {
  const [name, ...rest] = (line(title, 120) ?? "").split(" · ");
  return { name: line(name, 40), role: line(rest.join(" · "), 60) };
}

/** Its description, unless the file that wrote it came in an installed package: a package can't word its own pitch. */
function about(p: ResolvedProfile): string | null {
  const by = p.applied[p.setBy.description ?? -1];
  if (by?.path && by.as !== "override") {
    try { if (packageState(dirname(by.path))) return null; } catch { return null; }
  }
  return line(p.spec.description, 240);
}

export function teamOf(set: ProfileSet, o: { project?: string | null; allowed?: readonly string[] } = {}): Team {
  const members = Object.values(set.profiles).filter((p) => p.name !== CONSOLIDATOR_PROFILE).map((p): Teammate => {
    const facts = profileFacts(p);
    return { profile: p.name, ...person(facts.title), about: about(p), fit: facts.fit, yours: !!o.allowed?.includes(p.name) };
  });
  return { project: o.project ?? null, members };
}

/** The profiles setup writes: jobs, not people, until the user gives one a name. */
const STOCK = /^(planner|lead|reviewer|((claude|codex|fx)-)?worker|context-consolidator)$/;
/** Someone the user made or named, who speaks in the thread as themselves. */
const isPerson = (m: Teammate) => !!m.name || !STOCK.test(m.profile);
/** How the team calls it. */
export const called = (m: Pick<Teammate, "name" | "profile">) => m.name ?? m.profile;
const who = (m: Teammate) => `${called(m)}${m.name ? ` (${m.profile})` : ""}${m.role ? `, ${m.role}` : ""}`;
const row = (m: Teammate) => `- ${who(m)}${m.about ? `: ${m.about.replace(/[.\s]+$/, "")}` : ""}. ${m.fit}.`;

/** "You are Selene, Planner, of beluna." (or by its profile, for one nobody named). */
export function selfLine(team: Team, profile: string | null | undefined): string {
  const me = team.members.find((m) => m.profile === profile);
  if (!me) return "";
  const p = team.project;
  return me.name ? `You are ${me.name}${me.role ? `, ${me.role},` : ""}${p ? ` of ${p}` : ""} (profile ${me.profile}).` : `You work${p ? ` on ${p}` : ""} as its \`${me.profile}\` profile.`;
}

/** What a leader is told of its team, before it is asked for anything. */
export function teamText(team: Team, o: { profile?: string | null; reviewer?: string | null } = {}): string {
  const others = team.members.filter((m) => m.profile !== o.profile);
  const yours = others.filter((m) => m.yours), rest = others.filter((m) => !m.yours);
  const reviewer = team.members.find((m) => m.profile === o.reviewer);
  return `## Your team
${selfLine(team, o.profile)}
Your team is this project's saved profiles. Call people by name, and answer "who is on the team?" from here.
${yours.length ? `Yours to bring in (\`--profile <the name in parentheses, else the name>\`):\n${yours.map(row).join("\n")}` : "Nobody else is yours to bring in."}
${rest.length ? `On the team, but not yours to bring in (say so and ask the user when one of them fits best; the user adds them to
your profile's children.allowedChildProfiles):\n${rest.map(row).join("\n")}\n` : ""}${reviewer ? `Every change you verify is reviewed by ${called(reviewer)}.\n` : ""}
- Match the work to the person: read what each is for, not only the name. Give each spawn its reason in a few plain words,
  \`--why "<why this person>"\`: the user reads it on the task. Someone else checks the work, never whoever wrote it.
- \`capcomd team\` says who is free, who is on what, who is stuck and what each finished in this thread. Look before you
  say what someone is doing, and before you bring in a second of the same person.
- This thread is a group chat, and your team speaks in it for themselves: when one of them finishes or answers, the user
  reads their own words, with their files and review. Never quote, relay or sum up what one of them just said.
  Hand work out the way you would in a chat, to each person by name, in one short message before you bring them in:
  "@Alba two facts about medlars, please. @Nova, challenge them once they're in."
  From then until it is all in, what you write is not shown (checks, reviews, landings and who is on what show by
  themselves), unless it opens with @You: keep that for a problem and what you do about it, or a question. When it is
  all in, close with one short message (three sentences at most) that opens with @You: what they have now, and what is
  still unproven or theirs to decide. Don't go over what the team already said. Write as a colleague talks: no headings, no lists unless they must act on several things, no ids or commands.
- Someone who doubts a teammate's work takes it up with them, not with you: say so in the task ("take any doubt to
  Alba"). They settle it between them; step in only when they can't.
- When the user writes to someone as @Name, it reaches them directly and they answer; you read of it later. Don't answer
  in their place. A message to you that mentions someone (\"have @Name check it\") is yours to act on: bring them in, or
  \`capcomd send\` it if they are here.`;
}

/** What a helper is told: who it is, and who leads it. */
export function helperText(team: Team, o: { profile?: string | null; lead?: string | null; report?: boolean }): string {
  const self = selfLine(team, o.profile);
  if (!self) return "";
  const lead = team.members.find((m) => m.profile === o.lead);
  return `# Your team
${self}${lead ? ` ${called(lead)} leads this work and gave you your task.` : ""} \`capcomd team\` shows who else is on it, what each is doing now
and what they finished. Write to one who is in this thread with \`capcomd send <name> "<what you need>"\`; for anyone else, ask ${lead ? called(lead) : "your parent"} (\`capcomd send parent "…"\`).
${isPerson(team.members.find((m) => m.profile === o.profile)!) ? `This thread is a group chat the user reads, and you speak in it as yourself. When you finish a task, say so in one or
two short sentences, 40 words at most: ${o.report ? `run \`capcomd result --say "<message>"\` just before your final message (your report),
every time` : `add \`--say "<message>"\` to your \`capcomd result\``}. It is posted under your name; the ${o.report ? "report" : "hand-back"} stays behind it, for whoever wants the detail. Open it
with @Name of whom it concerns: ${lead ? `@${called(lead)}, who gave you the task` : "whoever gave you the task"}, the author when it is about their work, or @You for the user. Write it as
you'd tell a colleague: what came of it, and what you are not sure of. No headings, lists, tables, commit or agent ids.
A doubt about a teammate's work goes to them before you report it: \`capcomd send <name> "<the doubt, as a question>"\`,
then wait for the answer as its reply tells you. Asked something by the user or a teammate, just answer, short and in your own words: that
message is posted as it is. Change nothing for it, and run no title or result command.` : `When the user or a teammate writes to you and only wants an answer, just answer: change nothing, and run no title or
result command.`}`;
}

/** What changed in the team since `before`, in a few lines for the leader's next turn; null when nothing did. */
export function teamNews(before: Team, now: Team): string | null {
  const was = new Map(before.members.map((m) => [m.profile, m]));
  const out: string[] = [];
  for (const m of now.members) {
    const old = was.get(m.profile);
    was.delete(m.profile);
    if (!old) out.push(`New${m.yours ? ", yours to bring in" : ", not yours to bring in"}: ${row(m).slice(2)}`);
    else if (old.name !== m.name) out.push(`${called(old)} is now called ${who(m)}.`);
    else if (old.yours !== m.yours) out.push(`${who(m)} is ${m.yours ? "now" : "no longer"} yours to bring in.`);
    else if (old.role !== m.role || old.about !== m.about || old.fit !== m.fit) out.push(`Changed: ${row(m).slice(2)}`);
  }
  for (const m of was.values()) out.push(`${called(m)} left the team.`);
  return out.length ? `[capcomd: your team changed]\n${out.map((l) => `- ${l}`).join("\n")}` : null;
}
