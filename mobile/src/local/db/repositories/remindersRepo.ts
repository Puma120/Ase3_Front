import { resolveExecutor } from "../db";
import {
  generateLocalId,
  nowIso,
  toNullableString,
  toNumber,
  toStringOrEmpty,
} from "../helpers";
import type { Reminder, ReminderStatus, SqlExecutor } from "../types";

export interface CreateReminderInput {
  id?: string;
  title: string;
  message: string;
  fire_at: string;
  status?: ReminderStatus;
  local_notification_id?: string | null;
  created_at?: string;
}

function mapReminderRow(row: Record<string, unknown>): Reminder {
  const rawStatus = toStringOrEmpty(row.status as string | undefined);
  const status: ReminderStatus =
    rawStatus === "sent" || rawStatus === "failed" || rawStatus === "cancelled"
      ? rawStatus
      : "pending";
  return {
    id: toStringOrEmpty(row.id as string | undefined),
    title: toStringOrEmpty(row.title as string | undefined),
    message: toStringOrEmpty(row.message as string | undefined),
    fire_at: toStringOrEmpty(row.fire_at as string | undefined),
    status,
    attempts: toNumber(row.attempts as number | undefined, 0),
    local_notification_id: toNullableString(
      row.local_notification_id as string | undefined,
    ),
    created_at: toStringOrEmpty(row.created_at as string | undefined),
  };
}

export async function createReminder(
  input: CreateReminderInput,
  exec?: SqlExecutor,
): Promise<Reminder> {
  const conn = await resolveExecutor(exec);
  const id = input.id ?? generateLocalId("rem");
  const status: ReminderStatus = input.status ?? "pending";
  const createdAt = input.created_at ?? nowIso();

  await conn.execute(
    `INSERT INTO reminders (
      id, title, message, fire_at, status, attempts, local_notification_id, created_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      id,
      input.title,
      input.message,
      input.fire_at,
      status,
      input.local_notification_id ?? null,
      createdAt,
    ],
  );

  return {
    id,
    title: input.title,
    message: input.message,
    fire_at: input.fire_at,
    status,
    attempts: 0,
    local_notification_id: input.local_notification_id ?? null,
    created_at: createdAt,
  };
}

export async function getReminder(
  id: string,
  exec?: SqlExecutor,
): Promise<Reminder | null> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute("SELECT * FROM reminders WHERE id = ?", [id]);
  return res.rows[0] ? mapReminderRow(res.rows[0]) : null;
}

export async function listPendingReminders(
  exec?: SqlExecutor,
): Promise<Reminder[]> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "SELECT * FROM reminders WHERE status = 'pending' ORDER BY fire_at ASC",
  );
  return res.rows.map(mapReminderRow);
}

export async function listDueReminders(
  nowIsoStr?: string,
  exec?: SqlExecutor,
): Promise<Reminder[]> {
  const conn = await resolveExecutor(exec);
  const cutoff = nowIsoStr ?? nowIso();
  const res = await conn.execute(
    `SELECT * FROM reminders
     WHERE status = 'pending' AND fire_at <= ?
     ORDER BY fire_at ASC`,
    [cutoff],
  );
  return res.rows.map(mapReminderRow);
}

export async function markReminderSent(
  id: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE reminders SET status = 'sent' WHERE id = ?",
    [id],
  );
  return res.rowsAffected > 0;
}

export async function markReminderFailed(
  id: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE reminders SET status = 'failed', attempts = attempts + 1 WHERE id = ?",
    [id],
  );
  return res.rowsAffected > 0;
}

export async function rescheduleReminderRetry(
  id: string,
  nextFireAt: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    `UPDATE reminders
     SET status = 'pending', fire_at = ?, attempts = attempts + 1
     WHERE id = ?`,
    [nextFireAt, id],
  );
  return res.rowsAffected > 0;
}

export async function setLocalNotificationId(
  id: string,
  localNotificationId: string | null,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE reminders SET local_notification_id = ? WHERE id = ?",
    [localNotificationId, id],
  );
  return res.rowsAffected > 0;
}

export async function cancelReminder(
  id: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE reminders SET status = 'cancelled' WHERE id = ? AND status = 'pending'",
    [id],
  );
  return res.rowsAffected > 0;
}

export async function deletePendingReminder(
  id: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "DELETE FROM reminders WHERE id = ? AND status = 'pending'",
    [id],
  );
  return res.rowsAffected > 0;
}
