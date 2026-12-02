// The run's output: one line per test (status, time, name), then the failure screenshots, from e2e's report.json.
// A test tagged `known-red` asserts the DESIRED behaviour and is expected to fail until its bug is fixed. A known-red test
// that passes is reported loudly (remove the tag), but is not a failure. Only a plain red fails the run.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Kind = "green" | "known-red" | "red" | "skipped" | "fixed";
export interface Row { title: string; target: string; kind: Kind; ms: number; detail: string; shots: string[] }

interface Artifact { kind?: string; path?: string }
interface RawResult {
  status?: string;
  titlePath?: string[];
  tags?: string[];
  targetId?: string;
  skip?: { cause?: string; reason?: string };
  attempts?: Array<{ durationMs?: number; error?: { message?: string }; artifacts?: Artifact[] }>;
}

export const skippedRow = (title: string, detail: string): Row => ({ title, target: "", kind: "skipped", ms: 0, detail, shots: [] });

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 240);

/** The screenshot files of a result's last attempt (paths in report.json are relative to <output>/results). */
export function screenshotsOf(r: RawResult, outputDir: string): string[] {
  const last = r.attempts?.at(-1);
  return (last?.artifacts ?? []).filter((a) => a.kind === "screenshot" && a.path).map((a) => join(outputDir, "results", a.path!));
}

export function rowOf(r: RawResult, outputDir: string): Row | null {
  if (r.skip?.cause === "filtered") return null; // not selected by this run
  const title = (r.titlePath ?? []).join(" > ");
  const target = r.targetId ?? "";
  const known = (r.tags ?? []).includes("known-red");
  const last = r.attempts?.at(-1);
  const ms = last?.durationMs ?? 0;
  const err = oneLine(last?.error?.message ?? "");
  const shots = screenshotsOf(r, outputDir);
  if (r.status === "passed") return { title, target, ms, shots, kind: known ? "fixed" : "green", detail: known ? "passed: the bug looks fixed, remove its known-red tag" : "" };
  if (r.status === "skipped") return { title, target, ms, shots: [], kind: "skipped", detail: r.skip?.reason ?? r.skip?.cause ?? "" };
  return { title, target, ms, shots, kind: known ? "known-red" : "red", detail: err || (r.status ?? "failed") };
}

export function readResults(outputDir: string): Row[] {
  const file = join(outputDir, "report.json");
  if (!existsSync(file)) return [];
  const report = JSON.parse(readFileSync(file, "utf8")) as { run?: { results?: RawResult[] } };
  return (report.run?.results ?? []).map((r) => rowOf(r, outputDir)).filter((r): r is Row => r !== null);
}

const LABEL: Record<Kind, string> = { green: "green", "known-red": "known-red", red: "RED", skipped: "skipped", fixed: "NOW GREEN" };
const secs = (ms: number) => (ms >= 995 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`).padStart(7);

/** One line per test; a failure's reason under it. Screenshots only for a red test, or for every test with `shots`. */
export function formatRows(rows: Row[], o: { shots: boolean; inflated?: boolean }): string[] {
  const lines: string[] = [];
  for (const r of rows) {
    const tgt = r.target && r.target !== "desktop" ? ` [${r.target}]` : "";
    lines.push(`${LABEL[r.kind].padEnd(9)} ${secs(r.ms)}${o.inflated && r.ms ? " load-inflated" : ""}  ${r.title}${tgt}`);
    if (r.detail && r.kind !== "green") lines.push(`${" ".repeat(19)}${r.detail}`);
    if (o.shots || r.kind === "red") for (const s of r.shots) lines.push(`${" ".repeat(19)}screenshot: ${s}`);
  }
  return lines;
}

export const counts = (rows: Row[]): Record<Kind, number> => {
  const c: Record<Kind, number> = { green: 0, "known-red": 0, red: 0, skipped: 0, fixed: 0 };
  for (const r of rows) c[r.kind]++;
  return c;
};

export function totalLine(rows: Row[], wallMs: number, inflated = false): string {
  const c = counts(rows);
  return `${c.green} green, ${c["known-red"]} known-red, ${c.red} red, ${c.skipped} skipped${c.fixed ? `, ${c.fixed} known-red now green (remove the tag)` : ""} in ${(wallMs / 1000).toFixed(1)}s${inflated ? " (load-inflated: the Mac was busy)" : ""}`;
}

/** Exit code: 1 only for a red (unexpected) test. */
export const exitCodeOf = (rows: Row[]): number => (counts(rows).red > 0 ? 1 : 0);
