// Run: node src/local/llm/verifyBench.mjs (replays the on-device failures of 2026-12-03 through the real evaluator).
process.env.TZ = "America/Mexico_City"; // the bench clock is Mexico City time

import assert from "node:assert/strict";

import { BENCH_PROMPTS, evaluateBenchCase } from "./benchPrompts.ts";

const byId = (id) => BENCH_PROMPTS.find((c) => c.id === id);
const metrics = { ttftMs: 1, totalMs: 1, prefillTokensPerSec: 1, decodeTokensPerSec: 1, promptTokens: 1, cachedTokens: 0, predictedTokens: 1 };
const call = (name, args) => ({
  content: "",
  rawText: "",
  reasoningContent: "",
  toolCalls: [{ name, rawArguments: JSON.stringify(args), arguments: args, validJson: true }],
  metrics,
});
const text = (content) => ({ content, rawText: content, reasoningContent: "", toolCalls: [], metrics });

// Failures the normalizer can repair: raw model fails, the pipeline passes.
const repairable = [
  ["rem_05", "create_reminder", { message: "Avisame: llevar credencial", title: "Llevar credencial", in_minutes: 0 }],
  ["alm_01", "set_alarm", { time: "2026-11-30T07:00:00-06:00", label: "Alarma de mañana" }],
  ["alm_02", "set_alarm", { time: "2026-11-30T06:30:00-06:00", label: "gimnasio" }],
  ["cal_01", "list_events", { window_start: "2026-11-30T00:00:00-06:00", window_end: "2026-12-01T23:59:59-06:00" }],
  ["cal_05", "create_event", { summary: "Clase de inglés", start: "2026-11-30T19:00:00-06:00", end: "2026-11-30T20:00:00-06:00", weekdays: ["MO", "WE"], until: "2026-12-30" }],
  ["ema_03", "save_routine_fact", { key: "gimnasio", text: "Lunes, Miércoles y Viernes a las 7:00 AM - 8:00 AM" }],
];
for (const [id, tool, args] of repairable) {
  const ev = evaluateBenchCase(byId(id), call(tool, args));
  assert.equal(ev.argsValidRaw, false, `${id}: the raw model output must still count as a failure`);
  assert.equal(ev.argsValid, true, `${id}: normalizer should repair it (${ev.notes})`);
  assert.equal(ev.score, 100, id);
  assert.match(ev.notes, /Repaired by normalizer/);
}

// Failures the normalizer cannot (and must not) hide: wrong or missing tool.
const travel = evaluateBenchCase(byId("plc_03"), text("Para calcular la hora de salida, necesito tu ubicación actual."));
assert.equal(travel.score, 0);
const vague = evaluateBenchCase(byId("amb_02"), call("create_reminder", { message: "Recuerda eso al rato" }));
assert.equal(vague.score, 0);

// Asking the user (ask_user) is a correct answer for a vague request
const asked = evaluateBenchCase(byId("amb_02"), call("ask_user", { question: "¿Qué quieres que te recuerde y cuándo?", options: ["En 30 minutos", "Hoy en la tarde", "Mañana"] }));
assert.equal(asked.toolCorrect, true);
assert.equal(asked.score, 100);

// A correct raw answer stays correct and is not annotated as repaired.
const ok = evaluateBenchCase(byId("rem_01"), call("create_reminder", { message: "Toma tu pastilla", in_minutes: 20 }));
assert.equal(ok.score, 100);
assert.equal(ok.argsValidRaw, true);
assert.ok(!/Repaired/.test(ok.notes));

console.log("verifyBench: all assertions passed");
