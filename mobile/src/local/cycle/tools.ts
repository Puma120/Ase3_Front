// Chat tools for cycle tracking. Only offered to the model when the user turned the feature on.
import { cycleRepo } from "../db";
import type { ToolSpec } from "../llm/toolSpecs";
import { isCycleEnabled } from "./prefs";
import { addDays, dateKey, describeNext, isDateKey, phaseOn, summarizeCycle } from "./pure";

export const CYCLE_TOOL_SPECS: readonly ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "log_period",
      description: "Registra el primer dia de un periodo menstrual. Usala solo si la usuaria dice que le bajo o que empezo su periodo.",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "Primer dia, YYYY-MM-DD. Hoy si no dice otro." },
          length_days: { type: "number", description: "Cuantos dias duro, solo si lo dijo" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_cycle_info",
      description: "Estimacion del ciclo menstrual: fase actual, proximo periodo, ventana fertil y dia del ciclo.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
];

const DISCLAIMER = "Es una estimacion; no sirve como anticonceptivo ni como diagnostico.";
const OFF = "El seguimiento de ciclo esta apagado. Se activa en Ajustes.";

export async function getCycleInfoTool(now: Date = new Date()): Promise<Record<string, unknown>> {
  if (!isCycleEnabled()) return { error: OFF };
  const summary = summarizeCycle(await cycleRepo.listPeriods(), dateKey(now));
  if (!summary) return { error: "Aun no hay registros. Pregunta cuando empezo su ultimo periodo." };
  const today = dateKey(now);
  const phase = phaseOn(summary, today, today);
  return {
    ...summary,
    fase_actual: phase ? { nombre: phase.name, descripcion: phase.about, termina: phase.end } : "periodo retrasado",
    resumen: describeNext(summary),
    aviso: DISCLAIMER,
  };
}

export async function logPeriodTool(args: Record<string, unknown>, now: Date = new Date()): Promise<Record<string, unknown>> {
  if (!isCycleEnabled()) return { error: OFF };
  const today = dateKey(now);
  const date = typeof args.date === "string" && args.date.trim() ? args.date.trim().slice(0, 10) : today;
  if (!isDateKey(date)) return { error: "date debe ser YYYY-MM-DD." };
  if (date > today) return { error: "No se puede registrar un periodo en el futuro." };
  if (date < addDays(today, -730)) return { error: "La fecha es demasiado antigua; confirmala." };
  const raw = Number(args.length_days);
  const length = Number.isInteger(raw) && raw >= 1 && raw <= 14 ? raw : null;
  await cycleRepo.savePeriod(date, length);
  const info = await getCycleInfoTool(now);
  return { saved: date, ...info };
}
