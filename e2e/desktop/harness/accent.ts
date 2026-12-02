// The accent check. The accent test (tests/accent.e2e.ts) runs the same screen under two explicit system accents (Blue and
// Red, as launch arguments) and each run writes the sampled colour of a named control to <samples>/<target>.json. This
// compares them: a control that follows the system accent has two clearly different colours; one with a fixed blue has the
// same colour in both.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "./report.ts";
import { distance, type Rgb } from "./pixels.ts";

export interface Sample { what: string; color: Rgb }
export const TITLE = "accent: the primary control follows the system accent";
/** The controls the accent test samples: each writes `<target>.json` (or `<target>.<key>.json`) for this to compare. */
export const CONTROLS: Array<{ key: string; title: string }> = [
  { key: "", title: TITLE },
  { key: "setup", title: "accent: the setup card's Set Up button follows the system accent" },
];
/** A fixed colour shows the same in both accents; a followed one is further apart than this (sum of channel differences). */
export const MIN_DISTANCE = 120;

const read = (dir: string, target: string, key = ""): Sample | null => {
  const f = join(dir, key ? `${target}.${key}.json` : `${target}.json`);
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, "utf8")) as Sample; } catch { return null; }
};

const row = (kind: Row["kind"], detail: string, title = TITLE): Row => ({ title, target: "", kind, ms: 0, detail, shots: [] });

/** Pure: the verdict for two samples. Known red until the control follows the accent (0.15.0-beta.1: a fixed blue). */
export function judgeAccents(blue: Sample, red: Sample, title = TITLE): Row {
  const d = distance(blue.color, red.color);
  const detail = `${blue.what}: Blue accent rgb(${blue.color.join(",")}), Red accent rgb(${red.color.join(",")}), distance ${d}`;
  if (d >= MIN_DISTANCE) return row("fixed", `${detail}: it follows the accent now; make this check a plain green`, title);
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
