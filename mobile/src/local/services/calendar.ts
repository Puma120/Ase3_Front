import { eventsRepo, profileRepo, tasksRepo } from "../db";
import type { LocalEvent } from "../db";
import { expandRecurring, freeSlots } from "../tools/pure";
import type { Interval } from "../tools/pure";

export interface CalendarEventDto {
  id: string;
  summary: string;
  start: string;
  end: string;
  all_day: boolean;
}

export interface SlotDto {
  start: string;
  end: string;
}

function toDto(e: LocalEvent, id: string, start: Date, end: Date): CalendarEventDto {
  return {
    id,
    summary: e.summary,
    start: start.toISOString(),
    end: end.toISOString(),
    all_day: e.all_day,
  };
}

/** Events overlapping [ws, we), with weekly recurrences expanded (device-local time of day). */
export async function listEventsExpanded(ws: Date, we: Date): Promise<CalendarEventDto[]> {
  const out: CalendarEventDto[] = [];
  const plain = await eventsRepo.listEventsInWindow(ws.toISOString(), we.toISOString());
  for (const e of plain) {
    if (e.recurrence?.weekdays?.length) continue;
    out.push(toDto(e, e.id, new Date(e.start_at), new Date(e.end_at)));
  }
  const recurring = await eventsRepo.listRecurringEvents(we.toISOString());
  for (const e of recurring) {
    const occurrences = expandRecurring(
      {
        start: e.start_at,
        end: e.end_at,
        weekdays: e.recurrence?.weekdays ?? [],
        until: e.recurrence?.until ?? null,
      },
      ws,
      we,
    );
    for (const o of occurrences) {
      const s = new Date(o.start);
      out.push(toDto(e, `${e.id}_${s.toISOString()}`, s, new Date(o.end)));
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Free gaps >= durationMin inside [ws, we], clipped to the user's waking hours. */
export async function findFreeSlots(ws: Date, we: Date, durationMin: number): Promise<SlotDto[]> {
  const busy: Interval[] = [];
  for (const ev of await listEventsExpanded(ws, we)) {
    if (!ev.all_day) busy.push({ start: Date.parse(ev.start), end: Date.parse(ev.end) });
  }
  for (const t of await tasksRepo.listActiveTasks()) {
    busy.push({ start: Date.parse(t.start_at), end: Date.parse(t.end_at) });
  }
  const schedule = await profileRepo.getSchedule();
  return freeSlots(ws, we, busy, schedule, durationMin).map((s) => ({
    start: new Date(s.start).toISOString(),
    end: new Date(s.end).toISOString(),
  }));
}
