// Pure scheduling logic (no database, no React Native): safe to run under plain Node.
// Ported from back/tools_service/app/tools/waking_hours.py and the recurrence/stale-date
// rules of back/agent_service. All "local" times are the device's local time.

export interface Interval {
  start: number; // epoch ms
  end: number;
}

export interface WakingSchedule {
  wake_weekday?: string | null;
  sleep_weekday?: string | null;
  wake_weekend?: string | null;
  sleep_weekend?: string | null;
}

export const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
export const DEFAULT_WAKE = "07:00";
export const DEFAULT_SLEEP = "23:00";
export const START_LEAD_MINUTES = 10;
export const PAST_TOLERANCE_MS = 5 * 60_000;

const MINUTE = 60_000;

function hm(value: string): [number, number] {
  const [h, m] = value.split(":");
  return [Number(h), Number(m)];
}

/** Awake window of the local day starting at `day` (midnight). Sleep past midnight ends next day. */
export function awakeWindow(day: Date, schedule: WakingSchedule): Interval {
  const weekend = day.getDay() === 0 || day.getDay() === 6;
  const [wh, wm] = hm((weekend ? schedule.wake_weekend : schedule.wake_weekday) || DEFAULT_WAKE);
  const [sh, sm] = hm((weekend ? schedule.sleep_weekend : schedule.sleep_weekday) || DEFAULT_SLEEP);
  const start = new Date(day);
  start.setHours(wh, wm, 0, 0);
  const end = new Date(day);
  end.setHours(sh, sm, 0, 0);
  if (end <= start) end.setDate(end.getDate() + 1);
  return { start: start.getTime(), end: end.getTime() };
}

/** First offerable instant: now + lead, rounded up to 5 minutes. */
export function earliestStart(now: Date, windowStart: Date): Date {
  const lead = new Date(now);
  lead.setSeconds(0, 0);
  lead.setMinutes(lead.getMinutes() + START_LEAD_MINUTES);
  lead.setMinutes(lead.getMinutes() + ((5 - (lead.getMinutes() % 5)) % 5));
  if (lead.getTime() < now.getTime() + START_LEAD_MINUTES * MINUTE) {
    lead.setMinutes(lead.getMinutes() + 5);
  }
  return lead > windowStart ? lead : windowStart;
}

/** Gaps of `window` not covered by `busy`, at least `minMs` long. */
export function subtractBusy(window: Interval, busy: Interval[], minMs: number): Interval[] {
  const sorted = [...busy].sort((a, b) => a.start - b.start);
  const gaps: Interval[] = [];
  let cursor = window.start;
  for (const b of sorted) {
    if (b.end <= cursor) continue;
    if (b.start >= window.end) break;
    if (b.start - cursor >= minMs) gaps.push({ start: cursor, end: b.start });
    cursor = Math.max(cursor, b.end);
  }
  if (window.end - cursor >= minMs) gaps.push({ start: cursor, end: window.end });
  return gaps;
}

/** Intersects gaps with the awake windows; drops pieces shorter than `minMs`. */
export function clipToWakingHours(
  slots: Interval[],
  schedule: WakingSchedule,
  minMs: number,
): Interval[] {
  if (!slots.length) return [];
  const first = new Date(Math.min(...slots.map((s) => s.start)));
  first.setHours(0, 0, 0, 0);
  first.setDate(first.getDate() - 1);
  const last = Math.max(...slots.map((s) => s.end));
  const windows: Interval[] = [];
  for (const d = new Date(first); d.getTime() <= last; d.setDate(d.getDate() + 1)) {
    windows.push(awakeWindow(d, schedule));
  }
  const out: Interval[] = [];
  for (const s of slots) {
    for (const w of windows) {
      const lo = Math.max(s.start, w.start);
      const hi = Math.min(s.end, w.end);
      if (hi - lo >= minMs) out.push({ start: lo, end: hi });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export function freeSlots(
  windowStart: Date,
  windowEnd: Date,
  busy: Interval[],
  schedule: WakingSchedule,
  durationMinutes: number,
  now: Date = new Date(),
): Interval[] {
  const minMs = durationMinutes * MINUTE;
  const from = earliestStart(now, windowStart);
  if (windowEnd.getTime() - from.getTime() < minMs) return [];
  const gaps = subtractBusy({ start: from.getTime(), end: windowEnd.getTime() }, busy, minMs);
  return clipToWakingHours(gaps, schedule, minMs);
}

export interface RecurringSpec {
  start: string; // ISO of the first occurrence
  end: string;
  weekdays: string[];
  until?: string | null; // YYYY-MM-DD, inclusive
}

/** Occurrences overlapping [ws, we): same local time of day on each listed weekday. */
export function expandRecurring(spec: RecurringSpec, ws: Date, we: Date): Interval[] {
  if (!spec.weekdays.length) return [];
  const base = new Date(spec.start);
  const duration = new Date(spec.end).getTime() - base.getTime();
  const until = spec.until ? new Date(`${spec.until}T23:59:59`) : null;
  const out: Interval[] = [];
  const day = new Date(ws);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1);
  for (; day < we; day.setDate(day.getDate() + 1)) {
    if (!spec.weekdays.includes(WEEKDAY_CODES[day.getDay()])) continue;
    const s = new Date(day);
    s.setHours(base.getHours(), base.getMinutes(), 0, 0);
    if (s < base || (until && s > until)) continue;
    const e = s.getTime() + duration;
    if (e <= ws.getTime() || s >= we) continue;
    out.push({ start: s.getTime(), end: e });
  }
  return out;
}

// Field holding the start date of each tool that schedules something.
const START_FIELD: Record<string, string> = {
  create_event: "start",
  create_task: "start",
  create_subtasks: "start",
  reschedule_task: "start",
  set_alarm: "time",
  create_reminder: "fire_at",
};

/** Error text if the model schedules in the past (a miscalculated day); "" otherwise.
 * Recurring events are exempt: their first occurrence may be earlier. */
export function staleStart(name: string, args: Record<string, unknown>, now: Date = new Date()): string {
  const field = START_FIELD[name];
  const raw = field ? args[field] : undefined;
  if (!raw || (Array.isArray(args.weekdays) && args.weekdays.length)) return "";
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/.test(String(raw));
  const start = new Date(String(raw));
  if (!hasOffset || Number.isNaN(start.getTime())) return "";
  if (start.getTime() >= now.getTime() - PAST_TOLERANCE_MS) return "";
  return (
    `La fecha de inicio ${raw} ya paso. Usa el dia que pidio el usuario segun el calendario de proximos ` +
    "dias; si de verdad pidio algo que ya paso, preguntale que dia quiere. No lo muevas a manana por tu cuenta."
  );
}

const MONTHS = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const DAYS = ["domingo","lunes","martes","miercoles","jueves","viernes","sabado"];

/** Human label in the device's local time ("jueves 3 de diciembre, 9:04 pm"); models quote it instead of UTC ISO. */
export function formatLocalWhen(d: Date): string {
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${DAYS[d.getDay()]} ${d.getDate()} de ${MONTHS[d.getMonth()]}, ${h12}:${mm} ${h < 12 ? "am" : "pm"}`;
}
