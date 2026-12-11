// Google Calendar v3 REST client + incremental window sync into local SQLite eventsRepo.

import { logError, logEvent } from "../diag/log";
import { eventsRepo } from "../db";
import type { LocalEvent } from "../db";
import { GoogleHttpError, googleFetch, isGoogleConnected } from "./auth";
import {
  type GoogleCalendarEvent,
  googleEventToLocalInput,
  localEventToGoogleBody,
} from "./pure";

const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const DAY_MS = 86_400_000;
const MAX_SYNC_PAGES = 4;

export async function listGoogleEvents(
  timeMin: Date,
  timeMax: Date,
  fetchOverride?: typeof fetch,
): Promise<GoogleCalendarEvent[]> {
  const items: GoogleCalendarEvent[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_SYNC_PAGES; page++) {
    const params = new URLSearchParams({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: "false",
      maxResults: "250",
    });
    if (pageToken) params.set("pageToken", pageToken);

    const res = await googleFetch(`${CALENDAR_BASE}?${params.toString()}`, {}, fetchOverride);
    const data = (await res.json()) as {
      items?: GoogleCalendarEvent[];
      nextPageToken?: string;
    };
    if (Array.isArray(data.items)) {
      items.push(...data.items);
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }

  return items;
}

export async function createGoogleEvent(
  ev: LocalEvent,
  defaultTimeZone?: string,
  fetchOverride?: typeof fetch,
): Promise<string> {
  const body = localEventToGoogleBody(ev, defaultTimeZone);
  const res = await googleFetch(
    CALENDAR_BASE,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    fetchOverride,
  );
  const data = (await res.json()) as { id?: string };
  if (!data.id) throw new Error("Google Calendar no devolvio id del evento.");
  return data.id;
}

export async function deleteGoogleEvent(
  googleEventId: string,
  fetchOverride?: typeof fetch,
): Promise<void> {
  try {
    await googleFetch(
      `${CALENDAR_BASE}/${encodeURIComponent(googleEventId)}`,
      { method: "DELETE" },
      fetchOverride,
    );
  } catch (err) {
    if (err instanceof GoogleHttpError && (err.status === 404 || err.status === 410)) {
      return;
    }
    throw err;
  }
}

export interface SyncCalendarResult {
  pulled: number;
  deleted: number;
  error?: string;
}

/**
 * Pulls Google Calendar events in [now - 1d, now + 60d] into eventsRepo.
 * - Upserts by google_event_id without duplicating.
 * - Ignores cancelled Google events.
 * - Never touches local-only events (google_event_id === null).
 * - Deletes local events with google_event_id in the window that are no longer in Google.
 * - Tolerant to errors: never throws.
 */
export async function syncCalendarFromGoogle(
  now: Date = new Date(),
  fetchOverride?: typeof fetch,
): Promise<SyncCalendarResult> {
  if (!isGoogleConnected()) {
    return { pulled: 0, deleted: 0 };
  }

  let pulled = 0;
  let deleted = 0;

  try {
    const winStart = new Date(now.getTime() - DAY_MS);
    const winEnd = new Date(now.getTime() + 60 * DAY_MS);

    const remoteEvents = await listGoogleEvents(winStart, winEnd, fetchOverride);
    const seenGoogleIds = new Set<string>();

    for (const gEv of remoteEvents) {
      if (gEv.status === "cancelled") continue;
      const input = googleEventToLocalInput(gEv);
      if (!input || !input.google_event_id) continue;

      seenGoogleIds.add(input.google_event_id);
      const existing = await eventsRepo.getEventByGoogleId(input.google_event_id);
      await eventsRepo.upsertEvent(
        existing
          ? { ...input, id: existing.id, created_at: existing.created_at }
          : input,
      );
      pulled += 1;
    }

    const localInWindow = await eventsRepo.listEventsInWindow(
      winStart.toISOString(),
      winEnd.toISOString(),
    );
    for (const ev of localInWindow) {
      if (!ev.google_event_id) continue; // local-only event: never touch
      if (!seenGoogleIds.has(ev.google_event_id)) {
        if (await eventsRepo.deleteEvent(ev.id)) {
          deleted += 1;
        }
      }
    }

    logEvent("google", `calendar sync pulled=${pulled} deleted=${deleted}`);
    return { pulled, deleted };
  } catch (err) {
    logError("google", "calendar sync failed", err);
    return {
      pulled,
      deleted,
      error: err instanceof Error ? err.message : "Error al sincronizar Google Calendar.",
    };
  }
}
