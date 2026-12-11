import assert from "node:assert/strict";

import { cleanModelText } from "../../llm/cleanText.ts";
import {
  buildSystemPrompt,
  compactHistoryContent,
  formatRecentActions,
  isAffirmation,
  recoverTextToolCall,
  sanitizeAnswer,
  stripEmoji,
  claimsUnbackedAction,
  clockClarification,
  parseAskUser,
  stepLabel,
  buildTurnMessage,
  buildUserContext,
  deriveHeuristics,
  formatFacts,
  isWorthIndexing,
  localIso,
  selectForCompaction,
  upcomingDays,
} from "../pure.ts";

const at = (y, m, d, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi, 0, 0);

// upcomingDays: today/manana labels, 14 entries, weekday names
const days = upcomingDays(at(2026, 11, 30, 10));
assert.match(days, /^hoy lunes 2026-11-30; manana martes 2026-12-01; miercoles 2026-12-02;/);
assert.equal(days.split("; ").length, 14);

// localIso carries the device offset
assert.match(localIso(at(2026, 11, 30, 10, 3)), /^2026-11-30T10:03[+-]\d{2}:\d{2}$/);

// user context has no clock time (stable prefix) but has the date table and zone
const ctx = buildUserContext({ now: at(2026, 11, 30, 10, 3), timezone: "America/Mexico_City", fullName: "Ana", workStartHour: 9, workEndHour: 18 });
assert.ok(!/10:03/.test(ctx));
assert.match(ctx, /Nombre del usuario: Ana/);
assert.match(ctx, /Ubicacion actual: desconocida/);
assert.match(buildUserContext({ now: new Date(), timezone: "UTC", location: { lat: 1, lng: 2 } }), /1,2/);

// facts + schedule, until
const facts = formatFacts([{ key: "trabajo", text: "L-V 9 a 5", until: "2027-06-01" }], { wake_weekday: "07:00" });
assert.match(facts, /trabajo: L-V 9 a 5 \(vigente hasta 2027-06-01\)/);
assert.match(facts, /despierta entre semana: 07:00/);
assert.equal(formatFacts([], {}), "");

// system prompt order: static first, onboarding/summary/context after, volatile data NOT included
const sys = buildSystemPrompt({ userContext: "CTX", routine: "RUT", heuristics: "", summary: "SUM", onboarding: true, calendarSync: "" });
assert.ok(sys.startsWith("Eres Oportuno"));
assert.ok(sys.indexOf("RUT") < sys.indexOf("MODO PLATICA INICIAL"));
assert.ok(sys.indexOf("SUM") < sys.indexOf("CTX"));
assert.ok(sys.endsWith("CTX"));

// turn message
const tm = buildTurnMessage(at(2026, 11, 30, 10, 3), "hola", ["a", "b"], "PEND");
assert.match(tm, /^\[Ahora: lunes 2026-11-30T10:03/);
assert.ok(tm.endsWith("\nhola"));
assert.match(tm, /- a\n- b/);

// indexing filter
assert.equal(isWorthIndexing("hola", "hola"), false);
assert.equal(isWorthIndexing("gracias", "de nada"), false);
assert.equal(isWorthIndexing("agenda dentista", ""), false);
assert.equal(isWorthIndexing("agenda dentista", "listo"), true);

// compaction selection
const msgs = Array.from({ length: 30 }, (_, i) => ({ role: "user", content: String(i), created_at: String(i) }));
assert.equal(selectForCompaction(msgs.slice(0, 24), 10), null);
assert.equal(selectForCompaction(msgs, 10).length, 20);
assert.equal(selectForCompaction(msgs, 10)[19].content, "19");

// heuristics
const now = at(2026, 12, 1, 12);
const iso = (d, h) => at(2026, 11, d, h).toISOString();
const logs = [
  ...[1, 2, 3, 4, 5].map((d) => ({ kind: "task_completed", payload: {}, created_at: iso(d, 9) })),
  ...[1, 2, 3].map((d) => ({ kind: "task_rescheduled", payload: { from_start: iso(d, 21), title: "Informe" }, created_at: iso(d, 12) })),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((d) => ({ kind: "task_created", payload: {}, created_at: iso(d, 8) })),
];
const h = deriveHeuristics(logs, now);
assert.match(h, /manana/);
assert.match(h, /posponer lo que agenda por la noche/);
assert.match(h, /Informe/);
assert.match(h, /menos de la mitad/);
assert.equal(deriveHeuristics([], now), "");
assert.equal(deriveHeuristics(logs.map((l) => ({ ...l, created_at: "2020-01-01T00:00:00Z" })), now), "");

// cleanModelText: stray closing tag from the template, full blocks, unclosed tail, normal text untouched
assert.equal(cleanModelText("</think>He creado el evento."), "He creado el evento.");
assert.equal(cleanModelText("<think>razono</think>Listo."), "Listo.");
assert.equal(cleanModelText("Hola <think>razono sin cerrar"), "Hola");
assert.equal(cleanModelText("Texto normal"), "Texto normal");
assert.equal(cleanModelText("razono\n</think>\nRespuesta"), "Respuesta");

// claim detector: statements of having done something, only when no write tool succeeded
for (const claim of ["Listo, agendé tu cita.", "He creado el evento para mañana.", "Ya programé el recordatorio.", "Quedó agendado a las 5.", "Hecho, te agendé con el dentista.", "Puse una alarma a las 7."]) {
  assert.equal(claimsUnbackedAction(claim, false), true, claim);
  assert.equal(claimsUnbackedAction(claim, true), false, "backed by a tool: " + claim);
}
for (const ok of ["¿Quieres que lo agende?", "Para agendarlo necesito la hora.", "No pude crear el evento.", "Hola, ¿en qué te ayudo?", "Tienes 2 eventos mañana.", "Agendado."]) {
  assert.equal(claimsUnbackedAction(ok, false), false, ok);
}

// stepLabel: real tool names map to Spanish progress text
assert.equal(stepLabel("create_event"), "Agendando en tu calendario");
assert.equal(stepLabel("list_events"), "Revisando tu calendario");
assert.equal(stepLabel("tool_inventada"), "Trabajando en tu pedido");

// parseAskUser: sanitizes, dedupes, caps at 4, degrades to a plain question under 2 options
let ask = parseAskUser({ question: "  ¿Cuál  evento? ", options: ["Junta 9 am", "junta 9 am", "Cita 4 pm", "Otra", "Otra más", "Cinco", 3, ""] });
assert.equal(ask.question, "¿Cuál evento?");
assert.deepEqual(ask.choices.map((c) => c.label), ["Junta 9 am", "Cita 4 pm", "Otra", "Otra más"]);
assert.deepEqual(parseAskUser({ question: "¿Hora?", options: ["Solo una"] }).choices, []);
assert.equal(parseAskUser({ options: ["a", "b"] }), null);
assert.equal(parseAskUser({ question: "x", options: "no es lista" }).choices.length, 0);
assert.ok(parseAskUser({ question: "q", options: ["x".repeat(100), "y"] }).choices[0].label.length <= 40);

// clockClarification: bare 1-11 o'clock in a scheduling request asks am/pm with self-contained messages
let cc = clockClarification("Agenda dentista mañana a las 5");
assert.equal(cc.question, "¿A las 5:00 de la mañana o de la tarde?");
assert.deepEqual(cc.choices.map((c) => c.label), ["5:00 am", "5:00 pm"]);
assert.equal(cc.choices[0].send, "Agenda dentista mañana a las 5:00 de la mañana");
assert.equal(cc.choices[1].send, "Agenda dentista mañana a las 5:00 de la tarde");
cc = clockClarification("recuerdame a las 6:30 llamar a mi mama");
assert.equal(cc.choices[1].send, "recuerdame a las 6:30 de la tarde llamar a mi mama");
// the answer message is explicit, so it does not ask again (no loop)
assert.equal(clockClarification(cc.choices[1].send), null);
assert.equal(clockClarification("Agenda dentista mañana a las 5:00 de la tarde"), null);
// not asked: explicit period, 24 h, no scheduling intent, 12 o'clock, two different times, no time at all
for (const msg of ["agenda dentista a las 5 pm", "agenda dentista a las 17:00", "que tengo a las 5?", "agenda algo a las 12", "recuerdame a las 6 y a las 7", "agenda dentista manana", "hola buenos dias"]) {
  assert.equal(clockClarification(msg), null, msg);
}

// --- the on-device failures of 2026-12-04 (real texts from the screenshots) ---
const shot1 = 'Entendido. Agendamos el traslado a **Ibero Puebla** (Universidad Iberoamericana Puebla) para:\n\n- **Salida:** viernes 2026-12-04\n\nUsando get_travel_time:\n\n```json\n{\n"origin": "19.0733644,-98.2906088",\n"destination": "Universidad Iberoamericana Puebla",\n"event_start": "2026-12-04T09:00:00-06:00"\n}\n```\n\nEjecutaré la herramienta para confirmar el tiempo exacto de viaje';
let rec = recoverTextToolCall(shot1);
assert.equal(rec.name, "get_travel_time");
assert.equal(rec.args.destination, "Universidad Iberoamericana Puebla");
const shot2 = 'Entendido. Creo el evento **Ibero Puebla**:\n\n```json\n{\n"summary": "Ibero Puebla (Universidad Iberoamericana)",\n"start": "2026-12-04T09:00:00-06:00",\n"end": "2026-12-04T11:00:00-06:00",\n"timezone": "America/Mexico_City"\n}\n```\n\n¿Listo para confirmar?';
rec = recoverTextToolCall(shot2);
assert.equal(rec.name, "create_event"); // inferred from the argument names (unique match)
assert.equal(rec.args.timezone, "America/Mexico_City");
// {"name": ..., "arguments": ...} wrapper
assert.equal(recoverTextToolCall('```json\n{"name":"create_reminder","arguments":{"message":"Agua","in_minutes":5}}\n```').name, "create_reminder");
// not recovered: no fence, invalid JSON, unknown keys, ambiguous or empty objects, ask_user
assert.equal(recoverTextToolCall('{"summary":"x","start":"a","end":"b"}'), null);
assert.equal(recoverTextToolCall("```json\n{oops}\n```"), null);
assert.equal(recoverTextToolCall('```json\n{"foo":"bar"}\n```'), null);
assert.equal(recoverTextToolCall("```json\n{}\n```"), null);
assert.equal(recoverTextToolCall('```json\n{"question":"q","options":["a","b"]}\n```'), null);
assert.equal(recoverTextToolCall("Hola, ¿en qué te ayudo?"), null);

// the visible answer never shows code, tool names or emojis
assert.equal(sanitizeAnswer(shot1).includes("get_travel_time"), false);
assert.equal(sanitizeAnswer(shot1).includes("```"), false);
assert.equal(sanitizeAnswer(shot1).includes("origin"), false);
assert.equal(stripEmoji("✅ **Evento creado** en tu calendario 📅"), "**Evento creado** en tu calendario");
assert.equal(sanitizeAnswer("Listo.\n```json\n{\"a\":1}"), "Listo."); // unterminated fence
assert.equal(sanitizeAnswer("Texto normal con acentos: ñ, é, ¿qué?"), "Texto normal con acentos: ñ, é, ¿qué?");

// affirmations: short yes-like answers only
for (const yes of ["Sí", "si", "Si!", "Confirmo", "Dale", "ok", "Sí, hazlo", "Perfecto", "De acuerdo"]) assert.equal(isAffirmation(yes), true, yes);
for (const no of ["Crea el evento en mi calendario", "Si pero a las 6", "¿Sí?", "hola", "no", "sí, mañana a las 5 de la tarde en mi casa por favor", ""]) assert.equal(isAffirmation(no), false, no);

// recent actions: what was done in the last 12 h, newest first, capped, formatted in local time
const nowA = new Date();
const mk = (kind, payload, minsAgo) => ({ kind, payload, created_at: new Date(nowA.getTime() - minsAgo * 60_000).toISOString() });
const ra = formatRecentActions([
  mk("event_scheduled", { summary: "Ibero Puebla", start: new Date(nowA.getTime() + 86400000).toISOString() }, 5),
  mk("task_created", { title: "Informe" }, 30),
  mk("event_scheduled", { summary: "Muy viejo" }, 60 * 20),
  mk("event_deleted", { event_id: "x" }, 1),
], nowA);
assert.match(ra, /^Ya hiciste esto hace poco/);
assert.match(ra, /evento "Ibero Puebla" \(\w+ \d{1,2} de \w+, \d{1,2}:\d{2} (am|pm)\)/);
assert.match(ra, /tarea "Informe"/);
assert.ok(!ra.includes("Muy viejo") && !ra.includes("event_deleted"));
assert.ok(ra.indexOf("Ibero Puebla") < ra.indexOf("Informe"), "newest first");
assert.equal(formatRecentActions([], nowA), "");

// history replay: assistant turns lose code blocks and are bounded; user turns untouched
assert.equal(compactHistoryContent("user", "```x```"), "```x```");
assert.ok(!compactHistoryContent("assistant", shot1).includes("```"));
assert.ok(compactHistoryContent("assistant", "palabra ".repeat(300)).length <= 700);

// prompt: fewer confirmations, no code, no emojis
const sp = buildSystemPrompt({ userContext: "c", routine: "", heuristics: "", summary: "", onboarding: false, calendarSync: "" });
assert.match(sp, /NO pidas confirmacion antes de actuar/);
assert.match(sp, /nunca escribas JSON/);

console.log("verifyAgentPure: all assertions passed");
