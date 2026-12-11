// Run via `npm run test:local` (needs the loader: node --import ../../tools/test/register.mjs).
import assert from "node:assert/strict";

import { eventsRepo } from "../../db/index.ts";
import {
  MAX_ENTRIES,
  MAX_MSG_CHARS,
  clearLog,
  flushLog,
  formatEntry,
  getLogEntries,
  getLogText,
  logError,
  logEvent,
  parseLog,
  setLogStore,
} from "../log.ts";
import { buildReport } from "../report.ts";

// format <-> parse round trip
const line = formatEntry({ t: "2026-12-03T10:00:00.000Z", level: "warn", tag: "google", msg: "connect failed: x [y]" });
assert.equal(line, "2026-12-03T10:00:00.000Z WARN [google] connect failed: x [y]");
assert.deepEqual(parseLog(line + "\nbasura sin formato\n"), [
  { t: "2026-12-03T10:00:00.000Z", level: "warn", tag: "google", msg: "connect failed: x [y]" },
]);

// messages are single-line and truncated; errors carry name and message
logEvent("t", "multi\nline   text");
logEvent("t", "x".repeat(1000));
logError("t", "boom", new TypeError("bad"));
const e = getLogEntries();
assert.equal(e[0].msg, "multi line text");
assert.ok(e[1].msg.length <= MAX_MSG_CHARS);
assert.equal(e[2].level, "error");
assert.equal(e[2].msg, "boom: TypeError: bad");

// ring buffer is bounded, newest kept
clearLog();
for (let i = 0; i < MAX_ENTRIES + 50; i++) logEvent("ring", `n${i}`);
const ring = getLogEntries();
assert.equal(ring.length, MAX_ENTRIES);
assert.equal(ring.at(-1).msg, `n${MAX_ENTRIES + 49}`);
assert.ok(getLogText(200).length <= 200); // size cap for share intents
assert.ok(getLogText(200).endsWith(`n${MAX_ENTRIES + 49}`));

// persistence: flush writes, a fresh store load restores older entries before new ones
let saved = "";
clearLog();
setLogStore({ load: () => "", save: (t) => (saved = t) });
logEvent("persist", "one");
flushLog();
assert.match(saved, /\[persist\] one$/);
const persisted = saved; // clearLog() persists the empty list too, so keep a copy
clearLog();
logEvent("live", "before store");
setLogStore({ load: () => persisted, save: () => {} });
const restored = getLogEntries().map((x) => x.msg);
assert.deepEqual(restored, ["one", "before store"]);

// a failing store never throws
setLogStore({ load: () => { throw new Error("disk"); }, save: () => { throw new Error("disk"); } });
logEvent("x", "still works");
flushLog();

// report: counts from the real schema, config section, log, and no personal content
clearLog();
setLogStore(null);
logEvent("agent", "turn ok total=1200ms tools=[create_event:ok]");
await eventsRepo.upsertEvent({ summary: "Cita secreta del dentista", start_at: "2026-12-04T10:00:00Z", end_at: "2026-12-04T11:00:00Z" });
const report = await buildReport({ app_version: "0.2.0", google_connected: "true" }, new Date("2026-12-03T12:00:00Z"));
assert.match(report, /^Registro de Oportuno - 2026-12-03T12:00:00.000Z/);
assert.match(report, /app_version: 0.2.0/);
assert.match(report, /events: 1\n/);
assert.match(report, /events_from_google: 0/);
assert.match(report, /onboarding: pending/);
assert.match(report, /\[agent\] turn ok total=1200ms/);
assert.ok(!report.includes("Cita secreta"), "report must not contain user content");
assert.ok(!/n\/a/.test(report.split("## Configuracion")[0]), "every count query must work against the real schema");

console.log("verifyDiag: all assertions passed");
process.exit(0);
