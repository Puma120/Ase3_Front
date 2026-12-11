// Run: node --import ./src/local/tools/test/register.mjs src/local/proactive/test/verifyEngine.mjs
// Real migrations and repositories over an in-memory node:sqlite database, fake Notifier.
import assert from "node:assert/strict";

import { eventsRepo, getDb, notificationsRepo, remindersRepo, settingsRepo, tasksRepo } from "../../db/index.ts";
import {
  evaluateNow,
  setNotifier,
  setSoundPreference,
  setTravelProvider,
  syncScheduledNotifications,
} from "../engine.ts";

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);
const iso = (d) => d.toISOString();
const MIN = 60_000;

const shown = [];
const scheduled = [];
let cancelCalls = 0;
setNotifier({
  async show(n) {
    shown.push(n);
  },
  async schedule(n) {
    scheduled.push(n);
    return `os_${n.id}`;
  },
  async cancelAll() {
    cancelCalls += 1;
    scheduled.length = 0;
  },
});
setSoundPreference(() => false);

const db = await getDb();
async function reset() {
  for (const t of ["events", "scheduled_tasks", "reminders", "notifications", "user_settings"]) {
    await db.execute(`DELETE FROM ${t}`);
  }
  shown.length = 0;
  scheduled.length = 0;
  setTravelProvider(null);
}
const stored = async () => notificationsRepo.listNotifications({ limit: 100 });
const ev = (id, start, mins = 60, extra = {}) =>
  eventsRepo.upsertEvent({ id, summary: "Dentista", start_at: iso(start), end_at: iso(new Date(+start + mins * MIN)), ...extra });
const task = (id, end, extra = {}) =>
  tasksRepo.upsertTask({ task_id: id, title: `Tarea ${id}`, start_at: iso(new Date(+end - 30 * MIN)), end_at: iso(end), ...extra });

// 1) quiet hours: alerts are stored but not shown; user reminders are reconciled, never shown again
await reset();
await settingsRepo.updateSettings({ quiet_hours_enabled: true, quiet_start_hour: 22, quiet_end_hour: 8, work_start_hour: 9 });
let now = local(2026, 12, 7, 23, 0);
await ev("e1", local(2026, 12, 7, 23, 5));
await task("t1", local(2026, 12, 7, 22, 30));
let rem = await remindersRepo.createReminder({ title: "Salud", message: "Pastilla", fire_at: iso(local(2026, 12, 7, 22, 50)) });
let n = await evaluateNow(now);
assert.equal(n, 0);
assert.equal(shown.length, 0);
let rows = await stored();
const byKind = Object.fromEntries(rows.map((r) => [r.kind, r]));
assert.equal(byKind.soon.delivery_status, "quiet");
assert.equal(byKind.task_overdue.delivery_status, "quiet");
assert.equal(byKind.reminder.dedupe_key, `reminder:${rem.id}`);
assert.equal(byKind.reminder.title, "Salud");
assert.equal(byKind.reminder.body, "Pastilla");
assert.equal((await remindersRepo.getReminder(rem.id)).status, "sent");
assert.equal((await remindersRepo.listPendingReminders()).length, 0);

// 2) dedupe: second evaluation neither stores nor shows again; briefing included
await reset();
await settingsRepo.updateSettings({ work_start_hour: 9 });
now = local(2026, 12, 7, 10, 0);
await ev("e1", local(2026, 12, 7, 10, 5));
n = await evaluateNow(now);
assert.equal(n, 2); // soon + briefing
assert.deepEqual(shown.map((s) => s.id).sort(), ["briefing:2026-12-07", `soon:e1:${iso(local(2026, 12, 7, 10, 5))}`].sort());
assert.equal(shown.every((s) => s.sound === false), true);
assert.equal(await evaluateNow(now), 0);
assert.equal(await evaluateNow(new Date(+now + MIN)), 0);
assert.equal(shown.length, 2);
assert.equal((await stored()).length, 2);
assert.ok((await stored()).every((r) => r.delivery_status === "sent"));

// 3) due reminder outside quiet hours is also only reconciled (the OS already showed it)
await reset();
rem = await remindersRepo.createReminder({ title: "", message: "Agua", fire_at: iso(local(2026, 12, 7, 12, 0)) });
const future = await remindersRepo.createReminder({ title: "Luego", message: "Mas tarde", fire_at: iso(local(2026, 12, 7, 18, 0)) });
n = await evaluateNow(local(2026, 12, 7, 12, 1));
assert.equal(n, 0);
assert.equal(shown.length, 0);
rows = await stored();
assert.equal(rows.length, 1);
assert.equal(rows[0].title, "Recordatorio");
assert.equal((await remindersRepo.getReminder(future.id)).status, "pending");
await evaluateNow(local(2026, 12, 7, 12, 2));
assert.equal((await stored()).length, 1);

// 4) subtasks (parent_task_id) never produce overdue alerts nor count in the briefing
await reset();
await settingsRepo.updateSettings({ work_start_hour: 9 });
now = local(2026, 12, 7, 10, 0);
await task("p1", local(2026, 12, 7, 18, 0));
await task("c1", local(2026, 12, 7, 8, 0), { parent_task_id: "p1" });
await task("c2", local(2026, 12, 7, 9, 0), { parent_task_id: "p1" });
n = await evaluateNow(now);
rows = await stored();
assert.equal(rows.filter((r) => r.kind === "task_overdue").length, 0);
assert.equal(n, 1);
assert.equal(rows[0].kind, "briefing");
assert.equal(rows[0].body, "Hoy tienes 1 tarea pendiente.");
await task("r1", local(2026, 12, 7, 9, 30)); // root task overdue
await evaluateNow(now);
rows = await stored();
const over = rows.filter((r) => r.kind === "task_overdue");
assert.equal(over.length, 1);
assert.equal(over[0].data.task_id, "r1");
assert.match(over[0].body, /Tarea r1/);

// 5) sync: reminders + soon + root-task end + briefing; respects quiet hours except reminders
await reset();
await settingsRepo.updateSettings({ work_start_hour: 9 });
now = local(2026, 12, 7, 20, 0);
const r1 = await remindersRepo.createReminder({ title: "Salud", message: "Pastilla", fire_at: iso(local(2026, 12, 7, 21, 0)) });
await remindersRepo.createReminder({ title: "Pasado", message: "Ya paso", fire_at: iso(local(2026, 12, 7, 19, 0)) });
await ev("e2", local(2026, 12, 8, 14, 0));
await ev("far", local(2026, 12, 12, 14, 0)); // beyond 48 h
await task("p2", local(2026, 12, 8, 17, 0));
await task("sub", local(2026, 12, 8, 16, 0), { parent_task_id: "p2" });
const before = cancelCalls;
const count = await syncScheduledNotifications(now);
assert.equal(cancelCalls, before + 1);
const ids = scheduled.map((s) => s.id).sort();
const soonId = `soon:e2:${iso(local(2026, 12, 8, 14, 0))}`;
const overdueId = `task_overdue:p2:${iso(local(2026, 12, 8, 17, 0))}:2026-12-08`;
assert.deepEqual(ids, [`reminder:${r1.id}`, soonId, overdueId, "briefing:2026-12-08"].sort());
assert.equal(count, 4);
const byId = Object.fromEntries(scheduled.map((s) => [s.id, s]));
assert.equal(+byId[soonId].fireAt, +local(2026, 12, 8, 13, 50));
assert.equal(byId[soonId].body, "«Dentista» empieza en 10 min (14:00).");
assert.equal(+byId["briefing:2026-12-08"].fireAt, +local(2026, 12, 8, 9, 0));
assert.equal(+byId[overdueId].fireAt, +local(2026, 12, 8, 17, 0));
assert.equal(+byId[`reminder:${r1.id}`].fireAt, +local(2026, 12, 7, 21, 0));
assert.equal((await remindersRepo.getReminder(r1.id)).local_notification_id, `os_reminder:${r1.id}`);
// sync twice: cancels first, no duplicates
await syncScheduledNotifications(now);
assert.equal(scheduled.length, 4);

// quiet hours 13-15: the soon alert (13:50) is skipped; reminders keep being scheduled even inside them
await settingsRepo.updateSettings({ quiet_hours_enabled: true, quiet_start_hour: 13, quiet_end_hour: 15 });
const r2 = await remindersRepo.createReminder({ title: "Siesta", message: "Despierta", fire_at: iso(local(2026, 12, 8, 14, 0)) });
await syncScheduledNotifications(now);
const ids2 = scheduled.map((s) => s.id);
assert.equal(ids2.includes(soonId), false);
assert.equal(ids2.includes(`reminder:${r2.id}`), true);
assert.equal(ids2.includes(`reminder:${r1.id}`), true);
assert.equal(ids2.includes("briefing:2026-12-08"), true);
assert.equal(ids2.includes(overdueId), true);

// 6) travel provider: without it only soon; with it departure alerts; failures fall back to soon
await reset();
await settingsRepo.updateSettings({ work_start_hour: 20 }); // keep the briefing out of the way
now = local(2026, 12, 7, 15, 12);
await ev("w1", local(2026, 12, 7, 16, 0), 60, { location: "Oficina" });
n = await evaluateNow(now);
assert.equal(n, 0);
assert.equal((await stored()).filter((r) => ["prepare", "leave", "late"].includes(r.kind)).length, 0);
let asked = 0;
setTravelProvider(async (e) => {
  asked += 1;
  assert.equal(e.id, "w1");
  assert.equal(e.location, "Oficina");
  return 1800;
});
n = await evaluateNow(now);
assert.equal(n, 1);
assert.ok(asked >= 1);
assert.equal(shown[0].title, "Prepárate para salir");
assert.match(shown[0].id, /^departure:w1:.*:prepare$/);
assert.equal(await evaluateNow(now), 0); // deduped
n = await evaluateNow(local(2026, 12, 7, 15, 26)); // leave window
assert.equal(n, 1);
assert.equal(shown[1].title, "Ya deberías salir");
// provider returning null -> soon at 15:52
setTravelProvider(async () => null);
await evaluateNow(local(2026, 12, 7, 15, 52));
assert.equal(shown.at(-1).title, "Tu evento está por empezar");
// provider throwing -> falls back to soon without failing
await reset();
await settingsRepo.updateSettings({ work_start_hour: 20 });
await ev("w2", local(2026, 12, 7, 16, 0), 60, { location: "Oficina" });
setTravelProvider(async () => {
  throw new Error("offline");
});
n = await evaluateNow(local(2026, 12, 7, 15, 52));
assert.equal(n, 1);
assert.equal(shown[0].title, "Tu evento está por empezar");
// events without location never ask the provider
await reset();
await settingsRepo.updateSettings({ work_start_hour: 20 });
let asked2 = 0;
setTravelProvider(async () => {
  asked2 += 1;
  return 1800;
});
await ev("w3", local(2026, 12, 7, 16, 0));
await evaluateNow(local(2026, 12, 7, 15, 12));
assert.equal(asked2, 0);

// 7) proactive suggestions disabled: no alerts, reminders still reconciled
await reset();
await settingsRepo.updateSettings({ proactive_suggestions_enabled: false });
await ev("z1", local(2026, 12, 7, 10, 5));
await remindersRepo.createReminder({ title: "R", message: "m", fire_at: iso(local(2026, 12, 7, 9, 0)) });
n = await evaluateNow(local(2026, 12, 7, 10, 0));
assert.equal(n, 0);
rows = await stored();
assert.deepEqual(rows.map((r) => r.kind), ["reminder"]);

console.log("verifyEngine: all assertions passed");
process.exit(0);
