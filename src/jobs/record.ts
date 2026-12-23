// A job's record as its run's kv keeps it (docs/spec/plugin-api.md §16.2 rule 2): never over a kv value's limit
// (64 KB, src/primitives/board.ts). A settled exec job keeps the last 48 KB of stdout and 16 KB of stderr, which JSON
// escapes (a quote or a newline is two bytes, a control character six) and the rest of the record (a cmd up to 16 KB)
// can push past it; the tails lose their oldest part until it fits.
import { valueBytes } from "../primitives/board";

const jsonBytes = (s: string) => Buffer.byteLength(JSON.stringify(s), "utf8");
/** `s` without its first `n` UTF-16 units, never starting with the second half of a pair it cut. */
const dropHead = (s: string, n: number) => s.slice(n).replace(/^[\uDC00-\uDFFF]/, "");

/**
 * The record as it is stored, at most `max` bytes (UTF-8 JSON): the longer of its output's tails loses its oldest part
 * first, then the other, and `truncated` says so. A record without output, or one whose other fields alone are over
 * (none is: a label, a reason, a cmd, a cwd and an env are capped well under it), is stored as it is.
 */
export function fitJobRecord<T extends { result?: unknown }>(job: T, max: number): T {
  const res = job.result as { stdout?: unknown; stderr?: unknown } | null | undefined;
  if (valueBytes(job) <= max || !res || typeof res.stdout !== "string" || typeof res.stderr !== "string") return job;
  const out = { stdout: res.stdout, stderr: res.stderr };
  let over = valueBytes({ ...job, result: { ...res, truncated: true } }) - max;
  for (const k of out.stdout.length >= out.stderr.length ? (["stdout", "stderr"] as const) : (["stderr", "stdout"] as const)) {
    if (over <= 0) break;
    // The fewest units to cut: each takes at least a byte off the JSON (so `over` of them always do), often more.
    const s = out[k], want = jsonBytes(s) - over;
    let lo = 0, hi = Math.min(s.length, over);
    while (lo < hi) { const mid = (lo + hi) >> 1; if (jsonBytes(dropHead(s, mid)) <= want) hi = mid; else lo = mid + 1; }
    out[k] = dropHead(s, lo);
    over -= jsonBytes(s) - jsonBytes(out[k]);
  }
  return { ...job, result: { ...res, ...out, truncated: true } };
}

/** How much of its output a job's message to its agent quotes. */
const MESSAGE_TAIL = 4 * 1024;
const secs = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
const lastBytes = (s: string, n: number) => (Buffer.byteLength(s) <= n ? s : Buffer.from(s).subarray(-n).toString("utf8").replace(/^�+/, ""));

/** What a job's ended message needs of its record (src/jobs/service.ts JobRecord). */
export interface EndedJob { jobId: string; state: string; startedAt: string; endedAt: string | null; reason: string | null; spec: { label: string }; result: unknown }

/** What the agent reads when its background job ended (its normal message, and a job wake's: src/actors/wakes.ts). */
export function jobMessage(r: EndedJob): string {
  const res = r.result && typeof r.result === "object" && "code" in r.result ? (r.result as { code: number; stdout?: string; stderr?: string }) : null;
  const took = secs(Math.max(0, Date.parse(r.endedAt ?? new Date().toISOString()) - Date.parse(r.startedAt)));
  const how = r.state === "done" ? "finished (exit 0)" : r.state === "failed" ? `failed (exit ${res?.code ?? "?"})` : r.state === "killed" ? `was stopped: ${r.reason ?? "killed"}` : `was lost: ${r.reason ?? "its process went away"}`;
  const out = [res?.stdout ? `stdout (last part):\n${lastBytes(res.stdout, MESSAGE_TAIL)}` : "", res?.stderr ? `stderr (last part):\n${lastBytes(res.stderr, MESSAGE_TAIL / 2)}` : ""].filter(Boolean).join("\n\n");
  return `Your background job ${r.jobId} (${r.spec.label}) ${how} after ${took}.${out ? `\n\n${out}` : " It printed nothing."}\n\nAll of its output: capcomd job output ${r.jobId}`;
}

/** A job's ended message's idempotency key: its normal delivery and a job wake share it, so it comes once. */
export const jobEndedKey = (jobId: string) => `job-ended-${jobId}`;
