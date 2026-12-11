// Menstrual cycle estimation. Pure date math over "YYYY-MM-DD" keys; the model never computes dates.

export interface Period {
  start_date: string;
  length_days: number | null;
}

export const DEFAULT_CYCLE_DAYS = 28;
export const DEFAULT_PERIOD_DAYS = 5;
const MIN_CYCLE = 15;
const MAX_CYCLE = 60;
const HISTORY = 6;
const IRREGULAR_SPREAD = 7;
const LUTEAL_DAYS = 14;
const DAY_MS = 86_400_000;

const toDays = (key: string): number => Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
const fromDays = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);

export const addDays = (key: string, n: number): string => fromDays(toDays(key) + n);
export const diffDays = (from: string, to: string): number => toDays(to) - toDays(from);

export function dateKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function isDateKey(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(toDays(v)) && fromDays(toDays(v)) === v;
}

const average = (xs: number[]): number => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

export interface CycleSummary {
  last_start: string;
  cycle_days: number;
  period_days: number;
  /** How many real cycles the average comes from; 0 means the 28-day default. */
  based_on_cycles: number;
  irregular: boolean;
  /** 1 = first day of the last period. */
  day_of_cycle: number;
  next_start: string;
  next_start_earliest: string;
  next_start_latest: string;
  /** Negative when the estimated date already passed. */
  days_until_next: number;
  fertile_start: string;
  fertile_end: string;
}

/** Null without any record on or before `today`. */
export function summarizeCycle(periods: Period[], today: string): CycleSummary | null {
  const sorted = periods.filter((p) => p.start_date <= today).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const last = sorted[sorted.length - 1];
  if (!last) return null;

  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = diffDays(sorted[i - 1].start_date, sorted[i].start_date);
    // A gap outside this range is usually a forgotten record, not a real cycle.
    if (gap >= MIN_CYCLE && gap <= MAX_CYCLE) gaps.push(gap);
  }
  const recent = gaps.slice(-HISTORY);
  const cycle = recent.length ? average(recent) : DEFAULT_CYCLE_DAYS;
  const lengths = sorted.map((p) => p.length_days).filter((n): n is number => !!n).slice(-HISTORY);
  const shortest = recent.length ? Math.min(...recent) : cycle;
  const longest = recent.length ? Math.max(...recent) : cycle;
  const next = addDays(last.start_date, cycle);
  const ovulation = addDays(next, -LUTEAL_DAYS);

  return {
    last_start: last.start_date,
    cycle_days: cycle,
    period_days: lengths.length ? average(lengths) : DEFAULT_PERIOD_DAYS,
    based_on_cycles: recent.length,
    irregular: longest - shortest > IRREGULAR_SPREAD,
    day_of_cycle: diffDays(last.start_date, today) + 1,
    next_start: next,
    next_start_earliest: addDays(last.start_date, shortest),
    next_start_latest: addDays(last.start_date, longest),
    days_until_next: diffDays(today, next),
    fertile_start: addDays(ovulation, -5),
    fertile_end: addDays(ovulation, 1),
  };
}

export type PhaseKey = "menstrual" | "follicular" | "ovulation" | "luteal";

export const PHASES: Record<PhaseKey, { name: string; about: string }> = {
  menstrual: { name: "Fase menstrual", about: "Estás en tu periodo. Son comunes los cólicos." },
  follicular: { name: "Fase folicular", about: "Tu cuerpo está madurando un óvulo." },
  ovulation: { name: "Ovulación", about: "Se libera el óvulo. Son tus días más fértiles." },
  luteal: {
    name: "Fase lútea",
    about: "Tu cuerpo se prepara para el siguiente periodo. Pueden aparecer cambios de humor, antojos o hinchazón.",
  },
};

export interface Phase {
  key: PhaseKey;
  name: string;
  about: string;
  start: string;
  end: string;
}

/**
 * Phases are not one per week: the luteal one stays close to 14 days, so ovulation is counted
 * back from the next period and the follicular phase absorbs the difference between cycles.
 */
function phasesOfCycle(s: CycleSummary, cycleStart: string): Phase[] {
  const ovulation = s.cycle_days - LUTEAL_DAYS;
  const ranges: [PhaseKey, number, number][] = [
    ["menstrual", 0, s.period_days - 1],
    ["follicular", s.period_days, ovulation - 2],
    ["ovulation", Math.max(s.period_days, ovulation - 1), ovulation + 1],
    ["luteal", Math.max(s.period_days, ovulation + 2), s.cycle_days - 1],
  ];
  return ranges
    .filter(([, from, to]) => to >= from)
    .map(([key, from, to]) => ({ key, ...PHASES[key], start: addDays(cycleStart, from), end: addDays(cycleStart, to) }));
}

/** Null before the last record, and for days past an overdue period (nothing reliable to say). */
export function phaseOn(s: CycleSummary, date: string, today: string): Phase | null {
  const offset = diffDays(s.last_start, date);
  if (offset < 0 || (offset >= s.cycle_days && date <= today)) return null;
  const cycleStart = addDays(s.last_start, Math.floor(offset / s.cycle_days) * s.cycle_days);
  return phasesOfCycle(s, cycleStart).find((p) => date >= p.start && date <= p.end) ?? null;
}

/** Phases starting after `today`, within the current and the next estimated cycle. */
export function upcomingPhases(s: CycleSummary, today: string): Phase[] {
  return [0, 1].flatMap((k) => phasesOfCycle(s, addDays(s.last_start, k * s.cycle_days))).filter((p) => p.start > today);
}

export type DayMark = "period" | "predicted" | "fertile";

/** Marks for the calendar between two keys (inclusive): recorded days, then estimates for later cycles. */
export function cycleMarks(periods: Period[], today: string, from: string, to: string): Map<string, DayMark> {
  const marks = new Map<string, DayMark>();
  const set = (key: string, mark: DayMark) => {
    if (key >= from && key <= to && marks.get(key) !== "period") marks.set(key, mark);
  };
  const s = summarizeCycle(periods, today);
  const typical = s?.period_days ?? DEFAULT_PERIOD_DAYS;
  for (const p of periods) {
    for (let i = 0; i < (p.length_days ?? typical); i++) set(addDays(p.start_date, i), "period");
  }
  if (!s) return marks;
  for (let k = 0; k < 24; k++) {
    const start = addDays(s.last_start, s.cycle_days * k);
    const next = addDays(start, s.cycle_days);
    if (addDays(next, -LUTEAL_DAYS - 5) > to) break;
    const ovulation = addDays(next, -LUTEAL_DAYS);
    for (let i = -5; i <= 1; i++) set(addDays(ovulation, i), "fertile");
    for (let i = 0; i < s.period_days; i++) set(addDays(next, i), "predicted");
  }
  return marks;
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function shortDate(key: string): string {
  const [, m, d] = key.split("-").map(Number);
  return `${d} de ${MONTHS[m - 1]}`;
}

export const monthName = (month: number): string => MONTHS[month];

export function describeNext(s: CycleSummary): string {
  if (s.days_until_next < 0) {
    const late = -s.days_until_next;
    return `Tu periodo se esperaba el ${shortDate(s.next_start)} (hace ${late} ${late === 1 ? "día" : "días"}).`;
  }
  if (s.irregular) {
    return `Próximo periodo: entre el ${shortDate(s.next_start_earliest)} y el ${shortDate(s.next_start_latest)}.`;
  }
  const when = s.days_until_next === 0 ? "hoy" : s.days_until_next === 1 ? "mañana" : `en ${s.days_until_next} días`;
  return `Próximo periodo: ${shortDate(s.next_start)} (${when}).`;
}

/** Six full weeks starting on Monday that contain the given month. */
export function monthGrid(year: number, month: number): string[] {
  const first = dateKey(new Date(year, month, 1));
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => addDays(first, i - offset));
}
