import { resolveExecutor } from "../db";
import { nowIso, toBool, toIntBool, toNullableString, toNumber, toStringOrEmpty } from "../helpers";
import type {
  SqlExecutor,
  UserIdentity,
  UserSettings,
  UserSettingsPatch,
} from "../types";

export const DEFAULT_USER_SETTINGS: UserSettings = {
  timezone: "America/Mexico_City",
  work_start_hour: 9,
  work_end_hour: 18,
  proactive_suggestions_enabled: true,
  focus_mode_enabled: false,
  quiet_hours_enabled: false,
  quiet_start_hour: 22,
  quiet_end_hour: 8,
};

async function ensureSettingsRow(conn: SqlExecutor): Promise<void> {
  await conn.execute(
    `INSERT OR IGNORE INTO user_settings (
      id, timezone, work_start_hour, work_end_hour,
      proactive_suggestions_enabled, focus_mode_enabled,
      quiet_hours_enabled, quiet_start_hour, quiet_end_hour, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEFAULT_USER_SETTINGS.timezone,
      DEFAULT_USER_SETTINGS.work_start_hour,
      DEFAULT_USER_SETTINGS.work_end_hour,
      toIntBool(DEFAULT_USER_SETTINGS.proactive_suggestions_enabled),
      toIntBool(DEFAULT_USER_SETTINGS.focus_mode_enabled),
      toIntBool(DEFAULT_USER_SETTINGS.quiet_hours_enabled),
      DEFAULT_USER_SETTINGS.quiet_start_hour,
      DEFAULT_USER_SETTINGS.quiet_end_hour,
      nowIso(),
    ],
  );
}

export async function getSettings(exec?: SqlExecutor): Promise<UserSettings> {
  const conn = await resolveExecutor(exec);
  await ensureSettingsRow(conn);
  const res = await conn.execute(
    `SELECT timezone, work_start_hour, work_end_hour,
            proactive_suggestions_enabled, focus_mode_enabled,
            quiet_hours_enabled, quiet_start_hour, quiet_end_hour
     FROM user_settings WHERE id = 1`,
  );
  const row = res.rows[0];
  if (!row) {
    return { ...DEFAULT_USER_SETTINGS };
  }
  return {
    timezone: toStringOrEmpty(row.timezone) || DEFAULT_USER_SETTINGS.timezone,
    work_start_hour: toNumber(row.work_start_hour, DEFAULT_USER_SETTINGS.work_start_hour),
    work_end_hour: toNumber(row.work_end_hour, DEFAULT_USER_SETTINGS.work_end_hour),
    proactive_suggestions_enabled: toBool(row.proactive_suggestions_enabled),
    focus_mode_enabled: toBool(row.focus_mode_enabled),
    quiet_hours_enabled: toBool(row.quiet_hours_enabled),
    quiet_start_hour: toNumber(row.quiet_start_hour, DEFAULT_USER_SETTINGS.quiet_start_hour),
    quiet_end_hour: toNumber(row.quiet_end_hour, DEFAULT_USER_SETTINGS.quiet_end_hour),
  };
}

export async function updateSettings(
  patch: UserSettingsPatch,
  exec?: SqlExecutor,
): Promise<UserSettings> {
  const conn = await resolveExecutor(exec);
  const current = await getSettings(conn);
  const next: UserSettings = {
    timezone: patch.timezone ?? current.timezone,
    work_start_hour: patch.work_start_hour ?? current.work_start_hour,
    work_end_hour: patch.work_end_hour ?? current.work_end_hour,
    proactive_suggestions_enabled:
      patch.proactive_suggestions_enabled ?? current.proactive_suggestions_enabled,
    focus_mode_enabled: patch.focus_mode_enabled ?? current.focus_mode_enabled,
    quiet_hours_enabled: patch.quiet_hours_enabled ?? current.quiet_hours_enabled,
    quiet_start_hour: patch.quiet_start_hour ?? current.quiet_start_hour,
    quiet_end_hour: patch.quiet_end_hour ?? current.quiet_end_hour,
  };

  await conn.execute(
    `UPDATE user_settings SET
      timezone = ?,
      work_start_hour = ?,
      work_end_hour = ?,
      proactive_suggestions_enabled = ?,
      focus_mode_enabled = ?,
      quiet_hours_enabled = ?,
      quiet_start_hour = ?,
      quiet_end_hour = ?,
      updated_at = ?
     WHERE id = 1`,
    [
      next.timezone,
      next.work_start_hour,
      next.work_end_hour,
      toIntBool(next.proactive_suggestions_enabled),
      toIntBool(next.focus_mode_enabled),
      toIntBool(next.quiet_hours_enabled),
      next.quiet_start_hour,
      next.quiet_end_hour,
      nowIso(),
    ],
  );
  return next;
}

export async function getUserIdentity(exec?: SqlExecutor): Promise<UserIdentity> {
  const conn = await resolveExecutor(exec);
  await ensureSettingsRow(conn);
  const res = await conn.execute(
    "SELECT email, full_name FROM user_settings WHERE id = 1",
  );
  const row = res.rows[0];
  return {
    email: toNullableString(row?.email),
    full_name: toNullableString(row?.full_name),
  };
}

export async function setUserIdentity(
  identity: Partial<UserIdentity>,
  exec?: SqlExecutor,
): Promise<UserIdentity> {
  const conn = await resolveExecutor(exec);
  const current = await getUserIdentity(conn);
  const email = identity.email !== undefined ? identity.email : current.email;
  const full_name =
    identity.full_name !== undefined ? identity.full_name : current.full_name;
  await conn.execute(
    "UPDATE user_settings SET email = ?, full_name = ?, updated_at = ? WHERE id = 1",
    [email, full_name, nowIso()],
  );
  return { email, full_name };
}
