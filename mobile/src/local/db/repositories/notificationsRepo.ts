import { resolveExecutor } from "../db";
import {
  generateLocalId,
  nowIso,
  safeJsonParse,
  toBool,
  toStringOrEmpty,
} from "../helpers";
import type {
  AppNotification,
  NotificationDeliveryStatus,
  SqlExecutor,
} from "../types";

export interface InsertNotificationInput {
  id?: string;
  kind: string;
  title: string;
  body: string;
  dedupe_key: string;
  data?: Record<string, unknown>;
  delivery_status?: NotificationDeliveryStatus;
  created_at?: string;
}

function mapNotificationRow(row: Record<string, unknown>): AppNotification {
  const rawStatus = toStringOrEmpty(row.delivery_status as string | undefined);
  const delivery_status: NotificationDeliveryStatus =
    rawStatus === "sent" ||
    rawStatus === "quiet" ||
    rawStatus === "no_device" ||
    rawStatus === "failed"
      ? rawStatus
      : "pending";
  return {
    id: toStringOrEmpty(row.id as string | undefined),
    kind: toStringOrEmpty(row.kind as string | undefined),
    title: toStringOrEmpty(row.title as string | undefined),
    body: toStringOrEmpty(row.body as string | undefined),
    data: safeJsonParse<Record<string, unknown>>(
      row.data_json as string | undefined,
      {},
    ),
    dedupe_key: toStringOrEmpty(row.dedupe_key as string | undefined),
    read: toBool(row.read as number | undefined),
    delivery_status,
    created_at: toStringOrEmpty(row.created_at as string | undefined),
  };
}

/**
 * Inserts a notification idempotently using `dedupe_key`.
 * Returns `{ inserted: false }` if the same dedupe_key already exists.
 */
export async function insertNotification(
  input: InsertNotificationInput,
  exec?: SqlExecutor,
): Promise<{ inserted: boolean; notification?: AppNotification }> {
  const conn = await resolveExecutor(exec);
  const id = input.id ?? generateLocalId("ntf");
  const deliveryStatus: NotificationDeliveryStatus =
    input.delivery_status ?? "pending";
  const data = input.data ?? {};
  const createdAt = input.created_at ?? nowIso();

  const res = await conn.execute(
    `INSERT OR IGNORE INTO notifications (
      id, kind, title, body, data_json, dedupe_key, read, delivery_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      id,
      input.kind,
      input.title,
      input.body,
      JSON.stringify(data),
      input.dedupe_key,
      deliveryStatus,
      createdAt,
    ],
  );

  if (res.rowsAffected === 0) {
    return { inserted: false };
  }

  return {
    inserted: true,
    notification: {
      id,
      kind: input.kind,
      title: input.title,
      body: input.body,
      data,
      dedupe_key: input.dedupe_key,
      read: false,
      delivery_status: deliveryStatus,
      created_at: createdAt,
    },
  };
}

export async function updateDeliveryStatus(
  id: string,
  status: NotificationDeliveryStatus,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE notifications SET delivery_status = ? WHERE id = ?",
    [status, id],
  );
  return res.rowsAffected > 0;
}

export async function listNotifications(
  options: { unreadOnly?: boolean; limit?: number } = {},
  exec?: SqlExecutor,
): Promise<AppNotification[]> {
  const conn = await resolveExecutor(exec);
  const limit = options.limit ?? 30;
  const res = options.unreadOnly
    ? await conn.execute(
        `SELECT * FROM notifications
         WHERE read = 0
         ORDER BY created_at DESC
         LIMIT ?`,
        [limit],
      )
    : await conn.execute(
        `SELECT * FROM notifications
         ORDER BY created_at DESC
         LIMIT ?`,
        [limit],
      );
  return res.rows.map(mapNotificationRow);
}

export async function markNotificationsRead(
  ids?: string[],
  exec?: SqlExecutor,
): Promise<number> {
  const conn = await resolveExecutor(exec);
  if (!ids || ids.length === 0) {
    const res = await conn.execute(
      "UPDATE notifications SET read = 1 WHERE read = 0",
    );
    return res.rowsAffected;
  }
  const placeholders = ids.map(() => "?").join(", ");
  const res = await conn.execute(
    `UPDATE notifications SET read = 1 WHERE read = 0 AND id IN (${placeholders})`,
    ids,
  );
  return res.rowsAffected;
}
