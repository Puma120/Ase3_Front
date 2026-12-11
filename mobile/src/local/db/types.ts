import type { QueryResult, Scalar } from "@op-engineering/op-sqlite";

/**
 * Minimal execution contract satisfied by both op-sqlite DB and Transaction.
 * Allows every repository function to run standalone or inside a transaction.
 */
export interface SqlExecutor {
  execute: (query: string, params?: Scalar[]) => Promise<QueryResult>;
}

export interface UserIdentity {
  email: string | null;
  full_name: string | null;
}

export interface UserSettings {
  timezone: string;
  work_start_hour: number;
  work_end_hour: number;
  proactive_suggestions_enabled: boolean;
  focus_mode_enabled: boolean;
  quiet_hours_enabled: boolean;
  quiet_start_hour: number;
  quiet_end_hour: number;
}

export type UserSettingsPatch = Partial<UserSettings>;

export type OnboardingStatus = "pending" | "done" | "skipped";
export type CalendarSyncStatus = "none" | "pending" | "done" | "skipped";

export interface SleepSchedule {
  timezone?: string | null;
  wake_weekday?: string | null;
  sleep_weekday?: string | null;
  wake_weekend?: string | null;
  sleep_weekend?: string | null;
}

export interface ProfileFact {
  key: string;
  text: string;
  until: string | null; // YYYY-MM-DD or null
  updated_at: string;
}

export interface UserProfile {
  onboarding: OnboardingStatus;
  calendar_sync: CalendarSyncStatus;
  schedule: SleepSchedule;
  facts: Record<string, ProfileFact>;
  updated_at: string;
}

export type ScheduledTaskStatus = "active" | "done" | "gone";

export interface ScheduledTask {
  task_id: string;
  event_id: string | null;
  parent_task_id: string | null;
  title: string;
  notes: string;
  start_at: string;
  end_at: string;
  due_at: string | null;
  focus: boolean;
  status: ScheduledTaskStatus;
  created_at: string;
  updated_at: string;
}

export interface LocalEventRecurrence {
  weekdays?: string[];
  until?: string;
  timezone?: string;
}

export interface LocalEvent {
  id: string;
  google_event_id: string | null;
  summary: string;
  description: string;
  location: string | null;
  start_at: string;
  end_at: string;
  all_day: boolean;
  recurrence: LocalEventRecurrence | null;
  created_at: string;
  updated_at: string;
}

export type ReminderStatus = "pending" | "sent" | "failed" | "cancelled";

export interface Reminder {
  id: string;
  title: string;
  message: string;
  fire_at: string;
  status: ReminderStatus;
  attempts: number;
  local_notification_id: string | null;
  created_at: string;
}

export type ActivityKind =
  | "task_created"
  | "task_completed"
  | "task_rescheduled"
  | "event_scheduled"
  | "event_deleted"
  | "email_summarized"
  | "device_command_sent";

export interface ActivityLog {
  id: number;
  kind: ActivityKind;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface RoutinesSummary {
  streak_days: number;
  week: { date: string; count: number }[];
  completed_week: number;
  created_week: number;
  scheduled_week: number;
}

export type ChatRole = "user" | "assistant";

export interface ChatMessage {
  id: number;
  role: ChatRole;
  content: string;
  created_at: string;
}

export interface ChatSummary {
  summary: string;
  summarized_until: string | null;
  updated_at: string;
}

export interface AgentPendingAction {
  id: number;
  tool: string;
  arguments: Record<string, unknown>;
  created_at: string;
  expires_at: string;
}

export interface AgentParams {
  short_term_memory_window: number;
  rag_top_k: number;
  llm_temperature: number;
}

export type AgentParamsPatch = Partial<AgentParams>;

export interface UserLocation {
  lat: number;
  lng: number;
  accuracy: number | null;
  updated_at: string;
}

export interface UserState {
  last_seen: string | null;
  focus_on: boolean;
  location: UserLocation | null;
}

export type NotificationDeliveryStatus =
  | "pending"
  | "sent"
  | "quiet"
  | "no_device"
  | "failed";

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  dedupe_key: string;
  read: boolean;
  delivery_status: NotificationDeliveryStatus;
  created_at: string;
}

export type EmbeddingSource = "chat" | "fact" | "note";

export interface VectorDocumentInput {
  id?: string;
  source?: EmbeddingSource;
  text: string;
  vector: Float32Array | number[];
  createdAt?: string;
}

export interface VectorSearchOptions {
  topK?: number;
  minScore?: number;
  source?: EmbeddingSource;
  excludePrefixes?: string[];
}

export interface VectorSearchHit {
  id: string;
  source: EmbeddingSource;
  text: string;
  score: number;
  created_at: string;
}

export interface VectorStore {
  upsert(doc: VectorDocumentInput): Promise<string>;
  search(
    queryVector: Float32Array | number[],
    options?: VectorSearchOptions,
  ): Promise<VectorSearchHit[]>;
  deleteById(id: string): Promise<void>;
  purgeOlderThan(cutoffIso: string): Promise<number>;
  count(): Promise<number>;
}
