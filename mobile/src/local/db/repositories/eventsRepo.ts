import { resolveExecutor } from "../db";
import {
  generateLocalId,
  nowIso,
  safeJsonParse,
  toBool,
  toIntBool,
  toNullableString,
  toStringOrEmpty,
} from "../helpers";
import type { LocalEvent, LocalEventRecurrence, SqlExecutor } from "../types";

export interface UpsertEventInput {
  id?: string;
  google_event_id?: string | null;
  summary: string;
  description?: string;
  location?: string | null;
  start_at: string;
  end_at: string;
  all_day?: boolean;
  recurrence?: LocalEventRecurrence | null;
  created_at?: string;
}

function mapEventRow(row: Record<string, unknown>): LocalEvent {
  return {
    id: toStringOrEmpty(row.id as string | undefined),
    google_event_id: toNullableString(row.google_event_id as string | undefined),
    summary: toStringOrEmpty(row.summary as string | undefined),
    description: toStringOrEmpty(row.description as string | undefined),
    location: toNullableString(row.location as string | undefined),
    start_at: toStringOrEmpty(row.start_at as string | undefined),
    end_at: toStringOrEmpty(row.end_at as string | undefined),
    all_day: toBool(row.all_day as number | undefined),
    recurrence: safeJsonParse<LocalEventRecurrence | null>(
      row.recurrence_json as string | undefined,
      null,
    ),
    created_at: toStringOrEmpty(row.created_at as string | undefined),
    updated_at: toStringOrEmpty(row.updated_at as string | undefined),
  };
}

export async function upsertEvent(
  input: UpsertEventInput,
  exec?: SqlExecutor,
): Promise<LocalEvent> {
  const conn = await resolveExecutor(exec);
  const id = input.id ?? generateLocalId("evt");
  const ts = nowIso();
  const createdAt = input.created_at ?? ts;
  const description = input.description ?? "";
  const allDay = input.all_day ?? false;
  const recurrenceJson = input.recurrence ? JSON.stringify(input.recurrence) : null;

  await conn.execute(
    `INSERT INTO events (
      id, google_event_id, summary, description, location,
      start_at, end_at, all_day, recurrence_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      google_event_id = excluded.google_event_id,
      summary = excluded.summary,
      description = excluded.description,
      location = excluded.location,
      start_at = excluded.start_at,
      end_at = excluded.end_at,
      all_day = excluded.all_day,
      recurrence_json = excluded.recurrence_json,
      updated_at = excluded.updated_at`,
    [
      id,
      input.google_event_id ?? null,
      input.summary,
      description,
      input.location ?? null,
      input.start_at,
      input.end_at,
      toIntBool(allDay),
      recurrenceJson,
      createdAt,
      ts,
    ],
  );

  return {
    id,
    google_event_id: input.google_event_id ?? null,
    summary: input.summary,
    description,
    location: input.location ?? null,
    start_at: input.start_at,
    end_at: input.end_at,
    all_day: allDay,
    recurrence: input.recurrence ?? null,
    created_at: createdAt,
    updated_at: ts,
  };
}

export async function getEvent(
  id: string,
  exec?: SqlExecutor,
): Promise<LocalEvent | null> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute("SELECT * FROM events WHERE id = ?", [id]);
  return res.rows[0] ? mapEventRow(res.rows[0]) : null;
}

export async function getEventByGoogleId(
  googleEventId: string,
  exec?: SqlExecutor,
): Promise<LocalEvent | null> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "SELECT * FROM events WHERE google_event_id = ? LIMIT 1",
    [googleEventId],
  );
  return res.rows[0] ? mapEventRow(res.rows[0]) : null;
}

/**
 * Returns events overlapping the half-open interval [windowStart, windowEnd).
 */
export async function listEventsInWindow(
  windowStart: string,
  windowEnd: string,
  exec?: SqlExecutor,
): Promise<LocalEvent[]> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    `SELECT * FROM events
     WHERE end_at > ? AND start_at < ?
     ORDER BY start_at ASC`,
    [windowStart, windowEnd],
  );
  return res.rows.map(mapEventRow);
}

/** Recurring events whose first occurrence starts before `beforeIso`. */
export async function listRecurringEvents(
  beforeIso: string,
  exec?: SqlExecutor,
): Promise<LocalEvent[]> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    `SELECT * FROM events
     WHERE recurrence_json IS NOT NULL AND start_at < ?
     ORDER BY start_at ASC`,
    [beforeIso],
  );
  return res.rows.map(mapEventRow);
}

export async function deleteEvent(
  id: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute("DELETE FROM events WHERE id = ?", [id]);
  return res.rowsAffected > 0;
}
