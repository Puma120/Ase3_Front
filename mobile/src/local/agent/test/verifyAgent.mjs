// Run via `npm run test:local`.
// Real agent loop + memory + tools over in-memory SQLite, with a scripted LLM.
import assert from "node:assert/strict";

import { releaseAgent, runAgentTurn, warmUpAgent } from "../agent.ts";
import { setLangsmithFetch, setLangsmithPref } from "../../diag/langsmith.ts";
import { setCloudFetch } from "../../llm/cloudLlm.ts";
import { getLlmProvider, setLlmProvider } from "../../llm/provider.ts";
import { getItem } from "../../../services/localStore.ts";
import { getLogText } from "../../diag/log.ts";
import {
  agentStateRepo,
  chatMessagesRepo,
  chatSummariesRepo,
  createVectorStore,
  eventsRepo,
  profileRepo,
  remindersRepo,
  tasksRepo,
} from "../../db/index.ts";

const iso = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = (name, args, id = "c1") => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const idle = () => sleep(150);

let script = [];
// Background summary compaction also calls the model: answer it without consuming the turn script.
const isSummaryCall = (params) => /^Mantienes la memoria/.test(params.messages[0]?.content ?? "");
globalThis.__llm = (params) => {
  if (isSummaryCall(params)) return { content: "- Resumen automatico de prueba." };
  const next = script.shift();
  assert.ok(next, "unexpected LLM call; last messages=" + JSON.stringify(params.messages.slice(-2)));
  return typeof next === "function" ? next(params) : next;
};
const calls = () => globalThis.__llmCalls.filter((p) => !isSummaryCall(p));

// Turn 1: tool round then final answer
script = [
  { tool_calls: [call("create_event", { summary: "Dentista", start: iso(30), end: iso(31) })] },
  { content: "Listo, agende tu cita con el dentista." },
];
const stepSnapshots = [];
const r1 = await runAgentTurn({
  message: "Agenda dentista manana a las 5 de la tarde",
  timezone: "America/Mexico_City",
  onStatus: (steps) => stepSnapshots.push(steps),
});
assert.equal(r1.response, "Listo, agende tu cita con el dentista.");
assert.equal((await eventsRepo.listEventsInWindow(iso(0), iso(100))).length, 1);
const first = calls()[0];
assert.equal(first.messages[0].role, "system");
assert.equal(first.messages.filter((m) => m.role === "system").length, 1);
assert.match(first.messages[0].content, /Calendario de los proximos 14 dias/);
assert.match(first.messages.at(-1).content, /^\[Ahora: /);
assert.equal(first.tools.length, 21); // 20 tools + ask_user
assert.ok(first.tools.some((t) => t.function.name === "ask_user"));
// live steps: (first turn only) waking the model -> understanding -> the real tool -> preparing the answer, each ending done
const finalSteps = stepSnapshots.at(-1);
assert.deepEqual(finalSteps.map((x) => x.label), [
  "Despertando al asistente (la primera vez tarda)",
  "Entendiendo tu mensaje",
  "Agendando en tu calendario",
  "Preparando la respuesta",
]);
assert.ok(finalSteps.every((x) => x.state === "done"));
assert.ok(stepSnapshots.some((snap) => snap.some((x) => x.state === "running")), "steps must show a running state first");
const second = calls()[1];
const assistantTurn = second.messages.find((m) => m.role === "assistant" && m.tool_calls);
assert.equal(assistantTurn.tool_calls[0].function.name, "create_event");
const toolTurn = second.messages.find((m) => m.role === "tool");
assert.equal(toolTurn.tool_call_id, "c1");
assert.match(toolTurn.content, /Dentista/);
const hist = await chatMessagesRepo.getRecentMessages(10);
assert.deepEqual(hist.map((m) => m.role), ["user", "assistant"]);
assert.equal(hist[0].content, "Agenda dentista manana a las 5 de la tarde"); // stored without the volatile preface

// Turn 2: plain chat, history is replayed, small talk is not indexed
await idle();
script = [{ content: "Hola, aqui estoy." }];
await runAgentTurn({ message: "hola" });
const t2 = calls().at(-1);
assert.ok(t2.messages.some((m) => m.role === "assistant" && m.content.startsWith("Listo, agende")));
await idle();
assert.equal(await createVectorStore().count(), 1); // only the dentist exchange was indexed

// RAG: once the dentist exchange is out of the history window, a related query recalls it
for (let i = 0; i < 8; i++) await chatMessagesRepo.appendExchange("relleno " + i, "respuesta " + i); // pushes the dentist exchange out of the 7-message window
script = [{ content: "ok" }];
await runAgentTurn({ message: "agenda dentista cita manana" });
const t3 = calls().at(-1);
assert.match(t3.messages.at(-1).content, /Contexto relevante del historial/);
await idle();

// Invalid tool arguments are reported to the model, not executed
script = [
  { tool_calls: [{ id: "bad", type: "function", function: { name: "create_task", arguments: "{oops" } }] },
  (p) => {
    assert.match(p.messages.find((m) => m.role === "tool").content, /Argumentos invalidos/);
    return { content: "No pude crearla, dime la hora." };
  },
];
const r4 = await runAgentTurn({ message: "crea tarea informe" });
assert.match(r4.response, /dime la hora/);
await idle();

// Prompt-injection guard end to end: list_events then a write in the same turn is blocked and parked
script = [
  {
    tool_calls: [
      call("list_events", { window_start: iso(0), window_end: iso(48) }, "a"),
      call("create_task", { title: "Inyectada", start: iso(2), end: iso(3) }, "b"),
    ],
  },
  { content: "Hay una cita; para crear la tarea confirmame." },
];
await runAgentTurn({ message: "que tengo" });
assert.ok(!(await tasksRepo.listActiveTasks()).some((t) => t.title === "Inyectada"));
assert.equal((await agentStateRepo.getPendingActions()).length, 1);
await idle();
script = [
  (p) => {
    assert.match(p.messages.at(-1).content, /Acciones pendientes de confirmacion/);
    return { content: "Entendido." };
  },
];
await runAgentTurn({ message: "si, creala" });
await idle();

// ask_user: the model is unsure -> the user gets tap-able options; other calls in the same round are NOT executed
script = [
  {
    tool_calls: [
      call("ask_user", { question: "¿Cuál evento borro?", options: ["Junta 9 am", "Cita 4 pm", "Junta 9 am"] }, "q"),
      call("create_task", { title: "No debe crearse", start: iso(2), end: iso(3) }, "t"),
    ],
  },
];
const rq = await runAgentTurn({ message: "borra mi junta" });
assert.equal(rq.response, "¿Cuál evento borro?");
assert.deepEqual(rq.choices, [{ label: "Junta 9 am" }, { label: "Cita 4 pm" }]);
assert.equal(script.length, 0, "only one llm call: the question ends the turn");
assert.ok(!(await tasksRepo.listActiveTasks()).some((t) => t.title === "No debe crearse"));
const histQ = await chatMessagesRepo.getRecentMessages(2);
assert.equal(histQ[1].content, "¿Cuál evento borro?");
await idle();

// ask_user with fewer than 2 usable options still works as a plain question (no buttons)
script = [{ tool_calls: [call("ask_user", { question: "¿Para cuándo?", options: ["Solo una"] }, "q2")] }];
const rq2 = await runAgentTurn({ message: "recuerdame eso" });
assert.equal(rq2.response, "¿Para cuándo?");
assert.equal(rq2.choices, undefined);
await idle();

// Bare "a las 5" in a scheduling request: two buttons, NO model call, exchange stored
const callsBefore = calls().length;
script = [];
const rc5 = await runAgentTurn({ message: "Agenda dentista manana a las 5" });
assert.equal(calls().length, callsBefore, "no llm call for the am/pm question");
assert.equal(rc5.response, "¿A las 5:00 de la mañana o de la tarde?");
assert.deepEqual(rc5.choices.map((c) => c.label), ["5:00 am", "5:00 pm"]);
// tapping a button sends a self-contained message that goes through the normal flow (and does not ask again)
script = [{ content: "Listo, quedó para mañana a las 5 pm." }];
const rtap = await runAgentTurn({ message: rc5.choices[1].send });
assert.equal(rtap.choices, undefined);
assert.equal(script.length, 0);
// not intercepted during onboarding (interview answers like "me despierto a las 7")
script = [{ content: "Anotado." }];
const ron = await runAgentTurn({ message: "me despierto a las 7", onboarding: true });
assert.equal(ron.choices, undefined);
assert.equal(script.length, 0);
await idle();

// Unbacked claim: "agende" with no tool call is pushed back once, the corrected answer is what the user sees
script = [
  { content: "Listo, agendé tu cita para mañana." },
  (p) => {
    assert.match(p.messages.at(-1).content, /Aviso interno/);
    return { content: "Todavia no esta hecho. ¿A que hora la quieres?" };
  },
];
const rc = await runAgentTurn({ message: "agenda una cita manana" });
assert.match(rc.response, /Todavia no esta hecho/);
assert.equal(script.length, 0);
const histC = await chatMessagesRepo.getRecentMessages(2);
assert.ok(!histC.some((m) => /Aviso interno/.test(m.content)), "the internal nudge must not be stored in the history");
await idle();

// A claim that IS backed by a successful write tool is not retried
script = [
  { tool_calls: [call("create_reminder", { message: "Agua", in_minutes: 5 }, "r")] },
  { content: "Listo, te programé el recordatorio." },
];
const rb = await runAgentTurn({ message: "recuerdame tomar agua en 5 minutos" });
assert.match(rb.response, /programé/);
assert.equal(script.length, 0);
await idle();

// Onboarding: schedule + finish flag, interview prompt
script = [
  {
    tool_calls: [
      call("save_sleep_schedule", { wake_weekday: "07:00", sleep_weekday: "23:00", wake_weekend: "09:00", sleep_weekend: "00:30" }, "s"),
    ],
  },
  { tool_calls: [call("finish_onboarding", {}, "f")] },
  { content: "Todo guardado." },
];
const r5 = await runAgentTurn({ message: "me despierto a las 7", onboarding: true });
assert.equal(r5.onboarding_done, true);
assert.equal(await profileRepo.getOnboarding(), "done");
assert.match(calls().at(-3).messages[0].content, /MODO PLATICA INICIAL/);
await idle();

// Calendar sync mode: create_event marks the routine as synced
script = [
  { tool_calls: [call("create_event", { summary: "Clases", start: iso(24), end: iso(26), weekdays: ["MO"], until: "2027-06-01" }, "e")] },
  { content: "Agendado." },
];
await runAgentTurn({ message: "Agenda mi rutina", calendarSyncUntil: "2027-06-01" });
assert.match(calls().at(-2).messages[0].content, /MODO AGENDAR RUTINA/);
assert.equal(await profileRepo.getCalendarSync(), "done");
await idle();

// Compaction: pile up messages, next turn folds the old ones into a summary
for (let i = 0; i < 20; i++) await chatMessagesRepo.appendExchange(`mensaje ${i}`, `respuesta ${i}`);
script = [{ content: "ok" }, { content: "- Resumen: dentista, rutina guardada." }];
await runAgentTurn({ message: "que tal el dia" });
await sleep(400);
const summary = await chatSummariesRepo.getChatSummary();
assert.match(summary.summary, /Resumen/);
script = [
  (p) => {
    assert.match(p.messages[0].content, /Resumen de la conversacion anterior/);
    return { content: "ok" };
  },
];
await runAgentTurn({ message: "seguimos" });
await idle();

// Warmup primes the cache with a 1-token completion and never throws
script = [{ content: "" }];
await warmUpAgent();
assert.equal(calls().at(-1).n_predict, 1);

// Diagnostic log: timings and tool outcomes are recorded, user text is not
const log = getLogText();
assert.match(log, /\[agent\] turn ok total=\d+ms llm_calls=2 ttft=.*tools=\[create_event:ok\]/);
assert.match(log, /tools=\[__none__\]|tools=\[\]/);
assert.ok(!log.includes("Agenda dentista"), "log must not contain message text");
assert.ok(!log.includes("Dentista"), "log must not contain tool arguments");

// Text tool call recovery: the model prints a ```json block instead of calling the tool -> it is executed, the
// user sees only the real answer (no JSON, no tool name, no emoji), and nobody is asked to "confirm"
script = [
  { content: 'Creo el evento:\n```json\n{"summary":"Expo Ibero","start":"' + iso(40) + '","end":"' + iso(41) + '","timezone":"America/Mexico_City"}\n```\n¿Listo para confirmar?' },
  { content: "✅ Listo, quedó **Expo Ibero** agendado." },
];
const rr = await runAgentTurn({ message: "Crea el evento en mi calendario" });
assert.equal(script.length, 0);
assert.equal(rr.response, "Listo, quedó **Expo Ibero** agendado.");
assert.ok((await eventsRepo.listEventsInWindow(iso(0), iso(100))).some((e) => e.summary === "Expo Ibero"), "the event must really exist");
assert.match(getLogText(), /recovered text tool call: create_event/);
await idle();

// Continuity: what was done a moment ago is told to the model on the next turn, and a bare "si" gets the confirm hint
script = [
  (p) => {
    const last = p.messages.at(-1).content;
    assert.match(last, /Ya hiciste esto hace poco/);
    assert.match(last, /evento "Expo Ibero"/);
    return { content: "Quieres que te recuerde salir a las 8?" };
  },
];
await runAgentTurn({ message: "que mas tengo pendiente" });
await idle();
script = [
  (p) => {
    assert.match(p.messages.at(-1).content, /El usuario confirmo lo que propusiste/);
    return { content: "Hecho." };
  },
];
await runAgentTurn({ message: "Si" });
await idle();
// a "si" that follows a statement (no question mark) does not trigger the hint
script = [{ content: "Anotado." }];
await runAgentTurn({ message: "ok" });
assert.doesNotMatch(calls().at(-1).messages.at(-1).content, /El usuario confirmo/);
await idle();

// The model replays only the last 7 messages, starting at a user message (a leading assistant turn is dropped)
const recentCount = (await chatMessagesRepo.getRecentMessages(40)).length;
script = [{ content: "ok" }];
await runAgentTurn({ message: "pregunta de continuidad" });
const replayed = calls().at(-1).messages.filter((m) => m.role !== "system").length - 1; // minus the new user turn
assert.ok(recentCount > 7);
assert.ok(replayed >= 6 && replayed <= 7, "replayed " + replayed);
const firstReplayed = calls().at(-1).messages.find((m) => m.role !== "system");
assert.equal(firstReplayed.role, "user", "replay must start with a user message");
await idle();

// Cloud provider: Gemini answers (fake fetch), the tools still run on the phone, no local model is touched
process.env.EXPO_PUBLIC_GEMINI_API_KEY = "test-key";
setLlmProvider("cloud");
await releaseAgent(); // the local model is NOT needed in cloud mode
const localCallsBefore = calls().length;
const cloudRequests = [];
const gem = (parts) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts } }], usageMetadata: {} }) });
const cloudScript = [
  gem([{ functionCall: { name: "create_reminder", args: { message: "Llamar a Ana", in_minutes: 15 }, id: "cc1" }, thoughtSignature: "S" }]),
  gem([{ text: "Listo, te aviso en 15 minutos." }]),
];
setCloudFetch(async (url, init) => {
  const body = JSON.parse(init.body);
  // Background summary compaction must not consume the scripted turn answers.
  if (String(body.systemInstruction?.parts?.[0]?.text).startsWith("Mantienes la memoria")) return gem([{ text: "Resumen" }]);
  cloudRequests.push(body);
  return cloudScript.shift();
});
const cloudSteps = [];
const rcloud = await runAgentTurn({ message: "recuerdame en 15 minutos llamar a Ana", onStatus: (st) => cloudSteps.push(st) });
assert.equal(rcloud.response, "Listo, te aviso en 15 minutos.");
assert.equal(calls().length, localCallsBefore, "the on-device model must not be called in cloud mode");
assert.equal(cloudScript.length, 0);
assert.equal(cloudRequests.length, 2);
assert.equal(cloudRequests[0].tools[0].functionDeclarations.length, 21);
assert.equal(cloudRequests[1].contents.at(-1).parts[0].functionResponse.id, "cc1");
assert.equal(cloudRequests[1].contents.at(-2).parts[0].thoughtSignature, "S");
assert.ok(!cloudSteps.at(-1).some((x) => /Despertando/.test(x.label)), "no model wake-up step in cloud mode");
assert.ok((await remindersRepo.listPendingReminders()).some((r) => r.message === "Llamar a Ana"), "the reminder was created locally");
// LangSmith tracing (opt-in): a traced cloud turn is posted as root + llm + tool runs, with the real tool outcome
process.env.EXPO_PUBLIC_LANGSMITH_API_KEY = "ls-test";
const lsPosts = [];
setLangsmithFetch(async (url, init) => {
  lsPosts.push(JSON.parse(init.body).post);
  return { ok: true, status: 200 };
});
cloudScript.push(
  gem([{ functionCall: { name: "create_reminder", args: { message: "Trazado", in_minutes: 3 }, id: "tr1" }, thoughtSignature: "S2" }]),
  gem([{ text: "Listo, trazado." }]),
);
await runAgentTurn({ message: "recuerdame en 3 minutos trazado" });
assert.equal(lsPosts.length, 0, "tracing is off until the user enables it");
cloudScript.push(
  gem([{ functionCall: { name: "create_reminder", args: { message: "Trazado dos", in_minutes: 4 }, id: "tr2" }, thoughtSignature: "S3" }]),
  gem([{ text: "Listo, trazado dos." }]),
);
setLangsmithPref(true);
await runAgentTurn({ message: "recuerdame en 4 minutos trazado dos" });
await sleep(30);
assert.equal(lsPosts.length, 1);
assert.deepEqual(lsPosts[0].map((r) => r.run_type), ["chain", "llm", "tool", "llm"]);
assert.equal(lsPosts[0][0].outputs.response, "Listo, trazado dos.");
assert.equal(lsPosts[0][0].extra.metadata.provider, "cloud");
assert.equal(lsPosts[0][2].name, "create_reminder");
assert.ok(!lsPosts[0][2].error);
setLangsmithPref(false);
setLangsmithFetch(null);
process.env.EXPO_PUBLIC_LANGSMITH_API_KEY = "";

// default provider: with no explicit choice the cloud wins when the build carries its key, the local model otherwise
assert.equal(getLlmProvider(), "cloud"); // explicit "cloud" set above
const stored = getItem("llm_provider");
assert.equal(stored, "cloud");

// a failing cloud surfaces a clear error (the chat shows Reintentar) instead of loading the local model
setCloudFetch(async () => ({ ok: false, status: 403, json: async () => ({ error: { message: "denied" } }) }));
await assert.rejects(() => runAgentTurn({ message: "hola" }), /La nube respondio 403/);
setCloudFetch(null);
setLlmProvider("local");
await idle();

// Release frees the model; the next turn loads it again
await releaseAgent();
script = [{ content: "de vuelta" }];
const rl = await runAgentTurn({ message: "hola de nuevo" });
assert.equal(rl.response, "de vuelta");
assert.match(getLogText(), /model released/);

console.log("verifyAgent: all assertions passed");
process.exit(0); // the embedder idle timer would keep the process alive
