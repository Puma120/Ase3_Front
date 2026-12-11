// On-device proactive engine: evaluates the pure rules over the local SQLite data and
// delivers through an injectable Notifier. No react-native imports; the native layer
// (src/native/push.native.ts) provides the Notifier and calls evaluateNow / sync.
//
// Wall-clock decisions (quiet hours, briefing, "today") use the device's local time zone.
import { isCycleEnabled } from "../cycle/prefs";
import { addDays, dateKey, summarizeCycle, upcomingPhases } from "../cycle/pure";
import { cycleRepo } from "../db";
import { eventsRepo, notificationsRepo, remindersRepo, settingsRepo, tasksRepo } from "../db";
import type { ScheduledTask, UserSettings } from "../db";
import { logError, logEvent } from "../diag/log";
import { listEventsExpanded } from "../services/calendar";
import type { CalendarEventDto } from "../services/calendar";
import {
  briefingAlert,
  departureAlerts,
  inQuietHours,
  localDateKey,
  overdueTaskAlert,
  soonAlert,
  SOON_LEAD_MS,
} from "./rules";
import type { Alert, RuleEvent, RuleTask } from "./rules";

export interface Notifier {
  show(n: {
    id: string;
    title: string;
    body: string;
    data?: Record<string, unknown>;
    sound: boolean;
  }): Promise<void>;
  schedule(n: {
    id: string;
    title: string;
    body: string;
    fireAt: Date;
    data?: Record<string, unknown>;
    sound: boolean;
  }): Promise<string | null>;
  cancelAll(): Promise<void>;
}

export type TravelProvider = (event: RuleEvent) => Promise<number | null>;

const HOUR_MS = 3600_000;
const SCHEDULE_HORIZON_MS = 48 * HOUR_MS;
const EVALUATE_HORIZON_MS = 24 * HOUR_MS;
/** Only ask for travel time when the event starts within this window (same as the backend). */
const TRAVEL_LOOKAHEAD_MS = 180 * 60_000;
/** Safety cap on non-reminder scheduled notifications (Android limits pending alarms). */
const MAX_SCHEDULED_ALERTS = 150;

let notifier: Notifier | null = null;
let travelProvider: TravelProvider | null = null;
let soundPreference: () => boolean = () => false;

export function setNotifier(n: Notifier | null): void {
  notifier = n;
}

export function setTravelProvider(fn: TravelProvider | null): void {
  travelProvider = fn;
}

export function setSoundPreference(fn: () => boolean): void {
  soundPreference = fn;
}

// Serialize the public entry points so a sync and an evaluation never interleave.
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

function isQuiet(settings: UserSettings, at: Date): boolean {
  return (
    settings.quiet_hours_enabled &&
    inQuietHours(at.getHours(), settings.quiet_start_hour, settings.quiet_end_hour)
  );
}

function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

const OCCURRENCE_SUFFIX = /_(\d{4}-\d{2}-\d{2}T[^_]*)$/;

/** Calendar DTOs carry no location; resolve it from the stored event (recurring ids end in _<ISO>). */
async function toRuleEvents(dtos: CalendarEventDto[]): Promise<RuleEvent[]> {
  const cache = new Map<string, string | null>();
  const out: RuleEvent[] = [];
  for (const d of dtos) {
    let location: string | null = null;
    if (!d.all_day) {
      const baseId = OCCURRENCE_SUFFIX.test(d.id) ? d.id.replace(OCCURRENCE_SUFFIX, "") : d.id;
      if (!cache.has(baseId)) {
        cache.set(baseId, (await eventsRepo.getEvent(baseId))?.location ?? null);
      }
      location = cache.get(baseId) ?? null;
    }
    out.push({
      id: d.id,
      summary: d.summary,
      start: d.start,
      end: d.end,
      all_day: d.all_day,
      location,
    });
  }
  return out;
}

const toRuleTask = (t: ScheduledTask): RuleTask => ({
  task_id: t.task_id,
  title: t.title,
  end: t.end_at,
});

const isRootTask = (t: ScheduledTask): boolean => !t.parent_task_id;

/** Reminders the OS already showed: close them and keep a record in the notification list. */
async function reconcileDueReminders(now: Date): Promise<void> {
  for (const r of await remindersRepo.listDueReminders(now.toISOString())) {
    await remindersRepo.markReminderSent(r.id);
    await notificationsRepo.insertNotification({
      kind: "reminder",
      title: r.title || "Recordatorio",
      body: r.message,
      dedupe_key: `reminder:${r.id}`,
      data: { reminder_id: r.id },
      delivery_status: "sent",
    });
  }
}

async function collectAlerts(now: Date, settings: UserSettings): Promise<Alert[]> {
  const alerts: Alert[] = [];
  const dayStart = startOfLocalDay(now);
  const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1);
  const windowEnd = new Date(Math.max(dayEnd.getTime(), now.getTime() + EVALUATE_HORIZON_MS));

  const events = await toRuleEvents(await listEventsExpanded(dayStart, windowEnd));
  const upcoming = events.filter((e) => !e.all_day && new Date(e.start).getTime() > now.getTime());

  for (const event of upcoming) {
    const startsIn = new Date(event.start).getTime() - now.getTime();
    let seconds: number | null = null;
    if (travelProvider && event.location && startsIn <= TRAVEL_LOOKAHEAD_MS) {
      try {
        seconds = await travelProvider(event);
      } catch {
        seconds = null;
      }
    }
    if (seconds !== null) {
      alerts.push(...departureAlerts(event, now, seconds));
    } else {
      const soon = soonAlert(event, now);
      if (soon) alerts.push(soon);
    }
  }

  const active = (await tasksRepo.listActiveTasks()).filter(isRootTask);
  const overdue = (await tasksRepo.listOverdueTasks(now.toISOString(), 200)).filter(isRootTask);
  for (const task of overdue) alerts.push(overdueTaskAlert(toRuleTask(task), now));

  const todayKey = localDateKey(now);
  const dayEvents = events.filter((e) => localDateKey(new Date(e.start)) === todayKey);
  const brief = briefingAlert(dayEvents, active.map(toRuleTask), now, settings.work_start_hour);
  if (brief) alerts.push(brief);
  return alerts;
}

async function evaluate(now: Date): Promise<number> {
  await reconcileDueReminders(now);
  const settings = await settingsRepo.getSettings();
  if (!settings.proactive_suggestions_enabled) return 0;

  const alerts = await collectAlerts(now, settings);
  const quiet = isQuiet(settings, now);
  let shown = 0;
  for (const alert of alerts) {
    const status = !notifier ? "no_device" : quiet ? "quiet" : "sent";
    const res = await notificationsRepo.insertNotification({
      kind: alert.kind,
      title: alert.title,
      body: alert.body,
      dedupe_key: alert.dedupe_key,
      data: alert.data,
      delivery_status: status,
    });
    if (!res.inserted || status !== "sent" || !notifier) continue;
    try {
      // The id equals the one used when scheduling, so the OS replaces instead of duplicating.
      await notifier.show({
        id: alert.dedupe_key,
        title: alert.title,
        body: alert.body,
        data: alert.data,
        sound: soundPreference(),
      });
      shown += 1;
    } catch {
      if (res.notification) await notificationsRepo.updateDeliveryStatus(res.notification.id, "failed");
    }
  }
  return shown;
}

/**
 * Evaluates the rules now. Due reminders are reconciled (the OS already showed them);
 * alerts are stored deduplicated and shown unless quiet hours apply. Returns how many were shown.
 */
export function evaluateNow(now: Date = new Date()): Promise<number> {
  return serialize(async () => {
    try {
      const shown = await evaluate(now);
      if (shown > 0) logEvent("proactive", `evaluate shown=${shown}`);
      return shown;
    } catch (e) {
      logError("proactive", "evaluate failed", e);
      throw e;
    }
  });
}

async function sync(now: Date): Promise<number> {
  if (!notifier) return 0;
  await notifier.cancelAll();
  const settings = await settingsRepo.getSettings();
  const sound = soundPreference();
  const horizon = new Date(now.getTime() + SCHEDULE_HORIZON_MS);
  let count = 0;

  // Reminders asked by the user: never silenced, scheduled even beyond the horizon.
  for (const r of await remindersRepo.listPendingReminders()) {
    const fireAt = new Date(r.fire_at);
    if (!(fireAt.getTime() > now.getTime())) continue;
    const id = await notifier.schedule({
      id: `reminder:${r.id}`,
      title: r.title || "Recordatorio",
      body: r.message,
      fireAt,
      data: { reminder_id: r.id },
      sound,
    });
    await remindersRepo.setLocalNotificationId(r.id, id);
    if (id) count += 1;
  }
  // Cycle heads-up, two days early. The text stays vague because it shows on the lock screen.
  if (isCycleEnabled()) {
    const cycle = summarizeCycle(await cycleRepo.listPeriods(), dateKey(now));
    if (cycle) {
      const [y, m, d] = addDays(cycle.next_start, -2).split("-").map(Number);
      const fireAt = new Date(y, m - 1, d, settings.work_start_hour);
      if (fireAt.getTime() > now.getTime()) {
        const id = await notifier.schedule({
          id: `cycle:${cycle.next_start}`,
          title: "Oportuno",
          body: "Tienes un aviso personal para estos días.",
          fireAt,
          data: {},
          sound,
        });
        if (id) count += 1;
      }
      // Same discretion when a new phase starts.
      for (const phase of upcomingPhases(cycle, dateKey(now)).filter((p) => p.key !== "menstrual").slice(0, 3)) {
        const [py, pm, pd] = phase.start.split("-").map(Number);
        const id = await notifier.schedule({
          id: `cycle-phase:${phase.start}`,
          title: "Oportuno",
          body: "Hoy empieza una nueva etapa. Ábreme para verla.",
          fireAt: new Date(py, pm - 1, pd, settings.work_start_hour),
          data: {},
          sound,
        });
        if (id) count += 1;
      }
    }
  }
  if (!settings.proactive_suggestions_enabled) return count;

  const candidates: { alert: Alert; fireAt: Date }[] = [];

  for (const e of await toRuleEvents(await listEventsExpanded(now, horizon))) {
    if (e.all_day) continue;
    const fireAt = new Date(new Date(e.start).getTime() - SOON_LEAD_MS);
    if (fireAt.getTime() <= now.getTime() || fireAt.getTime() > horizon.getTime()) continue;
    const alert = soonAlert(e, fireAt);
    if (alert) candidates.push({ alert, fireAt });
  }

  const active = (await tasksRepo.listActiveTasks()).filter(isRootTask);
  for (const t of active) {
    const fireAt = new Date(t.end_at);
    if (fireAt.getTime() <= now.getTime() || fireAt.getTime() > horizon.getTime()) continue;
    candidates.push({ alert: overdueTaskAlert(toRuleTask(t), fireAt), fireAt });
  }

  const briefAt = new Date(
    now.getFullYear(), now.getMonth(), now.getDate(), settings.work_start_hour, 0, 0, 0,
  );
  if (briefAt.getTime() <= now.getTime()) briefAt.setDate(briefAt.getDate() + 1);
  const briefDayStart = startOfLocalDay(briefAt);
  const briefDayEnd = new Date(
    briefDayStart.getFullYear(), briefDayStart.getMonth(), briefDayStart.getDate() + 1,
  );
  const briefEvents = await toRuleEvents(await listEventsExpanded(briefDayStart, briefDayEnd));
  const brief = briefingAlert(briefEvents, active.map(toRuleTask), briefAt, settings.work_start_hour);
  if (brief) candidates.push({ alert: brief, fireAt: briefAt });

  candidates.sort((a, b) => a.fireAt.getTime() - b.fireAt.getTime());
  let scheduled = 0;
  for (const { alert, fireAt } of candidates) {
    if (scheduled >= MAX_SCHEDULED_ALERTS) break;
    if (isQuiet(settings, fireAt)) continue;
    const id = await notifier.schedule({
      id: alert.dedupe_key,
      title: alert.title,
      body: alert.body,
      fireAt,
      data: alert.data,
      sound,
    });
    if (id) {
      scheduled += 1;
      count += 1;
    }
  }
  return count;
}

/**
 * Cancels and re-creates the OS-scheduled notifications (48 h horizon, reminders always).
 * Returns how many were scheduled.
 */
export function syncScheduledNotifications(now: Date = new Date()): Promise<number> {
  return serialize(async () => {
    try {
      const scheduled = await sync(now);
      logEvent("proactive", `sync scheduled=${scheduled}`);
      return scheduled;
    } catch (e) {
      logError("proactive", "sync failed", e);
      throw e;
    }
  });
}
