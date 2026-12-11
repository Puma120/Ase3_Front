// Run: node --import ./src/local/tools/test/register.mjs src/local/tools/test/verifyExecutor.mjs
// Real migrations and repositories over an in-memory node:sqlite database.
import assert from "node:assert/strict";

import { runTool, runToolCalls, toolContent } from "../executor.ts";

const iso = (d) => d.toISOString();
const inH = (h, m = 0) => {
  const d = new Date(Date.now() + h * 3600_000 + m * 60_000);
  d.setSeconds(0, 0);
  return d;
};
const ok = (r) => assert.ok(!("error" in r), JSON.stringify(r));

// events: plain + recurring, list, delete by occurrence id
const evStart = inH(24);
const ev = await runTool("create_event", { summary: "Dentista", start: iso(evStart), end: iso(new Date(+evStart + 3600_000)) });
ok(ev);
const rec = await runTool("create_event", {
  summary: "Gym",
  start: iso(evStart),
  end: iso(new Date(+evStart + 3600_000)),
  weekdays: ["mo", "TU", "WE", "TH", "FR", "SA", "SU"],
  until: iso(inH(24 * 8)).slice(0, 10),
});
ok(rec);
let listed = await runTool("list_events", { window_start: iso(inH(0)), window_end: iso(inH(24 * 3)) });
ok(listed);
assert.ok(listed.events.some((e) => e.summary === "Dentista"));
assert.ok(listed.events.filter((e) => e.summary === "Gym").length >= 2);
const occ = listed.events.find((e) => e.summary === "Gym");
assert.match(occ.id, /_20/);
ok(await runTool("delete_event", { event_id: occ.id })); // deletes the whole series
listed = await runTool("list_events", { window_start: iso(inH(0)), window_end: iso(inH(24 * 3)) });
assert.equal(listed.events.filter((e) => e.summary === "Gym").length, 0);
assert.ok("error" in (await runTool("delete_event", { event_id: "nope" })));
assert.ok("error" in (await runTool("create_event", { summary: "x", start: iso(inH(2)), end: iso(inH(1)) })));
assert.ok("error" in (await runTool("create_event", { summary: "x", start: iso(inH(-48)), end: iso(inH(-47)) })));

// tasks: create, list, subtasks, reschedule, complete, summary
const t = await runTool("create_task", { title: "Informe", notes: "n", start: iso(inH(3)), end: iso(inH(4)) });
ok(t);
const sub = await runTool("create_subtasks", {
  parent_title: "Estudiar",
  subtasks: ["Leer", "Resumir"],
  start: iso(inH(5)),
  end: iso(inH(6)),
});
ok(sub);
assert.equal(sub.subtasks.length, 2);
let tasks = await runTool("list_tasks", {});
assert.equal(tasks.tasks.length, 4);
assert.ok(tasks.tasks.filter((x) => x.parent_task_id === sub.parent.id).length === 2);
ok(await runTool("reschedule_task", { task_id: t.id, start: iso(inH(7)), end: iso(inH(8)) }));
tasks = await runTool("list_tasks", {});
assert.equal(new Date(tasks.tasks.find((x) => x.id === t.id).start).getTime(), +inH(7));
ok(await runTool("complete_task", { task_id: t.id }));
tasks = await runTool("list_tasks", {});
assert.equal(tasks.tasks.length, 3);
assert.ok("error" in (await runTool("complete_task", { task_id: "missing" })));
const summary = await runTool("get_routine_summary", {});
assert.equal(summary.completed_week, 1);
assert.ok(summary.created_week >= 2);
assert.ok(summary.streak_days >= 1);

// free slots honor busy tasks and waking hours
const slots = await runTool("find_free_slots", { window_start: iso(inH(0)), window_end: iso(inH(48)), duration_minutes: 30 });
ok(slots);
assert.ok(slots.slots.length > 0);
const busyFrom = +inH(7), busyTo = +inH(8);
for (const s of slots.slots) assert.ok(Date.parse(s.end) <= busyFrom || Date.parse(s.start) >= busyTo);

// reminders, alarm, focus
const r1 = await runTool("create_reminder", { message: "Agua", in_minutes: 20 });
ok(r1);
assert.match(r1.when_local, /^\w+ \d{1,2} de \w+, \d{1,2}:\d{2} (am|pm)$/);
ok(await runTool("create_reminder", { message: "Pastilla", fire_at: iso(inH(2)), title: "Salud" }));
assert.ok("error" in (await runTool("create_reminder", { message: "sin hora" })));
assert.ok("error" in (await runTool("create_reminder", { message: "pasado", fire_at: iso(inH(-3)) })));
const reminders = await runTool("list_reminders", {});
assert.equal(reminders.reminders.length, 2);
assert.equal((await runTool("set_alarm", { time: iso(inH(10)), label: "Despertar" })).command, "set_alarm");
assert.equal((await runTool("set_focus_mode", { enabled: true })).payload.enabled, true);
assert.ok("error" in (await runTool("set_focus_mode", { enabled: "yes" })));

// profile + onboarding
assert.ok("error" in (await runTool("finish_onboarding", {})));
ok(await runTool("save_routine_fact", { key: "Trabajo Lunes", text: "Oficina 9 a 5" }));
assert.ok("error" in (await runTool("save_routine_fact", { key: "x", text: "y", until: "manana" })));
assert.ok("error" in (await runTool("save_sleep_schedule", { wake_weekday: "7am" })));
ok(await runTool("save_sleep_schedule", { wake_weekday: "7:00", sleep_weekday: "23:00", wake_weekend: "09:00", sleep_weekend: "00:30" }));
ok(await runTool("finish_onboarding", {}));

// google tools degrade with a clear error, unknown tools error
assert.match((await runTool("read_recent_emails", {})).error, /Google/);
assert.match((await runTool("nope", {})).error, /desconocida/);

// prompt-injection guard: write tools blocked after reading third-party content
const round = await runToolCalls(
  [
    { name: "list_events", arguments: { window_start: iso(inH(0)), window_end: iso(inH(48)) } },
    { name: "create_task", arguments: { title: "Inyectada", start: iso(inH(1)), end: iso(inH(2)) } },
  ],
  { untrustedSeen: false },
);
assert.equal(round.untrustedSeen, true);
assert.match(round.results[1].error, /bloqueada/);
assert.ok(!(await runTool("list_tasks", {})).tasks.some((x) => x.title === "Inyectada"));
assert.match(toolContent("list_events", round.results[0]), /^CONTENIDO DE TERCEROS/);

// clean round collects device commands and flags
const clean = await runToolCalls(
  [
    { name: "set_alarm", arguments: { time: iso(inH(9)) } },
    { name: "create_event", arguments: { summary: "Cita", start: iso(inH(20)), end: iso(inH(21)) } },
  ],
  { untrustedSeen: false },
);
assert.equal(clean.deviceCommands.length, 1);
assert.equal(clean.eventsCreated, true);

// device tools need explicit wording in the user's message (the 1.7B model fires them unasked)
const unasked = await runToolCalls(
  [
    { name: "set_focus_mode", arguments: { enabled: true } },
    { name: "set_alarm", arguments: { time: iso(inH(5)) } },
  ],
  { untrustedSeen: false, userMessage: "Agenda dentista manana a las 5" },
);
assert.match(unasked.results[0].error, /no pidio/);
assert.match(unasked.results[1].error, /no pidio/);
assert.equal(unasked.deviceCommands.length, 0);
const asked = await runToolCalls(
  [
    { name: "set_focus_mode", arguments: { enabled: true } },
    { name: "set_alarm", arguments: { time: iso(inH(5)) } },
  ],
  { untrustedSeen: false, userMessage: "activa no molestar y ponme una alarma" },
);
assert.equal(asked.deviceCommands.length, 2);
// without a user message (internal callers) nothing is gated
assert.equal((await runToolCalls([{ name: "set_focus_mode", arguments: { enabled: false } }], { untrustedSeen: false })).deviceCommands.length, 1);

// normalizer is wired into runToolCalls: natural-language fire_at and duplicated weekdays are repaired
const fixed = await runToolCalls(
  [
    { name: "create_reminder", arguments: { message: "Pagar la luz", fire_at: "a las 11 de la noche" } },
    { name: "create_event", arguments: { summary: "Ingles", start: iso(inH(30)), end: iso(inH(31)), weekdays: ["MO", "MO"] } },
  ],
  { untrustedSeen: false, userMessage: "recuerdame hoy a las 11 de la noche pagar la luz; y mi clase de ingles todos los lunes y miercoles hasta el 2030-01-31", timezone: "America/Mexico_City" },
);
assert.ok(!fixed.results[0].error, JSON.stringify(fixed.results[0]));
assert.equal(new Date(fixed.results[0].fire_at).getHours(), 23); // 11 pm local, stored as UTC ISO
assert.ok(!fixed.results[1].error, JSON.stringify(fixed.results[1]));
const evs = await runTool("list_events", { window_start: iso(inH(0)), window_end: iso(inH(24 * 14)) });
assert.ok(evs.events.some((e) => e.summary === "Ingles"));

console.log("verifyExecutor: all assertions passed");
