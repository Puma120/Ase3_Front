// Pure proactive rules (no I/O). Port of back/proactive_service/app/engine/rules.py.
// All wall-clock decisions use the device's local time zone (Date local getters).

export interface Alert {
  kind: string;
  title: string;
  body: string;
  dedupe_key: string;
  data: Record<string, unknown>;
}

export interface RuleEvent {
  id: string;
  summary: string;
  /** ISO-8601 instant. */
  start: string;
  end?: string;
  all_day?: boolean;
  location?: string | null;
}

export interface RuleTask {
  task_id: string;
  title: string;
  /** ISO-8601 instant. */
  end: string;
}

export const SOON_LEAD_MS = 10 * 60_000;
/** Past this window after the leave time the alert turns from "leave now" into "you are late". */
export const LEAVE_WINDOW_MS = 10 * 60_000;
export const DEFAULT_PREPARE_LEAD_MS = 15 * 60_000;
export const DEFAULT_LEAVE_BUFFER_MS = 5 * 60_000;

const pad = (n: number): string => String(n).padStart(2, "0");

export function hhmm(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Local calendar date as YYYY-MM-DD. */
export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function minutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

/**
 * True when `hour` (local) falls in the quiet range [start, end). The range may cross
 * midnight (22 -> 8); start == end means no quiet hours.
 */
export function inQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return start <= hour && hour < end;
  return hour >= start || hour < end;
}

/** "Prepare / leave now / you are late" alerts for an event with a place. */
export function departureAlerts(
  event: RuleEvent,
  now: Date,
  travelSeconds: number,
  prepareLeadMs: number = DEFAULT_PREPARE_LEAD_MS,
  bufferMs: number = DEFAULT_LEAVE_BUFFER_MS,
): Alert[] {
  if (event.all_day) return [];
  const start = new Date(event.start);
  const nowMs = now.getTime();
  if (nowMs >= start.getTime()) return [];

  const travelMs = travelSeconds * 1000;
  if (travelMs < 2 * 60_000) return []; // already there

  const leaveAt = new Date(start.getTime() - travelMs - bufferMs);
  const prepareAt = leaveAt.getTime() - prepareLeadMs;
  const place = event.location || "el lugar";
  const name = event.summary || "tu evento";
  const travelMin = minutes(travelSeconds);
  const base = `departure:${event.id}:${event.start}`;
  const data = { event_id: event.id, leave_at: leaveAt.toISOString() };

  if (prepareAt <= nowMs && nowMs < leaveAt.getTime()) {
    return [
      {
        kind: "prepare",
        title: "Prepárate para salir",
        body:
          `Para «${name}» a las ${hhmm(start)} en ${place}, la ruta marca ` +
          `${travelMin} min. Prepárate y sal a las ${hhmm(leaveAt)}.`,
        dedupe_key: `${base}:prepare`,
        data,
      },
    ];
  }
  if (leaveAt.getTime() <= nowMs && nowMs < leaveAt.getTime() + LEAVE_WINDOW_MS) {
    return [
      {
        kind: "leave",
        title: "Ya deberías salir",
        body:
          `Para llegar a ${place} a las ${hhmm(start)} el trayecto son ${travelMin} min. ` +
          "Sal ahora.",
        dedupe_key: `${base}:leave`,
        data,
      },
    ];
  }
  if (nowMs >= leaveAt.getTime() + LEAVE_WINDOW_MS) {
    const remaining = (start.getTime() - nowMs) / 1000;
    let body: string;
    if (travelSeconds <= remaining) {
      body =
        `Se hace tarde para «${name}». Si sales ya llegas en ${travelMin} min ` +
        `y te quedan ${minutes(remaining)}.`;
    } else {
      body =
        `Si sales ahora llegas a ${place} unos ${minutes(travelSeconds - remaining)} min tarde ` +
        `(trayecto ${travelMin} min, faltan ${minutes(remaining)}).`;
    }
    return [{ kind: "late", title: "Vas tarde", body, dedupe_key: `${base}:late`, data }];
  }
  return [];
}

/** Short "starts in 10 min" alert for timed events that start in the future. */
export function soonAlert(event: RuleEvent, now: Date): Alert | null {
  if (event.all_day) return null;
  const start = new Date(event.start);
  const nowMs = now.getTime();
  if (!(start.getTime() - SOON_LEAD_MS <= nowMs && nowMs < start.getTime())) return null;
  const mins = minutes((start.getTime() - nowMs) / 1000);
  return {
    kind: "soon",
    title: "Tu evento está por empezar",
    body: `«${event.summary || "Evento"}» empieza en ${mins} min (${hhmm(start)}).`,
    dedupe_key: `soon:${event.id}:${event.start}`,
    data: { event_id: event.id },
  };
}

/** Day summary, once per local date, from `workStartHour` up to 3 hours later. */
export function briefingAlert(
  events: RuleEvent[],
  tasks: RuleTask[],
  now: Date,
  workStartHour: number,
): Alert | null {
  const hour = now.getHours();
  if (!(workStartHour <= hour && hour < workStartHour + 3)) return null;
  const timed = events.filter((e) => !e.all_day);
  if (timed.length === 0 && tasks.length === 0) return null;

  const parts: string[] = [];
  if (timed.length > 0) {
    const first = timed[0];
    parts.push(
      `${timed.length} evento${timed.length !== 1 ? "s" : ""} ` +
        `(el primero: «${first.summary}» a las ${hhmm(new Date(first.start))})`,
    );
  }
  if (tasks.length > 0) {
    const plural = tasks.length !== 1;
    parts.push(`${tasks.length} tarea${plural ? "s" : ""} pendiente${plural ? "s" : ""}`);
  }
  return {
    kind: "briefing",
    title: "Tu día de hoy",
    body: `Hoy tienes ${parts.join(" y ")}.`,
    dedupe_key: `briefing:${localDateKey(now)}`,
    data: {},
  };
}

/**
 * The task reached its end time without being completed: ask whether to reschedule it.
 * The dedupe key carries the end and the local date, so rescheduling notifies again and an
 * unanswered task is asked about once per day.
 */
export function overdueTaskAlert(task: RuleTask, now: Date): Alert {
  const end = new Date(task.end);
  let when = hhmm(end);
  if (localDateKey(end) !== localDateKey(now)) {
    when = `${pad(end.getDate())}/${pad(end.getMonth() + 1)} a las ${when}`;
  } else {
    when = `hoy a las ${when}`;
  }
  return {
    kind: "task_overdue",
    title: "Tarea sin terminar",
    body:
      `«${task.title}» debía terminar ${when} y sigue pendiente. ` +
      "¿La reagendamos? Abre el chat y dime para cuándo.",
    dedupe_key: `task_overdue:${task.task_id}:${task.end}:${localDateKey(now)}`,
    data: { task_id: task.task_id, action: "reschedule" },
  };
}
