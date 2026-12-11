// Pure builder of LangSmith runs (the format of POST /runs/batch). No network, no React Native.
// A turn is one root "chain" run with one child per LLM call and one per tool call.

type Json = Record<string, unknown>;

export interface TraceSpan {
  kind: "llm" | "tool";
  name: string;
  start: number; // epoch ms
  end: number;
  inputs: Json;
  outputs?: Json;
  error?: string;
  metadata?: Json;
}

export interface TraceTurn {
  start: number;
  end: number;
  inputs: Json;
  outputs?: Json;
  error?: string;
  metadata: Json;
}

const MAX_STRING = 2000;

/** Bounds every string (the system prompt is long) so a trace never gets huge. */
export function clip(value: unknown, max: number = MAX_STRING): unknown {
  if (typeof value === "string") return value.length > max ? value.slice(0, max) + "…[+" + (value.length - max) + "]" : value;
  if (Array.isArray(value)) return value.slice(0, 40).map((v) => clip(v, max));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Json).map(([k, v]) => [k, clip(v, max)]));
  }
  return value;
}

export function uuidFromBytes(bytes: Uint8Array): string {
  const b = Array.from(bytes.slice(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** LangSmith dotted_order stamp: YYYYMMDDTHHMMSSffffffZ (UTC, microseconds). */
export function dottedStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${p(d.getUTCMilliseconds(), 3)}000Z`;
}

export function buildRuns(turn: TraceTurn, spans: TraceSpan[], project: string, newId: () => string): Json[] {
  const rootId = newId();
  const rootOrder = dottedStamp(turn.start) + rootId;
  const common = { session_name: project, trace_id: rootId };
  const runs: Json[] = [
    {
      ...common,
      id: rootId,
      dotted_order: rootOrder,
      name: "oportuno_turn",
      run_type: "chain",
      start_time: new Date(turn.start).toISOString(),
      end_time: new Date(turn.end).toISOString(),
      inputs: clip(turn.inputs),
      outputs: turn.outputs ? clip(turn.outputs) : {},
      ...(turn.error ? { error: turn.error } : {}),
      extra: { metadata: turn.metadata },
      tags: ["oportuno", "android"],
    },
  ];
  for (const span of spans) {
    const id = newId();
    runs.push({
      ...common,
      id,
      parent_run_id: rootId,
      dotted_order: `${rootOrder}.${dottedStamp(span.start)}${id}`,
      name: span.name,
      run_type: span.kind,
      start_time: new Date(span.start).toISOString(),
      end_time: new Date(Math.max(span.end, span.start)).toISOString(),
      inputs: clip(span.inputs),
      outputs: span.outputs ? clip(span.outputs) : {},
      ...(span.error ? { error: span.error } : {}),
      ...(span.metadata ? { extra: { metadata: span.metadata } } : {}),
    });
  }
  return runs;
}
