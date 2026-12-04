// The accent check. The accent test (tests/accent.e2e.ts) runs the same screen under two explicit system accents (Blue and
// Red, as launch arguments) and each run writes the sampled colour of a named control to <samples>/<target>.json. This
// compares them: a control that follows the system accent has two clearly different colours; one with a fixed blue has the
// same colour in both.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "./report.ts";
import type { Rgb } from "./pixels.ts";

export interface Sample { what: string; color: Rgb }
export const TITLE = "accent: the primary control follows the system accent";
/** The controls the accent test samples: each writes `<target>.json` (or `<target>.<key>.json`) for this to compare. */
export const CONTROLS: Array<{ key: string; title: string }> = [
  { key: "", title: TITLE },
  { key: "setup", title: "accent: the setup card's Set Up button follows the system accent" },
];
/** A fixed colour shows the same in both accents; a followed one differs in hue by at least this many degrees. Hue, not channel
 *  distance: a control that tints its fill with the accent (the Follow pill: a dark blue-grey vs a dark red-grey) is close in
 *  RGB but plainly followed, and a fixed colour has the same hue under both. */
export const MIN_HUE_DEGREES = 40;
/** Below this spread between the largest and smallest channel a colour is grey: it has no hue to compare (an inactive window). */
const MIN_CHROMA = 12;

/** Hue in degrees (0-360), or null for a grey. */
export function hue([r, g, b]: Rgb): number | null {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min;
  if (c < MIN_CHROMA) return null;
  const h = max === r ? ((g - b) / c) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return (h * 60 + 360) % 360;
}
const hueGap = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

const read = (dir: string, target: string, key = ""): Sample | null => {
  const f = join(dir, key ? `${target}.${key}.json` : `${target}.json`);
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, "utf8")) as Sample; } catch { return null; }
};

const row = (kind: Row["kind"], detail: string, title = TITLE): Row => ({ title, target: "", kind, ms: 0, detail, shots: [] });

/** Pure: the verdict for two samples. Known red until the control follows the accent (0.15.0-beta.1: a fixed blue). */
export function judgeAccents(blue: Sample, red: Sample, title = TITLE): Row {
  const [hb, hr] = [hue(blue.color), hue(red.color)];
  const gap = hb === null || hr === null ? null : Math.round(hueGap(hb, hr));
  const detail = `${blue.what}: Blue accent rgb(${blue.color.join(",")}), Red accent rgb(${red.color.join(",")}), ${gap === null ? "a grey (no hue: is the window in front?)" : `hue ${Math.round(hb!)}° vs ${Math.round(hr!)}°`}`;
  if (gap !== null && gap >= MIN_HUE_DEGREES) return row("fixed", `${detail}: it follows the accent now; make this check a plain green`, title);
  return row("known-red", `${detail}: the control ignores the system accent (a fixed colour)`, title);
}

/** One verdict row per sampled control. */
export function compareAccents(samplesDir: string, ran: boolean): Row[] {
  return CONTROLS.map(({ key, title }) => {
    if (!ran) return row("skipped", "the accent test did not run (filtered out)", title);
    const blue = read(samplesDir, "accent-blue", key);
    const red = read(samplesDir, "accent-red", key);
    if (!blue || !red) return row("skipped", `no colour sampled on ${!blue ? "accent-blue" : "accent-red"} (see its test result above)`, title);
    return judgeAccents(blue, red, title);
  });
}
