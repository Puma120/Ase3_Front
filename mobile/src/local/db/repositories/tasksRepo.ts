import { resolveExecutor } from "../db";
import {
  generateLocalId,
  nowIso,
  toBool,
  toIntBool,
  toNullableString,
  toStringOrEmpty,
} from "../helpers";
import type {
  ScheduledTask,
  ScheduledTaskStatus,
  SqlExecutor,
} from "../types";

export interface UpsertTaskInput {
  task_id?: string;
  event_id?: string | null;
  parent_task_id?: string | null;
  title: string;
  notes?: string;
  start_at: string;
  end_at: string;
  due_at?: string | null;
  focus?: boolean;
  status?: ScheduledTaskStatus;
  created_at?: string;
}

function mapTaskRow(row: Record<string, unknown>): ScheduledTask {
  const rawStatus = toStringOrEmpty(row.status as string | undefined);
  const status: ScheduledTaskStatus =
    rawStatus === "done" || rawStatus === "gone" ? rawStatus : "active";
  return {
    task_id: toStringOrEmpty(row.task_id as string | undefined),
    event_id: toNullableString(row.event_id as string | undefined),
    parent_task_id: toNullableString(row.parent_task_id as string | undefined),
    title: toStringOrEmpty(row.title as string | undefined),
    notes: toStringOrEmpty(row.notes as string | undefined),
    start_at: toStringOrEmpty(row.start_at as string | undefined),
    end_at: toStringOrEmpty(row.end_at as string | undefined),
    due_at: toNullableString(row.due_at as string | undefined),
    focus: toBool(row.focus as number | undefined),
    status,
    created_at: toStringOrEmpty(row.created_at as string | undefined),
    updated_at: toStringOrEmpty(row.updated_at as string | undefined),
  };
}

export async function upsertTask(
  input: UpsertTaskInput,
  exec?: SqlExecutor,
): Promise<ScheduledTask> {
  const conn = await resolveExecutor(exec);
  const taskId = input.task_id ?? generateLocalId("tsk");
  const ts = nowIso();
  const createdAt = input.created_at ?? ts;
  const status: ScheduledTaskStatus = input.status ?? "active";
  const focus = input.focus ?? false;
  const notes = input.notes ?? "";

  await conn.execute(
    `INSERT INTO scheduled_tasks (
      task_id, event_id, parent_task_id, title, notes,
      start_at, end_at, due_at, focus, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET
      event_id = excluded.event_id,
      parent_task_id = excluded.parent_task_id,
      title = excluded.title,
      notes = excluded.notes,
      start_at = excluded.start_at,
      end_at = excluded.end_at,
      due_at = excluded.due_at,
      focus = excluded.focus,
      status = excluded.status,
      updated_at = excluded.updated_at`,
    [
      taskId,
      input.event_id ?? null,
      input.parent_task_id ?? null,
      input.title,
      notes,
      input.start_at,
      input.end_at,
      input.due_at ?? input.end_at,
      toIntBool(focus),
      status,
      createdAt,
      ts,
    ],
  );

  return {
    task_id: taskId,
    event_id: input.event_id ?? null,
    parent_task_id: input.parent_task_id ?? null,
    title: input.title,
    notes,
    start_at: input.start_at,
    end_at: input.end_at,
    due_at: input.due_at ?? input.end_at,
    focus,
    status,
    created_at: createdAt,
    updated_at: ts,
  };
}

export async function getTask(
  taskId: string,
  exec?: SqlExecutor,
): Promise<ScheduledTask | null> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "SELECT * FROM scheduled_tasks WHERE task_id = ?",
    [taskId],
  );
  return res.rows[0] ? mapTaskRow(res.rows[0]) : null;
}

export async function listTasks(
  status?: ScheduledTaskStatus,
  exec?: SqlExecutor,
): Promise<ScheduledTask[]> {
  const conn = await resolveExecutor(exec);
  const res = status
    ? await conn.execute(
        "SELECT * FROM scheduled_tasks WHERE status = ? ORDER BY start_at ASC",
        [status],
      )
    : await conn.execute(
        "SELECT * FROM scheduled_tasks ORDER BY start_at ASC",
      );
  return res.rows.map(mapTaskRow);
}

export async function listActiveTasks(
  exec?: SqlExecutor,
): Promise<ScheduledTask[]> {
  return listTasks("active", exec);
}

export async function listOverdueTasks(
  nowIsoStr?: string,
  limit = 20,
  exec?: SqlExecutor,
): Promise<ScheduledTask[]> {
  const conn = await resolveExecutor(exec);
  const cutoff = nowIsoStr ?? nowIso();
  const res = await conn.execute(
    `SELECT * FROM scheduled_tasks
     WHERE status = 'active' AND end_at <= ?
     ORDER BY end_at ASC
     LIMIT ?`,
    [cutoff, limit],
  );
  return res.rows.map(mapTaskRow);
}

export async function hasActiveFocusTask(
  nowIsoStr?: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const now = nowIsoStr ?? nowIso();
  const res = await conn.execute(
    `SELECT 1 FROM scheduled_tasks
     WHERE status = 'active' AND focus = 1 AND start_at <= ? AND end_at > ?
     LIMIT 1`,
    [now, now],
  );
  return res.rows.length > 0;
}

export async function completeTask(
  taskId: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE scheduled_tasks SET status = 'done', updated_at = ? WHERE task_id = ?",
    [nowIso(), taskId],
  );
  return res.rowsAffected > 0;
}

export async function reopenTask(
  taskId: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE scheduled_tasks SET status = 'active', updated_at = ? WHERE task_id = ? AND status = 'done'",
    [nowIso(), taskId],
  );
  return res.rowsAffected > 0;
}

export async function markTaskGone(
  taskId: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "UPDATE scheduled_tasks SET status = 'gone', updated_at = ? WHERE task_id = ?",
    [nowIso(), taskId],
  );
  return res.rowsAffected > 0;
}

export async function rescheduleTask(
  taskId: string,
  startAt: string,
  endAt: string,
  eventId?: string | null,
  exec?: SqlExecutor,
): Promise<ScheduledTask | null> {
  const conn = await resolveExecutor(exec);
  const existing = await getTask(taskId, conn);
  if (!existing) {
    return null;
  }
  const nextEventId = eventId !== undefined ? eventId : existing.event_id;
  const ts = nowIso();
  await conn.execute(
    `UPDATE scheduled_tasks SET
      start_at = ?,
      end_at = ?,
      due_at = ?,
      event_id = ?,
      status = 'active',
      updated_at = ?
     WHERE task_id = ?`,
    [startAt, endAt, endAt, nextEventId, ts, taskId],
  );
  return {
    ...existing,
    start_at: startAt,
    end_at: endAt,
    due_at: endAt,
    event_id: nextEventId,
    status: "active",
    updated_at: ts,
  };
}

export async function deleteTask(
  taskId: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "DELETE FROM scheduled_tasks WHERE task_id = ?",
    [taskId],
  );
  return res.rowsAffected > 0;
}
