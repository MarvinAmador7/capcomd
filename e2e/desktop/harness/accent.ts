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
/** A fixed colour shows the same in both accents; a followed one is further apart than this (sum of channel differences). */
export const MIN_DISTANCE = 120;

const read = (dir: string, target: string): Sample | null => {
  const f = join(dir, `${target}.json`);
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, "utf8")) as Sample; } catch { return null; }
};

const row = (kind: Row["kind"], detail: string): Row => ({ title: TITLE, target: "", kind, ms: 0, detail, shots: [] });

/** Pure: the verdict for two samples. Known red until the control follows the accent (0.15.0-beta.1: a fixed blue). */
export function judgeAccents(blue: Sample, red: Sample): Row {
  const d = distance(blue.color, red.color);
  const detail = `${blue.what}: Blue accent rgb(${blue.color.join(",")}), Red accent rgb(${red.color.join(",")}), distance ${d}`;
  if (d >= MIN_DISTANCE) return row("fixed", `${detail}: it follows the accent now; make this check a plain green`);
  return row("known-red", `${detail}: the control ignores the system accent (a fixed colour)`);
}

export function compareAccents(samplesDir: string, ran: boolean): Row {
  if (!ran) return row("skipped", "the accent test did not run (filtered out)");
  const blue = read(samplesDir, "accent-blue");
  const red = read(samplesDir, "accent-red");
  if (!blue || !red) return row("skipped", `no colour sampled on ${!blue ? "accent-blue" : "accent-red"} (see its test result above)`);
  return judgeAccents(blue, red);
}
