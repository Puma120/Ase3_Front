// Periodic proactive tick (WorkManager via expo-background-task, ~15 min minimum on Android).
// It re-evaluates the proactive rules and re-schedules local notifications even when the app
// was closed, so alerts keep arriving after 48 h without opening it or after a reboot.
import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";

import { flushLog, logError, logEvent } from "../local/diag/log";
import { evaluateNow, syncScheduledNotifications } from "../local/proactive/engine";

export const PROACTIVE_TICK_TASK = "oportuno-proactive-tick";

// defineTask must run at bundle load (index.ts imports this module) so the headless JS can find it.
TaskManager.defineTask(PROACTIVE_TICK_TASK, async () => {
  try {
    // Lazy require: push.native imports this module (registerBackgroundTick), so a static import would be circular.
    const { activateForBackground } = require("./push.native") as typeof import("./push.native");
    if (!(await activateForBackground())) {
      logEvent("tick", "skipped (notifications off or no permission)");
      return BackgroundTask.BackgroundTaskResult.Success;
    }
    await evaluateNow();
    await syncScheduledNotifications();
    logEvent("tick", "background tick ok");
    flushLog();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (e) {
    logError("tick", "background tick failed", e);
    flushLog();
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Registers the periodic task once; safe to call on every app start. */
export async function registerBackgroundTick(): Promise<void> {
  try {
    if (await TaskManager.isTaskRegisteredAsync(PROACTIVE_TICK_TASK)) return;
    await BackgroundTask.registerTaskAsync(PROACTIVE_TICK_TASK, { minimumInterval: 15 });
  } catch {
    // background work is best-effort (restricted by the OS or unsupported in Expo Go)
  }
}

export async function unregisterBackgroundTick(): Promise<void> {
  try {
    if (await TaskManager.isTaskRegisteredAsync(PROACTIVE_TICK_TASK)) {
      await BackgroundTask.unregisterTaskAsync(PROACTIVE_TICK_TASK);
    }
  } catch {
    // ignore
  }
}
