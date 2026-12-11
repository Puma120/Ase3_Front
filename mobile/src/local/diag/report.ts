// Builds the text report the user can share to diagnose a problem. No message text, no personal data:
// only versions, counts, settings flags and the diagnostic log.
import { getDb, profileRepo, settingsRepo, agentStateRepo } from "../db";
import { getLogText } from "./log";

const COUNTS: [string, string][] = [
  ["events", "SELECT COUNT(*) AS n FROM events"],
  ["events_from_google", "SELECT COUNT(*) AS n FROM events WHERE google_event_id IS NOT NULL"],
  ["tasks_active", "SELECT COUNT(*) AS n FROM scheduled_tasks WHERE status = 'active'"],
  ["tasks_done", "SELECT COUNT(*) AS n FROM scheduled_tasks WHERE status = 'done'"],
  ["reminders_pending", "SELECT COUNT(*) AS n FROM reminders WHERE status = 'pending'"],
  ["reminders_sent", "SELECT COUNT(*) AS n FROM reminders WHERE status = 'sent'"],
  ["chat_messages", "SELECT COUNT(*) AS n FROM chat_messages"],
  ["notifications", "SELECT COUNT(*) AS n FROM notifications"],
  ["profile_facts", "SELECT COUNT(*) AS n FROM profile_facts"],
  ["rag_embeddings", "SELECT COUNT(*) AS n FROM rag_embeddings"],
];

async function section(title: string, body: () => Promise<string[]>): Promise<string> {
  try {
    return [`## ${title}`, ...(await body())].join("\n");
  } catch (e) {
    return `## ${title}\n(no disponible: ${e instanceof Error ? e.message : "error"})`;
  }
}

export async function buildReport(info: Record<string, string>, now: Date = new Date()): Promise<string> {
  const parts: string[] = [`Registro de Oportuno - ${now.toISOString()}`];
  parts.push(
    await section("App", async () => Object.entries(info).map(([k, v]) => `${k}: ${v}`)),
  );
  parts.push(
    await section("Datos (solo conteos)", async () => {
      const db = await getDb();
      const lines: string[] = [];
      for (const [label, sql] of COUNTS) {
        try {
          const res = await db.execute(sql);
          lines.push(`${label}: ${Number(res.rows[0]?.n ?? 0)}`);
        } catch {
          lines.push(`${label}: n/a`);
        }
      }
      return lines;
    }),
  );
  parts.push(
    await section("Configuracion", async () => {
      const [s, params, onboarding, calendarSync] = await Promise.all([
        settingsRepo.getSettings(),
        agentStateRepo.getAgentParams(),
        profileRepo.getOnboarding(),
        profileRepo.getCalendarSync(),
      ]);
      return [
        `timezone: ${s.timezone}`,
        `work_hours: ${s.work_start_hour}-${s.work_end_hour}`,
        `quiet_hours: ${s.quiet_hours_enabled ? `${s.quiet_start_hour}-${s.quiet_end_hour}` : "off"}`,
        `proactive_suggestions: ${s.proactive_suggestions_enabled}`,
        `focus_mode: ${s.focus_mode_enabled}`,
        `agent_params: window=${params.short_term_memory_window} rag_top_k=${params.rag_top_k} temp=${params.llm_temperature}`,
        `onboarding: ${onboarding}`,
        `calendar_sync: ${calendarSync}`,
      ];
    }),
  );
  parts.push(`## Log (mas reciente al final)\n${getLogText() || "(vacio)"}`);
  return parts.join("\n\n");
}
