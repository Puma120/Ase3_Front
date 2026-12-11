import { resolveExecutor } from "../db";
import { nowIso, safeJsonParse, toNumber, toStringOrEmpty } from "../helpers";
import type {
  ActivityKind,
  ActivityLog,
  RoutinesSummary,
  SqlExecutor,
} from "../types";

const PRODUCTIVE_KINDS: readonly ActivityKind[] = [
  "task_created",
  "task_completed",
  "event_scheduled",
];
const WEEK_DAYS = 7;
const LOOKBACK_DAYS = 60;

function mapActivityRow(row: Record<string, unknown>): ActivityLog {
  return {
    id: toNumber(row.id as number | undefined, 0),
    kind: toStringOrEmpty(row.kind as string | undefined) as ActivityKind,
    payload: safeJsonParse<Record<string, unknown>>(
      row.payload_json as string | undefined,
      {},
    ),
    created_at: toStringOrEmpty(row.created_at as string | undefined),
  };
}

export async function insertActivityLog(
  kind: ActivityKind,
  payload: Record<string, unknown> = {},
  createdAt?: string,
  exec?: SqlExecutor,
): Promise<ActivityLog> {
  const conn = await resolveExecutor(exec);
  const ts = createdAt ?? nowIso();
  const res = await conn.execute(
    "INSERT INTO activity_logs (kind, payload_json, created_at) VALUES (?, ?, ?)",
    [kind, JSON.stringify(payload), ts],
  );
  return {
    id: res.insertId ?? 0,
    kind,
    payload,
    created_at: ts,
  };
}

export async function listRecentActivityLogs(
  limit = 50,
  kind?: ActivityKind,
  exec?: SqlExecutor,
): Promise<ActivityLog[]> {
  const conn = await resolveExecutor(exec);
  const res = kind
    ? await conn.execute(
        "SELECT * FROM activity_logs WHERE kind = ? ORDER BY created_at DESC LIMIT ?",
        [kind, limit],
      )
    : await conn.execute(
        "SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT ?",
        [limit],
      );
  return res.rows.map(mapActivityRow);
}

/**
 * Deletes the most recent `task_completed` entry matching `taskId` (undo flow).
 */
export async function deleteLatestTaskCompletedLog(
  taskId: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "SELECT id, payload_json FROM activity_logs WHERE kind = 'task_completed' ORDER BY created_at DESC LIMIT 50",
  );
  for (const row of res.rows) {
    const payload = safeJsonParse<Record<string, unknown>>(
      row.payload_json as string | undefined,
      {},
    );
    if (payload.task_id === taskId) {
      const del = await conn.execute("DELETE FROM activity_logs WHERE id = ?", [
        toNumber(row.id as number | undefined, 0),
      ]);
      return del.rowsAffected > 0;
    }
  }
  return false;
}

function formatUtcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDaysUtc(d: Date, delta: number): Date {
  const copy = new Date(d.getTime());
  copy.setUTCDate(copy.getUTCDate() + delta);
  return copy;
}

function computeStreak(activeDays: Set<string>, todayUtc: Date): number {
  let cursor = activeDays.has(formatUtcDate(todayUtc))
    ? todayUtc
    : addDaysUtc(todayUtc, -1);
  let streak = 0;
  while (activeDays.has(formatUtcDate(cursor))) {
    streak += 1;
    cursor = addDaysUtc(cursor, -1);
  }
  return streak;
}

/**
 * Computes consecutive streak days and 7-day breakdown from `activity_logs`,
 * mirroring `back/tools_service/app/tools/routines_tool.py`.
 */
export async function getRoutinesSummary(
  now = new Date(),
  exec?: SqlExecutor,
): Promise<RoutinesSummary> {
  const conn = await resolveExecutor(exec);
  const sinceIso = addDaysUtc(now, -LOOKBACK_DAYS).toISOString();
  const res = await conn.execute(
    `SELECT kind, created_at
     FROM activity_logs
     WHERE kind IN (?, ?, ?) AND created_at >= ?`,
    [PRODUCTIVE_KINDS[0], PRODUCTIVE_KINDS[1], PRODUCTIVE_KINDS[2], sinceIso],
  );

  const todayMidnight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const weekStart = addDaysUtc(todayMidnight, -(WEEK_DAYS - 1));
  const weekStartStr = formatUtcDate(weekStart);

  const perDay = new Map<string, number>();
  const kindCounts: Record<string, number> = {};

  for (const row of res.rows) {
    const createdAt = toStringOrEmpty(row.created_at as string | undefined);
    const dayStr = createdAt.slice(0, 10);
    if (!dayStr) continue;
    perDay.set(dayStr, (perDay.get(dayStr) ?? 0) + 1);
    if (dayStr >= weekStartStr) {
      const kind = toStringOrEmpty(row.kind as string | undefined);
      kindCounts[kind] = (kindCounts[kind] ?? 0) + 1;
    }
  }

  const week: { date: string; count: number }[] = [];
  for (let i = 0; i < WEEK_DAYS; i += 1) {
    const dayStr = formatUtcDate(addDaysUtc(weekStart, i));
    week.push({ date: dayStr, count: perDay.get(dayStr) ?? 0 });
  }

  return {
    streak_days: computeStreak(new Set(perDay.keys()), todayMidnight),
    week,
    completed_week: kindCounts.task_completed ?? 0,
    created_week: kindCounts.task_created ?? 0,
    scheduled_week: kindCounts.event_scheduled ?? 0,
  };
}
