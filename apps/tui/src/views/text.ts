// Text that came from a run (a goal, an event's payload, a span's message) can be any size and hold newlines.
// A terminal row holds one line, so everything here makes it one line of a known width, or wraps it on purpose.
import stringWidth from "string-width";

/** Whitespace (newlines included) collapsed to single spaces. Long input is cut first, so a 19 KB goal costs nothing. */
export function oneLine(s: string, max = 4000): string {
  return (s.length > max ? s.slice(0, max) : s).replace(/\s+/g, " ").trim();
}

/** `s` cut to `width` terminal cells, with an ellipsis when it didn't fit. */
export function fit(s: string, width: number): string {
  if (width <= 0) return "";
  if (stringWidth(s) <= width) return s;
  let out = "";
  let w = 0;
  for (const ch of s) {
    const cw = stringWidth(ch);
    if (w + cw > width - 1) break;
    out += ch;
    w += cw;
  }
  return out + "…";
}

/** Markdown decoration that reads as noise on one line: heading marks, bullets, emphasis, inline code ticks. */
const stripMarks = (s: string) => s.replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, "").replace(/(\*\*|__|`)/g, "");

/**
 * The run in one line: its title when it has one, else the goal's first sentence (of its first non-empty line, so a
 * brief that opens with a heading reads as that heading).
 */
export function goalSummary(o: { title?: string | null; goal?: string | null; runId: string }): string {
  const t = o.title ? oneLine(o.title) : "";
  if (t) return t;
  const goal = o.goal ?? "";
  const first = goal.slice(0, 4000).split("\n").map((l) => stripMarks(l).trim()).find((l) => l.length > 0);
  if (!first) return o.runId;
  const m = /^(.+?[.!?])(\s|$)/.exec(first);
  return oneLine(m ? m[1]! : first);
}

/**
 * Word-wrap `text` to `width` cells for a scrolling panel: paragraphs and blank lines are kept, a word longer
 * than the width is broken, tabs become two spaces.
 */
export function wrap(text: string, width: number): string[] {
  const w = Math.max(10, width);
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").split("\n")) {
    const indent = /^\s*/.exec(raw)![0].slice(0, Math.floor(w / 2));
    const words = raw.trim().split(/ +/).filter(Boolean);
    if (!words.length) { out.push(""); continue; }
    let line = indent;
    let lw = stringWidth(indent);
    const push = () => { out.push(line.trimEnd()); line = indent; lw = stringWidth(indent); };
    for (let word of words) {
      let ww = stringWidth(word);
      if (lw > stringWidth(indent) && lw + 1 + ww > w) push();
      while (ww > w - lw) { // a word wider than the line: break it
        let head = "";
        let hw = 0;
        for (const ch of word) { const cw = stringWidth(ch); if (lw + hw + cw > w) break; head += ch; hw += cw; }
        if (!head) { push(); continue; }
        line += head; lw += hw; push();
        word = word.slice(head.length); ww = stringWidth(word);
      }
      if (!word) continue;
      if (lw > stringWidth(indent)) { line += " "; lw += 1; }
      line += word; lw += ww;
    }
    if (lw > stringWidth(indent)) push();
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}
