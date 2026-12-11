// Run via `npm run test:local` (needs the loader). Cycle estimates, agenda merge and chat tools.
import assert from "node:assert/strict";

import { mergeAgenda, groupByDay } from "../services/agendaPure.ts";
import { runTool } from "../tools/executor.ts";
import { setCycleEnabled } from "./prefs.ts";
import { addDays, cycleMarks, dateKey, describeNext, monthGrid, phaseOn, summarizeCycle, upcomingPhases } from "./pure.ts";

const p = (start_date, length_days = null) => ({ start_date, length_days });

// no data
assert.equal(summarizeCycle([], "2026-12-10"), null);
// one record: 28-day default
const one = summarizeCycle([p("2026-12-01")], "2026-12-10");
assert.equal(one.next_start, "2026-12-29");
assert.equal(one.day_of_cycle, 10);
assert.equal(one.days_until_next, 19);
assert.equal(one.based_on_cycles, 0);
assert.equal(one.fertile_start, "2026-12-10");
assert.equal(one.fertile_end, "2026-12-16");
// average of real cycles; a forgotten month (gap 60+) is ignored
const many = summarizeCycle([p("2026-07-01"), p("2026-09-05", 4), p("2026-10-05", 6), p("2026-11-04", 5)], "2026-11-10");
assert.equal(many.cycle_days, 30);
assert.equal(many.period_days, 5);
assert.equal(many.based_on_cycles, 2);
assert.equal(many.next_start, "2026-12-04");
assert.equal(many.irregular, false);
// irregular -> a range
const irr = summarizeCycle([p("2026-09-01"), p("2026-09-24"), p("2026-10-29")], "2026-11-01");
assert.equal(irr.irregular, true);
assert.match(describeNext(irr), /entre el 21 de noviembre y el 3 de diciembre/);
// late
assert.match(describeNext(summarizeCycle([p("2026-10-01")], "2026-11-01")), /hace 3 días/);

// phases: uneven lengths, ovulation counted back 14 days from the next period
const s28 = summarizeCycle([p("2026-12-01", 5)], "2026-12-01");
const at = (d) => phaseOn(s28, d, "2026-12-01")?.key;
assert.equal(at("2026-12-05"), "menstrual");
assert.equal(at("2026-12-06"), "follicular");
assert.equal(at("2026-12-13"), "follicular");
assert.equal(at("2026-12-14"), "ovulation");
assert.equal(at("2026-12-16"), "ovulation");
assert.equal(at("2026-12-17"), "luteal");
assert.equal(at("2026-12-28"), "luteal");
assert.equal(at("2026-12-29"), "menstrual"); // next estimated cycle
assert.equal(at("2026-11-30"), undefined);
assert.equal(phaseOn(s28, "2026-12-30", "2026-12-30"), null); // overdue: no guess
assert.deepEqual(upcomingPhases(s28, "2026-12-01").slice(0, 3).map((x) => x.start), ["2026-12-06", "2026-12-14", "2026-12-17"]);
// every day of short and long cycles has a phase
for (const gap of [21, 35]) {
  const s = summarizeCycle([p("2026-01-01", 7), p(addDays("2026-01-01", gap), 7)], addDays("2026-01-01", gap));
  for (let i = 0; i < gap; i++) assert.ok(phaseOn(s, addDays(s.last_start, i), s.last_start), `cycle ${gap} day ${i}`);
}

// calendar marks: recorded wins, future cycles are estimated
const marks = cycleMarks([p("2026-12-01", 4)], "2026-12-10", "2026-11-30", "2027-01-31");
assert.equal(marks.get("2026-12-01"), "period");
assert.equal(marks.get("2026-12-04"), "period");
assert.equal(marks.get("2026-12-05"), undefined);
assert.equal(marks.get("2026-12-12"), "fertile");
assert.equal(marks.get("2026-12-29"), "predicted");
assert.equal(marks.get("2027-01-26"), "predicted");

// month grid starts on Monday and covers the month
const grid = monthGrid(2026, 11);
assert.equal(grid.length, 42);
assert.equal(grid[0], "2026-11-30");
assert.ok(grid.includes("2026-12-31"));

// agenda: phone copy of a Google event is dropped; all-day events keep their date
const ev = (id, title, start, end, source, all_day = false) => ({ id, title, start, end, source, all_day });
const merged = mergeAgenda(
  [ev("a", "Dentista", "2026-12-11T23:00:00.000Z", "2026-12-12T00:00:00.000Z", "google")],
  [
    ev("b", "dentista ", "2026-12-11T23:00:00.000Z", "2026-12-12T00:00:00.000Z", "phone"),
    ev("c", "Cumple", "2026-12-15T00:00:00.000Z", "2026-12-16T00:00:00.000Z", "phone", true),
  ],
);
assert.deepEqual(merged.map((i) => i.id).sort(), ["a", "c"]);
const byDay = groupByDay(merged, grid[0], grid[41]);
assert.deepEqual(byDay.get("2026-12-15").map((i) => i.id), ["c"]);
assert.equal(byDay.get("2026-12-16"), undefined);

// chat tools: off by default, then log and query
assert.match((await runTool("log_period", {})).error, /apagado/);
setCycleEnabled(true);
assert.match((await runTool("get_cycle_info", {})).error, /Aun no hay/);
const today = dateKey(new Date());
const saved = await runTool("log_period", { date: addDays(today, -3), length_days: 5 });
assert.equal(saved.saved, addDays(today, -3));
assert.equal(saved.next_start, addDays(today, 25));
assert.match((await runTool("log_period", { date: addDays(today, 2) })).error, /futuro/);
assert.match((await runTool("log_period", { date: "ayer" })).error, /YYYY-MM-DD/);
const info = await runTool("get_cycle_info", {});
assert.equal(info.day_of_cycle, 4);
assert.equal(info.fase_actual.nombre, "Fase menstrual");

console.log("verifyCycle: all assertions passed");
process.exit(0);
