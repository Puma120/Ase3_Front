// Pure helpers for Google OAuth (PKCE), Calendar RRULE/event mapping, Gmail parsing,
// and Google Maps (Routes + Places). Zero react-native or expo imports.

import type { LocalEvent, LocalEventRecurrence } from "../db/types";
import type { UpsertEventInput } from "../db/repositories/eventsRepo";

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALID_WEEKDAYS = new Set(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);

/** Encodes raw bytes as RFC 4648 base64url (no padding). Pure JS, works in Hermes & Node. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(n >> 18) & 63];
    out += B64_ALPHABET[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64_ALPHABET[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64_ALPHABET[n & 63];
  }
  return out.replace(/\+/g, "-").replace(/\//g, "_");
}

/** Converts standard base64 (with + / =) to base64url. */
export function base64ToBase64Url(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Generates a 64-char PKCE code_verifier from at least 48 random bytes (RFC 7636). */
export function generateCodeVerifier(bytes: Uint8Array): string {
  if (bytes.length < 48) {
    throw new RangeError("generateCodeVerifier requires at least 48 bytes");
  }
  return base64UrlEncode(bytes.subarray(0, 48));
}

/** Generates a URL-safe OAuth state string from random bytes. */
export function generateState(bytes: Uint8Array): string {
  if (bytes.length < 16) {
    throw new RangeError("generateState requires at least 16 bytes");
  }
  return base64UrlEncode(bytes.subarray(0, 24));
}

/** Computes the S256 PKCE code_challenge using an injected SHA-256 -> base64/base64url function. */
export async function computeCodeChallenge(
  verifier: string,
  sha256ToBase64Url: (input: string) => Promise<string> | string,
): Promise<string> {
  const digest = await sha256ToBase64Url(verifier);
  return base64ToBase64Url(digest);
}

/** Builds the Google OAuth 2.0 authorization URL with PKCE S256 and offline refresh token. */
export function buildAuthUrl(
  clientId: string,
  redirectUri: string,
  challenge: string,
  state: string,
  scopes: string[],
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    access_type: "offline",
    prompt: "consent",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export type RedirectResult = { code: string } | { error: string };

/** Parses the OAuth redirect URL, checking for error and verifying the state parameter. */
export function parseRedirect(url: string, expectedState: string): RedirectResult {
  let params: URLSearchParams;
  try {
    const parsed = new URL(url);
    params = parsed.searchParams;
    if (!params.toString() && parsed.hash) {
      params = new URLSearchParams(parsed.hash.replace(/^#/, ""));
    }
  } catch {
    return { error: "URL de redireccion invalida." };
  }
  const err = params.get("error");
  if (err) {
    const desc = params.get("error_description");
    return { error: desc ? `${err}: ${desc}` : err };
  }
  const state = params.get("state");
  if (!expectedState || state !== expectedState) {
    return { error: "Estado OAuth invalido (state no coincide)." };
  }
  const code = params.get("code");
  if (!code) {
    return { error: "Google no devolvio el codigo de autorizacion." };
  }
  return { code };
}

/** Returns true when an access token is missing or within `skewMs` of expiring. */
export function tokenExpired(
  expiresAtMs: number,
  now: number = Date.now(),
  skewMs: number = 60_000,
): boolean {
  return !Number.isFinite(expiresAtMs) || expiresAtMs <= 0 || now >= expiresAtMs - skewMs;
}

/** Converts LocalEventRecurrence ({ weekdays, until }) to a weekly RRULE string. */
export function toRRule(recurrence: { weekdays?: string[]; until?: string } | null | undefined): string | null {
  if (!recurrence?.weekdays?.length) return null;
  const days = [...new Set(recurrence.weekdays.map((d) => d.trim().toUpperCase()))].filter((d) =>
    VALID_WEEKDAYS.has(d),
  );
  if (!days.length) return null;
  let rule = `RRULE:FREQ=WEEKLY;BYDAY=${days.join(",")}`;
  if (recurrence.until && /^\d{4}-\d{2}-\d{2}$/.test(recurrence.until)) {
    rule += `;UNTIL=${recurrence.until.replace(/-/g, "")}`;
  }
  return rule;
}

/** Parses Google Calendar RRULE strings back into LocalEventRecurrence. */
export function fromRRule(
  rules: string[] | string | null | undefined,
  timezone?: string,
): LocalEventRecurrence | null {
  const list = Array.isArray(rules) ? rules : typeof rules === "string" ? [rules] : [];
  const raw = list.find((r) => /^RRULE:/i.test(r.trim()));
  if (!raw) return null;
  const parts = new Map<string, string>();
  for (const segment of raw.trim().replace(/^RRULE:/i, "").split(";")) {
    const eq = segment.indexOf("=");
    if (eq > 0) parts.set(segment.slice(0, eq).toUpperCase(), segment.slice(eq + 1));
  }
  if (parts.get("FREQ")?.toUpperCase() !== "WEEKLY") return null;
  const byday = parts.get("BYDAY") ?? "";
  const weekdays = [
    ...new Set(
      byday
        .split(",")
        .map((token) => token.trim().toUpperCase().replace(/^[+-]?\d+/, ""))
        .filter((d) => VALID_WEEKDAYS.has(d)),
    ),
  ];
  if (!weekdays.length) return null;
  const out: LocalEventRecurrence = { weekdays };
  const untilRaw = parts.get("UNTIL");
  if (untilRaw) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(untilRaw.trim());
    if (m) out.until = `${m[1]}-${m[2]}-${m[3]}`;
  }
  if (timezone) out.timezone = timezone;
  return out;
}

export interface GoogleCalendarDateTime {
  dateTime?: string;
  date?: string;
  timeZone?: string;
}

export interface GoogleCalendarEvent {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: GoogleCalendarDateTime;
  end?: GoogleCalendarDateTime;
  recurrence?: string[];
}

/** Maps a Google Calendar event resource to a LocalEvent upsert input. Returns null for cancelled/invalid events. */
export function googleEventToLocalInput(gEv: GoogleCalendarEvent): UpsertEventInput | null {
  if (!gEv.id || gEv.status === "cancelled" || !gEv.start) return null;
  const isAllDay = Boolean(gEv.start.date && !gEv.start.dateTime);
  let startAt: string;
  let endAt: string;
  if (isAllDay) {
    startAt = `${gEv.start.date}T00:00:00.000Z`;
    const endDate = gEv.end?.date ?? gEv.start.date!;
    endAt = `${endDate}T00:00:00.000Z`;
  } else {
    if (!gEv.start.dateTime) return null;
    const s = new Date(gEv.start.dateTime);
    if (Number.isNaN(s.getTime())) return null;
    startAt = s.toISOString();
    const rawEnd = gEv.end?.dateTime ? new Date(gEv.end.dateTime) : new Date(s.getTime() + 3600_000);
    endAt = Number.isNaN(rawEnd.getTime()) ? new Date(s.getTime() + 3600_000).toISOString() : rawEnd.toISOString();
  }
  const recurrence = fromRRule(gEv.recurrence, gEv.start.timeZone);
  return {
    google_event_id: gEv.id,
    summary: gEv.summary?.trim() || "(Sin titulo)",
    description: gEv.description ?? "",
    location: gEv.location ?? null,
    start_at: startAt,
    end_at: endAt,
    all_day: isAllDay,
    recurrence,
  };
}

/** Maps a LocalEvent into the JSON body expected by Google Calendar events.insert. */
export function localEventToGoogleBody(
  ev: LocalEvent,
  defaultTimeZone?: string,
): Record<string, unknown> {
  const tz = ev.recurrence?.timezone || defaultTimeZone;
  const start: GoogleCalendarDateTime = ev.all_day
    ? { date: ev.start_at.slice(0, 10) }
    : { dateTime: ev.start_at, ...(tz ? { timeZone: tz } : {}) };
  const end: GoogleCalendarDateTime = ev.all_day
    ? { date: ev.end_at.slice(0, 10) }
    : { dateTime: ev.end_at, ...(tz ? { timeZone: tz } : {}) };

  const body: Record<string, unknown> = {
    summary: ev.summary,
    description: ev.description ?? "",
    start,
    end,
  };
  if (ev.location) body.location = ev.location;

  const rrule = toRRule(ev.recurrence);
  if (rrule) {
    // Google Calendar RFC 5545 expects UTC timestamp UNTIL for dateTime events.
    const formatted =
      !ev.all_day && /;UNTIL=\d{8}$/.test(rrule) ? `${rrule}T235959Z` : rrule;
    body.recurrence = [formatted];
  }
  return body;
}

export interface GoogleGmailMessage {
  id?: string;
  snippet?: string;
  payload?: {
    headers?: { name?: string; value?: string }[];
  };
}

export interface ParsedEmail {
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

/** Extracts From, Subject, Date headers and snippet from a Gmail metadata message. */
export function parseGmailMessage(msg: GoogleGmailMessage): ParsedEmail {
  const headers = msg.payload?.headers ?? [];
  const getHeader = (name: string): string => {
    const target = name.toLowerCase();
    const found = headers.find((h) => h.name?.toLowerCase() === target);
    return found?.value ?? "";
  };
  return {
    from: getHeader("From"),
    subject: getHeader("Subject"),
    date: getHeader("Date"),
    snippet: msg.snippet ?? "",
  };
}

export interface PlaceTimePoint {
  day?: number; // 0 = Sunday .. 6 = Saturday
  hour?: number;
  minute?: number;
}

export interface PlaceOpeningPeriod {
  open?: PlaceTimePoint;
  close?: PlaceTimePoint;
}

/**
 * Checks whether a place is open at `at` given Places API `regularOpeningHours.periods`.
 * If `utcOffsetMinutes` is provided, converts `at` to the place's local wall-clock time;
 * otherwise uses `at`'s local wall-clock components directly.
 * Returns null when no opening periods are available.
 */
export function openAtRequestedTime(
  periods: PlaceOpeningPeriod[] | null | undefined,
  at: Date,
  utcOffsetMinutes?: number | null,
): boolean | null {
  if (!periods || periods.length === 0) return null;
  let day: number;
  let hour: number;
  let minute: number;
  if (typeof utcOffsetMinutes === "number" && Number.isFinite(utcOffsetMinutes)) {
    const shifted = new Date(at.getTime() + utcOffsetMinutes * 60_000);
    day = shifted.getUTCDay();
    hour = shifted.getUTCHours();
    minute = shifted.getUTCMinutes();
  } else {
    day = at.getDay();
    hour = at.getHours();
    minute = at.getMinutes();
  }
  const week = 7 * 1440;
  const nowMin = day * 1440 + hour * 60 + minute;
  for (const p of periods) {
    const opens = p.open ?? {};
    if (!p.close) return true; // no closing time -> open 24h
    const closes = p.close;
    const start = (opens.day ?? 0) * 1440 + (opens.hour ?? 0) * 60 + (opens.minute ?? 0);
    let end = (closes.day ?? 0) * 1440 + (closes.hour ?? 0) * 60 + (closes.minute ?? 0);
    if (end <= start) end += week;
    if ((start <= nowMin && nowMin < end) || (start <= nowMin + week && nowMin + week < end)) {
      return true;
    }
  }
  return false;
}

/** Parses a Google Routes API duration string like "1234s" into integer seconds. */
export function parseRoutesDuration(duration: string | null | undefined): number | null {
  if (typeof duration !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)s$/i.exec(duration.trim());
  if (!m) return null;
  const secs = Math.round(Number(m[1]));
  return Number.isFinite(secs) ? secs : null;
}

/** Formats travel seconds into a concise Spanish duration string. */
export function formatDurationEs(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return "< 1 min";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${h} h ${rem} min` : `${h} h`;
}

/** Converts "lat,lng" into a Routes API latLng waypoint, or any other string into an address waypoint. */
export function parseWaypoint(value: string): Record<string, unknown> {
  const parts = value.split(",").map((p) => p.trim());
  if (parts.length === 2 && parts[0] !== "" && parts[1] !== "") {
    const lat = Number(parts[0]);
    const lng = Number(parts[1]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { location: { latLng: { latitude: lat, longitude: lng } } };
    }
  }
  return { address: value };
}
