import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ImportParseError,
  parseImportFile,
  previewImport,
  selectFuturePendingReminders,
} from "./parser.ts";

const here = dirname(fileURLToPath(import.meta.url));
const raw = readFileSync(join(here, "sample.synthetic.json"), "utf8");

// Fixed reference clock so active/expired facts and future/overdue reminders are deterministic.
const fixedNow = new Date("2026-11-30T12:00:00.000Z");

const doc = parseImportFile(raw);
assert.equal(doc.format, "ase3-local-import");
assert.equal(doc.version, 1);
assert.equal(doc.user.email, "synthetic.user@example.invalid");
assert.equal(doc.user.full_name, "Synthetic Test User");
assert.equal(doc.profile.onboarding, "done");
assert.equal(doc.profile.calendar_sync, "skipped");
assert.equal(doc.profile.facts.length, 2);
assert.equal(doc.scheduled_tasks.length, 2);
assert.equal(doc.reminders.length, 3);
assert.ok(doc.chat_summary && doc.chat_summary.summary.includes("morning focus blocks"));

const preview = previewImport(doc, fixedNow);
assert.equal(preview.email, "synthetic.user@example.invalid");
assert.equal(preview.onboarding, "done");
assert.equal(preview.hasSchedule, true);
assert.equal(preview.factsTotal, 2);
assert.equal(preview.factsActive, 1);
assert.equal(preview.factsExpired, 1);
assert.equal(preview.tasksTotal, 2);
assert.equal(preview.tasksActive, 1);
assert.equal(preview.tasksDone, 1);
assert.equal(preview.remindersTotal, 3);
assert.equal(preview.remindersFuturePending, 1);
assert.equal(preview.remindersOmitted, 2);
assert.equal(preview.hasChatSummary, true);

const future = selectFuturePendingReminders(doc, fixedNow);
assert.equal(future.length, 1);
assert.equal(future[0].title, "Upcoming reminder");

// Negative cases
assert.throws(() => parseImportFile(""), ImportParseError);
assert.throws(() => parseImportFile("{not-json"), ImportParseError);
assert.throws(
  () => parseImportFile(JSON.stringify({ format: "wrong", version: 1, user: { email: "a@b.c" } })),
  ImportParseError,
);
assert.throws(
  () => parseImportFile(JSON.stringify({ format: "ase3-local-import", version: 2, user: { email: "a@b.c" } })),
  ImportParseError,
);
assert.throws(
  () => parseImportFile(JSON.stringify({ format: "ase3-local-import", version: 1, user: {} })),
  ImportParseError,
);

console.log("verifyImport: all assertions passed", {
  facts: `${preview.factsActive}/${preview.factsTotal} active`,
  tasks: `${preview.tasksActive} active, ${preview.tasksDone} done`,
  reminders: `${preview.remindersFuturePending} future pending, ${preview.remindersOmitted} omitted`,
});
