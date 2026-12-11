// Wires the log to a file in the app's document directory and captures fatal JS errors.
import { File, Paths } from "expo-file-system";

import { flushLog, logError, logEvent, setLogStore } from "./log";
import type { LogStore } from "./log";

function createFileLogStore(): LogStore {
  const file = new File(Paths.document, "oportuno-diag.log");
  return {
    load: () => (file.exists ? file.textSync() : ""),
    save: (text) => {
      if (!file.exists) file.create();
      file.write(text);
    },
  };
}

let started = false;

export function initDiagnostics(): void {
  if (started) return;
  started = true;
  try {
    setLogStore(createFileLogStore());
  } catch {
    // keep the in-memory log only
  }
  logEvent("app", "start");
  const errorUtils = (globalThis as { ErrorUtils?: { getGlobalHandler?: () => (e: unknown, fatal?: boolean) => void; setGlobalHandler?: (h: (e: unknown, fatal?: boolean) => void) => void } }).ErrorUtils;
  const previous = errorUtils?.getGlobalHandler?.();
  errorUtils?.setGlobalHandler?.((e, fatal) => {
    logError("crash", fatal ? "fatal js error" : "js error", e);
    flushLog();
    previous?.(e, fatal);
  });
}
