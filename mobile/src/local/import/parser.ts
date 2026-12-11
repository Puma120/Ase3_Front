import type {
  CalendarSyncStatus,
  OnboardingStatus,
  ScheduledTaskStatus,
  SleepSchedule,
  UserSettingsPatch,
} from "../db/types";

export const IMPORT_FORMAT = "ase3-local-import" as const;
export const IMPORT_VERSION = 1 as const;

export class ImportParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportParseError";
  }
}

export interface ImportedUser {
  email: string;
  full_name: string | null;
  created_at: string | null;
}

export interface ImportedFact {
  key: string;
  text: string;
  until: string | null;
  updated_at: string;
}

export interface ImportedProfile {
  onboarding: OnboardingStatus;
  calendar_sync: CalendarSyncStatus | null;
  schedule: SleepSchedule;
  facts: ImportedFact[];
}

export interface ImportedTask {
  task_id: string;
  event_id: string | null;
  title: string;
  notes: string;
  start_at: string;
  end_at: string;
  focus: boolean;
  status: ScheduledTaskStatus;
  created_at: string;
}

export interface ImportedReminder {
  title: string;
  message: string;
  fire_at: string;
  status: "pending" | "sent" | "failed" | "cancelled";
  created_at: string;
}

export interface ImportedChatSummary {
  summary: string;
  summarized_until: string | null;
  updated_at: string;
}

export interface ParsedImportDocument {
  format: typeof IMPORT_FORMAT;
  version: typeof IMPORT_VERSION;
  user: ImportedUser;
  settings: UserSettingsPatch;
  profile: ImportedProfile;
  scheduled_tasks: ImportedTask[];
  reminders: ImportedReminder[];
  chat_summary: ImportedChatSummary | null;
}

export interface ImportPreview {
  email: string;
  fullName: string | null;
  onboarding: OnboardingStatus;
  calendarSync: CalendarSyncStatus | null;
  hasSchedule: boolean;
  factsTotal: number;
  factsActive: number;
  factsExpired: number;
  tasksTotal: number;
  tasksActive: number;
  tasksDone: number;
  remindersTotal: number;
  remindersFuturePending: number;
  remindersOmitted: number;
  hasChatSummary: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses either an ISO-8601 string or MongoDB Extended JSON `{ "$date": ... }`
 * into a normalized UTC ISO-8601 string.
 */
export function parseFlexibleDate(value: unknown, fieldPath: string): string {
  let raw: unknown = value;
  if (isRecord(raw) && "$date" in raw) {
    raw = raw.$date;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  }
  throw new ImportParseError(`Invalid date value at '${fieldPath}'`);
}

function parseOptionalDate(value: unknown, fieldPath: string): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return parseFlexibleDate(value, fieldPath);
}

function parseOptionalInt(
  value: unknown,
  fieldPath: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ImportParseError(
      `Field '${fieldPath}' must be an integer between ${min} and ${max}`,
    );
  }
  return value;
}

function parseOptionalBool(value: unknown, fieldPath: string): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new ImportParseError(`Field '${fieldPath}' must be a boolean`);
  }
  return value;
}

function parseOnboardingStatus(value: unknown): OnboardingStatus {
  if (value === "done" || value === "skipped" || value === "pending") {
    return value;
  }
  return "pending";
}

function parseCalendarSyncStatus(value: unknown): CalendarSyncStatus | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (
    value === "none" ||
    value === "pending" ||
    value === "done" ||
    value === "skipped"
  ) {
    return value;
  }
  throw new ImportParseError(
    `Invalid calendar_sync status '${String(value)}' in profile`,
  );
}

function parseTaskStatus(value: unknown): ScheduledTaskStatus {
  if (value === "done" || value === "gone" || value === "active") {
    return value;
  }
  return "active";
}

function parseReminderStatus(
  value: unknown,
): "pending" | "sent" | "failed" | "cancelled" {
  if (
    value === "pending" ||
    value === "sent" ||
    value === "failed" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "pending";
}

function parseSettings(raw: unknown): UserSettingsPatch {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (!isRecord(raw)) {
    throw new ImportParseError("Field 'settings' must be an object");
  }
  const patch: UserSettingsPatch = {};
  if (typeof raw.timezone === "string" && raw.timezone.trim() !== "") {
    patch.timezone = raw.timezone.trim();
  }
  const workStart = parseOptionalInt(raw.work_start_hour, "settings.work_start_hour", 0, 23);
  if (workStart !== undefined) patch.work_start_hour = workStart;
  const workEnd = parseOptionalInt(raw.work_end_hour, "settings.work_end_hour", 1, 24);
  if (workEnd !== undefined) patch.work_end_hour = workEnd;
  const quietStart = parseOptionalInt(raw.quiet_start_hour, "settings.quiet_start_hour", 0, 23);
  if (quietStart !== undefined) patch.quiet_start_hour = quietStart;
  const quietEnd = parseOptionalInt(raw.quiet_end_hour, "settings.quiet_end_hour", 0, 23);
  if (quietEnd !== undefined) patch.quiet_end_hour = quietEnd;

  const proactive = parseOptionalBool(
    raw.proactive_suggestions_enabled,
    "settings.proactive_suggestions_enabled",
  );
  if (proactive !== undefined) patch.proactive_suggestions_enabled = proactive;

  const focus = parseOptionalBool(raw.focus_mode_enabled, "settings.focus_mode_enabled");
  if (focus !== undefined) patch.focus_mode_enabled = focus;

  const quiet = parseOptionalBool(raw.quiet_hours_enabled, "settings.quiet_hours_enabled");
  if (quiet !== undefined) patch.quiet_hours_enabled = quiet;

  return patch;
}

function parseProfile(raw: unknown): ImportedProfile {
  if (raw === undefined || raw === null) {
    return {
      onboarding: "pending",
      calendar_sync: null,
      schedule: {},
      facts: [],
    };
  }
  if (!isRecord(raw)) {
    throw new ImportParseError("Field 'profile' must be an object");
  }

  const schedule: SleepSchedule = {};
  if (raw.schedule !== undefined && raw.schedule !== null) {
    if (!isRecord(raw.schedule)) {
      throw new ImportParseError("Field 'profile.schedule' must be an object");
    }
    for (const k of [
      "timezone",
      "wake_weekday",
      "sleep_weekday",
      "wake_weekend",
      "sleep_weekend",
    ] as const) {
      const val = raw.schedule[k];
      if (typeof val === "string" && val.trim() !== "") {
        schedule[k] = val.trim();
      }
    }
  }

  const facts: ImportedFact[] = [];
  if (raw.facts !== undefined && raw.facts !== null) {
    if (!isRecord(raw.facts)) {
      throw new ImportParseError("Field 'profile.facts' must be an object");
    }
    const fallbackNow = new Date().toISOString();
    for (const [key, entry] of Object.entries(raw.facts)) {
      if (!isRecord(entry) || typeof entry.text !== "string" || entry.text.trim() === "") {
        throw new ImportParseError(`Invalid fact entry at 'profile.facts.${key}'`);
      }
      const until =
        typeof entry.until === "string" && entry.until.trim() !== ""
          ? entry.until.trim()
          : null;
      const updatedAt =
        parseOptionalDate(entry.updated_at, `profile.facts.${key}.updated_at`) ??
        fallbackNow;
      facts.push({
        key,
        text: entry.text.trim(),
        until,
        updated_at: updatedAt,
      });
    }
  }

  return {
    onboarding: parseOnboardingStatus(raw.onboarding),
    calendar_sync: parseCalendarSyncStatus(raw.calendar_sync),
    schedule,
    facts,
  };
}

function parseTasks(raw: unknown): ImportedTask[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ImportParseError("Field 'scheduled_tasks' must be an array");
  }
  const fallbackNow = new Date().toISOString();
  return raw.map((item, idx) => {
    if (!isRecord(item)) {
      throw new ImportParseError(`Task at 'scheduled_tasks[${idx}]' must be an object`);
    }
    if (typeof item.task_id !== "string" || item.task_id.trim() === "") {
      throw new ImportParseError(`Missing 'task_id' at 'scheduled_tasks[${idx}]'`);
    }
    if (typeof item.title !== "string" || item.title.trim() === "") {
      throw new ImportParseError(`Missing 'title' at 'scheduled_tasks[${idx}]'`);
    }
    const startAt = parseFlexibleDate(item.start, `scheduled_tasks[${idx}].start`);
    const endAt = parseFlexibleDate(item.end, `scheduled_tasks[${idx}].end`);
    const createdAt =
      parseOptionalDate(item.created_at, `scheduled_tasks[${idx}].created_at`) ??
      fallbackNow;

    return {
      task_id: item.task_id.trim(),
      event_id:
        typeof item.event_id === "string" && item.event_id.trim() !== ""
          ? item.event_id.trim()
          : null,
      title: item.title.trim(),
      notes: typeof item.notes === "string" ? item.notes : "",
      start_at: startAt,
      end_at: endAt,
      focus: Boolean(item.focus),
      status: parseTaskStatus(item.status),
      created_at: createdAt,
    };
  });
}

function parseReminders(raw: unknown): ImportedReminder[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ImportParseError("Field 'reminders' must be an array");
  }
  const fallbackNow = new Date().toISOString();
  return raw.map((item, idx) => {
    if (!isRecord(item)) {
      throw new ImportParseError(`Reminder at 'reminders[${idx}]' must be an object`);
    }
    const title =
      typeof item.title === "string" && item.title.trim() !== ""
        ? item.title.trim()
        : "Recordatorio";
    if (typeof item.message !== "string" || item.message.trim() === "") {
      throw new ImportParseError(`Missing 'message' at 'reminders[${idx}]'`);
    }
    const fireAt = parseFlexibleDate(item.fire_at, `reminders[${idx}].fire_at`);
    const createdAt =
      parseOptionalDate(item.created_at, `reminders[${idx}].created_at`) ??
      fallbackNow;

    return {
      title,
      message: item.message.trim(),
      fire_at: fireAt,
      status: parseReminderStatus(item.status),
      created_at: createdAt,
    };
  });
}

function parseChatSummary(raw: unknown): ImportedChatSummary | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (!isRecord(raw)) {
    throw new ImportParseError("Field 'chat_summary' must be an object");
  }
  if (typeof raw.summary !== "string" || raw.summary.trim() === "") {
    return null;
  }
  return {
    summary: raw.summary.trim(),
    summarized_until: parseOptionalDate(
      raw.summarized_until,
      "chat_summary.summarized_until",
    ),
    updated_at:
      parseOptionalDate(raw.updated_at, "chat_summary.updated_at") ??
      new Date().toISOString(),
  };
}

/**
 * Parses and validates an `ase3-local-import` v1 JSON payload.
 * Throws `ImportParseError` with an actionable message on any format violation.
 */
export function parseImportFile(text: string): ParsedImportDocument {
  if (typeof text !== "string" || text.trim() === "") {
    throw new ImportParseError("Import file is empty");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ImportParseError(`Invalid JSON syntax: ${detail}`);
  }

  if (!isRecord(raw)) {
    throw new ImportParseError("Import root must be a JSON object");
  }

  if (raw.format !== IMPORT_FORMAT) {
    throw new ImportParseError(
      `Unsupported import format '${String(raw.format ?? "")}'; expected '${IMPORT_FORMAT}'`,
    );
  }

  if (raw.version !== IMPORT_VERSION) {
    throw new ImportParseError(
      `Unsupported import version '${String(raw.version ?? "")}'; expected ${IMPORT_VERSION}`,
    );
  }

  if (!isRecord(raw.user) || typeof raw.user.email !== "string" || raw.user.email.trim() === "") {
    throw new ImportParseError("Missing required 'user.email' field");
  }

  const user: ImportedUser = {
    email: raw.user.email.trim(),
    full_name:
      typeof raw.user.full_name === "string" && raw.user.full_name.trim() !== ""
        ? raw.user.full_name.trim()
        : null,
    created_at: parseOptionalDate(raw.user.created_at, "user.created_at"),
  };

  return {
    format: IMPORT_FORMAT,
    version: IMPORT_VERSION,
    user,
    settings: parseSettings(raw.settings),
    profile: parseProfile(raw.profile),
    scheduled_tasks: parseTasks(raw.scheduled_tasks),
    reminders: parseReminders(raw.reminders),
    chat_summary: parseChatSummary(raw.chat_summary),
  };
}

/**
 * Selects only pending reminders scheduled strictly in the future relative to `now`.
 */
export function selectFuturePendingReminders(
  doc: ParsedImportDocument,
  now = new Date(),
): ImportedReminder[] {
  const nowMs = now.getTime();
  return doc.reminders.filter(
    (r) => r.status === "pending" && new Date(r.fire_at).getTime() > nowMs,
  );
}

/**
 * Builds a summary preview before the user confirms applying the import.
 */
export function previewImport(
  doc: ParsedImportDocument,
  now = new Date(),
): ImportPreview {
  const todayIso = now.toISOString().slice(0, 10);
  let factsActive = 0;
  let factsExpired = 0;
  for (const fact of doc.profile.facts) {
    if (!fact.until || fact.until >= todayIso) {
      factsActive += 1;
    } else {
      factsExpired += 1;
    }
  }

  let tasksActive = 0;
  let tasksDone = 0;
  for (const task of doc.scheduled_tasks) {
    if (task.status === "active") tasksActive += 1;
    else if (task.status === "done") tasksDone += 1;
  }

  const futurePending = selectFuturePendingReminders(doc, now);
  const schedule = doc.profile.schedule;
  const hasSchedule = Boolean(
    schedule.wake_weekday ||
      schedule.sleep_weekday ||
      schedule.wake_weekend ||
      schedule.sleep_weekend,
  );

  return {
    email: doc.user.email,
    fullName: doc.user.full_name,
    onboarding: doc.profile.onboarding,
    calendarSync: doc.profile.calendar_sync,
    hasSchedule,
    factsTotal: doc.profile.facts.length,
    factsActive,
    factsExpired,
    tasksTotal: doc.scheduled_tasks.length,
    tasksActive,
    tasksDone,
    remindersTotal: doc.reminders.length,
    remindersFuturePending: futurePending.length,
    remindersOmitted: doc.reminders.length - futurePending.length,
    hasChatSummary: doc.chat_summary !== null,
  };
}
