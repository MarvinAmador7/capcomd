import { existsSync, readFileSync } from "fs";
import { readTrace, rootSpanIdForRun, tracePath, traceIdForRun, type SimpleSpan } from "../../utils/tracing-simple";

export interface TraceTree {
  runId: string;
  traceId: string;
  durationMs: number;
  spanCount: number;
  spans: Array<SimpleSpan & { depth: number; offsetMs: number; durationMs: number }>;
}

/**
 * The records of a trace file as spans: records that share a span id are one span. An agent's `agent.run` span has the
 * id derived from the agent (ADR-017: its children name it without passing context), so an agent that ended and ran
 * again (a message continued it) wrote one record per turn. Listed as two spans, each showed every child of that id:
 * the same rows twice. The span runs from its first record's start to its last one's end, with the later record's
 * attributes and status over the earlier's, every record's events, and `relay.span_records` saying how many it had.
 */
export function oneSpanPerId(records: SimpleSpan[]): SimpleSpan[] {
  const byId = new Map<string, SimpleSpan>();
  const count = new Map<string, number>();
  for (const r of records) {
    const first = byId.get(r.spanId);
    if (!first) { byId.set(r.spanId, r); count.set(r.spanId, 1); continue; }
    const n = count.get(r.spanId)! + 1;
    count.set(r.spanId, n);
    const ends = [first.endTime, r.endTime].filter((t): t is number => t !== undefined);
    byId.set(r.spanId, {
      ...first, ...r,
      startTime: Math.min(first.startTime, r.startTime),
      ...(ends.length ? { endTime: Math.max(...ends) } : {}),
      attributes: { ...first.attributes, ...r.attributes, "relay.span_records": n },
      events: [...(first.events ?? []), ...(r.events ?? [])],
    });
  }
  return [...byId.values()];
}

/** Load a run's spans and order them depth-first under a (possibly synthesized) root. */
export function loadTrace(runId: string, dir?: string): TraceTree | null {
  const path = tracePath(runId, dir);
  if (!existsSync(path)) return null;
  const raw = oneSpanPerId(readTrace(readFileSync(path, "utf8")));
  if (raw.length === 0) return null;

  const rootId = rootSpanIdForRun(runId);
  const all: SimpleSpan[] = [...raw];
  if (!all.some((s) => s.spanId === rootId)) {
    all.push({
      traceId: traceIdForRun(runId),
      spanId: rootId,
      name: "relay.run",
      startTime: Math.min(...raw.map((s) => s.startTime)),
      endTime: Math.max(...raw.map((s) => s.endTime ?? s.startTime)),
      attributes: { "relay.run_id": runId, "relay.synthesized": true },
      events: [],
      status: { code: 0 },
    });
  }
  const ids = new Set(all.map((s) => s.spanId));
  const children = new Map<string, SimpleSpan[]>();
  const roots: SimpleSpan[] = [];
  for (const s of all) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) ? s.parentSpanId : s.spanId === rootId ? null : rootId;
    if (parent === null) roots.push(s);
    else children.set(parent, [...(children.get(parent) ?? []), s]);
  }
  for (const list of children.values()) list.sort((a, b) => a.startTime - b.startTime);

  const min = Math.min(...all.map((s) => s.startTime));
  const max = Math.max(...all.map((s) => s.endTime ?? s.startTime));
  const out: TraceTree["spans"] = [];
  const walk = (s: SimpleSpan, depth: number) => {
    out.push({ ...s, depth, offsetMs: s.startTime - min, durationMs: (s.endTime ?? s.startTime) - s.startTime });
    for (const c of children.get(s.spanId) ?? []) walk(c, depth + 1);
  };
  roots.sort((a, b) => a.startTime - b.startTime).forEach((r) => walk(r, 0));
  return { runId, traceId: traceIdForRun(runId), durationMs: max - min, spanCount: raw.length, spans: out };
}

export function renderTrace(tree: TraceTree, width = 40): string {
  const lines = [`Trace: ${tree.runId}`, `Trace ID: ${tree.traceId}`, `Spans: ${tree.spanCount}  Duration: ${tree.durationMs}ms`, ""];
  const total = Math.max(1, tree.durationMs);
  for (const s of tree.spans) {
    const start = Math.min(width - 1, Math.floor((s.offsetMs / total) * width));
    const len = Math.max(1, Math.round((s.durationMs / total) * width));
    const bar = " ".repeat(start) + "█".repeat(Math.min(len, width - start));
    const label = ("  ".repeat(s.depth) + s.name).slice(0, 48).padEnd(48);
    const flag = s.status.code === 2 ? " ✗" : "";
    const a = s.attributes ?? {};
    const detail =
      a["relay.state_from"] !== undefined
        ? ` ${a["relay.entity_id"] ?? ""} ${a["relay.state_from"]}→${a["relay.state_to"]}`
        : a["gen_ai.request.model"]
          ? ` model=${a["gen_ai.request.model"]} tokens=${a["gen_ai.usage.input_tokens"] ?? "?"}/${a["gen_ai.usage.output_tokens"] ?? "?"}`
          : a["git.ref"]
            ? ` ref=${a["git.ref"]}`
            : "";
    lines.push(`${label} ${String(s.durationMs).padStart(6)}ms |${bar.padEnd(width)}|${flag}${detail}`);
  }
  return lines.join("\n");
}
