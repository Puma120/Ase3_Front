// Local diagnostic log: a bounded ring buffer persisted through an injected store.
// PRIVACY: log timings, counts, tool names and error messages only; never message text or user data.

export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  t: string; // ISO timestamp
  level: LogLevel;
  tag: string;
  msg: string;
}

export interface LogStore {
  load(): string;
  save(text: string): void;
}

export const MAX_ENTRIES = 500;
export const MAX_MSG_CHARS = 240;
const FLUSH_DELAY_MS = 2000;

let entries: LogEntry[] = [];
let store: LogStore | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

export function formatEntry(e: LogEntry): string {
  return `${e.t} ${e.level.toUpperCase()} [${e.tag}] ${e.msg}`;
}

const LINE = /^(\S+) (INFO|WARN|ERROR) \[([^\]]+)\] (.*)$/;

export function parseLog(text: string): LogEntry[] {
  const out: LogEntry[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (m) out.push({ t: m[1], level: m[2].toLowerCase() as LogLevel, tag: m[3], msg: m[4] });
  }
  return out;
}

function clean(msg: string): string {
  const one = msg.replace(/\s+/g, " ").trim();
  return one.length > MAX_MSG_CHARS ? one.slice(0, MAX_MSG_CHARS - 1) + "…" : one;
}

function scheduleFlush(): void {
  if (!store || timer) return;
  timer = setTimeout(() => {
    timer = null;
    flushLog();
  }, FLUSH_DELAY_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
}

/** Attaches the persistent store and restores previous entries (older ones first). */
export function setLogStore(s: LogStore | null): void {
  store = s;
  if (!s) return;
  let previous: LogEntry[] = [];
  try {
    previous = parseLog(s.load());
  } catch {
    previous = [];
  }
  entries = [...previous, ...entries].slice(-MAX_ENTRIES);
}

export function logEvent(tag: string, msg: string, level: LogLevel = "info"): void {
  entries.push({ t: new Date().toISOString(), level, tag, msg: clean(msg) });
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  scheduleFlush();
}

export function logError(tag: string, what: string, err?: unknown): void {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : err === undefined ? "" : String(err);
  logEvent(tag, detail ? `${what}: ${detail}` : what, "error");
}

export function getLogEntries(): LogEntry[] {
  return [...entries];
}

/** Most recent entries as text, capped by characters (Android share intents are size-limited). */
export function getLogText(maxChars = 60_000): string {
  const lines: string[] = [];
  let total = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const line = formatEntry(entries[i]);
    if (total + line.length + 1 > maxChars) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.reverse().join("\n");
}

export function flushLog(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!store) return;
  try {
    store.save(entries.map(formatEntry).join("\n"));
  } catch {
    // diagnostics must never break the app
  }
}

export function clearLog(): void {
  entries = [];
  flushLog();
}
