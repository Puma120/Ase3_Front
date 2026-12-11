// Run: TZ=America/Mexico_City node src/local/proactive/test/verifyRules.mjs
// Pure rules, exercised under several time zones (process.env.TZ is switched at runtime).
import assert from "node:assert/strict";

import {
  briefingAlert,
  departureAlerts,
  inQuietHours,
  overdueTaskAlert,
  soonAlert,
} from "../rules.ts";

const MIN = 60_000;

// quiet hours: same-day range, midnight crossing, start == end
assert.equal(inQuietHours(10, 9, 17), true);
assert.equal(inQuietHours(17, 9, 17), false);
assert.equal(inQuietHours(8, 9, 17), false);
assert.equal(inQuietHours(23, 22, 8), true);
assert.equal(inQuietHours(3, 22, 8), true);
assert.equal(inQuietHours(8, 22, 8), false);
assert.equal(inQuietHours(12, 22, 8), false);
assert.equal(inQuietHours(5, 5, 5), false);

for (const tz of ["America/Mexico_City", "Europe/Madrid", "Asia/Tokyo", "UTC"]) {
  process.env.TZ = tz;
  const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);
  const ev = (id, start, extra = {}) => ({ id, summary: "Dentista", start: start.toISOString(), ...extra });

  // soon: only within [start-10min, start), not all_day, not past
  const start = local(2026, 12, 7, 15, 0);
  const e = ev("e1", start);
  assert.equal(soonAlert(e, new Date(+start - 11 * MIN)), null, tz);
  let a = soonAlert(e, new Date(+start - 10 * MIN));
  assert.equal(a.kind, "soon");
  assert.equal(a.title, "Tu evento está por empezar");
  assert.equal(a.body, "«Dentista» empieza en 10 min (15:00).", tz);
  assert.equal(a.dedupe_key, `soon:e1:${e.start}`);
  assert.equal(soonAlert(e, new Date(+start - 30_000)).body, "«Dentista» empieza en 1 min (15:00).");
  assert.equal(soonAlert(e, start), null);
  assert.equal(soonAlert(e, new Date(+start + MIN)), null);
  assert.equal(soonAlert({ ...e, all_day: true }, new Date(+start - 5 * MIN)), null);

  // briefing: window [work, work+3), once per local date, text and counts
  const evs = [ev("a", local(2026, 12, 7, 10, 30)), ev("b", local(2026, 12, 7, 12, 0)), ev("c", local(2026, 12, 7, 0, 0), { all_day: true })];
  const tasks = [{ task_id: "t1", title: "Informe", end: local(2026, 12, 7, 18, 0).toISOString() }];
  assert.equal(briefingAlert(evs, tasks, local(2026, 12, 7, 8, 59), 9), null);
  assert.equal(briefingAlert(evs, tasks, local(2026, 12, 7, 12, 0), 9), null);
  a = briefingAlert(evs, tasks, local(2026, 12, 7, 11, 59), 9);
  assert.equal(a.kind, "briefing");
  assert.equal(a.title, "Tu día de hoy");
  assert.equal(a.body, "Hoy tienes 2 eventos (el primero: «Dentista» a las 10:30) y 1 tarea pendiente.", tz);
  assert.equal(a.dedupe_key, "briefing:2026-12-07", tz);
  assert.equal(briefingAlert(evs, tasks, local(2026, 12, 7, 9, 0), 9).dedupe_key, "briefing:2026-12-07");
  assert.equal(briefingAlert(evs, tasks, local(2026, 12, 8, 9, 0), 9).dedupe_key, "briefing:2026-12-08");
  a = briefingAlert([evs[0]], [{ ...tasks[0] }, { ...tasks[0], task_id: "t2" }], local(2026, 12, 7, 9, 0), 9);
  assert.equal(a.body, "Hoy tienes 1 evento (el primero: «Dentista» a las 10:30) y 2 tareas pendientes.");
  assert.equal(briefingAlert([evs[2]], [], local(2026, 12, 7, 9, 0), 9), null); // only all-day, no tasks
  assert.equal(briefingAlert([], [], local(2026, 12, 7, 9, 0), 9), null);
  assert.equal(briefingAlert([], tasks, local(2026, 12, 7, 9, 0), 9).body, "Hoy tienes 1 tarea pendiente.");

  // overdue: same day vs other day, dedupe carries task, end and local date
  const task = { task_id: "t1", title: "Informe", end: local(2026, 12, 7, 18, 5).toISOString() };
  a = overdueTaskAlert(task, local(2026, 12, 7, 19, 0));
  assert.equal(a.kind, "task_overdue");
  assert.equal(a.title, "Tarea sin terminar");
  assert.equal(
    a.body,
    "«Informe» debía terminar hoy a las 18:05 y sigue pendiente. ¿La reagendamos? Abre el chat y dime para cuándo.",
    tz,
  );
  assert.equal(a.dedupe_key, `task_overdue:t1:${task.end}:2026-12-07`, tz);
  assert.deepEqual(a.data, { task_id: "t1", action: "reschedule" });
  a = overdueTaskAlert(task, local(2026, 12, 9, 9, 0));
  assert.match(a.body, /debía terminar 07\/12 a las 18:05 y sigue pendiente/, tz);
  assert.equal(a.dedupe_key, `task_overdue:t1:${task.end}:2026-12-09`);

  // departure: prepare / leave / late (travel 30 min, buffer 5, prepare lead 15)
  const dstart = local(2026, 12, 7, 16, 0);
  const d = ev("d1", dstart, { location: "Oficina" });
  const T = 30 * 60; // seconds
  const leaveAt = +dstart - 35 * MIN; // 15:25
  const base = `departure:d1:${d.start}`;
  assert.deepEqual(departureAlerts(d, new Date(leaveAt - 16 * MIN), T), []); // before prepare window
  a = departureAlerts(d, new Date(leaveAt - 15 * MIN), T);
  assert.equal(a.length, 1);
  assert.equal(a[0].kind, "prepare");
  assert.equal(a[0].title, "Prepárate para salir");
  assert.equal(a[0].body, "Para «Dentista» a las 16:00 en Oficina, la ruta marca 30 min. Prepárate y sal a las 15:25.", tz);
  assert.equal(a[0].dedupe_key, `${base}:prepare`);
  assert.equal(a[0].data.event_id, "d1");
  assert.equal(a[0].data.leave_at, new Date(leaveAt).toISOString());
  a = departureAlerts(d, new Date(leaveAt), T);
  assert.equal(a[0].kind, "leave");
  assert.equal(a[0].title, "Ya deberías salir");
  assert.equal(a[0].body, "Para llegar a Oficina a las 16:00 el trayecto son 30 min. Sal ahora.");
  assert.equal(a[0].dedupe_key, `${base}:leave`);
  // buffer 15 min -> leave 15:15, late from 15:25 with 35 min left: still arrives
  a = departureAlerts(d, new Date(+dstart - 35 * MIN), T, 15 * MIN, 15 * MIN);
  assert.equal(a[0].kind, "late");
  assert.equal(a[0].title, "Vas tarde");
  assert.equal(a[0].body, "Se hace tarde para «Dentista». Si sales ya llegas en 30 min y te quedan 35.");
  assert.equal(a[0].dedupe_key, `${base}:late`);
  // default buffer, 15:35: 25 min left < 30 travel -> 5 min late
  a = departureAlerts(d, new Date(leaveAt + 10 * MIN), T);
  assert.equal(a[0].body, "Si sales ahora llegas a Oficina unos 5 min tarde (trayecto 30 min, faltan 25).");
  // 15:50: 10 min left, travel 30 -> 20 min late
  a = departureAlerts(d, new Date(+dstart - 10 * MIN), T);
  assert.equal(a[0].body, "Si sales ahora llegas a Oficina unos 20 min tarde (trayecto 30 min, faltan 10).");
  assert.deepEqual(departureAlerts(d, dstart, T), []); // already started
  assert.deepEqual(departureAlerts(d, new Date(leaveAt), 90), []); // < 2 min: already there
  assert.deepEqual(departureAlerts({ ...d, all_day: true }, new Date(leaveAt), T), []);
  // custom lead and buffer
  a = departureAlerts(d, new Date(+dstart - 61 * MIN), T, 30 * MIN, 0); // leave 15:30, prepare 15:00
  assert.equal(a.length, 0);
  a = departureAlerts(d, new Date(+dstart - 45 * MIN), T, 30 * MIN, 0);
  assert.equal(a[0].kind, "prepare");
  // no location -> "el lugar"
  a = departureAlerts(ev("d2", dstart), new Date(leaveAt), T);
  assert.match(a[0].body, /Para llegar a el lugar a las 16:00/);
}

console.log("verifyRules: all assertions passed");
