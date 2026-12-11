import { addDays, dateKey } from "../cycle/pure";

export type AgendaSource = "app" | "google" | "phone";

export interface AgendaItem {
  id: string;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  source: AgendaSource;
}

// All-day events are stored at UTC midnight with an exclusive end, so their date is read as text.
function daysOf(item: AgendaItem): [string, string] {
  if (item.all_day) {
    const first = item.start.slice(0, 10);
    const last = addDays(item.end.slice(0, 10), -1);
    return [first, last < first ? first : last];
  }
  const start = new Date(item.start);
  const end = new Date(Math.max(start.getTime(), new Date(item.end).getTime() - 1));
  return [dateKey(start), dateKey(end)];
}

const signature = (i: AgendaItem): string =>
  `${i.title.trim().toLowerCase()}|${i.all_day ? i.start.slice(0, 10) : i.start.slice(0, 16)}`;

/** Phone calendars usually mirror the Google account: the copy already known to the app wins. */
export function mergeAgenda(own: AgendaItem[], phone: AgendaItem[]): AgendaItem[] {
  const seen = new Set(own.map(signature));
  const extra = phone.filter((p) => {
    const key = signature(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...own, ...extra].sort((a, b) => Number(b.all_day) - Number(a.all_day) || a.start.localeCompare(b.start));
}

/** Items per day key, limited to [from, to]. */
export function groupByDay(items: AgendaItem[], from: string, to: string): Map<string, AgendaItem[]> {
  const days = new Map<string, AgendaItem[]>();
  for (const item of items) {
    const [first, last] = daysOf(item);
    for (let day = first < from ? from : first; day <= last && day <= to; day = addDays(day, 1)) {
      const list = days.get(day);
      if (list) list.push(item);
      else days.set(day, [item]);
    }
  }
  return days;
}
