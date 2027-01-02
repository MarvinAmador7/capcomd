// ADR-026 §4: ask and stop. An agent that needs a decision asks (`capcomd ask "<question>" --recommend "<answer>"`), and
// its turn ends: it holds no machine and no slot while it waits. The question is a row in the scope's database, addressed
// to its parent (or, at the root, to the user), and an approval of kind `question` on the API.
//
// The rules (ADR-026 §4, §9.1, §9.4):
//   - One open question per agent. Asking records it on the agent (agents_v2.asked, what Agent.asked shows) and appends
//     agent.asked in the same transaction: a parent's `await` (blocking or `--wake`) returns on it, as on a notice.
//   - The answer is a message to the asker: it is appended to its thread and wakes the same conversation through the
//     waking ladder (an idle agent continues as its next attempt; a working one reads it as its next turn). A plain
//     message from the parent, an ancestor or the user IS the answer; so is an approval decision with an `answer`.
//   - A parent that can't decide passes it up: to its own parent, or to the user at the root.
//   - The user can always answer, and the user's answer wins: it replaces an agent's answer (the asker is told so), and
//     an agent can't answer once the user has.
//   - Its agent cancelled (or reaped): the question is withdrawn.
import type { AskedPart } from "../../packages/agent-thread/src/ask";
import type { RawAccess } from "rivetkit/db";
import { ASK_LIMITS, questionDraft, type ItemDraft } from "../../packages/agent-thread/src/index";

export interface QuestionRow {
  questionId: string; agentId: string; epoch: number; to: string | null; question: string; recommend: string; options: string[];
  why: string | null; holds: string | null; state: "open" | "answered" | "withdrawn"; askedAt: number;
  answer: string | null; answeredBy: string | null; note: string | null; answeredAt: number | null; messageSeq: number | null;
  /** The agents it was passed up from, in order (each one that couldn't decide). */
  passed: string[];
  /** Capability profiles.propose: `profile`, a profile its asker proposed (always the user's: only a person decides it). */
  kind: "question" | "profile";
  /** Where each option leads, beside `options`; null where the asker didn't say. */
  leads?: Array<string | null>;
  /** The parts of files the asker decided from: their text is an attachment of the scope. */
  files?: QuestionFile[];
  /** Several questions its CLI asked at once, each with its answers: `question` says them all, numbered, and `options` is empty. */
  questions?: AskedPart[];
  /** The proposal (kind profile), as recorded; null for a question. */
  proposal: StoredProposal | null;
}

/** A part of a file a question is about: its path (with its lines) and the attachment that holds its text. */
export interface QuestionFile { name: string; attachment: string }
/** The same as asked, with the text still in hand. */
export interface AskedFile { name: string; text: string }
export const ASK_FILE_BYTES = 64 * 1024;

/** Capability profiles.propose: a proposal's id (`prp-…`), kept in the questions table beside the questions (`qst-…`). */
export const isProposalId = (id: string) => id.startsWith("prp-");

/**
 * A profile proposal as the scope keeps it (src/profiles/propose.ts makes it): what the agent proposed, the profile it
 * would be (`profile`, `fields`: as GET /v1/profiles and GET /v1/profiles/{name} show one), what it could do beyond its
 * proposer (`powers`), and where it would go. `agentsFile` is the host path its profiles resolve from: never served.
 * `created`: once the user created it, under which name, where, and whether they changed it.
 */
export interface StoredProposal {
  name: string; extends: string | null; persona: string | null; values: Record<string, string | null>;
  place: "project" | "user"; project: string | null; agentsFile: string;
  profile: Record<string, unknown> | null; fields: unknown[]; powers: Array<{ kind: string; text: string }>;
  created?: { name: string; place: "project" | "user"; edited: boolean } | null;
}
/** A proposal as clients see it (its approval's subject.proposal): everything but the host path. */
export const servedProposal = (p: StoredProposal, why: string | null, holds: string | null) => ({
  name: p.name, extends: p.extends, why, holds, persona: p.persona, values: p.values, place: p.place, project: p.project,
  profile: p.profile, fields: p.fields, powers: p.powers,
});

/** What agents_v2.asked keeps while a question is open (harness.v1 Agent.asked). */
export type AskedState = { questionId: string; question: string; recommend: string; options: string[]; why: string | null; holds: string | null; to: string | null; at: number; leads?: Array<string | null>; files?: QuestionFile[]; questions?: AskedPart[]; kind?: "profile"; proposal?: { name: string } };

/** What only some questions carry: where answers lead, the files behind them, and the questions when it asked several. */
export const context = (q: Pick<QuestionRow, "leads" | "files" | "questions">) => ({ ...(q.questions?.length ? { questions: q.questions } : {}), ...(q.leads?.some(Boolean) ? { leads: q.leads } : {}), ...(q.files?.length ? { files: q.files } : {}) });

/** agents_v2.asked for an open question (a proposal also says its kind and the profile's name). */
export const askedState = (q: QuestionRow): AskedState => ({ questionId: q.questionId, question: q.question, recommend: q.recommend, options: q.options, ...context(q), why: q.why, holds: q.holds, to: q.to, at: q.askedAt,
  ...(q.kind === "profile" && q.proposal ? { kind: "profile" as const, proposal: { name: q.proposal.name } } : {}) });

export const QUESTIONS_SQL = [
  `CREATE TABLE IF NOT EXISTS questions (
    question_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, epoch INTEGER NOT NULL, idem_key TEXT UNIQUE, to_agent TEXT,
    question TEXT NOT NULL, recommend TEXT NOT NULL, options TEXT NOT NULL, why TEXT, holds TEXT, state TEXT NOT NULL,
    asked_at INTEGER NOT NULL, answer TEXT, answered_by TEXT, note TEXT, answered_at INTEGER, message_seq INTEGER, passed TEXT)`,
  "CREATE INDEX IF NOT EXISTS questions_agent ON questions (agent_id, state)",
];
/** Capability profiles.propose: the columns a proposal adds (added to an existing table on migration). */
export const QUESTION_PROPOSAL_COLUMNS: Array<[string, string]> = [["kind", "TEXT"], ["proposal", "TEXT"], ["leads", "TEXT"], ["files", "TEXT"], ["questions", "TEXT"]];

export const questionRow = (r: any): QuestionRow => ({
  questionId: r.question_id, agentId: r.agent_id, epoch: Number(r.epoch), to: r.to_agent ?? null, question: r.question, recommend: r.recommend,
  options: JSON.parse(r.options), why: r.why ?? null, holds: r.holds ?? null, state: r.state, askedAt: Number(r.asked_at),
  answer: r.answer ?? null, answeredBy: r.answered_by ?? null, note: r.note ?? null, answeredAt: r.answered_at == null ? null : Number(r.answered_at),
  messageSeq: r.message_seq == null ? null : Number(r.message_seq), passed: r.passed ? JSON.parse(r.passed) : [],
  kind: r.kind === "profile" ? "profile" : "question", proposal: r.proposal ? (JSON.parse(r.proposal) as StoredProposal) : null,
  ...(r.leads ? { leads: JSON.parse(r.leads) } : {}), ...(r.files ? { files: JSON.parse(r.files) } : {}), ...(r.questions ? { questions: JSON.parse(r.questions) } : {}),
});

/** Most a question, an option, a reason and "what waits on it" may be (characters), and how many options besides the
 *  recommended one: one constant, defined beside the thread item that records them (packages/agent-thread). An ask over
 *  a limit is refused, never cut short. The card shows a reason as one line under the recommended option (two, then "more"). */
export { ASK_LIMITS };

/** The guidance every refusal of a too-long ask ends with: what to do instead. */
const ASK_BRIEFLY = "Ask ONE short question (a sentence or two), put the plan or the details in your own reply first (it shows in the thread as markdown), then ask again. Options are short labels: put the reasoning in --why.";

const count = (n: number) => n.toLocaleString("en-US");

/** One line of agent-written text: trimmed, inner whitespace folded (a thread item says it in one line). Over `max`
 *  characters it is refused, saying which part, how long it is and what to do: never silently cut. */
function line(v: unknown, max: number, what: string, hint = ASK_BRIEFLY): string {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  const n = [...t].length;
  if (n > max) throw new Error(`${what} is ${count(n)} characters; the limit is ${count(max)}. Nothing was sent. ${hint}`);
  return t;
}

/** Validate what an agent asks (from the RPC): a question, its recommended answer, other options, an optional reason and
 *  what waits on it. The recommended answer is the first option; the others follow, without repeats. Anything over a
 *  limit throws (the asker is told and asks again): the text is never cut short. */
export function parseAsk(v: any): { question: string; recommend: string; options: string[]; leads: Array<string | null>; files: AskedFile[]; why: string | null; holds: string | null } {
  const question = line(v?.question, ASK_LIMITS.question, "the question");
  if (!question) throw new Error("ask needs the question");
  const picked = answerPart(v?.recommend, "your recommended answer (--recommend)"), recommend = picked.label;
  if (!recommend) throw new Error("ask needs your recommended answer (--recommend): the answer you would pick, so whoever answers can just take it");
  const raw = Array.isArray(v?.options) ? v.options : v?.options !== undefined ? [v.options] : [];
  const seen = new Set([recommend.toLowerCase()]);
  const options = [recommend], leads = [picked.leads];
  raw.forEach((x: unknown, i: number) => {
    const { label: o, leads: to } = answerPart(x, `option ${i + 1} (--option)`);
    if (!o || seen.has(o.toLowerCase())) return;
    seen.add(o.toLowerCase());
    options.push(o);
    leads.push(to);
  });
  if (options.length > ASK_LIMITS.options + 1) throw new Error(`at most ${ASK_LIMITS.options} options besides the recommended one (you gave ${options.length - 1}): keep the ones that matter and put the rest in --why`);
  const why = line(v?.why, ASK_LIMITS.why, "--why") || null;
  const holds = line(v?.holds, ASK_LIMITS.holds, "--holds") || null;
  return { question, recommend, options, leads, files: parseFiles(v?.files), why, holds };
}

/**
 * What an agent's own CLI asked (AgentAsk), as a question: it says neither what it recommends nor why, and nor does this.
 * It can't be told to
 * ask again, so what is over a limit is cut with an ellipsis instead of refused. Several are kept apart (`questions`).
 */
export function parseOwn(asked: AskedPart[]): Omit<ReturnType<typeof parseAsk>, "files"> & { files: AskedFile[]; questions?: AskedPart[] } {
  const cut = (x: unknown, max: number) => { const t = [...String(x ?? "").replace(/\s+/g, " ").trim()]; return t.length > max ? `${t.slice(0, max - 1).join("")}…` : t.join(""); };
  const parts = asked.map((q) => ({ question: cut(q.question, ASK_LIMITS.question),
    options: q.options.map((o) => ({ label: cut(o.label, ASK_LIMITS.option), ...(o.leads ? { leads: cut(o.leads, ASK_LIMITS.leads) } : {}) })).filter((o) => o.label) })).filter((q) => q.question);
  if (!parts.length) throw new Error("it asked nothing");
  const one = parts.length === 1 ? parts[0]! : null;
  return { question: one ? one.question : cut(parts.map((q, i) => `${i + 1}. ${q.question}`).join(" "), ASK_LIMITS.question), recommend: "",
    options: one ? one.options.map((o) => o.label) : [], leads: one ? one.options.map((o) => o.leads ?? null) : [], files: [],
    why: null, holds: null, ...(one ? {} : { questions: parts }) };
}

/** An answer as an agent writes it: its label, and after " :: " where it leads ("Adyen :: Needs a new account"). */
function answerPart(v: unknown, what: string): { label: string; leads: string | null } {
  const text = String(v ?? ""), at = text.search(/\s::\s/);
  if (at < 0) return { label: line(v, ASK_LIMITS.option, what), leads: null };
  return { label: line(text.slice(0, at), ASK_LIMITS.option, what), leads: line(text.slice(at + 4), ASK_LIMITS.leads, `where ${what} leads (after ::)`, "Say what happens if it's picked in a few words.") || null };
}

/** The files an ask names, with the text the asker's command read. */
function parseFiles(v: unknown): AskedFile[] {
  const files = (Array.isArray(v) ? v : []).map((f: any) => ({ name: line(f?.name, 300, "a file's path"), text: String(f?.text ?? "") })).filter((f) => f.name);
  for (const f of files) if (!f.text.trim()) throw new Error(`nothing to show from ${f.name}: name a text file and lines it has. Nothing was sent.`);
  if (files.length > ASK_LIMITS.files) throw new Error(`at most ${ASK_LIMITS.files} files (you gave ${files.length}): name the ones that decide it. Nothing was sent.`);
  for (const f of files) if (Buffer.byteLength(f.text) > ASK_FILE_BYTES) throw new Error(`${f.name} is over ${ASK_FILE_BYTES / 1024} KB. Nothing was sent. Name the lines that matter: --file path:40-60`);
  return files;
}

/** Everyone held up by each of `asked`: who waits on it, and who waits on them. `edges`: who waits on whom. */
export function heldUp(asked: string[], edges: Array<[waiter: string, target: string]>): Record<string, string[]> {
  const by = new Map<string, string[]>();
  for (const [waiter, target] of edges) by.set(target, [...(by.get(target) ?? []), waiter]);
  return Object.fromEntries(asked.map((id) => {
    const seen = new Set([id]);
    for (const x of seen) for (const w of by.get(x) ?? []) seen.add(w);
    seen.delete(id);
    return [id, [...seen]];
  }));
}

/** A profile proposal's reason and "what waits on it" (agent-written): refused over the same limits instead of cut. */
export function parseWhyHolds(v: { why?: unknown; holds?: unknown }): { why: string | null; holds: string | null } {
  const hint = "Say it in a line or two.";
  return { why: line(v.why, ASK_LIMITS.why, "--why", hint) || null, holds: line(v.holds, ASK_LIMITS.holds, "--holds", hint) || null };
}

/** Whether an answer is the recommended one (the card says when it wasn't). */
export const isRecommended = (q: Pick<QuestionRow, "recommend">, answer: string) => !!q.recommend.trim() && answer.trim().toLowerCase() === q.recommend.trim().toLowerCase();

/** A sender whose message answers a question: a person (the operator, an app's client, the driving harness), not an agent,
 *  a wake, a job or capcomd itself. */
export const isPerson = (from: string) => !/^(agt-|wake-|job-|capcomd)/.test(from);

/** Who answered, in the asker's words. */
const whoSaid = (by: string) => (isPerson(by) ? "the user" : by);

/**
 * The message that tells the asker its answer (an approval decided with an answer, or `capcomd answer`). A plain message
 * that answers is delivered as it was written instead.
 */
export function answerMessage(q: QuestionRow, o: { by: string; answer: string; note: string | null; replaces?: string | null }): string {
  return [
    `Answer to your question ${q.questionId} from ${whoSaid(o.by)}${o.replaces ? ` (it replaces ${whoSaid(o.replaces)}'s answer: go by this one)` : ""}: ${o.answer}`,
    o.note ? `Their note: ${o.note}` : "",
  ].filter(Boolean).join("\n");
}

/**
 * The question as its addressee (a parent agent) reads it: in its mailbox, or in the wake-up of an `await --wake` on the
 * asker. Agent-written parts are the asker's own words; the commands are capcomd's.
 */
export function questionMessage(q: QuestionRow, o: { up: string | null; passedFrom?: string | null }): string {
  const from = q.recommend ? 1 : 0, others = q.options.slice(from), led = (i: number) => `${q.options[i]}${q.leads?.[i] ? `, which leads to: ${q.leads[i]}` : ""}`;
  return [
    o.passedFrom ? `${o.passedFrom} couldn't decide ${q.agentId}'s question ${q.questionId} and passed it to you:` : `${q.agentId} asked you a question (${q.questionId}) and stopped until it's answered:`,
    q.question,
    q.recommend ? `Recommended: ${led(0)}${q.why ? ` (${q.why})` : ""}` : "",
    others.length ? `${q.recommend ? "Other options" : "Its options"}: ${others.map((_, i) => led(i + from)).join("; ")}` : "",
    ...(q.questions ?? []).map((p, i) => (p.options.length ? `Options for ${i + 1}: ${p.options.map((o) => `${o.label}${o.leads ? `, which leads to: ${o.leads}` : ""}`).join("; ")}` : "")),
    q.files?.length ? `It looked at: ${q.files.map((f) => f.name).join(", ")}` : "",
    q.holds ? `Waiting on this: ${q.holds}` : "",
    questionHint(q, o.up),
  ].filter(Boolean).join("\n");
}

/** How the addressee answers: in its own words, the recommendation, or passing it up when it can't decide. */
export function questionHint(q: QuestionRow, up: string | null): string {
  return `Answer: capcomd answer ${q.questionId} "<your answer>" [--note "why"]${q.recommend === "" ? "" : `, or capcomd answer ${q.questionId} --recommended`}. ` +
    `Can't decide: capcomd answer ${q.questionId} --up passes it to ${up ?? "the user"}. It continues by itself once answered.`;
}

/** agent.asked's data: the question as the contract carries it (agent-written parts are untrusted text). */
export function askedData(q: QuestionRow): Record<string, unknown> {
  return { questionId: q.questionId, to: q.to, question: q.question, recommend: q.recommend, options: q.options, ...context(q), why: q.why, holds: q.holds,
    // A proposal's event carries it whole (as its approval's subject does), so approval.requested can.
    ...(q.kind === "profile" && q.proposal ? { kind: "profile", proposal: servedProposal(q.proposal, q.why, q.holds) } : {}) };
}

export type AddEvent = (tx: RawAccess, type: "AGENT_ANSWERED" | "AGENT_QUESTION_WITHDRAWN", agentId: string, data: Record<string, unknown>, key: string) => Promise<void>;

/** The open question of an agent, in the caller's transaction (or null). */
export async function openQuestion(tx: RawAccess, agentId: string): Promise<QuestionRow | null> {
  const r = (await tx.execute("SELECT * FROM questions WHERE agent_id = ? AND state = 'open' ORDER BY asked_at DESC LIMIT 1", agentId)) as any[];
  return r.length ? questionRow(r[0]) : null;
}

/**
 * ADR-026 §1 (the thread is the record): the question as a thread item (kind `question`). In the asker's thread its id
 * is the same from the ask to the answer (each change a new rev). `holder`: another agent's thread that keeps it (one it
 * was asked of, one that answered it, or the asker's root when it is the user's): `itm-<holder>-asked-<qst>`, the same
 * question at the same state, placed at `at` (when it reached that agent). `replaces`: the agent whose answer a person's
 * answer replaced.
 */
export function questionItem(q: QuestionRow, o: { rev: number; replaces?: string | null; holder?: string; at?: number }): ItemDraft {
  const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());
  const answered = q.state === "answered";
  return questionDraft({
    id: o.holder ? `itm-${o.holder}-asked-${q.questionId}` : `itm-${q.agentId}-question-${q.questionId}`, rev: o.rev, at: o.holder ? o.at ?? Date.now() : q.askedAt,
    question: {
      questionId: q.questionId, asker: q.agentId, state: q.state, question: q.question, options: q.options.map((label, i) => ({ label, recommended: i === 0 && !!q.recommend, ...(q.leads?.[i] ? { leads: q.leads[i]! } : {}) })), ...(q.questions?.length ? { questions: q.questions } : {}), ...(q.files?.length ? { files: q.files } : {}),
      why: q.why, holds: q.holds, to: q.to, passedBy: q.passed,
      answer: answered ? q.answer : null, recommended: answered && q.answer != null && q.recommend ? isRecommended(q, q.answer) : null,
      by: answered ? q.answeredBy : null, note: answered ? q.note : null, replaces: answered ? o.replaces ?? null : null,
      reason: q.state === "withdrawn" ? "cancelled" : null, askedAt: iso(q.askedAt)!, decidedAt: q.state === "open" ? null : iso(q.answeredAt),
      ...(q.kind === "profile" && q.proposal ? { kind: "profile" as const, proposal: {
        name: q.proposal.created?.name ?? q.proposal.name, project: q.proposal.project,
        place: q.proposal.created?.place ?? null, edited: q.proposal.created ? q.proposal.created.edited : null,
      } } : {}),
    },
    holder: !!o.holder,
  });
}

/**
 * Record an answer (the caller already put the message, `seq`, in the asker's mailbox), in the caller's transaction: the
 * question is answered (a person's answer may replace an agent's), the asker no longer shows a question, and
 * agent.answered says by whom and whether it was the recommendation. Returns whose answer it replaced (or null).
 */
export async function recordAnswer(tx: RawAccess, q: QuestionRow, o: { by: string; answer: string; note: string | null; seq: number; extra?: Record<string, unknown> }, addEvent: AddEvent): Promise<{ replaces: string | null }> {
  const now = Date.now();
  const replaces = q.state === "answered" ? q.answeredBy : null;
  const answer = o.answer.slice(0, ASK_LIMITS.note), note = o.note ? o.note.slice(0, ASK_LIMITS.note) : null;
  await tx.execute("UPDATE questions SET state = 'answered', answer = ?, answered_by = ?, note = ?, answered_at = ?, message_seq = ? WHERE question_id = ?",
    answer, o.by, note, now, o.seq, q.questionId);
  await tx.execute("UPDATE agents_v2 SET asked = NULL WHERE agent_id = ?", q.agentId);
  await addEvent(tx, "AGENT_ANSWERED", q.agentId, {
    questionId: q.questionId, by: o.by, answer, recommended: isRecommended(q, answer), note, messageSeq: o.seq, replaces, ...(o.extra ?? {}),
  }, replaces ? `answer-${q.questionId}-${o.seq}` : `answer-${q.questionId}`);
  return { replaces };
}

/** Withdraw an agent's open question (it was cancelled, or reaped with its parent), in the caller's transaction. Returns
 *  the withdrawn question's id (or null when it had none open). */
export async function withdrawQuestions(tx: RawAccess, agentId: string, reason: "cancelled", addEvent: AddEvent): Promise<string | null> {
  const q = await openQuestion(tx, agentId);
  if (!q) return null;
  await tx.execute("UPDATE questions SET state = 'withdrawn', answered_at = ? WHERE question_id = ? AND state = 'open'", Date.now(), q.questionId);
  await tx.execute("UPDATE agents_v2 SET asked = NULL WHERE agent_id = ?", agentId);
  await addEvent(tx, "AGENT_QUESTION_WITHDRAWN", agentId, { questionId: q.questionId, reason, ...(q.kind === "profile" ? { kind: "profile" } : {}) }, `withdraw-${q.questionId}`);
  return q.questionId;
}

/** Capability profiles.propose: the most proposals a run takes (CAPCOMD_PROFILE_PROPOSALS_MAX, in a project's
 *  .capcomd/config.json `env` too); past it a proposal is refused with a message saying so. */
export const PROPOSALS_PER_RUN = 3;

/** The question a proposal is, in words (what its approval's `question` says, for a client that knows no proposal). */
export const proposalQuestion = (name: string) => `Create profile ${name}?`;
/** A proposal's options, as a question's: what an older client shows. */
export const PROPOSAL_OPTIONS = ["Create", "Decline"];

/** The message that tells the proposer what the user decided (bookkeeping: its thread item says it). */
export function proposalMessage(q: QuestionRow, o: { outcome: "created" | "declined"; note: string | null; created?: { name: string; place: "project" | "user"; edited: boolean } | null }): string {
  const proposed = q.proposal?.name ?? "the profile";
  if (o.outcome === "declined") return [`The user declined your proposed profile ${proposed} (${q.questionId}).`, o.note ? `Their note: ${o.note}` : "", "Carry on without it: pick one of the profiles you have (capcomd profiles list shows them), or ask them."].filter(Boolean).join("\n");
  const c = o.created!;
  const where = c.place === "user" ? "for all projects" : `in the project${q.proposal?.project ? ` ${q.proposal.project}` : ""}`;
  return [
    `The user created the profile ${c.name} ${where}${c.edited ? " with their changes" : " as you proposed it"} (${q.questionId}). Its persona and skills are trusted.`,
    c.name !== proposed ? `They named it ${c.name}, not ${proposed}.` : "",
    `Spawn it now: capcomd spawn --profile ${c.name} --task "…"${c.edited ? ` (capcomd profiles show ${c.name} shows what they changed)` : ""}.`,
  ].filter(Boolean).join("\n");
}
