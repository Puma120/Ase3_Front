import { resolveExecutor } from "../db";
import { nowIso, toStringOrEmpty } from "../helpers";
import type { SqlExecutor } from "../types";

export interface CyclePeriod {
  start_date: string;
  length_days: number | null;
}

export async function listPeriods(exec?: SqlExecutor): Promise<CyclePeriod[]> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute("SELECT start_date, length_days FROM cycle_periods ORDER BY start_date ASC");
  return res.rows.map((r) => ({
    start_date: toStringOrEmpty(r.start_date as string | undefined),
    length_days: typeof r.length_days === "number" ? r.length_days : null,
  }));
}

/** One record per start date; a null length keeps the one already saved. */
export async function savePeriod(startDate: string, lengthDays: number | null, exec?: SqlExecutor): Promise<void> {
  const conn = await resolveExecutor(exec);
  await conn.execute(
    `INSERT INTO cycle_periods (start_date, length_days, created_at) VALUES (?, ?, ?)
     ON CONFLICT(start_date) DO UPDATE SET length_days = COALESCE(excluded.length_days, cycle_periods.length_days)`,
    [startDate, lengthDays, nowIso()],
  );
}

export async function deletePeriod(startDate: string, exec?: SqlExecutor): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute("DELETE FROM cycle_periods WHERE start_date = ?", [startDate]);
  return res.rowsAffected > 0;
}
