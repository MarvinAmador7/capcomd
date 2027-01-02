// The questions an agent's own CLI asks the user (fx's ask_user_question, Codex's request_user_input_async), read into
// one shape. They become a question like any `capcomd ask`: what they never say (a recommended answer) stays unsaid.

/** One question as the agent put it: its answers in its order, each with where it leads when it said. No answers: it
 *  wants the user's own words. */
export interface AskedPart { question: string; options: Array<{ label: string; leads?: string }> }

const said = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/** fx's ask_user_question input: `{questions: [{question, options: [{label, description}]}]}`. */
export function fxQuestions(input: any): AskedPart[] {
	return (Array.isArray(input?.questions) ? input.questions : []).map((q: any) => ({
		question: said(q?.question),
		options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({ label: said(o?.label), leads: said(o?.description) }))
			.filter((o: { label: string }) => o.label).map((o: { label: string; leads: string }) => (o.leads ? o : { label: o.label })),
	})).filter((q: AskedPart) => q.question);
}

/** The tool Codex asks with. `codex exec --json` reports the call without its input: the message right before it holds
 *  the questions as Codex wrote them out. */
export const CODEX_ASK = "request_user_input_async";

/** Codex's questions as it writes them out: each a line, then its answers (`- Label — where it leads`), a blank line
 *  between two. */
export function codexQuestions(text: string): AskedPart[] {
	const out: AskedPart[] = [];
	for (const block of text.split(/\n\s*\n/)) {
		const words: string[] = [], options: AskedPart["options"] = [];
		for (const line of block.split("\n")) {
			const o = /^\s*[-*]\s+(.+)$/.exec(line);
			if (!o) { if (line.trim()) words.push(line); continue; }
			const at = o[1]!.indexOf(" — "), label = said(at < 0 ? o[1] : o[1]!.slice(0, at)), leads = at < 0 ? "" : said(o[1]!.slice(at + 3));
			if (label) options.push(leads ? { label, leads } : { label });
		}
		const question = said(words.join(" "));
		if (question) out.push({ question, options });
		// Answers set apart from their question by a blank line are still its answers.
		else if (options.length && out.length) out[out.length - 1]!.options.push(...options);
	}
	return out;
}
/** Whether a message may be Codex's questions written out (the call that says so comes right after it). */
export const mayAsk = (text: string): boolean => codexQuestions(text).some((q) => q.options.length > 1);
