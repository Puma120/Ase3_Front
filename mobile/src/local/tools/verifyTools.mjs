// Run: TZ=America/Mexico_City node src/local/tools/verifyTools.mjs
import assert from "node:assert/strict";

import {
  awakeWindow,
  clipToWakingHours,
  earliestStart,
  expandRecurring,
  formatLocalWhen,
  freeSlots,
  staleStart,
  subtractBusy,
} from "./pure.ts";

const H = 3600_000;
const at = (s) => new Date(s).getTime();
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);

// awakeWindow: weekday defaults, weekend override, sleep past midnight
const monday = local(2026, 12, 7);
const sat = local(2026, 12, 5);
let w = awakeWindow(monday, {});
assert.equal(new Date(w.start).getHours(), 7);
assert.equal(new Date(w.end).getHours(), 23);
w = awakeWindow(sat, { wake_weekend: "09:30", sleep_weekend: "01:00" });
assert.equal(new Date(w.start).getHours(), 9);
assert.equal(new Date(w.start).getMinutes(), 30);
assert.equal(new Date(w.end).getDate(), 6); // sleeps after midnight -> next day

// earliestStart: now + 10 min rounded up to 5 min
const now = local(2026, 12, 7, 10, 3);
let e = earliestStart(now, local(2026, 12, 7, 0, 0));
assert.equal(e.getHours() * 60 + e.getMinutes(), 10 * 60 + 15);
e = earliestStart(local(2026, 12, 7, 10, 5), local(2026, 12, 7, 0, 0));
assert.equal(e.getHours() * 60 + e.getMinutes(), 10 * 60 + 15);
e = earliestStart(now, local(2026, 12, 7, 18, 0)); // window later than lead wins
assert.equal(e.getHours(), 18);

// subtractBusy
const win = { start: 0, end: 10 * H };
const gaps = subtractBusy(win, [{ start: 2 * H, end: 3 * H }, { start: 2.5 * H, end: 5 * H }, { start: 9.9 * H, end: 10 * H }], H);
assert.deepEqual(gaps, [{ start: 0, end: 2 * H }, { start: 5 * H, end: 9.9 * H }]);

// clipToWakingHours drops the night and short leftovers
const night = { start: local(2026, 12, 7, 22, 0).getTime(), end: local(2026, 12, 8, 8, 0).getTime() };
const clipped = clipToWakingHours([night], {}, 30 * 60_000);
assert.equal(clipped.length, 2);
assert.equal(new Date(clipped[0].end).getHours(), 23);
assert.equal(new Date(clipped[1].start).getHours(), 7);

// freeSlots end to end
const slots = freeSlots(
  local(2026, 12, 7, 8, 0),
  local(2026, 12, 7, 12, 0),
  [{ start: local(2026, 12, 7, 9, 0).getTime(), end: local(2026, 12, 7, 10, 0).getTime() }],
  {},
  30,
  local(2026, 12, 7, 7, 0),
);
assert.equal(slots.length, 2);
assert.equal(new Date(slots[0].end).getHours(), 9);
assert.equal(new Date(slots[1].start).getHours(), 10);
assert.deepEqual(freeSlots(local(2026, 12, 7, 8, 0), local(2026, 12, 7, 8, 20), [], {}, 30, local(2026, 12, 7, 7, 0)), []);

// expandRecurring: Mon+Wed 09:00-10:00 until 2026-12-16
const spec = {
  start: local(2026, 12, 7, 9, 0).toISOString(),
  end: local(2026, 12, 7, 10, 0).toISOString(),
  weekdays: ["MO", "WE"],
  until: "2026-12-16",
};
const occ = expandRecurring(spec, local(2026, 12, 1), local(2026, 12, 31));
assert.equal(occ.length, 4); // 7, 9, 14, 16 (starts at the base date, stops at until)
assert.equal(new Date(occ[0].start).getDate(), 7);
assert.equal(new Date(occ[3].start).getDate(), 16);
assert.equal(expandRecurring(spec, local(2026, 12, 8), local(2026, 12, 9)).length, 0);
assert.equal(expandRecurring({ ...spec, weekdays: [] }, local(2026, 12, 1), local(2026, 12, 31)).length, 0);

// staleStart
const ref = new Date("2026-12-07T15:00:00Z");
assert.match(staleStart("create_event", { start: "2026-12-07T10:00:00Z" }, ref), /ya paso/);
assert.equal(staleStart("create_event", { start: "2026-12-07T14:58:00Z" }, ref), ""); // within tolerance
assert.equal(staleStart("create_event", { start: "2026-12-01T10:00:00Z", weekdays: ["MO"] }, ref), "");
assert.equal(staleStart("create_event", { start: "2026-12-01T10:00:00" }, ref), ""); // no offset: not judged
assert.equal(staleStart("list_events", { start: "2020-01-01T00:00:00Z" }, ref), "");
assert.match(staleStart("create_reminder", { fire_at: "2026-12-07T11:00:00-03:00" }, ref), /ya paso/);
assert.match(staleStart("set_alarm", { time: "2026-12-07T09:00:00Z" }, ref), /ya paso/);

void at;
// formatLocalWhen: local wording, 12 h clock, noon/midnight edge cases
assert.equal(formatLocalWhen(local(2026, 12, 3, 21, 4)), "jueves 3 de diciembre, 9:04 pm");
assert.equal(formatLocalWhen(local(2026, 12, 3, 12, 0)), "jueves 3 de diciembre, 12:00 pm");
assert.equal(formatLocalWhen(local(2026, 12, 4, 0, 5)), "viernes 4 de diciembre, 12:05 am");

console.log("verifyTools: all assertions passed");
