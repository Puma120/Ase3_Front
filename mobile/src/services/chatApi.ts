// Chat services backed by local SQLite and the on-device agent.

import { runAgentTurn } from "../local/agent/agent";
import type { AgentChoice, AgentStep } from "../local/agent/pure";
import { chatMessagesRepo, profileRepo } from "../local/db";
import { getChatLocation } from "../native/location";
import { refreshProactive } from "../native/push";
import type { CalendarSyncStatus, OnboardingStatus } from "../local/db";

export { ModelNotReadyError } from "../local/agent/agent";
export type { AgentChoice, AgentStep, CalendarSyncStatus, OnboardingStatus };

export interface DeviceCommand {
  command: string;
  payload: Record<string, unknown>;
}

export interface ChatReply {
  response: string;
  device_commands: DeviceCommand[];
  /** The agent closed the initial routine setup in this turn. */
  onboarding_done?: boolean;
  /** Tap-able answers when the agent asked a clarifying question. */
  choices?: AgentChoice[];
}

// Device timezone (IANA): the agent reads "a las 6" in the user's real zone even when they travel.
function deviceTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** `onPartial` receives the streamed text of the final answer. */
export async function sendMessage(
  message: string,
  onboarding = false,
  onPartial?: (text: string) => void,
  onStatus?: (steps: AgentStep[]) => void,
): Promise<ChatReply> {
  const where = await getChatLocation();
  const reply = await runAgentTurn({ message, onboarding, timezone: deviceTimezone(), location: where, onPartial, onStatus });
  void refreshProactive(); // new reminders/events/tasks must get their scheduled alerts
  return reply;
}

export const getOnboarding = (): Promise<OnboardingStatus> => profileRepo.getOnboarding();

export async function skipOnboarding(): Promise<{ status: OnboardingStatus }> {
  await profileRepo.setOnboarding("skipped");
  return { status: "skipped" };
}

export const getCalendarSync = (): Promise<CalendarSyncStatus> => profileRepo.getCalendarSync();

export async function skipCalendarSync(): Promise<{ status: CalendarSyncStatus }> {
  await profileRepo.setCalendarSync("skipped");
  return { status: "skipped" };
}

/** Asks the agent to schedule the saved routine until `until` (YYYY-MM-DD). */
export async function syncRoutine(until: string): Promise<ChatReply> {
  const reply = await runAgentTurn({
    message: `Agenda mi rutina en mi calendario hasta el ${until}.`,
    timezone: deviceTimezone(),
    calendarSyncUntil: until,
  });
  void refreshProactive();
  return reply;
}

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export async function getHistory(limit = 30): Promise<HistoryMessage[]> {
  const rows = await chatMessagesRepo.getRecentMessages(limit);
  return rows.map((m) => ({ role: m.role, content: m.content, created_at: m.created_at }));
}
