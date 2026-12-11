// Read-only access to the phone's calendars. APKs built before expo-calendar was added do not
// have the native module, so it is only loaded when present (this code also ships over the air).
import { requireOptionalNativeModule } from "expo";

import { logError } from "../local/diag/log";
import type { AgendaItem } from "../local/services/agendaPure";

const lib = () => require("expo-calendar/legacy") as typeof import("expo-calendar/legacy");

export function isDeviceCalendarAvailable(): boolean {
  return !!requireOptionalNativeModule("ExpoCalendar");
}

export async function hasDeviceCalendarPermission(): Promise<boolean> {
  if (!isDeviceCalendarAvailable()) return false;
  return (await lib().getCalendarPermissionsAsync()).granted;
}

export async function requestDeviceCalendarPermission(): Promise<boolean> {
  if (!isDeviceCalendarAvailable()) return false;
  return (await lib().requestCalendarPermissionsAsync()).granted;
}

export async function listDeviceEvents(from: Date, to: Date): Promise<AgendaItem[]> {
  try {
    if (!(await hasDeviceCalendarPermission())) return [];
    const calendars = (await lib().getCalendarsAsync("event")).filter((c) => c.isVisible !== false);
    if (!calendars.length) return [];
    const events = await lib().getEventsAsync(calendars.map((c) => c.id), from, to);
    return events.map((e) => ({
      id: `device:${e.id}:${new Date(e.startDate).toISOString()}`,
      title: e.title || "(sin título)",
      start: new Date(e.startDate).toISOString(),
      end: new Date(e.endDate).toISOString(),
      all_day: !!e.allDay,
      source: "phone" as const,
    }));
  } catch (e) {
    logError("calendar", "device calendar read failed", e);
    return [];
  }
}
