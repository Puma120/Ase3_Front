// Google Maps direct client: Routes API (travel time) and Places API New (text search).
// Uses EXPO_PUBLIC_GOOGLE_MAPS_API_KEY (never throws on import if missing).

import { cfg } from "../config";
import {
  type PlaceOpeningPeriod,
  formatDurationEs,
  openAtRequestedTime,
  parseRoutesDuration,
  parseWaypoint,
} from "./pure";

const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const PLACES_URL = "https://places.googleapis.com/v1/places:searchText";
const PLACES_FIELDMASK = [
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.currentOpeningHours",
  "places.regularOpeningHours",
  "places.utcOffsetMinutes",
  "places.businessStatus",
].join(",");

let customMapsFetch: typeof fetch | null = null;

/** Overrides fetch for tests; pass null to restore global fetch. */
export function setMapsFetch(fn: typeof fetch | null): void {
  customMapsFetch = fn;
}

function resolveFetch(override?: typeof fetch): typeof fetch {
  return override ?? customMapsFetch ?? globalThis.fetch;
}

function requireMapsApiKey(): string {
  const key = cfg.mapsKey();
  if (!key) {
    throw new Error(
      "Falta configurar la clave de Google Maps (EXPO_PUBLIC_GOOGLE_MAPS_API_KEY) en la app.",
    );
  }
  return key;
}

async function readMapsError(res: Response, apiName: string): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed.error?.message) {
      return `${apiName} rechazo la consulta (${res.status}): ${parsed.error.message}`;
    }
  } catch {
    // non-json error
  }
  return `${apiName} rechazo la consulta (${res.status}): ${raw.slice(0, 200) || res.statusText}`;
}

export interface TravelTimeResult {
  travel_seconds: number;
  duration_text: string;
  leave_by?: string;
}

export async function getTravelTime(
  origin: string,
  destination: string,
  eventStart?: string | Date | null,
  fetchOverride?: typeof fetch,
): Promise<TravelTimeResult> {
  const apiKey = requireMapsApiKey();
  const body: Record<string, unknown> = {
    origin: parseWaypoint(origin),
    destination: parseWaypoint(destination),
    travelMode: "DRIVE",
  };

  let startDate: Date | null = null;
  if (eventStart instanceof Date) {
    if (!Number.isNaN(eventStart.getTime())) startDate = eventStart;
  } else if (typeof eventStart === "string" && eventStart.trim()) {
    const d = new Date(eventStart);
    if (!Number.isNaN(d.getTime())) startDate = d;
  }

  const res = await resolveFetch(fetchOverride)(ROUTES_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "routes.duration,routes.distanceMeters",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(await readMapsError(res, "Routes API"));
  }

  const data = (await res.json()) as {
    routes?: { duration?: string; distanceMeters?: number }[];
  };
  const first = data.routes?.[0];
  const travelSeconds = parseRoutesDuration(first?.duration);
  if (travelSeconds === null) {
    throw new Error("Routes API no encontro una ruta entre origen y destino.");
  }

  const out: TravelTimeResult = {
    travel_seconds: travelSeconds,
    duration_text: formatDurationEs(travelSeconds),
  };
  if (startDate) {
    out.leave_by = new Date(startDate.getTime() - travelSeconds * 1000).toISOString();
  }
  return out;
}

/** Proactive engine helper: returns driving seconds or null on any error/missing key. */
export async function getTravelSeconds(
  origin: { lat: number; lng: number } | string,
  destination: string,
  fetchOverride?: typeof fetch,
): Promise<number | null> {
  try {
    const originStr =
      typeof origin === "string" ? origin : `${origin.lat},${origin.lng}`;
    const res = await getTravelTime(originStr, destination, undefined, fetchOverride);
    return res.travel_seconds;
  } catch {
    return null;
  }
}

interface GooglePlaceRaw {
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  businessStatus?: string;
  currentOpeningHours?: { openNow?: boolean };
  regularOpeningHours?: {
    periods?: PlaceOpeningPeriod[];
    weekdayDescriptions?: string[];
  };
  utcOffsetMinutes?: number;
}

export interface PlaceSummary {
  name: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  business_status: string | null;
  open_now: boolean | null;
  weekly_hours: string[] | null;
  open_at_requested_time?: boolean | null;
}

export async function searchPlaces(
  query: string,
  lat?: number | null,
  lng?: number | null,
  at?: string | Date | null,
  fetchOverride?: typeof fetch,
): Promise<{ places: PlaceSummary[] }> {
  const apiKey = requireMapsApiKey();
  const body: Record<string, unknown> = {
    textQuery: query,
    languageCode: "es",
    maxResultCount: 3,
  };
  if (typeof lat === "number" && Number.isFinite(lat) && typeof lng === "number" && Number.isFinite(lng)) {
    body.locationBias = {
      circle: { center: { latitude: lat, longitude: lng }, radius: 5000.0 },
    };
  }

  const res = await resolveFetch(fetchOverride)(PLACES_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": PLACES_FIELDMASK,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(await readMapsError(res, "Places API"));
  }

  let atDate: Date | null = null;
  if (at instanceof Date) {
    if (!Number.isNaN(at.getTime())) atDate = at;
  } else if (typeof at === "string" && at.trim()) {
    const d = new Date(at);
    if (!Number.isNaN(d.getTime())) atDate = d;
  }

  const data = (await res.json()) as { places?: GooglePlaceRaw[] };
  const places: PlaceSummary[] = (data.places ?? []).map((p) => {
    const hours = p.regularOpeningHours ?? {};
    const summary: PlaceSummary = {
      name: p.displayName?.text ?? null,
      address: p.formattedAddress ?? null,
      lat: typeof p.location?.latitude === "number" ? p.location.latitude : null,
      lng: typeof p.location?.longitude === "number" ? p.location.longitude : null,
      business_status: p.businessStatus ?? null,
      open_now: typeof p.currentOpeningHours?.openNow === "boolean" ? p.currentOpeningHours.openNow : null,
      weekly_hours: Array.isArray(hours.weekdayDescriptions) ? hours.weekdayDescriptions : null,
    };
    if (atDate) {
      summary.open_at_requested_time =
        typeof p.utcOffsetMinutes === "number"
          ? openAtRequestedTime(hours.periods, atDate, p.utcOffsetMinutes)
          : openAtRequestedTime(hours.periods, atDate);
    }
    return summary;
  });

  return { places };
}
