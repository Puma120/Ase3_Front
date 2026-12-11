import type { DB } from "@op-engineering/op-sqlite";

import { runInTransaction } from "../db/db";
import {
  chatSummariesRepo,
  profileRepo,
  remindersRepo,
  settingsRepo,
  tasksRepo,
} from "../db/repositories";
import type { Reminder } from "../db/types";
import {
  type ImportPreview,
  type ParsedImportDocument,
  previewImport,
  selectFuturePendingReminders,
} from "./parser";

export {
  IMPORT_FORMAT,
  IMPORT_VERSION,
  type ImportedChatSummary,
  type ImportedFact,
  type ImportedProfile,
  type ImportedReminder,
  type ImportedTask,
  type ImportedUser,
  ImportParseError,
  type ImportPreview,
  type ParsedImportDocument,
  parseFlexibleDate,
  parseImportFile,
  previewImport,
  selectFuturePendingReminders,
} from "./parser";

export interface ApplyImportOptions {
  db?: DB;
  now?: Date;
}

export interface ApplyImportResult {
  preview: ImportPreview;
  /**
   * Newly persisted future pending reminders.
   * Returned so the notification layer can schedule local device alerts.
   */
  scheduledReminders: Reminder[];
}

/**
 * Applies a validated `ase3-local-import` v1 document atomically inside a
 * single SQLite transaction.
 *
 * Writes:
 * - user_settings (identity + preferences)
 * - user_profile (onboarding status from source, calendar_sync, sleep schedule)
 * - profile_facts (replaces existing facts with imported facts)
 * - scheduled_tasks (upserts imported tasks)
 * - reminders (only pending future reminders; overdue/sent reminders are omitted)
 * - chat_summaries (upserts if present)
 */
export async function applyImport(
  doc: ParsedImportDocument,
  options: ApplyImportOptions = {},
): Promise<ApplyImportResult> {
  const now = options.now ?? new Date();
  const preview = previewImport(doc, now);
  const futureReminders = selectFuturePendingReminders(doc, now);

  const scheduledReminders = await runInTransaction<Reminder[]>(async (tx) => {
    await settingsRepo.setUserIdentity(
      {
        email: doc.user.email,
        full_name: doc.user.full_name,
      },
      tx,
    );
    await settingsRepo.updateSettings(doc.settings, tx);

    await profileRepo.setOnboarding(doc.profile.onboarding, tx);
    await profileRepo.setCalendarSync(doc.profile.calendar_sync, tx);

    const schedule = doc.profile.schedule;
    if (
      schedule.wake_weekday ||
      schedule.sleep_weekday ||
      schedule.wake_weekend ||
      schedule.sleep_weekend ||
      schedule.timezone
    ) {
      await profileRepo.saveSchedule(
        schedule,
        schedule.timezone ?? doc.settings.timezone ?? null,
        tx,
      );
    }

    await profileRepo.clearFacts(tx);
    for (const fact of doc.profile.facts) {
      await profileRepo.saveFact(
        fact.key,
        fact.text,
        fact.until,
        fact.updated_at,
        tx,
      );
    }

    for (const task of doc.scheduled_tasks) {
      await tasksRepo.upsertTask(
        {
          task_id: task.task_id,
          event_id: task.event_id,
          title: task.title,
          notes: task.notes,
          start_at: task.start_at,
          end_at: task.end_at,
          focus: task.focus,
          status: task.status,
          created_at: task.created_at,
        },
        tx,
      );
    }

    const insertedReminders: Reminder[] = [];
    for (const rem of futureReminders) {
      const dup = await tx.execute(
        "SELECT 1 FROM reminders WHERE title = ? AND fire_at = ? AND status = 'pending' LIMIT 1",
        [rem.title, rem.fire_at],
      );
      if (dup.rows.length > 0) continue;
      const created = await remindersRepo.createReminder(
        {
          title: rem.title,
          message: rem.message,
          fire_at: rem.fire_at,
          status: "pending",
          created_at: rem.created_at,
        },
        tx,
      );
      insertedReminders.push(created);
    }

    if (doc.chat_summary) {
      await chatSummariesRepo.upsertChatSummary(
        doc.chat_summary.summary,
        doc.chat_summary.summarized_until,
        doc.chat_summary.updated_at,
        tx,
      );
    }

    return insertedReminders;
  }, options.db);

  return {
    preview,
    scheduledReminders,
  };
}
