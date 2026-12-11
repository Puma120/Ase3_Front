// Deterministic repair of tool arguments a 1.7B model often gets wrong, using what the user literally wrote.
// Pure (no db, no react-native). Only overrides when the message is unambiguous; otherwise leaves the model's args.

type Args = Record<string, unknown>;

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const DAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
const DAY_WORDS: [string, (typeof DAY_CODES)[number]][] = [
  ["lunes", "MO"],
  ["martes", "TU"],
  ["miercoles", "WE"],
  ["jueves", "TH"],
  ["viernes", "FR"],
  ["sabado", "SA"],
  ["sabados", "SA"],
  ["domingo", "SU"],
  ["domingos", "SU"],
];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

const pad = (n: number): string => String(n).padStart(2, "0");

/** Lowercase, accent-free text so patterns stay simple ("miércoles" -> "miercoles"). */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function isoWithOffset(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** Weekday codes named in the message, in Monday-first order ("lunes y miercoles" -> MO,WE; "entre semana" -> MO..FR). */
export function extractWeekdays(message: string): string[] {
  const m = fold(message);
  const found = new Set<string>();
  const index = (code: string) => DAY_CODES.indexOf(code as (typeof DAY_CODES)[number]);
  if (/\btodos los dias\b|\bdiario\b|\btodos los dias de la semana\b/.test(m)) DAY_CODES.forEach((c) => found.add(c));
  if (/\bentre semana\b|\bdias habiles\b|\bde lunes a viernes\b/.test(m)) DAY_CODES.slice(0, 5).forEach((c) => found.add(c));
  if (/\bfines? de semana\b/.test(m)) {
    found.add("SA");
    found.add("SU");
  }
  // "lunes a jueves" style ranges
  const range = m.match(/\b(lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)\s+a\s+(lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)\b/);
  if (range) {
    const from = index(DAY_WORDS.find(([w]) => w === range[1])![1]);
    const to = index(DAY_WORDS.find(([w]) => w === range[2])![1]);
    if (from <= to) for (let i = from; i <= to; i++) found.add(DAY_CODES[i]);
  }
  for (const [word, code] of DAY_WORDS) {
    if (new RegExp(`\\b${word}\\b`).test(m)) found.add(code);
  }
  return DAY_CODES.filter((c) => found.has(c));
}

const RECURRENCE_CUE = /\btodos los\b|\btodas las\b|\bcada\b|\bentre semana\b|\bfines? de semana\b|\bsemanal(mente)?\b|\blos (lunes|martes|miercoles|jueves|viernes|sabados|domingos)\b/;

/** End date after "hasta": YYYY-MM-DD or "30 de diciembre (de 2026)". */
export function extractUntil(message: string, now: Date): string | null {
  const m = fold(message);
  const iso = m.match(/hasta(?: el| la fecha| el dia)?\s+(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const spoken = m.match(/hasta(?: el| el dia)?\s+(\d{1,2})\s+de\s+([a-z]+)(?:\s+(?:de|del)\s+(\d{4}))?/);
  if (!spoken) return null;
  const month = MONTHS.indexOf(spoken[2]);
  if (month < 0) return null;
  const day = Number(spoken[1]);
  let year = spoken[3] ? Number(spoken[3]) : now.getFullYear();
  const candidate = new Date(year, month, day, 23, 59, 59);
  if (!spoken[3] && candidate.getTime() < now.getTime()) year += 1; // "hasta el 15 de marzo" said in December
  return `${year}-${pad(month + 1)}-${pad(day)}`;
}

export interface ClockTime {
  hour: number;
  minute: number;
  /** No am/pm or part-of-day given: "a las 5" could be either. */
  ambiguous: boolean;
}

/** The single clock time in the message ("6:30 am", "4 de la tarde", "18:00"); null if none or several differ. */
export function extractClock(message: string): ClockTime | null {
  const m = fold(message).replace(/a\.m\./g, "am").replace(/p\.m\./g, "pm");
  const found: ClockTime[] = [];
  const to24 = (h: number, mer: string | undefined): { hour: number; ambiguous: boolean } => {
    if (!mer) return { hour: h, ambiguous: h <= 12 };
    if (mer === "pm" || mer === "tarde") return { hour: h < 12 ? h + 12 : h, ambiguous: false };
    if (mer === "noche") return { hour: h === 12 ? 0 : h >= 6 && h < 12 ? h + 12 : h, ambiguous: false };
    return { hour: h === 12 ? 0 : h, ambiguous: false }; // am / manana
  };
  const patterns: RegExp[] = [
    /\b(\d{1,2}):(\d{2})(?:\s*(am|pm))?(?:\s+de la\s+(manana|tarde|noche))?/g,
    /\b(\d{1,2})\s*(am|pm)\b/g,
    /\b(?:a las|a la|las)\s+(\d{1,2})(?::(\d{2}))?\s*(?:de la\s+(manana|tarde|noche))?/g,
    /\b(\d{1,2})\s+de la\s+(manana|tarde|noche)\b/g,
  ];
  const used: [number, number][] = [];
  const overlaps = (a: number, b: number) => used.some(([x, y]) => a < y && b > x);
  patterns.forEach((re, pi) => {
    for (const match of m.matchAll(re)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (overlaps(start, end)) continue;
      let h: number, min = 0, mer: string | undefined;
      if (pi === 0) { h = Number(match[1]); min = Number(match[2]); mer = match[3] ?? match[4]; }
      else if (pi === 1) { h = Number(match[1]); mer = match[2]; }
      else if (pi === 2) { h = Number(match[1]); min = match[2] ? Number(match[2]) : 0; mer = match[3]; }
      else { h = Number(match[1]); mer = match[2]; }
      if (h > 23 || min > 59) continue;
      const conv = to24(h, mer);
      used.push([start, end]);
      found.push({ hour: conv.hour, minute: min, ambiguous: conv.ambiguous && h <= 12 && h >= 1 });
    }
  });
  if (!found.length) return null;
  const first = found[0];
  return found.every((f) => f.hour === first.hour && f.minute === first.minute) ? first : null;
}

/** 0 = today, 1 = tomorrow, 2 = day after; null when the message names no relative day. */
export function extractDayOffset(message: string): number | null {
  const m = fold(message);
  if (/\bpasado manana\b/.test(m)) return 2;
  // "manana" = tomorrow, unless it is "en la manana" / "de la manana" / "por la manana" (morning)
  for (const hit of m.matchAll(/\bmanana\b/g)) {
    if (!/\bla $/.test(m.slice(Math.max(0, (hit.index ?? 0) - 3), hit.index))) return 1;
  }
  if (/\bhoy\b/.test(m)) return 0;
  return null;
}

function localDateAt(now: Date, dayOffset: number, clock: ClockTime): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, clock.hour, clock.minute, 0, 0);
  return d;
}

/** Date the message asks for, or null when it is not clear enough to override the model. */
function deriveMoment(message: string, now: Date, allowAmbiguous: boolean): Date | null {
  const clock = extractClock(message);
  if (!clock || (clock.ambiguous && !allowAmbiguous)) return null;
  const offset = extractDayOffset(message);
  if (offset !== null) return localDateAt(now, offset, clock);
  // No day word: the next time that clock occurs.
  const today = localDateAt(now, 0, clock);
  return today.getTime() >= now.getTime() - 5 * 60_000 ? today : localDateAt(now, 1, clock);
}

function fixMoment(args: Args, field: string, message: string, now: Date): void {
  // in_minutes: 0 (or negative) means "no relative time": the model filled it instead of fire_at.
  const rel = args.in_minutes;
  if (typeof rel === "number" && rel <= 0) delete args.in_minutes;
  else if (rel !== undefined && rel !== null && rel !== "") return;
  const raw = args[field];
  const valid = typeof raw === "string" && ISO_WITH_OFFSET.test(raw) && !Number.isNaN(Date.parse(raw));
  // An unambiguous clock + a day word in the message beats the model; ambiguous ("a las 5") only fills a missing/invalid value.
  const derived = deriveMoment(message, now, !valid);
  if (!derived) return;
  if (!valid) {
    args[field] = isoWithOffset(derived);
    return;
  }
  const hasDayWord = extractDayOffset(message) !== null;
  if (hasDayWord && Math.abs(Date.parse(raw as string) - derived.getTime()) > 60_000) {
    args[field] = isoWithOffset(derived);
  }
}

/** "que tengo manana?" must not start today: clamp a window that begins before the requested day. */
function fixListWindow(args: Args, message: string, now: Date): void {
  const offset = extractDayOffset(message);
  if (offset === null || offset === 0) return;
  const m = fold(message);
  if (/\bhoy\b/.test(m)) return; // mentions both days: keep the model's range
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 0, 0, 0, 0);
  const start = typeof args.window_start === "string" ? Date.parse(args.window_start) : NaN;
  if (Number.isNaN(start) || start < dayStart.getTime()) {
    args.window_start = isoWithOffset(dayStart);
    const end = typeof args.window_end === "string" ? Date.parse(args.window_end) : NaN;
    if (Number.isNaN(end) || end <= dayStart.getTime()) {
      args.window_end = isoWithOffset(new Date(dayStart.getTime() + 24 * 3600_000 - 1000));
    }
  }
}

/** Returns repaired arguments (a copy). `timezone` is the IANA zone of the device. */
export function normalizeToolArgs(name: string, args: Args, message: string, now: Date = new Date(), timezone?: string): Args {
  const out: Args = { ...args };
  if (name === "create_reminder") fixMoment(out, "fire_at", message, now);
  else if (name === "set_alarm") fixMoment(out, "time", message, now);
  else if (name === "list_events") fixListWindow(out, message, now);
  else if (name === "save_routine_fact") {
    // The activity must appear in the text itself (the model often only puts it in the key).
    const key = typeof out.key === "string" ? out.key : "";
    const text = typeof out.text === "string" ? out.text : "";
    const words = fold(key).split(/[^a-z0-9]+/).filter((w) => w.length > 2);
    if (key && text && words.length && !words.some((w) => fold(text).includes(w))) {
      out.text = `${key.replace(/_/g, " ")}: ${text}`;
    }
  } else if (name === "create_event") {
    const modelDays = Array.isArray(out.weekdays) ? [...new Set(out.weekdays.map((d) => String(d).toUpperCase()))] : [];
    const said = extractWeekdays(message);
    let days = modelDays;
    if (said.length && RECURRENCE_CUE.test(fold(message))) {
      const same = modelDays.length === said.length && said.every((d) => modelDays.includes(d));
      if (!same) days = said;
    }
    if (days.length) {
      out.weekdays = days;
      if (!out.until) {
        const until = extractUntil(message, now);
        if (until) out.until = until;
      }
      if (!out.timezone && timezone) out.timezone = timezone;
    }
  }
  return out;
}
