import { resolveExecutor } from "../db";
import { buildFts5Query, nowIso, toNullableString, toStringOrEmpty } from "../helpers";
import { isFts5Enabled } from "../migrations";
import type {
  CalendarSyncStatus,
  OnboardingStatus,
  ProfileFact,
  SleepSchedule,
  SqlExecutor,
  UserProfile,
} from "../types";

export const MAX_PROFILE_FACTS = 40;
export const MAX_FACT_TEXT = 300;

export const SCHEDULE_KEYS = [
  "wake_weekday",
  "sleep_weekday",
  "wake_weekend",
  "sleep_weekend",
] as const;

export type ScheduleKey = (typeof SCHEDULE_KEYS)[number];

const HM_REGEX = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeFactKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

async function ensureProfileRow(conn: SqlExecutor): Promise<void> {
  await conn.execute(
    `INSERT OR IGNORE INTO user_profile (id, onboarding, calendar_sync, updated_at)
     VALUES (1, 'pending', NULL, ?)`,
    [nowIso()],
  );
}

export async function getOnboarding(exec?: SqlExecutor): Promise<OnboardingStatus> {
  const conn = await resolveExecutor(exec);
  await ensureProfileRow(conn);
  const res = await conn.execute("SELECT onboarding FROM user_profile WHERE id = 1");
  const raw = toStringOrEmpty(res.rows[0]?.onboarding);
  if (raw === "done" || raw === "skipped" || raw === "pending") {
    return raw;
  }
  return "pending";
}

export async function setOnboarding(
  status: OnboardingStatus,
  exec?: SqlExecutor,
): Promise<void> {
  const conn = await resolveExecutor(exec);
  await ensureProfileRow(conn);
  await conn.execute(
    "UPDATE user_profile SET onboarding = ?, updated_at = ? WHERE id = 1",
    [status, nowIso()],
  );
}

export async function getCalendarSync(
  exec?: SqlExecutor,
): Promise<CalendarSyncStatus> {
  const conn = await resolveExecutor(exec);
  await ensureProfileRow(conn);
  const res = await conn.execute("SELECT calendar_sync FROM user_profile WHERE id = 1");
  const raw = toNullableString(res.rows[0]?.calendar_sync);
  if (raw === "none" || raw === "pending" || raw === "done" || raw === "skipped") {
    return raw;
  }
  const activeFacts = await getFacts(conn);
  return Object.keys(activeFacts).length > 0 ? "pending" : "none";
}

export async function setCalendarSync(
  status: CalendarSyncStatus | null,
  exec?: SqlExecutor,
): Promise<void> {
  const conn = await resolveExecutor(exec);
  await ensureProfileRow(conn);
  await conn.execute(
    "UPDATE user_profile SET calendar_sync = ?, updated_at = ? WHERE id = 1",
    [status, nowIso()],
  );
}

export async function getSchedule(exec?: SqlExecutor): Promise<SleepSchedule> {
  const conn = await resolveExecutor(exec);
  await ensureProfileRow(conn);
  const res = await conn.execute(
    `SELECT schedule_timezone, wake_weekday, sleep_weekday, wake_weekend, sleep_weekend
     FROM user_profile WHERE id = 1`,
  );
  const row = res.rows[0];
  if (!row) {
    return {};
  }
  const schedule: SleepSchedule = {};
  const tz = toNullableString(row.schedule_timezone);
  const wakeWd = toNullableString(row.wake_weekday);
  const sleepWd = toNullableString(row.sleep_weekday);
  const wakeWe = toNullableString(row.wake_weekend);
  const sleepWe = toNullableString(row.sleep_weekend);
  if (tz) schedule.timezone = tz;
  if (wakeWd) schedule.wake_weekday = wakeWd;
  if (sleepWd) schedule.sleep_weekday = sleepWd;
  if (wakeWe) schedule.wake_weekend = wakeWe;
  if (sleepWe) schedule.sleep_weekend = sleepWe;
  return schedule;
}

export async function saveSchedule(
  values: SleepSchedule,
  tzName?: string | null,
  exec?: SqlExecutor,
): Promise<SleepSchedule> {
  const conn = await resolveExecutor(exec);
  await ensureProfileRow(conn);
  const current = await getSchedule(conn);
  const next: SleepSchedule = { ...current };

  for (const key of SCHEDULE_KEYS) {
    const raw = values[key];
    if (raw === undefined || raw === null || raw === "") {
      continue;
    }
    const match = HM_REGEX.exec(String(raw).trim());
    if (!match) {
      throw new Error(`${key} must be a 24h HH:MM time`);
    }
    next[key] = `${match[1].padStart(2, "0")}:${match[2]}`;
  }

  const effectiveTz = tzName ?? values.timezone ?? current.timezone ?? null;
  if (effectiveTz) {
    next.timezone = effectiveTz;
  }

  await conn.execute(
    `UPDATE user_profile SET
      schedule_timezone = ?,
      wake_weekday = ?,
      sleep_weekday = ?,
      wake_weekend = ?,
      sleep_weekend = ?,
      updated_at = ?
     WHERE id = 1`,
    [
      next.timezone ?? null,
      next.wake_weekday ?? null,
      next.sleep_weekday ?? null,
      next.wake_weekend ?? null,
      next.sleep_weekend ?? null,
      nowIso(),
    ],
  );
  return next;
}

export async function missingSchedule(exec?: SqlExecutor): Promise<ScheduleKey[]> {
  const schedule = await getSchedule(exec);
  return SCHEDULE_KEYS.filter((k) => !schedule[k]);
}

function mapFactRow(row: Record<string, unknown>): ProfileFact {
  return {
    key: String(row.key ?? ""),
    text: String(row.text ?? ""),
    until: typeof row.until === "string" ? row.until : null,
    updated_at: String(row.updated_at ?? ""),
  };
}

/**
 * Returns active (non-expired) facts as a key-indexed map, matching backend profile.py.
 */
export async function getFacts(
  exec?: SqlExecutor,
  todayIso?: string,
): Promise<Record<string, ProfileFact>> {
  const conn = await resolveExecutor(exec);
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const res = await conn.execute(
    `SELECT key, text, until, updated_at
     FROM profile_facts
     WHERE until IS NULL OR until >= ?
     ORDER BY key ASC`,
    [today],
  );
  const facts: Record<string, ProfileFact> = {};
  for (const row of res.rows) {
    const fact = mapFactRow(row);
    facts[fact.key] = fact;
  }
  return facts;
}

export async function getAllFacts(exec?: SqlExecutor): Promise<ProfileFact[]> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "SELECT key, text, until, updated_at FROM profile_facts ORDER BY key ASC",
  );
  return res.rows.map(mapFactRow);
}

export async function saveFact(
  rawKey: string,
  rawText: string,
  until?: string | null,
  updatedAt?: string,
  exec?: SqlExecutor,
): Promise<ProfileFact> {
  const conn = await resolveExecutor(exec);
  const key = normalizeFactKey(rawKey);
  const text = rawText.trim().slice(0, MAX_FACT_TEXT);
  if (!key || !text) {
    throw new Error("Fact key and text are required");
  }
  const cleanUntil = until && until.trim() !== "" ? until.trim() : null;
  if (cleanUntil && !ISO_DATE_REGEX.test(cleanUntil)) {
    throw new Error("Fact 'until' must be a YYYY-MM-DD date");
  }

  const existing = await conn.execute(
    "SELECT key FROM profile_facts WHERE key = ?",
    [key],
  );
  if (existing.rows.length === 0) {
    const countRes = await conn.execute("SELECT COUNT(*) AS total FROM profile_facts");
    const total = Number(countRes.rows[0]?.total ?? 0);
    if (total >= MAX_PROFILE_FACTS) {
      throw new Error(
        `Maximum of ${MAX_PROFILE_FACTS} profile facts reached; overwrite an existing key`,
      );
    }
  }

  const ts = updatedAt ?? nowIso();
  await conn.execute(
    `INSERT INTO profile_facts (key, text, until, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       text = excluded.text,
       until = excluded.until,
       updated_at = excluded.updated_at`,
    [key, text, cleanUntil, ts],
  );
  return { key, text, until: cleanUntil, updated_at: ts };
}

export async function deleteFact(
  rawKey: string,
  exec?: SqlExecutor,
): Promise<boolean> {
  const conn = await resolveExecutor(exec);
  const key = normalizeFactKey(rawKey);
  const res = await conn.execute("DELETE FROM profile_facts WHERE key = ?", [key]);
  return res.rowsAffected > 0;
}

export async function clearFacts(exec?: SqlExecutor): Promise<void> {
  const conn = await resolveExecutor(exec);
  await conn.execute("DELETE FROM profile_facts");
}

/**
 * Full-text search over profile facts using FTS5 when compiled in,
 * falling back to case-insensitive LIKE search otherwise.
 */
export async function searchFacts(
  query: string,
  limit = 10,
  exec?: SqlExecutor,
): Promise<ProfileFact[]> {
  const conn = await resolveExecutor(exec);
  const trimmed = query.trim();
  if (!trimmed || limit <= 0) {
    return [];
  }

  if (isFts5Enabled()) {
    const ftsQuery = buildFts5Query(trimmed);
    if (ftsQuery) {
      try {
        const res = await conn.execute(
          `SELECT pf.key, pf.text, pf.until, pf.updated_at
           FROM profile_facts_fts fts
           JOIN profile_facts pf ON pf.key = fts.fact_key
           WHERE profile_facts_fts MATCH ?
           ORDER BY bm25(profile_facts_fts)
           LIMIT ?`,
          [ftsQuery, limit],
        );
        return res.rows.map(mapFactRow);
      } catch {
        // Fall through to LIKE fallback on any FTS5 syntax/runtime issue.
      }
    }
  }

  const pattern = `%${trimmed.toLowerCase()}%`;
  const res = await conn.execute(
    `SELECT key, text, until, updated_at
     FROM profile_facts
     WHERE LOWER(text) LIKE ? OR LOWER(key) LIKE ?
     ORDER BY updated_at DESC
     LIMIT ?`,
    [pattern, pattern, limit],
  );
  return res.rows.map(mapFactRow);
}

export async function getProfile(exec?: SqlExecutor): Promise<UserProfile> {
  const conn = await resolveExecutor(exec);
  await ensureProfileRow(conn);
  const [onboarding, calendar_sync, schedule, facts, rowRes] = await Promise.all([
    getOnboarding(conn),
    getCalendarSync(conn),
    getSchedule(conn),
    getFacts(conn),
    conn.execute("SELECT updated_at FROM user_profile WHERE id = 1"),
  ]);
  return {
    onboarding,
    calendar_sync,
    schedule,
    facts,
    updated_at: toStringOrEmpty(rowRes.rows[0]?.updated_at) || nowIso(),
  };
}
