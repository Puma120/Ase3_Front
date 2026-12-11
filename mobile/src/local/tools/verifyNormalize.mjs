// Run: TZ=America/Mexico_City node src/local/tools/verifyNormalize.mjs (also under other TZ values).
import assert from "node:assert/strict";

import {
  extractClock,
  extractDayOffset,
  extractUntil,
  extractWeekdays,
  fold,
  isoWithOffset,
  normalizeToolArgs,
} from "./normalize.ts";

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);
const now = local(2026, 11, 30, 10, 0); // Monday 10:00
const at = (iso) => new Date(iso).getTime();

assert.equal(fold("Miércoles MAÑANA"), "miercoles manana");

// weekdays
assert.deepEqual(extractWeekdays("todos los lunes y miércoles de 7 a 8 pm"), ["MO", "WE"]);
assert.deepEqual(extractWeekdays("de lunes a viernes a las 9"), ["MO", "TU", "WE", "TH", "FR"]);
assert.deepEqual(extractWeekdays("entre semana"), ["MO", "TU", "WE", "TH", "FR"]);
assert.deepEqual(extractWeekdays("los fines de semana"), ["SA", "SU"]);
assert.deepEqual(extractWeekdays("hola"), []);

// until
assert.equal(extractUntil("hasta el 2026-12-30", now), "2026-12-30");
assert.equal(extractUntil("hasta el 30 de diciembre", now), "2026-12-30");
assert.equal(extractUntil("hasta el 15 de marzo", now), "2027-03-15"); // already past this year
assert.equal(extractUntil("hasta el 15 de marzo de 2028", now), "2028-03-15");
assert.equal(extractUntil("todos los lunes", now), null);

// clock
assert.deepEqual(extractClock("a las 6:30 am"), { hour: 6, minute: 30, ambiguous: false });
assert.deepEqual(extractClock("hoy a las 6 de la tarde"), { hour: 18, minute: 0, ambiguous: false });
assert.deepEqual(extractClock("a las 7 de la manana"), { hour: 7, minute: 0, ambiguous: false });
assert.deepEqual(extractClock("a las 12 de la noche"), { hour: 0, minute: 0, ambiguous: false });
assert.deepEqual(extractClock("a las 9 pm"), { hour: 21, minute: 0, ambiguous: false });
assert.deepEqual(extractClock("a las 18:45"), { hour: 18, minute: 45, ambiguous: false });
assert.deepEqual(extractClock("a las 5:00 de la tarde"), { hour: 17, minute: 0, ambiguous: false });
assert.deepEqual(extractClock("recuerdame a las 6:30 de la tarde llamar a mi mama"), { hour: 18, minute: 30, ambiguous: false });
assert.deepEqual(extractClock("a las 5:30 de la manana"), { hour: 5, minute: 30, ambiguous: false });
assert.deepEqual(extractClock("a las 5:30 pm"), { hour: 17, minute: 30, ambiguous: false });
assert.equal(extractClock("a las 5").ambiguous, true);
assert.equal(extractClock("a las 6 y a las 7"), null); // two different times: do not guess
assert.equal(extractClock("sin hora"), null);

// day offset: "manana" = tomorrow unless it means morning
assert.equal(extractDayOffset("hoy a las 6"), 0);
assert.equal(extractDayOffset("avisame manana a las 9"), 1);
assert.equal(extractDayOffset("pasado manana"), 2);
assert.equal(extractDayOffset("a las 7 de la manana"), null);
assert.equal(extractDayOffset("hueco libre manana en la manana"), 1);

// --- the failures seen in the on-device benchmark ---
// rem_04: model wrote natural language in fire_at
let r = normalizeToolArgs(
  "create_reminder",
  { message: "Pagar la luz", fire_at: "a las 6 de la tarde" },
  "ponme un recordatorio hoy a las 6 de la tarde para pagar la luz",
  now,
);
assert.equal(at(r.fire_at), local(2026, 11, 30, 18, 0).getTime());
assert.match(r.fire_at, /^2026-11-30T18:00:00[+-]\d{2}:\d{2}$/);

// alm_02: model picked the wrong day (a past one) for "manana a las 6:30"
r = normalizeToolArgs(
  "set_alarm",
  { time: "2026-11-29T06:30:00-06:00", label: "gimnasio" },
  "despiertame a las 6:30 am manana con una alarma que diga gimnasio",
  now,
);
assert.equal(at(r.time), local(2026, 12, 1, 6, 30).getTime());
assert.equal(r.label, "gimnasio");

// cal_05: duplicated weekdays, missing until/timezone
r = normalizeToolArgs(
  "create_event",
  { summary: "Clase de ingles", start: "2026-11-30T19:00:00-06:00", end: "2026-11-30T20:00:00-06:00", weekdays: ["MO", "MO", "MO", "MO"] },
  "ponme mi clase de ingles todos los lunes y miercoles de 7 a 8 pm hasta el 2026-12-30",
  now,
  "America/Mexico_City",
);
assert.deepEqual(r.weekdays, ["MO", "WE"]);
assert.equal(r.until, "2026-12-30");
assert.equal(r.timezone, "America/Mexico_City");

// --- must NOT touch correct or unclear arguments ---
const good = { message: "Agua", in_minutes: 20 };
assert.deepEqual(normalizeToolArgs("create_reminder", good, "recuerdame en 20 minutos tomar agua a las 6", now), good);
const okReminder = { message: "x", fire_at: "2026-11-30T18:00:00-06:00" };
assert.equal(normalizeToolArgs("create_reminder", okReminder, "hoy a las 6 de la tarde", now).fire_at, okReminder.fire_at === isoWithOffset(local(2026, 11, 30, 18, 0)) ? okReminder.fire_at : isoWithOffset(local(2026, 11, 30, 18, 0)));
// ambiguous "a las 5" never overrides a valid model value
const dentist = { summary: "Dentista", start: "2026-12-01T17:00:00-06:00", end: "2026-12-01T18:00:00-06:00" };
assert.deepEqual(normalizeToolArgs("create_event", dentist, "agenda dentista manana a las 5", now), dentist);
const ambiguousReminder = { message: "x", fire_at: "2026-12-01T17:00:00-06:00" };
assert.equal(normalizeToolArgs("create_reminder", ambiguousReminder, "avisame manana a las 5 de algo", now).fire_at, ambiguousReminder.fire_at);
// one-off event with a weekday word but no recurrence cue keeps the model's (absent) weekdays
const once = normalizeToolArgs("create_event", { summary: "Junta", start: "2026-12-02T10:00:00-06:00", end: "2026-12-02T11:00:00-06:00" }, "agenda una junta el miercoles a las 10", now, "America/Mexico_City");
assert.equal(once.weekdays, undefined);
assert.equal(once.timezone, undefined);
// ambiguous clock fills an invalid value: "a las 5" with garbage fire_at -> that clock, nearest future
r = normalizeToolArgs("create_reminder", { message: "x", fire_at: "pronto" }, "avisame a las 5 de comprar pan", now);
assert.equal(at(r.fire_at), local(2026, 11, 30, 5, 0).getTime() < now.getTime() ? local(2026, 12, 1, 5, 0).getTime() : local(2026, 11, 30, 5, 0).getTime());
// other tools are untouched
const free = { window_start: "2026-12-01T00:00:00-06:00", window_end: "2026-12-01T23:59:59-06:00", duration_minutes: 45 };
assert.deepEqual(normalizeToolArgs("find_free_slots", free, "cuando tengo 45 minutos libres manana a las 9", now), free);

// --- second round of on-device failures ---
// rem_05: in_minutes 0 means "not relative"; the clock in the message wins
r = normalizeToolArgs("create_reminder", { message: "x", title: "y", in_minutes: 0 }, "avisame manana a las 9 am de llevar mi credencial", now);
assert.equal(r.in_minutes, undefined);
assert.equal(at(r.fire_at), local(2026, 12, 1, 9, 0).getTime());
// a real relative time is untouched
assert.equal(normalizeToolArgs("create_reminder", { message: "x", in_minutes: 5 }, "en 5 minutos a las 9", now).in_minutes, 5);
// alm_01: "manana a las 7 de la manana" -> tomorrow 07:00 (not today)
r = normalizeToolArgs("set_alarm", { time: "2026-11-30T07:00:00-06:00" }, "ponme una alarma manana a las 7 de la manana", now);
assert.equal(at(r.time), local(2026, 12, 1, 7, 0).getTime());
// cal_01: "que tengo manana?" must start tomorrow
r = normalizeToolArgs("list_events", { window_start: "2026-11-30T00:00:00-06:00", window_end: "2026-12-01T23:59:59-06:00" }, "que tengo manana?", now);
assert.equal(at(r.window_start), local(2026, 12, 1, 0, 0).getTime());
assert.equal(r.window_end, "2026-12-01T23:59:59-06:00"); // end already fine: kept
// "hoy" and mixed messages keep the model's range
const todayWin = { window_start: "2026-11-30T00:00:00-06:00", window_end: "2026-11-30T23:59:59-06:00" };
assert.deepEqual(normalizeToolArgs("list_events", todayWin, "dime que eventos tengo hoy", now), todayWin);
const mixed = { window_start: "2026-11-30T00:00:00-06:00", window_end: "2026-12-01T23:59:59-06:00" };
assert.deepEqual(normalizeToolArgs("list_events", mixed, "que tengo hoy y manana", now), mixed);
// ema_03: the activity must be in the text
r = normalizeToolArgs("save_routine_fact", { key: "gimnasio", text: "Lunes, Miercoles y Viernes a las 7:00 AM - 8:00 AM" }, "guarda que voy al gimnasio", now);
assert.match(r.text, /^gimnasio: Lunes/);
const hasIt = { key: "trabajo_oficina", text: "Trabajo en la oficina L-V 9 a 5" };
assert.deepEqual(normalizeToolArgs("save_routine_fact", hasIt, "guarda mi trabajo", now), hasIt);

console.log("verifyNormalize: all assertions passed");
