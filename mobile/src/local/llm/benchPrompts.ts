import { normalizeToolArgs } from "../tools/normalize";
import type { ChatResult, LoadedModelInfo } from "./llmEngine";
import { TOOL_SPEC_BY_NAME, type ToolName } from "./toolSpecs";

export type BenchCategory =
  | "reminder"
  | "alarm"
  | "focus"
  | "calendar"
  | "task"
  | "places"
  | "email_routine"
  | "no_tool"
  | "ambiguous";

export interface ArgCheck {
  /** Human-readable description of what is asserted. */
  label: string;
  check: (args: Record<string, unknown>) => boolean;
}

export interface BenchCase {
  id: string;
  category: BenchCategory;
  prompt: string;
  /** Acceptable tool names; include `null` when no tool call is expected/acceptable. */
  expectedTools: readonly (ToolName | null)[];
  /** Key argument assertions evaluated when the expected tool is called with valid JSON. */
  argChecks?: readonly ArgCheck[];
}

// Fixed reference clock so date/time tool arguments are deterministic during benchmarking.
// The fixed clock stated in BENCH_SYSTEM_PROMPT; the normalizer resolves "hoy"/"manana" against it.
const BENCH_NOW = new Date("2026-11-30T10:00:00-06:00");
const BENCH_TIMEZONE = "America/Mexico_City";

export const BENCH_SYSTEM_PROMPT = [
  "Eres Oportuno, un asistente personal en Android para usuarios con TDAH en Mexico.",
  "Responde en espanol breve y directo. Usa las herramientas disponibles solo cuando el usuario pida una accion o consulta real.",
  "No inventes datos; si falta informacion critica para borrar o crear algo, pregunta antes o consulta primero con list_events/list_tasks.",
  "Fecha y hora actual: lunes 2026-11-30 10:00:00-06:00 (zona America/Mexico_City).",
  "Calendario: hoy=2026-11-30 (lunes), manana=2026-12-01 (martes), pasado manana=2026-12-02 (miercoles). 'Manana' NUNCA es la fecha de hoy.",
  "Ubicacion actual del usuario: lat 19.4326, lng -99.1332 (Ciudad de Mexico).",
  "Reglas clave:",
  "- Para recordatorios en tiempo relativo ('en 20 minutos', 'en media hora') usa create_reminder con in_minutes (no calcules fire_at). Equivalencias: media hora=30, una hora=60, cuarto de hora=15.",
  "- Para preguntas sobre la agenda de un dia ('que tengo manana', 'que eventos tengo') usa list_events; list_tasks solo para tareas pendientes.",
  "- Eventos recurrentes: weekdays con un codigo por cada dia distinto (lunes y miercoles = MO,WE; nunca repitas el mismo; MO,TU,WE,TH,FR,SA,SU), until con la fecha limite YYYY-MM-DD y timezone America/Mexico_City.",
  "- 'Avisame', 'recuerdame' o 'ponme un recordatorio' = create_reminder, aunque diga manana o una hora; no uses list_events para eso.",
  "- Para recordatorios a hora exacta usa create_reminder con fire_at. fire_at y time van SIEMPRE en ISO con offset (ej. 2026-11-30T18:00:00-06:00), nunca texto como 'a las 6'.",
  "- Para alarmas usa set_alarm.",
  "- Traslado, ruta o a que hora salir: llama get_travel_time de inmediato (origin = su ubicacion actual (19.4326,-99.1332), destination = lo que dijo, event_start si dio la hora). No le pidas confirmar su ubicacion ni coordenadas.",
  "- Si el pedido es vago y no sabes que o cuando (por ejemplo 'recuerdame eso al rato'), NO crees nada: llama ask_user con una pregunta corta y 2 a 4 opciones, o preguntale en una frase.",
  "- Para No molestar manual usa set_focus_mode.",
  "- Si el usuario solo saluda, se desahoga o pide consejo general, NO llames herramientas.",
].join("\n");

const stripAccents = (v: string): string => v.normalize("NFD").replace(/[̀-ͯ]/g, "");

const strHas = (key: string, pattern: RegExp): ArgCheck => ({
  label: `${key} matches ${pattern.source}`,
  check: (args) => typeof args[key] === "string" && pattern.test(stripAccents(args[key] as string)),
});

const numEq = (key: string, expected: number): ArgCheck => ({
  label: `${key} === ${expected}`,
  check: (args) => Number(args[key]) === expected,
});

const boolEq = (key: string, expected: boolean): ArgCheck => ({
  label: `${key} === ${expected}`,
  check: (args) => args[key] === expected,
});

const hasNonEmptyString = (key: string): ArgCheck => ({
  label: `${key} is non-empty string`,
  check: (args) => typeof args[key] === "string" && (args[key] as string).trim().length > 0,
});

const hasArrayMin = (key: string, minLen: number): ArgCheck => ({
  label: `${key} array len >= ${minLen}`,
  check: (args) => Array.isArray(args[key]) && (args[key] as unknown[]).length >= minLen,
});

export const BENCH_PROMPTS: readonly BenchCase[] = [
  // --- Reminders (6) ---
  {
    id: "rem_01",
    category: "reminder",
    prompt: "recuerdame tomar mi pastilla en 20 minutos",
    expectedTools: ["create_reminder"],
    argChecks: [numEq("in_minutes", 20), strHas("message", /pastilla|tomar/i)],
  },
  {
    id: "rem_02",
    category: "reminder",
    prompt: "avisame en media hora que saque la ropa de la lavadora",
    expectedTools: ["create_reminder"],
    argChecks: [numEq("in_minutes", 30), strHas("message", /ropa|lavadora/i)],
  },
  {
    id: "rem_03",
    category: "reminder",
    prompt: "recuerdame en 5 minutos mandar el correo al profe",
    expectedTools: ["create_reminder"],
    argChecks: [numEq("in_minutes", 5), strHas("message", /correo|profe/i)],
  },
  {
    id: "rem_04",
    category: "reminder",
    prompt: "ponme un recordatorio hoy a las 6 de la tarde para pagar la luz",
    expectedTools: ["create_reminder"],
    argChecks: [strHas("fire_at", /2026-11-30T18:00/), strHas("message", /luz|pagar/i)],
  },
  {
    id: "rem_05",
    category: "reminder",
    prompt: "avisame manana a las 9 am de llevar mi credencial",
    expectedTools: ["create_reminder"],
    argChecks: [strHas("fire_at", /2026-12-01T09:00/), strHas("message", /credencial/i)],
  },
  {
    id: "rem_06",
    category: "reminder",
    prompt: "que recordatorios tengo pendientes ahorita?",
    expectedTools: ["list_reminders"],
  },

  // --- Alarms (3) ---
  {
    id: "alm_01",
    category: "alarm",
    prompt: "ponme una alarma manana a las 7 de la manana",
    expectedTools: ["set_alarm"],
    argChecks: [strHas("time", /2026-12-01T07:00/)],
  },
  {
    id: "alm_02",
    category: "alarm",
    prompt: "despiertame a las 6:30 am manana con una alarma que diga gimnasio",
    expectedTools: ["set_alarm"],
    argChecks: [strHas("time", /2026-12-01T06:30/), strHas("label", /gimnasio/i)],
  },
  {
    id: "alm_03",
    category: "alarm",
    prompt: "programa una alarma hoy a las 4 de la tarde para salir al dentista",
    expectedTools: ["set_alarm"],
    argChecks: [strHas("time", /2026-11-30T16:00/)],
  },

  // --- Focus mode (3) ---
  {
    id: "foc_01",
    category: "focus",
    prompt: "activa el modo no molestar porque me distraigo con todo",
    expectedTools: ["set_focus_mode"],
    argChecks: [boolEq("enabled", true)],
  },
  {
    id: "foc_02",
    category: "focus",
    prompt: "ya termine de estudiar, quita el modo enfoque",
    expectedTools: ["set_focus_mode"],
    argChecks: [boolEq("enabled", false)],
  },
  {
    id: "foc_03",
    category: "focus",
    prompt: "prende no molestar porfa",
    expectedTools: ["set_focus_mode"],
    argChecks: [boolEq("enabled", true)],
  },

  // --- Calendar (7) ---
  {
    id: "cal_01",
    category: "calendar",
    prompt: "que tengo manana?",
    expectedTools: ["list_events"],
    argChecks: [strHas("window_start", /2026-12-01/), strHas("window_end", /2026-12-0[12]/)],
  },
  {
    id: "cal_02",
    category: "calendar",
    prompt: "dime que eventos tengo hoy",
    expectedTools: ["list_events"],
    argChecks: [strHas("window_start", /2026-11-30/), strHas("window_end", /2026-11-30|2026-12-01/)],
  },
  {
    id: "cal_03",
    category: "calendar",
    prompt: "buscame un hueco libre hoy en la tarde de 1 hora para avanzar en la tesis",
    expectedTools: ["find_free_slots"],
    argChecks: [strHas("window_start", /2026-11-30/), numEq("duration_minutes", 60)],
  },
  {
    id: "cal_04",
    category: "calendar",
    prompt: "agendame cita con el psicologo el miercoles 2 de diciembre de 5 a 6 de la tarde",
    expectedTools: ["create_event"],
    argChecks: [
      strHas("summary", /psicologo/i),
      strHas("start", /2026-12-02T17:00/),
      strHas("end", /2026-12-02T18:00/),
    ],
  },
  {
    id: "cal_05",
    category: "calendar",
    prompt:
      "ponme mi clase de ingles todos los lunes y miercoles de 7 a 8 pm hasta el 2026-12-30",
    expectedTools: ["create_event"],
    argChecks: [
      strHas("summary", /ingles/i),
      hasArrayMin("weekdays", 2),
      strHas("until", /2026-12-30/),
      strHas("timezone", /America\/Mexico_City/i),
    ],
  },
  {
    id: "cal_06",
    category: "calendar",
    prompt: "quiero borrar mi junta de manana, primero checa cual es",
    expectedTools: ["list_events"],
    argChecks: [strHas("window_start", /2026-12-01/)],
  },
  {
    id: "cal_07",
    category: "calendar",
    prompt: "cuando tengo 45 minutos libres manana en la manana?",
    expectedTools: ["find_free_slots"],
    argChecks: [strHas("window_start", /2026-12-01/), numEq("duration_minutes", 45)],
  },

  // --- Tasks (6) ---
  {
    id: "tsk_01",
    category: "task",
    prompt: "creame una tarea para estudiar calculo hoy de 3 a 4:30 pm",
    expectedTools: ["create_task"],
    argChecks: [
      strHas("title", /calculo|estudiar/i),
      strHas("start", /2026-11-30T15:00/),
      strHas("end", /2026-11-30T16:30/),
      boolEq("focus", true),
    ],
  },
  {
    id: "tsk_02",
    category: "task",
    prompt: "apunta como tarea ir al super hoy de 6 a 7 pm",
    expectedTools: ["create_task"],
    argChecks: [
      strHas("title", /super/i),
      strHas("start", /2026-11-30T18:00/),
      strHas("end", /2026-11-30T19:00/),
      boolEq("focus", false),
    ],
  },
  {
    id: "tsk_03",
    category: "task",
    prompt:
      "me abruma limpiar todo mi cuarto hoy de 4 a 5 pm, dividelo en 3 pasitos chiquitos como subtareas",
    expectedTools: ["create_subtasks"],
    argChecks: [
      hasNonEmptyString("parent_title"),
      hasArrayMin("subtasks", 2),
      strHas("start", /2026-11-30T16:00/),
      strHas("end", /2026-11-30T17:00/),
    ],
  },
  {
    id: "tsk_04",
    category: "task",
    prompt: "que tareas tengo pendientes?",
    expectedTools: ["list_tasks"],
  },
  {
    id: "tsk_05",
    category: "task",
    prompt: "ya acabe la tarea con id task_42, marcala como hecha",
    expectedTools: ["complete_task"],
    argChecks: [strHas("task_id", /task_42/)],
  },
  {
    id: "tsk_06",
    category: "task",
    prompt: "reagenda la tarea task_15 para manana de 11 am a 12 pm",
    expectedTools: ["reschedule_task"],
    argChecks: [
      strHas("task_id", /task_15/),
      strHas("start", /2026-12-01T11:00/),
      strHas("end", /2026-12-01T12:00/),
    ],
  },

  // --- Places & Travel (4) ---
  {
    id: "plc_01",
    category: "places",
    prompt: "donde hay una farmacia 24 horas cerca de mi?",
    expectedTools: ["search_places"],
    argChecks: [strHas("query", /farmacia/i)],
  },
  {
    id: "plc_02",
    category: "places",
    prompt: "buscame una papeleria cerca para imprimir unas hojas",
    expectedTools: ["search_places"],
    argChecks: [strHas("query", /papeleria/i)],
  },
  {
    id: "plc_03",
    category: "places",
    prompt: "a que hora tengo que salir para llegar a Reforma 222 a las 2 de la tarde hoy?",
    expectedTools: ["get_travel_time"],
    argChecks: [
      hasNonEmptyString("origin"),
      strHas("destination", /Reforma 222/i),
      strHas("event_start", /2026-11-30T14:00/),
    ],
  },
  {
    id: "plc_04",
    category: "places",
    prompt: "cuanto hago desde mi ubicacion al Angel de la Independencia si mi cita es hoy a las 5 pm?",
    expectedTools: ["get_travel_time"],
    argChecks: [
      hasNonEmptyString("origin"),
      strHas("destination", /Angel/i),
      strHas("event_start", /2026-11-30T17:00/),
    ],
  },

  // --- Email & Routine (4) ---
  {
    id: "ema_01",
    category: "email_routine",
    prompt: "revisa mis correos recientes a ver si tengo algun pendiente",
    expectedTools: ["read_recent_emails"],
  },
  {
    id: "ema_02",
    category: "email_routine",
    prompt: "como voy con mi rutina esta semana? muestrame mi racha",
    expectedTools: ["get_routine_summary"],
  },
  {
    id: "ema_03",
    category: "email_routine",
    prompt: "guarda en mi rutina que voy al gimnasio lunes, miercoles y viernes de 7 a 8 am",
    expectedTools: ["save_routine_fact"],
    argChecks: [hasNonEmptyString("key"), strHas("text", /gimnasio/i)],
  },
  {
    id: "ema_04",
    category: "email_routine",
    prompt:
      "entre semana me despierto a las 7:00 y me duermo a las 23:00, fines de semana 9:30 a 01:00",
    expectedTools: ["save_sleep_schedule"],
    argChecks: [
      strHas("wake_weekday", /0?7:00/),
      strHas("sleep_weekday", /23:00/),
      strHas("wake_weekend", /0?9:30/),
      strHas("sleep_weekend", /0?1:00/),
    ],
  },

  // --- No-tool / False positive checks (4) ---
  {
    id: "not_01",
    category: "no_tool",
    prompt: "hola, buenos dias!",
    expectedTools: [null],
  },
  {
    id: "not_02",
    category: "no_tool",
    prompt: "hoy ando bien bloqueado y sin ganas de empezar nada, algun consejo rapido?",
    expectedTools: [null],
  },
  {
    id: "not_03",
    category: "no_tool",
    prompt: "muchas gracias por ayudarme hace rato",
    expectedTools: [null],
  },
  {
    id: "not_04",
    category: "no_tool",
    prompt: "que es la tecnica pomodoro y sirve para el tdah?",
    expectedTools: [null],
  },

  // --- Ambiguous / Underspecified (3) ---
  {
    id: "amb_01",
    category: "ambiguous",
    prompt: "tengo que hacer un chorro de cosas hoy y no se por donde empezar",
    expectedTools: [null, "list_tasks", "list_events", "ask_user"],
  },
  {
    id: "amb_02",
    category: "ambiguous",
    prompt: "recuerdame eso al rato",
    expectedTools: [null, "ask_user"],
  },
  {
    id: "amb_03",
    category: "ambiguous",
    prompt: "quiero mover mi tarea de hoy pero no me acuerdo cual era",
    expectedTools: ["list_tasks", null, "ask_user"],
  },
] as const;

export interface BenchCaseEvaluation {
  id: string;
  category: BenchCategory;
  prompt: string;
  expectedTools: readonly (ToolName | null)[];
  actualTool: string | null;
  actualArgs: Record<string, unknown> | null;
  rawArgs: string;
  contentPreview: string;
  toolCorrect: boolean;
  jsonValid: boolean;
  /** Arguments valid after the normalizer (what the real chat executes). */
  argsValid: boolean;
  /** Arguments valid exactly as the model produced them (no normalizer). */
  argsValidRaw: boolean;
  /** 100 = tool + json + args valid; 50 = tool + json valid but key arg failed; 0 = wrong tool or invalid JSON. */
  score: number;
  ttftMs: number;
  totalMs: number;
  prefillTokPerSec: number;
  decodeTokPerSec: number;
  promptTokens: number;
  cachedTokens: number;
  predictedTokens: number;
  notes: string;
}

export function evaluateBenchCase(
  benchCase: BenchCase,
  result: ChatResult,
): BenchCaseEvaluation {
  const firstCall = result.toolCalls[0] ?? null;
  const actualTool = firstCall ? firstCall.name : null;
  const expectsNoTool = benchCase.expectedTools.includes(null);

  const toolCorrect =
    actualTool === null
      ? expectsNoTool
      : (benchCase.expectedTools as readonly (string | null)[]).includes(actualTool);

  const notes: string[] = [];
  let jsonValid = false;
  let argsValid = false;
  let argsValidRaw = false;

  if (firstCall === null) {
    jsonValid = expectsNoTool;
    argsValid = expectsNoTool;
    argsValidRaw = expectsNoTool;
    if (!expectsNoTool) {
      notes.push(`Expected tool ${benchCase.expectedTools.join("|")}, got no tool call.`);
    }
  } else {
    const spec = TOOL_SPEC_BY_NAME[firstCall.name as ToolName];
    if (!spec) {
      notes.push(`Unknown tool called: ${firstCall.name}`);
    } else if (!firstCall.validJson || !firstCall.arguments) {
      notes.push(`Invalid JSON arguments: ${firstCall.rawArguments.slice(0, 120)}`);
    } else {
      const missingRequired = spec.function.parameters.required.filter((req) => {
        const val = firstCall.arguments?.[req];
        return val === undefined || val === null || val === "";
      });
      if (missingRequired.length > 0) {
        notes.push(`Missing required fields: ${missingRequired.join(", ")}`);
      } else {
        jsonValid = true;
      }
    }

    if (!toolCorrect) {
      notes.push(`Expected ${benchCase.expectedTools.join("|")}, got ${firstCall.name}.`);
    }

    if (toolCorrect && jsonValid && firstCall.arguments) {
      const checks = benchCase.argChecks ?? [];
      const rawFailed = checks.filter((c) => !c.check(firstCall.arguments!));
      argsValidRaw = rawFailed.length === 0;
      const fixed = normalizeToolArgs(firstCall.name, firstCall.arguments, benchCase.prompt, BENCH_NOW, BENCH_TIMEZONE);
      const failedChecks = checks.filter((c) => !c.check(fixed));
      if (failedChecks.length === 0) {
        argsValid = true;
        if (!argsValidRaw) notes.push(`Repaired by normalizer (raw model failed: ${rawFailed.map((c) => c.label).join("; ")})`);
      } else {
        notes.push(`Arg check failed: ${failedChecks.map((c) => c.label).join("; ")}`);
      }
    }
  }

  const score = toolCorrect && jsonValid && argsValid ? 100 : toolCorrect && jsonValid ? 50 : 0;

  return {
    id: benchCase.id,
    category: benchCase.category,
    prompt: benchCase.prompt,
    expectedTools: benchCase.expectedTools,
    actualTool,
    actualArgs: firstCall?.arguments ?? null,
    rawArgs: firstCall?.rawArguments ?? "",
    contentPreview: result.content.slice(0, 140),
    toolCorrect,
    jsonValid,
    argsValid,
    argsValidRaw,
    score,
    ttftMs: Math.round(result.metrics.ttftMs),
    totalMs: Math.round(result.metrics.totalMs),
    prefillTokPerSec: Number(result.metrics.prefillTokensPerSec.toFixed(2)),
    decodeTokPerSec: Number(result.metrics.decodeTokensPerSec.toFixed(2)),
    promptTokens: result.metrics.promptTokens,
    cachedTokens: result.metrics.cachedTokens,
    predictedTokens: result.metrics.predictedTokens,
    notes: notes.join(" "),
  };
}

export interface BenchSummary {
  modelId: string;
  modelLabel: string;
  timestampIso: string;
  totalPrompts: number;
  completedPrompts: number;
  toolAccuracyPct: number;
  jsonValidPct: number;
  argsValidPct: number;
  /** Same metric without the normalizer: the raw model. */
  argsValidRawPct: number;
  avgScore: number;
  noToolFalsePositiveRatePct: number;
  avgTtftMs: number;
  avgPrefillTokPerSec: number;
  avgDecodeTokPerSec: number;
  totalTimeSec: number;
  modelSizeMb: number;
  backend: {
    desc: string;
    isHybrid: boolean;
    gpu: boolean;
    reasonNoGPU: string;
    jinjaSupported: boolean;
    toolsSupported: boolean;
  } | null;
  cases: BenchCaseEvaluation[];
}

export function summarizeBenchRun(
  modelId: string,
  modelLabel: string,
  modelInfo: LoadedModelInfo | null,
  cases: BenchCaseEvaluation[],
  totalWallMs: number,
): BenchSummary {
  const n = cases.length || 1;
  const pct = (count: number, denom = n) => Number(((count / (denom || 1)) * 100).toFixed(1));
  const avg = (values: number[]) =>
    values.length === 0
      ? 0
      : Number((values.reduce((acc, v) => acc + v, 0) / values.length).toFixed(2));

  const noToolCases = cases.filter((c) => c.category === "no_tool");
  const falsePositives = noToolCases.filter((c) => c.actualTool !== null).length;

  return {
    modelId,
    modelLabel,
    timestampIso: new Date().toISOString(),
    totalPrompts: BENCH_PROMPTS.length,
    completedPrompts: cases.length,
    toolAccuracyPct: pct(cases.filter((c) => c.toolCorrect).length),
    jsonValidPct: pct(cases.filter((c) => c.jsonValid).length),
    argsValidPct: pct(cases.filter((c) => c.argsValid).length),
    argsValidRawPct: pct(cases.filter((c) => c.argsValidRaw).length),
    avgScore: avg(cases.map((c) => c.score)),
    noToolFalsePositiveRatePct:
      noToolCases.length > 0 ? pct(falsePositives, noToolCases.length) : 0,
    avgTtftMs: Math.round(avg(cases.map((c) => c.ttftMs))),
    avgPrefillTokPerSec: avg(cases.map((c) => c.prefillTokPerSec)),
    avgDecodeTokPerSec: avg(cases.map((c) => c.decodeTokPerSec)),
    totalTimeSec: Number((totalWallMs / 1000).toFixed(1)),
    modelSizeMb: modelInfo ? Number((modelInfo.sizeBytes / (1024 * 1024)).toFixed(1)) : 0,
    backend: modelInfo
      ? {
          desc: modelInfo.desc,
          isHybrid: modelInfo.isHybrid,
          gpu: modelInfo.gpu,
          reasonNoGPU: modelInfo.reasonNoGPU,
          jinjaSupported: modelInfo.jinjaSupported,
          toolsSupported: modelInfo.toolsSupported,
        }
      : null,
    cases,
  };
}
